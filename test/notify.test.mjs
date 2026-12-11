// Notifications, email and instructions: the SMTP and IMAP clients against local mock servers,
// MIME parsing, the scan (baseline, no duplicates), delivery, signed reply references, email
// intake rules, delivery into run inboxes, and the Home overview.
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "./_helpers.mjs";

const W = await import("../harness/runtime/_workspace.mjs");
const M = await import("../harness/runtime/_mail.mjs");
const N = await import("../harness/runtime/_notify.mjs");
const I = await import("../harness/runtime/_instruct.mjs");
const H = await import("../harness/runtime/_home.mjs");

const CONFIG = { smtp: { host: "mock" }, imap: null, from: "albert@example.com", defaultTo: [], pollSeconds: 60, consoleUrl: "http://127.0.0.1:4400", secret: "test-secret" };

async function withWs(fn) {
  const sb = sandbox();
  try {
    W.addCustomer("acme", { name: "Acme", timezone: "UTC" });
    mkdirSync(join(sb.ALBERT_PROJECTS_DIR, "shop"), { recursive: true });
    W.addProject("acme", "shop", { path: "shop" });
    return await fn(sb);
  } finally {
    sb.restore();
  }
}

function needsYou(id, ask, runId = null) {
  W.addCard("acme", "shop", { id, title: `Card ${id}`, goal: "Do the thing", column: "ready" }, { by: "dispatcher" });
  return W.moveCard("acme", "shop", id, "needs_you", { by: "dispatcher", ask, patch: { active_run_id: runId } });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

test("SMTP client authenticates, sends one base64 message and keeps headers on one line", async () => {
  const seen = { lines: [], data: "" };
  const server = net.createServer((sock) => {
    let inData = false;
    let buf = "";
    sock.write("220 mock ESMTP\r\n");
    sock.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            sock.write("250 queued\r\n");
          } else seen.data += line + "\n";
          continue;
        }
        seen.lines.push(line);
        if (line.startsWith("EHLO")) sock.write("250-mock\r\n250 AUTH PLAIN LOGIN\r\n");
        else if (line.startsWith("AUTH PLAIN")) sock.write("235 ok\r\n");
        else if (line === "DATA") {
          inData = true;
          sock.write("354 go\r\n");
        } else if (line === "QUIT") sock.end("221 bye\r\n");
        else sock.write("250 ok\r\n");
      }
    });
  });
  const port = await listen(server);
  try {
    await M.sendMail({ host: "127.0.0.1", port, secure: "none", user: "u@example.com", pass: "p" }, {
      from: "Albert <albert@example.com>", to: ["you@example.com", "not-an-address"], subject: "Needs you: café\r\nBcc: evil@example.com", text: "Hello\n.\nend",
    });
  } finally {
    server.close();
  }
  assert.ok(seen.lines.includes("MAIL FROM:<albert@example.com>"));
  assert.deepEqual(seen.lines.filter((l) => l.startsWith("RCPT")), ["RCPT TO:<you@example.com>"], "invalid recipients are dropped");
  assert.equal(Buffer.from(seen.lines.find((l) => l.startsWith("AUTH PLAIN")).slice(11), "base64").toString(), "\0u@example.com\0p");
  assert.ok(!/^Bcc:/m.test(seen.data), "a CRLF in the subject cannot add a header");
  const subject = seen.data.match(/^Subject: (.*)$/m)[1];
  assert.equal(M.decodeHeader(subject), "Needs you: café Bcc: evil@example.com");
  const parsed = M.parseMessage(seen.data);
  assert.equal(parsed.text, "Hello\n.\nend", "the body survives the dot line");
});

