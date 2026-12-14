// _store.mjs - the one place that knows how to read and write the Albert store safely.
// Zero dependencies, Node builtins only. Imported by _emit.mjs, _inbox.mjs, _limits.mjs,
// _workspace.mjs, _dispatch.mjs and _hook.mjs, which are all installed side by side in
// the run store folder, so a relative import always resolves.
//
// Why each piece exists is measured, not guessed (see the comments carried over from the
// original _emit.mjs): Windows EPERM on rename while a reader holds the file, and lost
// writes when two processes read-modify-write index.json concurrently.

import {
  appendFileSync as _append,
  closeSync,
  mkdirSync as _mkdir,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { randomBytes } from "node:crypto";

// Installed, these modules live IN the store folder (<claude-dir>/agent-runs), so that folder is
// the store even when the installer was given a non-default Claude dir. Run from the repo
// (tests, the console's dev mode), they fall back to ~/.claude.
const HERE = dirname(fileURLToPath(import.meta.url));
const INSTALLED_STORE = basename(HERE) === "agent-runs" ? HERE : null;

/** Store root: ALBERT_STORE_ROOT wins (tests, Docker), else the installed folder, else ~/.claude/agent-runs. */
export function storeRoot() {
  return process.env.ALBERT_STORE_ROOT || INSTALLED_STORE || join(os.homedir(), ".claude", "agent-runs");
}

/** Claude Code's config dir, where the skill, agents and workflows are installed. Not the store's
 * parent: the store lives outside .claude, a protected path Claude Code refuses to write to. */
export function claudeDir() {
  return process.env.CLAUDE_CONFIG_DIR || join(os.homedir(), ".claude");
}

/** Workspace root (customers, projects, boards): ALBERT_WORKSPACE_ROOT, else albert-workspace next to the store. */
export function workspaceRoot() {
  return process.env.ALBERT_WORKSPACE_ROOT || join(INSTALLED_STORE ? dirname(INSTALLED_STORE) : join(os.homedir(), ".claude"), "albert-workspace");
}

export function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

// Files in this store may carry a UTF-8 BOM (PowerShell 5.1 writers); JSON.parse rejects it.
export function readJson(path) {
  const raw = readFileSync(path, "utf8");
  return JSON.parse(stripBom(raw).replace(/\r/g, ""));
}

export function readJsonOr(path, fallback) {
  try {
    return readJson(path);
  } catch {
    return fallback;
  }
}

// Sync sleep: every caller is a short-lived CLI or a tick with nothing else to do.
export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Replacing a file another process has open fails with EPERM on Windows (~84% of attempts
// against a reader in a tight loop, measured). Retry with backoff rather than lose the write.
const RENAME_LADDER = [0, 5, 10, 20, 40, 80, 120, 200, 300, 400];

export function renameWithRetry(from, to) {
  let lastErr;
  for (const delay of RENAME_LADDER) {
    if (delay) sleepSync(delay);
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if (e.code !== "EPERM" && e.code !== "EACCES" && e.code !== "EBUSY") throw e;
      lastErr = e;
    }
  }
  throw lastErr;
}

// tmp + rename so a concurrent reader never observes a half-written file. The temp name
// carries the pid and a nonce so two writers can never interleave into one temp file.
export function writeJsonAtomic(path, obj) {
  writeTextAtomic(path, JSON.stringify(obj, null, 2) + "\n");
}

export function writeTextAtomic(path, text) {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, text, "utf8");
    renameWithRetry(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // Temp file never got created, or is already gone; the original error wins.
    }
    throw e;
  }
}

// tmp+rename makes a single write atomic, but atomicity is not mutual exclusion: shared
// registries (index.json, board.json) are rewritten whole, so two read-modify-write cycles
// clobber each other. Measured: 8 concurrent writers, only 6/8 entries survived. So the whole
// cycle runs behind an exclusive lock file. LOCK_STALE_MS must exceed the longest legitimate
// hold (the rename ladder, ~1.2s) so a slow-but-alive holder is never mistaken for a dead one.
const LOCK_LADDER = [0, 5, 10, 20, 40, 80, 120, 200, 300, 400, 500, 500, 500, 500, 500, 500, 500, 500];
export const LOCK_STALE_MS = 10000;

export function acquireLock(lockPath) {
  let lastErr;
  for (const delay of LOCK_LADDER) {
    if (delay) sleepSync(delay);
    try {
      return openSync(lockPath, "wx");
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      lastErr = e;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) unlinkSync(lockPath);
      } catch {
        // Lock vanished between the two calls; just retry.
      }
    }
  }
  throw new Error(`timed out waiting for ${lockPath}: ${lastErr.message}`);
}

export function withLock(lockPath, fn) {
  const fd = acquireLock(lockPath);
  try {
    return fn();
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Descriptor already gone; releasing the name below is what matters.
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // Already stolen as stale by a waiter; it owns the lock now.
    }
  }
}

/** Read-modify-write a JSON file under its lock. `fn` gets the current value (or fallback) and returns the new one. */
export function updateJson(path, fallback, fn) {
  return withLock(`${path}.lock`, () => {
    const current = readJsonOr(path, fallback);
    const next = fn(current);
    if (next !== undefined) writeJsonAtomic(path, next);
    return next === undefined ? current : next;
  });
}

