#!/usr/bin/env node
// install-hooks.mjs - add or remove Albert's tracing hook in a Claude Code settings.json.
// Idempotent and surgical: it only touches hook entries whose command runs _hook.mjs, so your
// own hooks and every other setting are kept byte-for-byte in meaning.
//
//   node tools/install-hooks.mjs add    <settings.json> <path-to-_hook.mjs>
//   node tools/install-hooks.mjs remove <settings.json>
//
// The hooks are `async: true`: Claude Code does not wait for them, so tracing can never slow
// or block a session.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export const EVENTS = ["SubagentStart", "SubagentStop", "PostToolUse", "StopFailure"];
const MARK = "_hook.mjs";

const isOurs = (h) => typeof h?.command === "string" && h.command.includes(MARK);

export function addHooks(settings, hookPath) {
  const out = settings && typeof settings === "object" ? settings : {};
  out.hooks = out.hooks && typeof out.hooks === "object" ? out.hooks : {};
  const command = `node "${hookPath.replace(/\\/g, "/")}"`;
  for (const ev of EVENTS) {
    const groups = Array.isArray(out.hooks[ev]) ? removeFrom(out.hooks[ev]) : [];
    const entry = { type: "command", command, async: true, timeout: 10 };
    groups.push(ev === "StopFailure" ? { matcher: "rate_limit", hooks: [entry] } : { hooks: [entry] });
    out.hooks[ev] = groups;
  }
  return out;
}

function removeFrom(groups) {
  return groups
    .map((g) => (g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((h) => !isOurs(h)) } : g))
    .filter((g) => !g || !Array.isArray(g.hooks) || g.hooks.length > 0);
}

export function removeHooks(settings) {
  if (!settings?.hooks) return settings || {};
  for (const ev of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[ev])) continue;
    settings.hooks[ev] = removeFrom(settings.hooks[ev]);
    if (!settings.hooks[ev].length) delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  return settings;
}

function load(path) {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8").replace(/^﻿/, "");
  return text.trim() ? JSON.parse(text) : {};
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [cmd, settingsPath, hookPath] = process.argv.slice(2);
  try {
    if (!settingsPath || (cmd === "add" && !hookPath) || !["add", "remove"].includes(cmd)) {
      throw new Error("usage: node install-hooks.mjs add <settings.json> <_hook.mjs> | remove <settings.json>");
    }
    const current = load(settingsPath);
    const next = cmd === "add" ? addHooks(current, hookPath) : removeHooks(current);
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify(next, null, 2) + "\n");
    process.stdout.write(`${cmd === "add" ? "added" : "removed"} Albert tracing hooks in ${settingsPath}\n`);
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