test("IMAP client reads from a saved position, only mail to the inbox address, and marks it seen", async () => {
  const raw = "From: You <you@example.com>\r\nTo: you+albert@example.com\r\nSubject: hi\r\n\r\nbody\r\n";
  const commands = [];
  const server = net.createServer((sock) => {
    sock.write("* OK mock IMAP ready\r\n");
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [tag, ...rest] = line.split(" ");
        const cmd = rest.join(" ");
        commands.push(cmd);
        if (cmd.startsWith("SELECT")) sock.write("* 9 EXISTS\r\n* OK [UIDVALIDITY 42] ok\r\n* OK [UIDNEXT 10] ok\r\n");
        // "5:*" style ranges always include the newest message, so 4 comes back too.
        if (cmd.startsWith("UID SEARCH")) sock.write("* SEARCH 4 7\r\n");
        if (cmd.startsWith("UID FETCH 7")) sock.write(`* 1 FETCH (UID 7 BODY[] {${Buffer.byteLength(raw)}}\r\n${raw})\r\n`);
        sock.write(`${tag} OK done\r\n`);
        if (cmd === "LOGOUT") sock.end();
      }
    });
  });
  const port = await listen(server);
  const cfg = { host: "127.0.0.1", port, secure: "none", user: "me", pass: 'p"w' };
  let first, got;
  try {
    first = await M.fetchNew(cfg, {});
    got = await M.fetchNew(cfg, { cursor: { uidvalidity: "42", last_uid: 4 }, to: "you+albert@example.com" });
  } finally {
    server.close();
  }
  assert.equal(first.baseline, true, "the first poll only records the position");
  assert.deepEqual(first.messages, []);
  assert.deepEqual(first.cursor, { uidvalidity: "42", last_uid: 9 });
  assert.equal(got.messages.length, 1, "messages at or below the cursor are not read again");
  assert.equal(got.messages[0].uid, 7);
  assert.equal(got.messages[0].raw.toString(), raw);
  assert.deepEqual(got.cursor, { uidvalidity: "42", last_uid: 9 }, "the cursor skips to the newest message");
  assert.ok(commands[0].startsWith('LOGIN "me" "p\\"w"'), "the password is quoted");
  assert.ok(commands.includes('UID SEARCH UID 5:* OR TO "you+albert@example.com" CC "you+albert@example.com"'));
  assert.ok(commands.includes("UID STORE 7 +FLAGS (\\Seen)"));
  assert.ok(!commands.includes("UID STORE 4 +FLAGS (\\Seen)"));
});

