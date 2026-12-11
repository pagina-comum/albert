#!/usr/bin/env node
// _mail.mjs - email transport for notifications and email instructions. Zero dependencies:
// a small SMTP client (send), a small IMAP client (fetch unseen messages) and a MIME reader.
// Only the runner uses it; the console never holds mail credentials.
//
// SMTP: plain, STARTTLS (587, the default) or implicit TLS (465); AUTH PLAIN or LOGIN. Bodies
// go out base64 encoded, so no line needs dot-stuffing and any UTF-8 text survives.
// IMAP: LOGIN, SELECT, UID SEARCH from a saved position (optionally To/Cc one address), UID FETCH BODY.PEEK[], UID STORE +FLAGS (\Seen).
// Messages are marked seen only after they were read in full, so a dropped connection means
// the message is fetched again next poll (at-least-once; instruction intake is idempotent on
// the Message-ID).

import net from "node:net";
import tls from "node:tls";
import { randomBytes } from "node:crypto";

const CRLF = "\r\n";

// --- a buffered socket reader shared by both protocols ------------------------------------

function reader(socket, timeoutMs) {
  let buf = Buffer.alloc(0);
  let waiters = [];
  let error = null;
  let ended = false;
  const wake = () => {
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  };
  const onData = (d) => {
    buf = Buffer.concat([buf, d]);
    wake();
  };
  const onErr = (e) => {
    error = e;
    wake();
  };
  const onEnd = () => {
    ended = true;
    wake();
  };
  socket.on("data", onData);
  socket.on("error", onErr);
  socket.on("end", onEnd);
  socket.on("close", onEnd);
  const wait = () => new Promise((resolve, reject) => {
    if (error) return reject(error);
    if (ended) return reject(new Error("connection closed"));
    const t = setTimeout(() => reject(new Error("mail server timed out")), timeoutMs);
    waiters.push(() => {
      clearTimeout(t);
      resolve();
    });
  });
  return {
    async line() {
      for (;;) {
        const i = buf.indexOf("\n");
        if (i >= 0) {
          const out = buf.subarray(0, i).toString("utf8").replace(/\r$/, "");
          buf = buf.subarray(i + 1);
          return out;
        }
        await wait();
      }
    },
    async bytes(n) {
      while (buf.length < n) await wait();
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      return out;
    },
    detach() {
      socket.off("data", onData);
      socket.off("error", onErr);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
    },
  };
}

function connect({ host, port, secure, timeoutMs, rejectUnauthorized }) {
  return new Promise((resolve, reject) => {
    const opts = { host, port };
    const s = secure === "tls"
      ? tls.connect({ ...opts, servername: host, rejectUnauthorized }, () => resolve(s))
      : net.connect(opts, () => resolve(s));
    s.setTimeout(timeoutMs, () => s.destroy(new Error("mail server timed out")));
    s.once("error", reject);
  });
}

function upgrade(socket, host, rejectUnauthorized) {
  return new Promise((resolve, reject) => {
    const s = tls.connect({ socket, servername: host, rejectUnauthorized }, () => resolve(s));
    s.once("error", reject);
  });
}

// --- SMTP ----------------------------------------------------------------------------------

// Header values never carry CR or LF: that is how header injection works.
const oneLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
const ADDRESS = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export function isAddress(s) {
  return ADDRESS.test(String(s || "").trim());
}

/** RFC 2047 encoded-word for non-ASCII header text. */
export function encodeHeader(text) {
  const t = oneLine(text);
  return /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, "utf8").toString("base64")}?=`;
}

/** The full RFC 5322 message, CRLF line endings, body base64. */
export function buildMessage({ from, to, replyTo, subject, text, headers = {}, messageId, date = new Date() }) {
  const id = messageId || `<${Date.now().toString(36)}.${randomBytes(6).toString("hex")}@albert.local>`;
  const lines = [
    `From: ${oneLine(from)}`,
    `To: ${to.map(oneLine).join(", ")}`,
    ...(replyTo && isAddress(replyTo) ? [`Reply-To: ${oneLine(replyTo)}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${id}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "Auto-Submitted: auto-generated",
  ];
  for (const [k, v] of Object.entries(headers)) {
    if (/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(k) && v !== undefined && v !== null) lines.push(`${k}: ${oneLine(v)}`);
  }
  const b64 = Buffer.from(String(text ?? ""), "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return { id, raw: lines.join(CRLF) + CRLF + CRLF + b64 };
}

