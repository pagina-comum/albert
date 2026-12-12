#!/usr/bin/env node
// _secrets.mjs - finds things that look like credentials in text. Zero dependencies.
//
// Used before anything learned from a run is kept (project memory) and by the security sweep.
// It reports what kind of secret sits on which line, never the value: a finding is safe to put
// in a card, an email or a log. Patterns are the common token formats with a known prefix, plus
// "name = value" assignments whose value looks random enough (Shannon entropy), so ordinary
// words such as `password = hunter` in prose are not flagged.

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// [kind, regex]. Global regexes; each match yields one finding.
const PATTERNS = [
  ["private-key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g],
  ["aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/g],
  ["gitlab-token", /\bglpat-[A-Za-z0-9_-]{20,}\b/g],
  ["slack-token", /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g],
  ["openai-key", /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/g],
  ["stripe-key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g],
  ["clickup-token", /\bpk_[0-9]{4,}_[A-Z0-9]{20,}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g],
  ["url-credentials", /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"]{1,64}:[^\s@'"]{3,128}@[^\s'"]+/gi],
];

// name = value, name: value, "name": "value"
const ASSIGN = /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|private[_-]?key|auth)[A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^\s"',;]{8,})/gi;

/** Shannon entropy in bits per character. */
export function entropy(s) {
  const str = String(s || "");
  if (!str) return 0;
  const counts = new Map();
  for (const ch of str) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / str.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Values that are obviously not secrets: placeholders, references to variables, file paths.
function placeholder(v) {
  return /^(?:\$\{?[A-Za-z_]|<|%|\{\{|process\.env|os\.environ|env\.|example|changeme|your[_-]|xxx|\*{3,}|null|none|true|false|undefined|redacted)/i.test(v) || /^[./\\]/.test(v);
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/**
 * Findings in a text: [{ kind, line, start, end }]. `start`/`end` locate the value so callers
 * can redact it; they never get the value itself from here.
 */
export function scanText(text) {
  const s = String(text || "");
  const out = [];
  const seen = new Set();
  const add = (kind, start, end) => {
    for (const k of seen) {
      const [a, b] = k.split(":").map(Number);
      if (start < b && end > a) return; // overlaps a finding already made
    }
    seen.add(`${start}:${end}`);
    out.push({ kind, line: lineAt(s, start), start, end });
  };
  for (const [kind, re] of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) add(kind, m.index, m.index + m[0].length);
  }
  ASSIGN.lastIndex = 0;
  let m;
  while ((m = ASSIGN.exec(s))) {
    const value = m[2];
    if (placeholder(value)) continue;
    // random-looking: high entropy, or mixed letters and digits of a decent length
    const mixed = /[A-Za-z]/.test(value) && /[0-9]/.test(value) && value.length >= 16;
    if (entropy(value) < 3.5 && !mixed) continue;
    const start = m.index + m[0].lastIndexOf(value);
    add("assigned-secret", start, start + value.length);
  }
  return out.sort((a, b) => a.start - b.start);
}

/** True when the text contains something that looks like a credential. */
export function hasSecret(text) {
  return scanText(text).length > 0;
}

/** The text with every finding replaced by [redacted <kind>]. */
export function redact(text) {
  const s = String(text || "");
  const f = scanText(s);
  let outText = "";
  let at = 0;
  for (const x of f) {
    outText += s.slice(at, x.start) + `[redacted ${x.kind}]`;
    at = x.end;
  }
  return outText + s.slice(at);
}

/** Findings without positions, for messages: "github-token on line 3". */
export function describe(findings) {
  return findings.map((x) => `${x.kind} on line ${x.line}`).join(", ");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  // node _secrets.mjs <file>...  prints findings (kind and line), never values
  const files = process.argv.slice(2);
  if (!files.length) {
    process.stderr.write("usage: node _secrets.mjs <file>...\n");
    process.exit(1);
  }
  let total = 0;
  for (const f of files) {
    const found = scanText(readFileSync(f, "utf8"));
    total += found.length;
    for (const x of found) process.stdout.write(`${f}:${x.line}: ${x.kind}\n`);
  }
  process.exit(total ? 2 : 0);
}