test("Gmail: one address and an app password set up SMTP, IMAP and a +albert inbox", () => {
  const c = N.mailConfigFromEnv({ ALBERT_GMAIL_ADDRESS: "Me@Gmail.com", ALBERT_GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop" });
  assert.equal(c.provider, "gmail");
  assert.deepEqual([c.smtp.host, c.smtp.port, c.smtp.secure, c.smtp.user, c.smtp.pass], ["smtp.gmail.com", 587, "starttls", "me@gmail.com", "abcdefghijklmnop"]);
  assert.deepEqual([c.imap.host, c.imap.user, c.imap.pass, c.imap.mailbox], ["imap.gmail.com", "me@gmail.com", "abcdefghijklmnop", "INBOX"]);
  assert.equal(c.from, "me@gmail.com");
  assert.equal(c.inbox, "me+albert@gmail.com");
  assert.deepEqual(c.defaultTo, ["me@gmail.com"], "notifications go to the same Gmail unless ALBERT_MAIL_TO says otherwise");
  assert.equal(N.mailConfigFromEnv({ ALBERT_GMAIL_ADDRESS: "me@gmail.com", ALBERT_GMAIL_TAG: "ops" }).inbox, "me+ops@gmail.com");
  assert.equal(N.mailConfigFromEnv({ ALBERT_GMAIL_ADDRESS: "me@gmail.com", ALBERT_GMAIL_TAG: "none" }).inbox, null);
  const o = N.mailConfigFromEnv({ ALBERT_GMAIL_ADDRESS: "me@gmail.com", ALBERT_SMTP_HOST: "relay.local", ALBERT_SMTP_PORT: "25" });
  assert.equal(o.provider, "smtp", "explicit SMTP settings win over the preset");
  assert.equal(o.smtp.host, "relay.local");
  assert.equal(N.mailStatus(c).inbox, "me+albert@gmail.com");
  assert.ok(!JSON.stringify(N.mailStatus(c)).includes("abcd"), "the status never carries the password");
  const { raw } = M.buildMessage({ from: "Albert <me@gmail.com>", to: ["me@gmail.com"], replyTo: "me+albert@gmail.com", subject: "x", text: "y", headers: { "X-Albert-Kind": "needs_you" } });
  const back = M.parseMessage(raw);
  assert.match(raw, /^Reply-To: me\+albert@gmail\.com$/m);
  assert.equal(back.own, true, "Albert's own email is recognised by its header");
  assert.deepEqual(back.recipients, ["me@gmail.com"]);
});

test("Gmail intake: the owner's replies to +albert count; own mail and the rest of the inbox do not", () => withWs(async () => {
  const G = { ...CONFIG, provider: "gmail", from: "me@gmail.com", inbox: "me+albert@gmail.com", defaultTo: ["me@gmail.com"] };
  N.setSettings({ email: { enabled: true, to: ["me@gmail.com"] }, inbound: { enabled: true } });
  needsYou("C-5", "Ship or hold?", "run-x");
  const key = N.mailKey(G);
  const reply = { from: "me@gmail.com", recipients: ["me+albert@gmail.com"], subject: `Re: [Albert] Needs you ${N.subjectRef("acme", "shop", "C-5", key)}`, message_id: "<g1@mail.gmail.com>", auth_results: "", text: "Hold until Monday.", auto: false, own: false };
  const a = N.ingest(reply, { config: G, key });
  assert.equal(a.status, "applied", "a reply from the same Gmail address is accepted");
  assert.equal(N.ingest({ ...reply, message_id: "<g2@x>", own: true }, { config: G, key }), null, "Albert's own notification is skipped");
  assert.equal(N.ingest({ ...reply, message_id: "<g3@x>", recipients: ["me@gmail.com"] }, { config: G, key }), null, "mail not sent to +albert is left alone");
  // The poll keeps its position between ticks and asks only for mail to the inbox address.
  const asked = [];
  const fetch = async (_cfg, opts) => {
    asked.push(opts);
    return { messages: [], cursor: { uidvalidity: "1", last_uid: asked.length * 10 }, baseline: asked.length === 1 };
  };
  const GI = { ...G, imap: { host: "imap.gmail.com", user: "me@gmail.com", mailbox: "INBOX" } };
  await N.pollInbox({ config: GI, fetch });
  await N.pollInbox({ config: GI, fetch });
  assert.equal(asked[0].cursor, null);
  assert.deepEqual(asked[1].cursor, { uidvalidity: "1", last_uid: 10 });
  assert.equal(asked[1].to, "me+albert@gmail.com");
}));

test("MIME: multipart, quoted-printable, encoded subject, quoted reply stripped", () => {
  const raw = [
    "From: =?UTF-8?B?Sm/Do28=?= <Joao@Example.com>",
    "Subject: Re: [Albert] Needs you",
    "Content-Type: multipart/alternative; boundary=\"b1\"",
    "",
    "--b1",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Ship it, the caf=C3=A9 copy is fine.",
    "",
    "On Thu, 11 Dec 2026 at 10:00, Albert <albert@example.com> wrote:",
    "> Card C-1 is waiting for you.",
    "--b1",
    "Content-Type: text/html",
    "",
    "<p>ignored</p>",
    "--b1--",
  ].join("\r\n");
  const m = M.parseMessage(raw);
  assert.equal(m.from, "joao@example.com");
  assert.equal(m.from_header, "João <Joao@Example.com>");
  assert.equal(M.stripQuoted(m.text), "Ship it, the café copy is fine.");
});

test("scan baselines first, then adds each new event once; email only when switched on", () => withWs(async () => {
  needsYou("C-1", "Review the PR");
  const first = await N.scan({ config: CONFIG });
  assert.equal(first.length, 0, "the first scan records what already exists");
  needsYou("C-2", "Pick a color");
  const second = await N.scan({ config: CONFIG });
  assert.deepEqual(second.map((x) => [x.kind, x.ref.card, x.email]), [["needs_you", "C-2", "off"]]);
  assert.equal((await N.scan({ config: CONFIG })).length, 0, "no duplicates");
  N.setSettings({ email: { enabled: true, to: "you@example.com" } });
  needsYou("C-3", "Approve the copy");
  const third = await N.scan({ config: CONFIG });
  assert.equal(third[0].email, "queued");
  assert.throws(() => N.setSettings({ email: { to: "nope" } }), /not an email address/);
}));

test("deliver sends with a signed reference, and says why when SMTP is missing", () => withWs(async () => {
  N.setSettings({ email: { enabled: true, to: ["you@example.com"] } });
  await N.scan({ config: CONFIG });
  needsYou("C-4", "Which plan?");
  await N.scan({ config: CONFIG });
  const sent = [];
  const r = await N.deliver({ config: CONFIG, send: async (_cfg, msg) => { sent.push(msg); return { id: "<x@y>" }; } });
  assert.equal(r.sent, 1);
  assert.deepEqual(sent[0].to, ["you@example.com"]);
  const ref = N.parseRef(sent[0].subject, N.mailKey(CONFIG));
  assert.deepEqual([ref.customer, ref.project, ref.card, ref.valid], ["acme", "shop", "C-4", true]);
  assert.equal(N.parseRef(sent[0].subject.replace(/k=[0-9a-f]{12}/, "k=000000000000"), N.mailKey(CONFIG)).valid, false);
  N.queueTest("test");
  await N.deliver({ config: { ...CONFIG, smtp: null } });
  const test = N.listFeed().find((x) => x.kind === "test");
  assert.equal(test.email, "failed");
  assert.match(test.error, /ALBERT_GMAIL_ADDRESS/);
}));

test("email intake: signed replies answer the card, other mail waits, strangers are refused", () => withWs(async () => {
  N.setSettings({ email: { enabled: true, to: ["you@example.com"] } });
  needsYou("C-5", "Ship or hold?", "run-x");
  const key = N.mailKey(CONFIG);
  const reply = { from: "you@example.com", subject: `Re: [Albert] Needs you ${N.subjectRef("acme", "shop", "C-5", key)}`, message_id: "<m1@example.com>", auth_results: "", text: "Ship it.\n\n> quoted", auto: false };
  const a = N.ingest(reply, { config: CONFIG, key });
  assert.equal(a.status, "applied");
  assert.equal(a.action, "answer");
  assert.equal(a.delivery.run_id, "run-x");
  assert.ok(W.getCard("acme", "shop", "C-5").notes.some((n) => /Ship it\./.test(n.text) && n.by === "email"));
  assert.equal(N.ingest(reply, { config: CONFIG, key }).id, a.id, "the same Message-ID is applied once");
  const forged = N.ingest({ ...reply, message_id: "<m2@x>", subject: "Re: [albert acme/shop/C-5 k=0123456789ab]" }, { config: CONFIG, key });
  assert.equal(forged.status, "rejected");
  const stranger = N.ingest({ ...reply, message_id: "<m3@x>", from: "eve@example.com" }, { config: CONFIG, key });
  assert.equal(stranger.status, "rejected");
  assert.ok(!stranger.text.includes("Ship"), "a stranger's text is not kept");
  const spoofed = N.ingest({ ...reply, message_id: "<m4@x>", auth_results: "mx; dmarc=fail" }, { config: CONFIG, key });
  assert.equal(spoofed.status, "rejected");
  const plain = N.ingest({ from: "you@example.com", subject: "[albert acme/shop] Add a sitemap", message_id: "<m5@x>", auth_results: "", text: "Generate sitemap.xml nightly.", auto: false }, { config: CONFIG, key });
  assert.equal(plain.status, "pending");
  assert.deepEqual(plain.target, { customer: "acme", project: "shop" });
  const accepted = I.applyInstruction(plain.id, { by: "console", override: { action: "ready" } });
  assert.equal(accepted.status, "applied");
  const card = W.getCard("acme", "shop", accepted.target.card);
  assert.equal(card.column, "ready");
  assert.equal(card.title, "Add a sitemap");
  assert.equal(N.ingest({ ...reply, message_id: "<m6@x>", auto: true }, { config: CONFIG, key }), null, "auto-replies are ignored");
}));

test("answers reach the run inbox and resume a checkpoint; console instructions add cards", () => withWs(async (sb) => {
  const runId = "run-answer-1";
  const dir = join(sb.ALBERT_STORE_ROOT, runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "progress.json"), JSON.stringify({ run_id: runId, status: "checkpoint" }));
  writeFileSync(join(sb.ALBERT_STORE_ROOT, "index.json"), JSON.stringify({ active_run_id: runId, runs: [{ id: runId, project_path: "shop", status: "checkpoint" }] }));
  needsYou("C-6", "Merge chunk A?", runId);
  const it = I.submitInstruction({ text: "Yes, merge it.", action: "answer", target: { customer: "acme", project: "shop", card: "C-6" } }, { by: "console" });
  assert.equal(it.delivery.status, "pending");
  assert.equal(I.deliverPending(), 1);
  const inbox = readdirSync(join(dir, "inbox")).filter((f) => f.endsWith(".json"));
  assert.equal(inbox.length, 1);
  assert.equal(JSON.parse(readFileSync(join(dir, "inbox", inbox[0]), "utf8")).text, "Yes, merge it.");
  assert.equal(JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")).status, "running");
  assert.equal(I.listInstructions()[0].delivery.status, "delivered");
  assert.equal(I.deliverPending(), 0, "delivered once");
  const backlog = I.submitInstruction({ text: "Add a dark mode toggle\nUse the system setting by default.", action: "backlog", target: { customer: "acme", project: "shop" } }, { by: "console" });
  assert.equal(W.getCard("acme", "shop", backlog.target.card).title, "Add a dark mode toggle");
  assert.throws(() => I.submitInstruction({ text: "x", action: "steer", target: { customer: "acme", project: "shop", card: backlog.target.card } }), /no running run/);
  assert.ok(existsSync(join(sb.ALBERT_WORKSPACE_ROOT, "instructions.json")));
}));

test("home overview counts cards, lists what needs you and raises budget alerts", () => withWs(async () => {
  needsYou("C-7", "Check the numbers");
  W.addCard("acme", "shop", { title: "Backlog thing" });
  W.setSpendControls("acme", "shop", { paused: true, paused_reason: "holiday" });
  const h = H.buildHome({ dispatcher: { present: true, alive: false } });
  assert.equal(h.totals.needs_you, 1);
  assert.equal(h.totals.backlog, 1);
  assert.equal(h.needs_you[0].ask, "Check the numbers");
  assert.ok(h.todo.some((t) => t.title === "Backlog thing"));
  assert.ok(h.alerts.some((a) => a.kind === "dispatcher" && a.level === "crit"));
  assert.ok(h.alerts.some((a) => /paused: holiday/.test(a.text)));
  assert.equal(h.customers[0].projects[0].paused, true);
}));