async function smtpReply(r) {
  const lines = [];
  for (;;) {
    const l = await r.line();
    lines.push(l);
    if (/^\d{3}( |$)/.test(l)) return { code: Number(l.slice(0, 3)), text: lines.map((x) => x.slice(4)).join("\n") };
    if (!/^\d{3}-/.test(l)) throw new Error(`bad SMTP reply: ${l.slice(0, 80)}`);
  }
}

/**
 * Send one message. cfg: { host, port, secure: "starttls"|"tls"|"none", user, pass, heloName,
 * timeoutMs, rejectUnauthorized }. Resolves { id } or throws with the server's words.
 */
export async function sendMail(cfg, msg) {
  if (!cfg?.host) throw new Error("SMTP host is not set");
  const to = (msg.to || []).map((x) => String(x).trim()).filter(isAddress);
  if (!to.length) throw new Error("no valid recipient");
  const fromAddr = (String(msg.from).match(/<([^>]+)>/) || [null, String(msg.from).trim()])[1];
  if (!isAddress(fromAddr)) throw new Error("sender address is not valid; set ALBERT_MAIL_FROM");
  const secure = cfg.secure || (Number(cfg.port) === 465 ? "tls" : "starttls");
  const timeoutMs = cfg.timeoutMs || 20000;
  const rejectUnauthorized = cfg.rejectUnauthorized !== false;
  let socket = await connect({ host: cfg.host, port: Number(cfg.port) || (secure === "tls" ? 465 : 587), secure, timeoutMs, rejectUnauthorized });
  let r = reader(socket, timeoutMs);
  const send = async (line, ok = [250]) => {
    socket.write(line + CRLF);
    const rep = await smtpReply(r);
    if (!ok.includes(rep.code)) throw new Error(`SMTP ${line.split(" ")[0]} refused: ${rep.code} ${rep.text.slice(0, 200)}`);
    return rep;
  };
  try {
    const greet = await smtpReply(r);
    if (greet.code !== 220) throw new Error(`SMTP greeting: ${greet.code} ${greet.text.slice(0, 200)}`);
    const helo = oneLine(cfg.heloName || "albert.local");
    let ehlo = await send(`EHLO ${helo}`);
    if (secure === "starttls") {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error("server does not offer STARTTLS; set ALBERT_SMTP_SECURE=tls or none");
      await send("STARTTLS", [220]);
      r.detach();
      socket = await upgrade(socket, cfg.host, rejectUnauthorized);
      r = reader(socket, timeoutMs);
      ehlo = await send(`EHLO ${helo}`);
    }
    if (cfg.user) {
      if (/AUTH[ =][^\n]*PLAIN/i.test(ehlo.text)) {
        await send(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass || ""}`).toString("base64")}`, [235]);
      } else {
        await send("AUTH LOGIN", [334]);
        await send(Buffer.from(cfg.user).toString("base64"), [334]);
        await send(Buffer.from(cfg.pass || "").toString("base64"), [235]);
      }
    }
    const { id, raw } = buildMessage({ ...msg, to });
    await send(`MAIL FROM:<${fromAddr}>`);
    for (const t of to) await send(`RCPT TO:<${t}>`, [250, 251]);
    await send("DATA", [354]);
    await send(raw + CRLF + ".", [250]);
    socket.write("QUIT" + CRLF);
    return { id };
  } finally {
    socket.end();
  }
}

// --- IMAP ----------------------------------------------------------------------------------

const quote = (s) => `"${String(s).replace(/[\\"]/g, "\\$&").replace(/[\r\n]/g, "")}"`;

/**
 * Fetch messages that arrived since `cursor` ({ uidvalidity, last_uid }) and mark them seen.
 * A position, not the Seen flag, decides what is new: in a shared inbox (Gmail with a
 * +albert address) the owner may read a message first, and mail you send to yourself can
 * arrive already read. Without a cursor, or after the mailbox was rebuilt (UIDVALIDITY
 * changed), nothing is returned and the cursor starts at the newest message, so old mail is
 * never replayed. `to` limits the search to mail addressed (To or Cc) to that address.
 * cfg: { host, port, secure: "tls"|"none", user, pass, mailbox, timeoutMs, rejectUnauthorized }.
 * Resolves { messages: [{ uid, raw: Buffer }], cursor, baseline }.
 */
