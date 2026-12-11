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

test("IMAP client fetches unseen messages and marks them seen", async () => {
  const raw = "From: You <you@example.com>\r\nSubject: hi\r\n\r\nbody\r\n";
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
        if (cmd.startsWith("UID SEARCH")) sock.write("* SEARCH 7\r\n");
        if (cmd.startsWith("UID FETCH 7")) sock.write(`* 1 FETCH (UID 7 BODY[] {${Buffer.byteLength(raw)}}\r\n${raw})\r\n`);
        sock.write(`${tag} OK done\r\n`);
        if (cmd === "LOGOUT") sock.end();
      }
    });
  });
  const port = await listen(server);
  let got;
  try {
    got = await M.fetchUnseen({ host: "127.0.0.1", port, secure: "none", user: "me", pass: 'p"w' });
  } finally {
    server.close();
  }
  assert.equal(got.length, 1);
  assert.equal(got[0].uid, 7);
  assert.equal(got[0].raw.toString(), raw);
  assert.ok(commands[0].startsWith('LOGIN "me" "p\\"w"'), "the password is quoted");
  assert.ok(commands.includes("UID STORE 7 +FLAGS (\\Seen)"));
});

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
  assert.match(test.error, /ALBERT_SMTP_HOST/);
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