// A run id (or any store segment) must be a plain directory name; anything with separators,
// '', '.', or '..' could escape the store via join().
export const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function isSafeSegment(s) {
  return typeof s === "string" && s !== "." && s !== ".." && SAFE_SEGMENT.test(s);
}

/** Resolve <root>/<segment> and prove it stays inside root. Throws on any escape. */
export function childDir(root, segment, what = "id") {
  if (!isSafeSegment(segment)) {
    throw new Error(`invalid ${what}: ${JSON.stringify(segment)} (must match [A-Za-z0-9._-]+ and not be '.' or '..')`);
  }
  const dir = join(root, segment);
  if (!resolve(dir).startsWith(resolve(root) + sep)) {
    throw new Error(`${what} resolves outside its root: ${JSON.stringify(segment)}`);
  }
  return dir;
}

export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Short random id, url-safe, for spans and messages. */
export function newId(prefix = "") {
  return prefix + randomBytes(8).toString("hex");
}

/** project label for event lines: registered project_path basename, else the run-id slug. */
export function projectFor(root, runId) {
  let project = runId.replace(/-\d{4}-\d{2}-\d{2}(-.*)?$/, "");
  const index = readJsonOr(join(root, "index.json"), null);
  const entry = Array.isArray(index?.runs) ? index.runs.find((r) => r && r.id === runId) : null;
  if (entry && typeof entry.project_path === "string" && entry.project_path.length > 0) {
    const parts = entry.project_path.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length) project = parts[parts.length - 1];
  }
  return { project, registered: !!entry };
}

// --- run-level helpers (dispatcher, hook) -------------------------------------------------
// Same line shape as _emit.mjs writes, so the console and the trace view need no special case.

export function runDir(runId) {
  return childDir(storeRoot(), runId, "run-id");
}

export function appendRunEvent(runId, fields) {
  const dir = runDir(runId);
  const { project } = projectFor(storeRoot(), runId);
  const ev = {
    ts: new Date().toISOString(),
    run_id: runId,
    project,
    type: fields.type,
    actor: fields.actor || "",
    target: fields.target || "",
    trace_id: runId,
    span_id: fields.span_id || newId(fields.phase === "start" ? "s" : "e"),
    parent_id: fields.parent_id || null,
    phase: fields.phase || "instant",
  };
  for (const k of ["task_id", "chunk", "iteration", "span_status", "duration_ms"]) {
    if (fields[k] !== undefined && fields[k] !== null) ev[k] = fields[k];
  }
  ev.summary = String(fields.summary || "").slice(0, 400);
  if (fields.data !== undefined) ev.data = fields.data;
  _append(join(dir, "events.jsonl"), JSON.stringify(ev) + "\n", "utf8");
  return ev;
}

/** progress.json status plus the index.json entry, the same pair _emit --status keeps in step. */
export function setRunStatus(runId, status, extra = {}) {
  const dir = runDir(runId);
  const progressPath = join(dir, "progress.json");
  const progress = readJsonOr(progressPath, { run_id: runId });
  Object.assign(progress, extra, { status });
  writeJsonAtomic(progressPath, progress);
  const indexPath = join(storeRoot(), "index.json");
  withLock(`${indexPath}.lock`, () => {
    const index = readJsonOr(indexPath, { active_run_id: null, runs: [] });
    const entry = Array.isArray(index.runs) ? index.runs.find((r) => r && r.id === runId) : null;
    if (!entry) return;
    entry.status = status;
    writeJsonAtomic(indexPath, index);
  });
  return progress;
}

export function registerRun(runId, { projectPath, status = "queued", card = null } = {}) {
  const root = storeRoot();
  _mkdir(root, { recursive: true });
  const dir = runDir(runId);
  _mkdir(dir, { recursive: true });
  const indexPath = join(root, "index.json");
  withLock(`${indexPath}.lock`, () => {
    const index = readJsonOr(indexPath, { active_run_id: null, runs: [] });
    if (!Array.isArray(index.runs)) index.runs = [];
    if (!index.runs.some((r) => r && r.id === runId)) {
      const entry = { id: runId, project_path: projectPath, status };
      if (card) entry.card = card;
      index.runs.push(entry);
    }
    index.active_run_id = runId;
    writeJsonAtomic(indexPath, index);
  });
  return dir;
}

export function readProgress(runId) {
  try {
    return readJsonOr(join(runDir(runId), "progress.json"), null);
  } catch {
    return null;
  }
}

// How far back a span end looks for its start line. A wake writes a few hundred lines; 8 MiB
// is thousands of wakes, and bounds memory on a long-lived run.
export const START_SCAN_BYTES = 8 * 1024 * 1024;

/** Read the last `bytes` of a file as text ('' when it does not exist). */
export function readTailText(path, bytes) {
  let fd;
  try {
    const size = statSync(path).size;
    const from = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - from);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, from);
    return buf.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The newest `phase: "start"` line for spanId in an events.jsonl, or null. */
export function findSpanStart(eventsPath, spanId, scanBytes = START_SCAN_BYTES) {
  const lines = readTailText(eventsPath, scanBytes).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line || !line.includes(spanId)) continue;
    try {
      const o = JSON.parse(line);
      if (o && o.span_id === spanId && o.phase === "start") return o;
    } catch {
      // partial or malformed line; keep looking
    }
  }
  return null;
}

