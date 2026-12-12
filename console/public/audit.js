// AUDIT: one agent, everything Amalia's records say about it (harness/runtime/_audit.mjs).
//
// Who it is (definition file, system prompt, tools, model, skills, each with a content hash),
// where it works (customers, projects, runs), what was asked of it and by whom, what it asked
// of others, what it reported, its narration, the Claude Code sessions that dispatched it, and
// its outcomes. Filters: customer, project, run, period. Exports the same as Markdown or JSON.
//
// Prompt text and replies from Claude Code transcripts never appear: the console's transcript
// adapter cannot emit them. A request is the task brief the executor built the prompt from.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON, setView } = A;

  const KEY = 'hc.audit';
  const S = { agents: [], agent: 'albert', filters: { customer: '', project: '', run: '', days: '' }, data: null, ws: null, err: '', showPrompt: false };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (saved.agent) S.agent = saved.agent;
    if (saved.filters) Object.assign(S.filters, saved.filters);
  } catch (e) { /* storage unavailable */ }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ agent: S.agent, filters: S.filters })); } catch (e) { /* storage unavailable */ } };

  const root = () => document.getElementById('view-audit');
  const brandName = () => (window.AlbertBrand && window.AlbertBrand.name) || 'Amalia';
  const shown = (n) => (n === 'albert' ? brandName() : String(n || '').replace(/^loop-/, ''));
  const short = (h) => (h ? h.slice(0, 12) : '');
  const when = (ts) => {
    const t = Date.parse(ts || '');
    if (!t) return '-';
    return new Date(t).toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  const dur = (ms) => (ms == null ? '' : ms < 60000 ? Math.round(ms / 1000) + 's' : Math.round(ms / 60000) + 'm');

  function query() {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(S.filters)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? '?' + s : '';
  }

  async function load() {
    S.err = '';
    try {
      if (!S.agents.length) {
        const r = await fetchJSON('/api/audit/agents');
        S.agents = r.agents || [];
        if (!r.available) S.err = 'The audit module is not available in this console\'s runtime folder.';
      }
      if (!S.agents.includes(S.agent) && S.agents.length) S.agent = S.agents[0];
      if (!S.ws) S.ws = await fetchJSON('/api/workspace').catch(() => ({ customers: [], projects: [] }));
      S.data = await fetchJSON(`/api/agents/${encodeURIComponent(S.agent)}/audit${query()}`);
    } catch (e) {
      S.data = null;
      S.err = S.err || String(e.message || e);
    }
  }

  function avatar(name, size) {
    const L = window.AlbertLooks;
    if (!L || !L.ready) return el('span', 'aud-av-empty');
    return L.avatar(name, { size: size || 28 });
  }

  function who(name) {
    const w = el('span', 'aud-who');
    if (S.agents.includes(name)) w.append(avatar(name, 22));
    w.append(el('span', '', shown(name) || '-'));
    return w;
  }

  function pill(status) {
    const s = String(status || '');
    const cls = { ok: 'sp-ok', fail: 'sp-err', blocked: 'sp-err', rate_limited: 'sp-work', open: 'sp-work', sent: 'sp-idle' }[s] || 'sp-idle';
    return el('span', 'status-pill ' + cls, s ? s.replace('_', ' ').toUpperCase() : '-');
  }

  function sel(label, value, options, onChange) {
    const wrap = el('label', 'aud-filter');
    wrap.append(el('span', 'aud-filter-label', label));
    const s = el('select', 'aud-select');
    for (const [v, t] of options) {
      const o = el('option', '', t);
      o.value = v;
      if (v === value) o.selected = true;
      s.append(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    wrap.append(s);
    return wrap;
  }

  function panel(title, cls) {
    const p = el('section', 'panel aud-panel' + (cls ? ' ' + cls : ''));
    p.append(el('i', 'c4'), el('h3', 'section-title', '// ' + title));
    return p;
  }

  function table(head, rows) {
    const t = el('table', 'aud-table');
    const thead = el('thead');
    const tr = el('tr');
    for (const h of head) tr.append(el('th', '', h));
    thead.append(tr);
    t.append(thead);
    const tb = el('tbody');
    for (const r of rows) tb.append(r);
    t.append(tb);
    return t;
  }

  function td(content, cls) {
    const c = el('td', cls || '');
    if (content instanceof Node) c.append(content);
    else c.textContent = content == null ? '' : String(content);
    return c;
  }

  function runLink(runId) {
    const b = el('button', 'aud-link', runId);
    b.type = 'button';
    b.title = 'Open this run in TRACE';
    b.addEventListener('click', () => {
      if (window.AlbertViews && window.AlbertViews.trace) window.AlbertViews.trace.select(runId);
      setView('trace');
    });
    return b;
  }

  // The brief: what the agent was asked to do, as the executor read it from tasks.json.
  function briefCell(r) {
    const c = el('td', 'aud-brief');
    const t = r.task;
    if (!t) {
      c.textContent = r.summary || '';
      return c;
    }
    c.append(el('div', 'aud-brief-main', t.description || r.summary || ''));
    const meta = [];
    if (t.role) meta.push('role ' + t.role);
    if (t.model) meta.push('tier ' + t.model);
    if (t.chunk) meta.push(t.chunk);
    if (t.depends_on && t.depends_on.length) meta.push('after ' + t.depends_on.join(', '));
    if (meta.length) c.append(el('div', 'aud-brief-meta', meta.join(' · ')));
    if (t.verify_commands && t.verify_commands.length) c.append(el('div', 'aud-brief-meta', 'verify: ' + t.verify_commands.join(' && ')));
    if (t.expect) c.append(el('div', 'aud-brief-meta', 'expect: ' + t.expect));
    if (t.gates && t.gates.length) c.append(el('div', 'aud-brief-meta', 'gates: ' + t.gates.join(', ')));
    return c;
  }

  function identity(d) {
    const def = d.definition;
    const p = panel('IDENTITY', 'aud-identity');
    const head = el('div', 'aud-id-head');
    head.append(avatar(d.agent, 76));
    const txt = el('div', 'aud-id-txt');
    txt.append(el('div', 'aud-id-name', shown(d.agent)), el('div', 'aud-id-sub', d.agent + (def.found ? ' · ' + def.kind : '')));
    head.append(txt);
    p.append(head);
    if (!def.found) {
      p.append(el('p', 'board-hint', 'No definition file was found for this agent in the agents folder. It may be a Claude Code built-in or come from a plugin.'));
      return p;
    }
    p.append(el('p', 'aud-desc', def.description));
    const kv = el('dl', 'aud-kv');
    const row = (k, v) => { kv.append(el('dt', '', k)); const dd = el('dd', ''); if (v instanceof Node) dd.append(v); else dd.textContent = v; kv.append(dd); };
    row('MODEL', def.model);
    const tools = el('div', 'cfg-chips');
    for (const t of def.tools.length ? def.tools : ['inherits all']) tools.append(el('span', 'board-chip', t));
    row('TOOLS', tools);
    for (const [k, v] of Object.entries(def.other || {})) row(k.toUpperCase(), Array.isArray(v) ? v.join(', ') : String(v));
    row('FILE', def.file);
    row('SHA-256', short(def.sha256) + '…  modified ' + when(def.modified));
    if (d.executor) row('EXECUTOR', 'chunk-exec.js ' + short(d.executor.sha256) + '…');
    p.append(kv);
    const sk = el('div', 'aud-skills');
    sk.append(el('div', 'aud-sub', 'SKILLS'));
    if (!d.skills.length) sk.append(el('div', 'board-hint', 'No skills declared in its front matter.'));
    for (const s of d.skills) {
      const r = el('div', 'aud-skill');
      r.append(el('b', '', s.name), el('span', '', s.found ? ' ' + s.description : ' (not found)'));
      if (s.found) r.append(el('div', 'aud-brief-meta', s.file + ' · ' + short(s.sha256) + '…'));
      sk.append(r);
    }
    p.append(sk);
    const tg = el('button', 'board-form-go aud-btn', S.showPrompt ? 'HIDE SYSTEM PROMPT' : 'SHOW SYSTEM PROMPT');
    tg.type = 'button';
    tg.setAttribute('aria-expanded', String(S.showPrompt));
    tg.addEventListener('click', () => { S.showPrompt = !S.showPrompt; render(); });
    p.append(tg);
    if (S.showPrompt) {
      const pre = el('pre', 'aud-prompt');
      pre.textContent = def.system_prompt;
      pre.tabIndex = 0;
      p.append(pre);
    }
    return p;
  }

  function tiles(d) {
    const o = d.outcomes, t = d.totals;
    const wrap = el('div', 'aud-tiles');
    const tile = (n, label, cls) => { const x = el('div', 'aud-tile' + (cls ? ' ' + cls : '')); x.append(el('b', 'num', String(n)), el('span', '', label)); return x; };
    wrap.append(tile(t.customers, 'customers'), tile(t.projects, 'projects'), tile(t.runs, 'runs'), tile(t.requests_in, 'asked of it'), tile(t.requests_out, 'it asked others'),
      tile(t.reports, 'reports'), tile(o.ok + o.pass_reports, 'ok / pass', 'good'), tile(o.fail + o.blocked + o.fail_reports, 'fail / blocked', o.fail + o.blocked + o.fail_reports ? 'bad' : ''), tile(o.open, 'still open'));
    return wrap;
  }

  // The project memory a run was given: its hash, with the entry ids on hover.
  function memoryCell(m) {
    if (!m || !m.hash) return td('-');
    const c = td(`${m.hash} · ${m.entries.length}`, 'aud-mem');
    c.title = `${m.entries.length} memory entries, ${m.tokens} tokens: ${m.entries.join(', ')}`;
    return c;
  }

  function where(d) {
    const p = panel('WHERE IT WORKS');
    if (!d.where.customers.length && !d.where.runs.length) {
      p.append(el('p', 'board-hint', 'No runs recorded for this agent with these filters.'));
      return p;
    }
    const chips = el('div', 'aud-where');
    for (const c of d.where.customers) {
      const g = el('div', 'aud-cust');
      g.append(el('b', '', c.customer));
      for (const pr of c.projects) {
        const b = el('button', 'board-chip aud-chip', `${pr.project} · ${pr.runs} run${pr.runs === 1 ? '' : 's'}`);
        b.type = 'button';
        b.title = 'Only this project';
        b.addEventListener('click', () => { S.filters.customer = c.customer; S.filters.project = pr.project; S.filters.run = ''; refresh(); });
        g.append(b);
      }
      chips.append(g);
    }
    p.append(chips);
    const rows = d.where.runs.map((r) => {
      const tr = el('tr');
      tr.append(td(runLink(r.run_id)), td(r.customer || '-'), td(r.project || '-'), td(r.status || '-'),
        td(r.card ? `${r.card.id || ''} ${r.card.title || ''}${r.card.initiator ? ' (' + r.card.initiator + ')' : ''}` : '-'), memoryCell(r.memory), td(r.requests_in, 'num'), td(r.requests_out, 'num'), td(when(r.last)));
      return tr;
    });
    p.append(table(['RUN', 'CUSTOMER', 'PROJECT', 'STATUS', 'CARD', 'MEMORY', 'IN', 'OUT', 'LAST'], rows));
    return p;
  }

  function asked(d) {
    const p = panel('WHAT WAS ASKED OF IT');
    p.append(el('p', 'board-hint', 'Each request with who asked, the task brief the executor built the prompt from, and how it ended.'));
    if (!d.requests_in.length) { p.append(el('p', 'board-hint', 'Nothing yet.')); return p; }
    p.append(table(['WHEN', 'FROM', 'RUN', 'TASK', 'REQUEST', 'OUTCOME', 'TIME'], d.requests_in.map((r) => {
      const tr = el('tr');
      const out = el('div');
      out.append(pill(r.status));
      if (r.result_summary) out.append(el('div', 'aud-brief-meta', r.result_summary));
      tr.append(td(when(r.ts)), td(who(r.from)), td(runLink(r.run_id)), td(r.task ? r.task.id : (r.type || '')), briefCell(r), td(out), td(dur(r.duration_ms), 'num'));
      return tr;
    })));
    return p;
  }

  function askedOthers(d) {
    const p = panel('WHAT IT ASKED OF OTHERS');
    if (!d.requests_out.length) { p.append(el('p', 'board-hint', 'It has not dispatched work to other agents in these runs.')); return p; }
    p.append(table(['WHEN', 'TO', 'RUN', 'KIND', 'REQUEST', 'OUTCOME'], d.requests_out.map((r) => {
      const tr = el('tr');
      tr.append(td(when(r.ts)), td(who(r.to)), td(runLink(r.run_id)), td(r.type || ''), briefCell(r), td(r.status ? pill(r.status) : ''));
      return tr;
    })));
    return p;
  }

  function reports(d) {
    const p = panel('WHAT IT REPORTED');
    if (!d.reports.length && !d.narration.length) { p.append(el('p', 'board-hint', 'No reports or narration recorded.')); return p; }
    if (d.reports.length) {
      p.append(table(['WHEN', 'ABOUT', 'RUN', 'KIND', 'SUMMARY'], d.reports.map((r) => {
        const tr = el('tr');
        tr.append(td(when(r.ts)), td(r.to), td(runLink(r.run_id)), td(r.type || ''), td(r.summary));
        return tr;
      })));
    }
    if (d.narration.length) {
      p.append(el('div', 'aud-sub', 'NARRATION (telemetry: narrated)'));
      const ul = el('ul', 'aud-thoughts');
      for (const n of d.narration) { const li = el('li'); li.append(el('span', 'aud-brief-meta', when(n.ts) + ' · ' + n.run_id + '  '), el('span', '', n.summary)); ul.append(li); }
      p.append(ul);
    }
    const tools = Object.entries(d.tools || {});
    if (tools.length) {
      p.append(el('div', 'aud-sub', 'TOOLS USED (telemetry: verbose)'));
      const c = el('div', 'cfg-chips');
      for (const [k, v] of tools.sort((a, b) => b[1] - a[1])) c.append(el('span', 'board-chip', `${k} × ${v}`));
      p.append(c);
    }
    return p;
  }

  function sessions(d) {
    const p = panel('CLAUDE CODE SESSIONS THAT DISPATCHED IT');
    if (!d.sessions || !d.sessions.length) { p.append(el('p', 'board-hint', 'None seen in the transcripts this console tails.')); return p; }
    p.append(table(['SESSION', 'PROJECT', 'TITLE', 'DISPATCHES', 'LAST', 'MODEL'], d.sessions.map((s) => {
      const tr = el('tr');
      tr.append(td(String(s.session_id).slice(0, 8)), td(s.project || '-'), td(s.title || '-'), td(s.count, 'num'), td(when(s.last_seen)), td(s.model || '-'));
      return tr;
    })));
    return p;
  }

  function toolbar() {
    const bar = el('div', 'aud-bar');
    const agents = S.agents.map((n) => [n, n === 'albert' ? `${brandName()} (orchestrator)` : n]);
    bar.append(sel('AGENT', S.agent, agents, (v) => { S.agent = v; S.showPrompt = false; refresh(); }));
    const custs = [['', 'all'], ...((S.ws && S.ws.customers) || []).map((c) => [c.id, c.name || c.id])];
    bar.append(sel('CUSTOMER', S.filters.customer, custs, (v) => { S.filters.customer = v; S.filters.project = ''; refresh(); }));
    const projs = [['', 'all'], ...((S.ws && S.ws.projects) || []).filter((p) => !S.filters.customer || p.customer === S.filters.customer).map((p) => [p.id, p.name || p.id])];
    bar.append(sel('PROJECT', S.filters.project, projs, (v) => { S.filters.project = v; refresh(); }));
    const runs = [['', 'all'], ...((S.data && S.data.where.runs) || []).map((r) => [r.run_id, r.run_id])];
    if (S.filters.run && !runs.some(([v]) => v === S.filters.run)) runs.push([S.filters.run, S.filters.run]);
    bar.append(sel('RUN', S.filters.run, runs, (v) => { S.filters.run = v; refresh(); }));
    bar.append(sel('PERIOD', S.filters.days, [['', 'all time'], ['1', '24 hours'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days']], (v) => { S.filters.days = v; refresh(); }));
    const ex = el('div', 'aud-export');
    for (const [fmt, label] of [['md', 'MARKDOWN'], ['json', 'JSON']]) {
      const a = el('a', 'board-form-go aud-btn', 'EXPORT ' + label);
      a.href = `/api/agents/${encodeURIComponent(S.agent)}/audit.${fmt}${query()}`;
      a.setAttribute('download', `audit-${S.agent}.${fmt}`);
      ex.append(a);
    }
    bar.append(ex);
    return bar;
  }

  function render() {
    const r = root();
    if (!r) return;
    const wrap = el('div', 'aud-wrap');
    const head = el('div', 'looks-head');
    head.append(el('h2', 'section-title', '// AGENT AUDIT'));
    head.append(el('p', 'board-hint', 'Who an agent is, where it works, what it was asked, what it asked of others and how it went, from Amalia\'s own run records.'));
    wrap.append(head, toolbar());
    if (S.err) wrap.append(el('p', 'cfg-msg is-err', S.err));
    const d = S.data;
    if (d) {
      wrap.append(tiles(d));
      const grid = el('div', 'aud-grid');
      const left = el('div', 'aud-col-l');
      left.append(identity(d));
      const right = el('div', 'aud-col-r');
      right.append(where(d), asked(d), askedOthers(d), reports(d), sessions(d));
      grid.append(left, right);
      wrap.append(grid);
      wrap.append(el('p', 'aud-privacy', d.privacy));
    }
    r.replaceChildren(wrap);
  }

  async function refresh() {
    save();
    await load();
    render();
  }

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.audit = {
    async show() { await refresh(); },
    /** Opens the audit of one agent, optionally narrowed to a run. */
    open(name, opts = {}) {
      S.agent = name === 'controller' || name === 'chief' ? 'albert' : name;
      S.filters = { customer: '', project: '', run: opts.run || '', days: '' };
      S.showPrompt = false;
      save();
      setView('audit');
    },
  };
  window.addEventListener('albert:looks-changed', () => { if (A.state.view === 'audit') render(); });
})();
