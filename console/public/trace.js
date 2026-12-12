// Albert Console :: TRACE view. One run's spans as a flame chart (a tree of bars on a shared
// time axis), its marks on the bars, and the narration stream beside it. Data comes from
// /api/runs/<id>/trace, which pairs span starts and ends from events.jsonl. Text renders via
// textContent only.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;

  const T = { runId: null, trace: null, selSpan: null, err: '', full: false };
  const root = () => document.getElementById('view-trace');

  function pickDefault() {
    if (T.runId && A.state.runs.some((r) => r.id === T.runId)) return T.runId;
    return A.state.activeRunId || (A.state.runs[0] && A.state.runs[0].id) || null;
  }

  async function load() {
    T.runId = pickDefault();
    if (!T.runId) { T.trace = null; return; }
    try {
      T.trace = await fetchJSON(`/api/runs/${encodeURIComponent(T.runId)}/trace`);
      T.err = '';
    } catch (e) {
      T.trace = null;
      T.err = 'trace unavailable: ' + e.message;
    }
  }

  // Depth-first order so each child sits under its parent, siblings by start time.
  function layout(spans) {
    const kids = new Map();
    const byId = new Map(spans.map((s) => [s.span_id, s]));
    const roots = [];
    for (const s of spans) {
      if (s.parent_id && byId.has(s.parent_id)) {
        if (!kids.has(s.parent_id)) kids.set(s.parent_id, []);
        kids.get(s.parent_id).push(s);
      } else roots.push(s);
    }
    const rows = [];
    const walk = (s, depth) => {
      rows.push({ s, depth });
      for (const k of (kids.get(s.span_id) || []).sort((a, b) => a.start - b.start)) walk(k, depth + 1);
    };
    for (const r of roots.sort((a, b) => a.start - b.start)) walk(r, 0);
    return rows;
  }

  const fmtDur = (ms) => {
    if (!Number.isFinite(ms)) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 90) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
    const m = s / 60;
    if (m < 90) return `${Math.round(m)}m`;
    return `${(m / 60).toFixed(1)}h`;
  };

  function render() {
    const r = root();
    if (!r) return;
    r.replaceChildren();
    const wrap = el('div', 'trace-wrap');
    const head = el('div', 'trace-head');
    head.append(el('h2', 'section-title', '// TRACE'));
    const sel = el('select', 'trace-run');
    for (const run of A.state.runs) {
      const o = el('option', null, `${run.id}${run.project ? '  ' + run.project : ''}  [${run.status || '?'}]`);
      o.value = run.id;
      if (run.id === T.runId) o.selected = true;
      sel.append(o);
    }
    sel.addEventListener('change', async () => { T.runId = sel.value; T.selSpan = null; await load(); render(); });
    head.append(sel);
    if (T.trace && T.trace.spans.length) {
      const fit = el('button', 'trace-fit', T.full ? 'FIT TO SPANS' : 'FULL RUN');
      fit.type = 'button';
      fit.title = 'Switch the time axis between the traced spans and the whole run history';
      fit.addEventListener('click', () => { T.full = !T.full; render(); });
      head.append(fit);
    }
    if (T.runId) {
      const otlp = el('a', 'trace-link', 'OTLP JSON');
      otlp.href = `/api/runs/${encodeURIComponent(T.runId)}/trace.otlp.json`;
      otlp.target = '_blank';
      otlp.rel = 'noopener';
      otlp.title = 'OpenTelemetry export of this trace (load into Tempo, Jaeger or Honeycomb)';
      head.append(otlp);
    }
    wrap.append(head);

    if (T.err) wrap.append(el('div', 'board-error', T.err));
    if (!T.trace) {
      const p = el('div', 'panel board-empty');
      p.append(el('i', 'c4'), el('p', 'board-empty-body', T.runId ? 'No trace yet.' : 'No runs in the store.'));
      wrap.append(p);
      r.append(wrap);
      return;
    }
    const t = T.trace;
    const grid = el('div', 'trace-grid');
    grid.append(renderChart(t), renderSide(t));
    wrap.append(grid);
    r.append(wrap);
  }

  function renderChart(trace) {
    let t = trace;
    const panel = el('div', 'panel trace-chart');
    panel.append(el('i', 'c4'));
    // Default window: the spans themselves. Pre-2.0 history (marks only) can stretch a run over
    // days and squeeze every bar to a sliver, so the full range is opt-in.
    let t0 = t.start, t1 = t.end;
    if (!T.full && t.spans.length) {
      t0 = Math.min(...t.spans.map((s) => s.start));
      t1 = Math.max(...t.spans.map((s) => s.end));
      const pad = (t1 - t0) * 0.02;
      t0 -= pad;
      t1 += pad;
    }
    t = Object.assign({}, t, { start: t0, end: t1 });
    const span = Math.max(1, t.end - t.start);
    const axis = el('div', 'trace-axis');
    for (let i = 0; i <= 4; i++) {
      const tick = el('span', 'trace-tick num', fmtDur((span * i) / 4));
      tick.style.left = `${i * 25}%`;
      axis.append(tick);
    }
    panel.append(axis);
    const rows = layout(t.spans);
    if (!rows.length) {
      panel.append(el('p', 'board-hint', 'This run has no spans: it was recorded before tracing, so only marks are shown on the right.'));
    }
    const marksBySpan = new Map();
    for (const m of t.marks) {
      if (!m.parent_id) continue;
      if (!marksBySpan.has(m.parent_id)) marksBySpan.set(m.parent_id, []);
      marksBySpan.get(m.parent_id).push(m);
    }
    const body = el('div', 'trace-rows');
    for (const { s, depth } of rows) {
      const row = el('div', 'trace-row');
      const label = el('div', 'trace-label');
      label.style.paddingLeft = `${depth * 12}px`;
      label.append(el('span', 'trace-actor', s.actor || s.name), el('span', 'trace-target', s.target ? ' ' + s.target : ''));
      const lane = el('div', 'trace-lane');
      const bar = el('button', `trace-bar st-${s.status}${s.open ? ' open' : ''}${T.selSpan === s.span_id ? ' sel' : ''}`);
      bar.type = 'button';
      bar.style.left = `${((s.start - t.start) / span) * 100}%`;
      bar.style.width = `${Math.max(0.4, ((s.end - s.start) / span) * 100)}%`;
      bar.append(el('span', 'trace-bar-text', `${s.name.replace(/\.run$/, '')} ${fmtDur(s.duration_ms)}`));
      bar.title = `${s.name} ${s.actor} ${s.target}\n${s.summary}\n${fmtDur(s.duration_ms)} :: ${s.status}`;
      bar.addEventListener('click', () => { T.selSpan = s.span_id; render(); });
      lane.append(bar);
      for (const m of (marksBySpan.get(s.span_id) || []).filter((x) => x.ts >= t.start && x.ts <= t.end)) {
        const dot = el('span', 'trace-mark' + (m.type === 'thought' ? ' thought' : ''));
        dot.style.left = `${((m.ts - t.start) / span) * 100}%`;
        dot.title = `${m.type}: ${m.summary}`;
        lane.append(dot);
      }
      row.append(label, lane);
      body.append(row);
    }
    panel.append(body);
    return panel;
  }

  function renderSide(t) {
    const side = el('div', 'trace-side');
    const sel = T.selSpan && t.spans.find((s) => s.span_id === T.selSpan);
    const info = el('div', 'panel trace-info');
    info.append(el('i', 'c4'));
    if (sel) {
      info.append(el('div', 'section-title', '// SPAN'));
      const dl = el('dl', 'trace-dl');
      const add = (k, v) => { if (v) dl.append(el('dt', null, k), el('dd', null, String(v))); };
      add('name', sel.name);
      add('actor', sel.actor);
      add('target', sel.target);
      add('task', sel.task_id);
      add('chunk', sel.chunk);
      add('status', sel.open ? 'open (working now)' : sel.status);
      add('duration', fmtDur(sel.duration_ms));
      add('started', new Date(sel.start).toLocaleString());
      add('summary', sel.summary);
      add('result', sel.result);
      add('span id', sel.span_id);
      info.append(dl);
      if (sel.actor && window.AlbertViews && window.AlbertViews.audit) {
        const go = el('button', 'board-form-go aud-btn', 'AUDIT ' + String(sel.actor).toUpperCase());
        go.type = 'button';
        go.title = 'Everything on record about this agent, narrowed to this run';
        go.addEventListener('click', () => window.AlbertViews.audit.open(sel.actor, { run: T.runId }));
        info.append(go);
      }
    } else {
      const open = t.spans.filter((s) => s.open && s.status === 'open');
      info.append(el('div', 'section-title', '// NOW'));
      if (!open.length) info.append(el('p', 'board-hint', 'Nobody is inside an open span.'));
      for (const s of open.filter((x) => x.name !== 'wake' && x.name !== 'chunk.run')) {
        const r = el('div', 'trace-now');
        r.append(el('span', 'trace-actor', s.actor), el('span', 'board-hint', ` ${s.target} for ${fmtDur(s.duration_ms)}`));
        info.append(r);
      }
      const failed = t.spans.filter((s) => s.status === 'fail' || s.status === 'rate_limited' || s.status === 'blocked').length;
      info.append(el('p', 'board-hint', `${t.spans.length} spans, ${failed} not ok, ${fmtDur(t.end - t.start)} wall`));
    }
    side.append(info);

    const feed = el('div', 'panel trace-thoughts');
    feed.append(el('i', 'c4'), el('div', 'section-title', '// NARRATION'));
    const thoughts = t.marks.filter((m) => m.type === 'thought' || m.type === 'run.sleeping' || m.type === 'run.resumed').slice(-60).reverse();
    if (!thoughts.length) {
      feed.append(el('p', 'board-hint', 'No narration. Set telemetry: narrated on the project (roles.json) to have agents say what they are doing and why.'));
    }
    for (const m of thoughts) {
      const row = el('div', 'trace-thought' + (m.type !== 'thought' ? ' sys' : ''));
      row.append(el('span', 'trace-when num', new Date(m.ts).toLocaleTimeString()), el('span', 'trace-actor', m.actor), el('span', 'trace-said', m.summary));
      feed.append(row);
    }
    side.append(feed);
    return side;
  }

  let pending = null;
  document.addEventListener('albert:harness', (e) => {
    const ev = e.detail;
    if (!ev || ev.run_id !== T.runId || A.state.view !== 'trace') return;
    if (pending) return;
    pending = setTimeout(async () => { pending = null; await load(); render(); }, 800);
  });
  // Open spans grow with the clock.
  setInterval(() => {
    if (A.state.view === 'trace' && T.trace && T.trace.spans.some((s) => s.open)) load().then(render);
  }, 5000);

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.trace = {
    async show() { await load(); render(); },
    select(runId) { T.runId = runId; T.selSpan = null; },
  };
})();