export async function fetchNew(cfg, { max = 20, cursor = null, to = null } = {}) {
  if (!cfg?.host || !cfg.user) throw new Error("IMAP host and user are not set");
  const secure = cfg.secure || "tls";
  const timeoutMs = cfg.timeoutMs || 20000;
  const socket = await connect({ host: cfg.host, port: Number(cfg.port) || (secure === "tls" ? 993 : 143), secure, timeoutMs, rejectUnauthorized: cfg.rejectUnauthorized !== false });
  const r = reader(socket, timeoutMs);
  let n = 0;
  // One tagged command: untagged lines and literals until "<tag> OK|NO|BAD".
  const cmd = async (text) => {
    const tag = `A${++n}`;
    socket.write(`${tag} ${text}${CRLF}`);
    const untagged = [];
    for (;;) {
      let l = await r.line();
      const lit = l.match(/\{(\d+)\}$/);
      if (lit) {
        const data = await r.bytes(Number(lit[1]));
        const rest = await r.line();
        untagged.push({ line: l, literal: data, rest });
        continue;
      }
      if (l.startsWith(`${tag} `)) {
        const status = l.slice(tag.length + 1);
        if (!/^OK/i.test(status)) throw new Error(`IMAP ${text.split(" ")[0]} failed: ${status.slice(0, 200)}`);
        return untagged;
      }
      untagged.push({ line: l });
    }
  };
  const uidsOf = (rows) => {
    const out = [];
    for (const u of rows) {
      const m = u.line.match(/^\* SEARCH\b(.*)$/i);
      if (m) out.push(...m[1].trim().split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number));
    }
    return out;
  };
  try {
    const greet = await r.line();
    if (!/^\* (OK|PREAUTH)/i.test(greet)) throw new Error(`IMAP greeting: ${greet.slice(0, 100)}`);
    await cmd(`LOGIN ${quote(cfg.user)} ${quote(cfg.pass || "")}`);
    const sel = await cmd(`SELECT ${quote(cfg.mailbox || "INBOX")}`);
    let validity = null;
    let next = null;
    for (const u of sel) {
      const v = u.line.match(/UIDVALIDITY (\d+)/i);
      if (v) validity = v[1];
      const x = u.line.match(/UIDNEXT (\d+)/i);
      if (x) next = Number(x[1]);
    }
    let newest = next ? next - 1 : null;
    if (!cursor || String(cursor.uidvalidity) !== String(validity)) {
      if (newest === null) newest = Math.max(0, ...uidsOf(await cmd("UID SEARCH ALL")));
      await cmd("LOGOUT").catch(() => {});
      return { messages: [], cursor: { uidvalidity: validity, last_uid: newest }, baseline: true };
    }
    const last = Number(cursor.last_uid) || 0;
    const only = to ? ` OR TO ${quote(to)} CC ${quote(to)}` : "";
    // "n:*" always matches the newest message, even below n, so filter again here.
    const found = uidsOf(await cmd(`UID SEARCH UID ${last + 1}:*${only}`)).filter((u) => u > last).sort((a, b) => a - b);
    const take = found.slice(0, max);
    const messages = [];
    for (const uid of take) {
      const got = await cmd(`UID FETCH ${uid} (BODY.PEEK[])`);
      const lit = got.find((g) => g.literal);
      if (lit) messages.push({ uid, raw: lit.literal });
      await cmd(`UID STORE ${uid} +FLAGS (\\Seen)`);
    }
    // Cut short: resume after the last one taken. Otherwise skip to the newest message, past
    // the ones the search filtered out, so they are not searched again.
    const upTo = take.length < found.length ? take[take.length - 1] : Math.max(last, newest ?? 0, ...take);
    await cmd("LOGOUT").catch(() => {});
    return { messages, cursor: { uidvalidity: validity, last_uid: upTo }, baseline: false };
  } finally {
    socket.end();
  }
}

// --- MIME ----------------------------------------------------------------------------------

