#!/usr/bin/env node
// _trace.mjs - turn a run's events.jsonl into a span tree, and into OTLP/JSON for any
// OpenTelemetry backend (Tempo, Jaeger, Honeycomb). Zero dependencies.
//
// Spans come from `phase: "start"` / `phase: "end"` pairs (written by _emit.mjs span, the
// chunk-exec workflow and _hook.mjs). Everything else is a mark on the timeline. Events from
// before 2.0 have no phase: they still show as marks, so old runs render, just flatter.
//
//   node _trace.mjs <run-id>                      print the span tree as JSON
//   node _trace.mjs <run-id> --otlp               print OTLP/JSON
//   node _trace.mjs <run-id> --push <endpoint>    POST OTLP/JSON to <endpoint>/v1/traces

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runDir } from "./_store.mjs";

const TERMINAL = new Set(["done", "converged", "stuck", "budget_exhausted", "failed", "stopped", "checkpoint", "awaiting_deploy_approval"]);

export function parseEvents(text) {
  const out = [];
  for (const line of String(text || "").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const o = JSON.parse(t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
      if (o && typeof o === "object" && o.ts) out.push(o);
    } catch {
      // partial line
    }
  }
  return out;
}

/** Build {spans, marks, start, end} from parsed events. `now` closes open spans of a live run. */
export function buildTrace(events, { runId = null, status = null, now = Date.now() } = {}) {
  const spans = new Map();
  const marks = [];
  let first = Infinity;
  let last = -Infinity;
  for (const e of events) {
    const ts = Date.parse(e.ts);
    if (!Number.isFinite(ts)) continue;
    first = Math.min(first, ts);
    last = Math.max(last, ts);
    if (e.phase === "start" && e.span_id) {
      const prev = spans.get(e.span_id);
      // A retried start (same deterministic id) restarts the span unless it already ended.
      if (prev && prev.end !== null) continue;
      spans.set(e.span_id, {
        span_id: e.span_id,
        parent_id: e.parent_id || null,
        name: e.type,
        actor: e.actor || "",
        target: e.target || "",
        summary: e.summary || "",
        task_id: e.task_id || null,
        chunk: e.chunk || null,
        start: ts,
        end: null,
        status: "open",
      });
    } else if (e.phase === "end" && e.span_id) {
      const s = spans.get(e.span_id);
      if (s) {
        s.end = ts;
        s.status = e.span_status || "ok";
        if (e.summary && e.summary !== s.summary) s.result = e.summary;
      } else {
        const dur = Number(e.duration_ms) || 0;
        spans.set(e.span_id, {
          span_id: e.span_id,
          parent_id: e.parent_id || null,
          name: e.type,
          actor: e.actor || "",
          target: e.target || "",
          summary: e.summary || "",
          task_id: e.task_id || null,
          chunk: e.chunk || null,
          start: ts - dur,
          end: ts,
          status: e.span_status || "ok",
          orphan: true,
        });
        first = Math.min(first, ts - dur);
      }
    } else {
      marks.push({
        ts,
        type: e.type,
        actor: e.actor || "",
        target: e.target || "",
        summary: e.summary || "",
        parent_id: e.parent_id || null,
        task_id: e.task_id || null,
      });
    }
  }
  const finished = status && TERMINAL.has(status);
  const list = [...spans.values()];
  for (const s of list) {
    if (s.end === null) {
      s.open = true;
      s.end = finished ? Math.max(last, s.start) : Math.max(now, s.start);
      if (finished) s.status = "abandoned";
    }
    s.duration_ms = s.end - s.start;
  }
  // A parent that never made it into this trace is dropped, so the tree still has roots.
  const ids = new Set(list.map((s) => s.span_id));
  for (const s of list) if (s.parent_id && !ids.has(s.parent_id)) s.parent_id = null;
  list.sort((a, b) => a.start - b.start);
  if (!Number.isFinite(first)) first = now;
  const end = Math.max(last, ...list.map((s) => s.end), first);
  return { trace_id: runId, start: first, end, spans: list, marks };
}

