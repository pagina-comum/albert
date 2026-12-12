#!/usr/bin/env node
// check.mjs - the house rules from CONTRIBUTING.md, enforced in CI and runnable locally:
//   1. every .mjs / .js file parses (node --check; the Workflow script inside an async wrapper)
//   2. no em or en dashes in any tracked text file
//   3. no spread syntax in the console's transcript adapter (the privacy allowlist is explicit
//      field copies; a spread would forward every field, prompt text included)
//   4. no runtime npm dependencies (package.json holds scripts only)
//   5. no committed secrets files
// Zero dependencies.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP_DIRS = new Set([".git", "node_modules", "demo-out", ".hx-wt", ".godot", "build", "__pycache__", ".chainlit", ".files"]);
const TEXT = new Set([".mjs", ".js", ".md", ".py", ".ps1", ".sh", ".json", ".yml", ".yaml", ".html", ".css", ".gd", ".toml", ".cfg", ".txt", ".tscn", ".godot", ".cmd", ".vbs", ""]);
const problems = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const rel = (p) => relative(ROOT, p).replace(/\\/g, "/");

for (const f of files) {
  const ext = extname(f);
  const r = rel(f);
  if (/(^|\/)(\.env(\..+)?|[^/]*\.local\.json|\.credentials\.json)$/.test(r) && !r.endsWith(".env.example")) {
    problems.push(`${r}: secrets-like file must not be committed`);
  }
  if (!TEXT.has(ext) || statSync(f).size > 2 * 1024 * 1024) continue;
  const text = readFileSync(f, "utf8");
  text.split("\n").forEach((line, i) => {
    if (/[\u2013\u2014]/.test(line)) problems.push(`${r}:${i + 1}: em or en dash`);
  });
  if (ext === ".mjs" || (ext === ".js" && !r.endsWith("chunk-exec.js"))) {
    try {
      execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
    } catch (e) {
      problems.push(`${r}: syntax error\n${String(e.stderr || e.message).trim()}`);
    }
  }
  if (r.endsWith("chunk-exec.js")) {
    const body = text.replace("export const meta", "const meta");
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      new AsyncFunction("agent", "phase", "log", "parallel", "args", body);
    } catch (e) {
      problems.push(`${r}: syntax error in workflow script: ${e.message}`);
    }
  }
  if (r === "console/lib/transcript-adapter.mjs") {
    text.split("\n").forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, "");
      if (/\.\.\.\s*[A-Za-z_$({[]/.test(code)) problems.push(`${r}:${i + 1}: spread syntax is not allowed in the privacy adapter`);
    });
  }
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
  if (pkg[k] && Object.keys(pkg[k]).length) problems.push(`package.json: ${k} must stay empty (zero-dependency rule)`);
}

if (problems.length) {
  process.stderr.write(problems.join("\n") + `\n\n${problems.length} problem(s)\n`);
  process.exit(1);
}
process.stdout.write(`check: ${files.length} files, all house rules hold\n`);