function splitHead(raw) {
  const s = Buffer.isBuffer(raw) ? raw.toString("latin1") : String(raw);
  const m = s.match(/\r?\n\r?\n/);
  const head = m ? s.slice(0, m.index) : s;
  const body = m ? s.slice(m.index + m[0].length) : "";
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    headers[k] = headers[k] ? `${headers[k]}\n${v}` : v;
  }
  return { headers, body };
}

function param(value, name) {
  const m = String(value || "").match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, "i"));
  return m ? (m[2] !== undefined ? m[2] : m[1]) : null;
}

function decodeCharset(bytes, charset) {
  try {
    return new TextDecoder(charset || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

// Parts arrive as latin1 strings (one char per byte) so binary survives until decoding.
function decodeBody(body, encoding, charset) {
  const enc = String(encoding || "").toLowerCase();
  let bytes;
  if (enc === "base64") bytes = Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  else if (enc === "quoted-printable") {
    const qp = body.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    bytes = Buffer.from(qp, "latin1");
  } else bytes = Buffer.from(body, "latin1");
  return decodeCharset(bytes, charset);
}

/** Decode RFC 2047 encoded-words in a header value. */
export function decodeHeader(v) {
  return String(v || "").replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(\s+(?==\?))?/g, (_, cs, enc, data) => {
    const bytes = enc.toUpperCase() === "B"
      ? Buffer.from(data, "base64")
      : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16))), "latin1");
    return decodeCharset(bytes, cs);
  });
}

function findText(headers, body, depth = 0) {
  const type = String(headers["content-type"] || "text/plain").toLowerCase();
  if (type.startsWith("multipart/") && depth < 5) {
    const boundary = param(headers["content-type"], "boundary");
    if (!boundary) return null;
    const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith("--"));
    let html = null;
    for (const p of parts) {
      const { headers: h, body: b } = splitHead(p.replace(/^\r?\n/, ""));
      const found = findText(h, b, depth + 1);
      if (found && found.kind === "plain") return found;
      if (found && !html) html = found;
    }
    return html;
  }
  const charset = param(headers["content-type"], "charset");
  const text = decodeBody(body, headers["content-transfer-encoding"], charset);
  if (type.startsWith("text/plain")) return { kind: "plain", text };
  if (type.startsWith("text/html")) {
    const plain = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return { kind: "html", text: plain };
  }
  return null;
}

/** { from, subject, message_id, in_reply_to, auth_results, text } of a raw message. */
function addresses(list) {
  const out = new Set();
  for (const m of String(list).matchAll(/[^\s<>,;"]+@[^\s<>,;"]+/g)) out.add(m[0].toLowerCase());
  return [...out];
}

export function parseMessage(raw) {
  const { headers, body } = splitHead(raw);
  const fromHeader = decodeHeader(headers.from || "");
  const addr = (fromHeader.match(/<([^>]+)>/) || [null, fromHeader])[1].trim().toLowerCase();
  const found = findText(headers, body);
  return {
    from: addr,
    from_header: fromHeader.slice(0, 200),
    subject: decodeHeader(headers.subject || "").replace(/\s+/g, " ").trim(),
    message_id: (headers["message-id"] || "").trim().slice(0, 300),
    in_reply_to: (headers["in-reply-to"] || "").trim().slice(0, 300),
    auth_results: String(headers["authentication-results"] || "").toLowerCase(),
    auto: /auto-(generated|replied)/i.test(headers["auto-submitted"] || "") || /bulk|list|junk/i.test(headers.precedence || ""),
    // Albert's own notifications carry X-Albert-Kind; with Gmail they can come back to the
    // same inbox, and the sender address alone cannot tell them from the owner's replies.
    own: !!headers["x-albert-kind"],
    recipients: addresses(`${decodeHeader(headers.to || "")},${decodeHeader(headers.cc || "")}`),
    text: found ? found.text.replace(/\r\n/g, "\n") : "",
  };
}

/** The new text of a reply: everything above the quoted message and the signature. */
export function stripQuoted(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    if (/^On .{4,200} wrote:\s*$/.test(line) || /^-{2,}\s*Original Message/i.test(line) || /^_{8,}\s*$/.test(line)
      || /^From: .+/.test(line) && out.length && !out[out.length - 1].trim() || line === "-- ") break;
    if (/^>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