/** Which actors are inside an open span right now (exact "working" for the console). */
export function openActors(trace) {
  return [...new Set(trace.spans.filter((s) => s.open && s.status === "open").map((s) => s.actor).filter(Boolean))];
}

const hex = (s, n) => createHash("sha256").update(String(s)).digest("hex").slice(0, n);

/** OTLP/JSON (the HTTP/JSON encoding of ExportTraceServiceRequest). */
export function toOtlp(trace, { serviceName = "albert", project = null } = {}) {
  const traceId = hex(trace.trace_id || "albert", 32);
  const attr = (key, value) => ({ key, value: typeof value === "number" ? { intValue: String(value) } : { stringValue: String(value) } });
  const spans = trace.spans.map((s) => {
    // OTLP ids are hashes; the readable span id stays searchable as an attribute.
    const attributes = [attr("albert.span_id", s.span_id), attr("albert.actor", s.actor), attr("albert.target", s.target), attr("albert.summary", s.summary)];
    if (s.task_id) attributes.push(attr("albert.task_id", s.task_id));
    if (s.chunk) attributes.push(attr("albert.chunk", s.chunk));
    if (s.result) attributes.push(attr("albert.result", s.result));
    return {
      traceId,
      spanId: hex(s.span_id, 16),
      parentSpanId: s.parent_id ? hex(s.parent_id, 16) : "",
      name: s.actor ? `${s.name} ${s.actor}` : s.name,
      kind: 1,
      startTimeUnixNano: String(BigInt(Math.round(s.start)) * 1000000n),
      endTimeUnixNano: String(BigInt(Math.round(s.end)) * 1000000n),
      attributes,
      events: trace.marks
        .filter((m) => m.parent_id === s.span_id)
        .map((m) => ({ timeUnixNano: String(BigInt(Math.round(m.ts)) * 1000000n), name: m.type, attributes: [attr("albert.summary", m.summary)] })),
      status: { code: s.status === "ok" ? 1 : s.status === "open" ? 0 : 2 },
    };
  });
  const resource = [attr("service.name", serviceName), attr("albert.run_id", trace.trace_id || "")];
  if (project) resource.push(attr("albert.project", project));
  return { resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ scope: { name: "albert", version: "2.0" }, spans }] }] };
}

export function traceForRun(runId, { now = Date.now() } = {}) {
  const dir = runDir(runId);
  let status = null;
  try {
    status = JSON.parse(readFileSync(join(dir, "progress.json"), "utf8").replace(/^﻿/, "")).status;
  } catch {
    // no progress yet
  }
  let text = "";
  try {
    text = readFileSync(join(dir, "events.jsonl"), "utf8");
  } catch {
    // no events yet
  }
  return buildTrace(parseEvents(text), { runId, status, now });
}

export async function pushOtlp(runId, endpoint) {
  const body = JSON.stringify(toOtlp(traceForRun(runId)));
  const url = endpoint.replace(/\/+$/, "") + "/v1/traces";
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (!res.ok) throw new Error(`OTLP push to ${url} failed: ${res.status}`);
  return res.status;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const [runId, flag, endpoint] = process.argv.slice(2);
  try {
    if (!runId) throw new Error("usage: node _trace.mjs <run-id> [--otlp | --push <endpoint>]");
    if (flag === "--push") {
      await pushOtlp(runId, endpoint || process.env.ALBERT_OTLP_ENDPOINT || "http://localhost:4318");
      process.stdout.write("pushed\n");
    } else {
      const t = traceForRun(runId);
      process.stdout.write(JSON.stringify(flag === "--otlp" ? toOtlp(t) : t, null, 2) + "\n");
    }
  } catch (e) {
    process.stderr.write(e.message + "\n");
    process.exit(1);
  }
}
