// CONFIG > PLAYBOOKS and CONFIG > MODELS. config.js owns the tabs and the shared form pieces
// and calls these to draw the two sections.
//
// PLAYBOOKS: per project, the playbooks the team drafted from repeated requests (waiting for
// you), the active ones (run, edit, schedule, archive), starters to add, and whether they are
// saved in the project's ClickUp Doc.
// MODELS: which of Amalia's small background jobs run on a local model (Ollama) and which on
// Claude, the Ollama address and default model, a connection test, and 30 days of use.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el } = A;
  const enc = encodeURIComponent;
  const PB_SEL = 'hc.config.playbook';

  function chip(label, fn, opts = {}) {
    const b = el('button', `board-chip${opts.cls ? ' ' + opts.cls : ''}`, label);
    b.type = 'button';
    b.disabled = !!opts.disabled;
    if (opts.title) b.title = opts.title;
    b.addEventListener('click', fn);
    return b;
  }
  function area(value, ph, rows) {
    const t = el('textarea');
    t.value = value || '';
    t.rows = rows || 3;
    if (ph) t.placeholder = ph;
    return t;
  }
  const rel = (iso) => (iso ? A.fmtRel(Date.parse(iso)) : '');

  /* ================= PLAYBOOKS ================= */

  function pbUrl(p) {
    return `/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/playbooks`;
  }

  function pbList(x) {
    const { C } = x;
    const list = el('div', 'cfg-list');
    for (const p of C.pb.projects) {
      const k = `${p.customer}/${p.id}`;
      const active = p.playbooks.filter((b) => b.status === 'active').length;
      const waiting = p.playbooks.filter((b) => b.status === 'proposed').length;
      const b = el('button', `cfg-item${C.sel.project === k ? ' is-sel' : ''}`);
      b.type = 'button';
      b.append(el('span', 'cfg-item-name', p.name), el('span', 'cfg-item-sub', `${p.customer} · ${active} active${waiting ? ` · ${waiting} waiting` : ''}${p.wiki.enabled ? ' · ClickUp' : ''}`));
      if (waiting) b.append(el('span', 'mem-dot', String(waiting)));
      b.addEventListener('click', () => { C.sel.project = k; C.pbEdit = null; C.pbRun = null; x.render(); });
      list.append(b);
    }
    if (!C.pb.projects.length) list.append(el('p', 'cfg-hint', 'No projects yet: add one under PROJECTS.'));
    return list;
  }

  // Where the playbooks are saved in ClickUp, or how to get them there.
  function clickupLine(x, p) {
    const { C } = x;
    const w = p.wiki;
    const line = el('div', 'pb-clickup');
    if (!w.enabled) {
      line.append(el('span', 'pill p-dim', 'NOT IN CLICKUP'), el('span', 'board-hint', 'Turn on the wiki under INTEGRATIONS and each playbook gets its own page in the project\'s ClickUp Doc.'));
      const go = chip('INTEGRATIONS ›', () => A.setView('config', 'integrations'));
      line.append(go);
      return line;
    }
    const s = w.sync;
    if (s && s.ok === false) {
      line.append(el('span', 'pill p-err', `CLICKUP: ${s.gave_up ? 'GAVE UP' : 'FAILED'} ${rel(s.at)}`), el('span', 'board-hint', String(s.error || '').slice(0, 140)));
      line.append(chip('PUBLISH AGAIN', () => x.act(() => x.post(pbUrl(p), { action: 'publish' }), 'The runner publishes the playbooks on its next tick.'), { disabled: !x.writable() || C.busy }));
    } else if (s && s.ok) {
      line.append(el('span', 'pill p-ok', `SAVED IN CLICKUP ${rel(s.at)}`));
    } else {
      line.append(el('span', 'pill p-run', 'CLICKUP: WAITING FOR THE RUNNER'), el('span', 'board-hint', 'Pages are written on the runner\'s next tick.'));
    }
    if (w.index_url) {
      const a = el('a', 'board-wiki-link', 'Playbooks page ↗');
      a.href = w.index_url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      line.append(a);
    }
    return line;
  }

  function pbHead(pb) {
    const head = el('div', 'mem-card-head');
    head.append(el('span', `mem-kind pb-kind${pb.status === 'proposed' ? ' is-new' : ''}`, pb.status === 'proposed' ? 'PROPOSED' : pb.source === 'starter' ? 'STARTER' : pb.source === 'self' ? 'BY THE TEAM' : 'YOURS'), el('span', 'mem-id', `${pb.id} · ${pb.role}${pb.model ? ' · ' + pb.model : ''}`));
    if (pb.schedule && pb.schedule.enabled && pb.status === 'active') head.append(el('span', 'pill p-gold mem-pill', `EVERY ${pb.schedule.cron}`));
    if (pb.runs) head.append(el('span', 'pill p-dim mem-pill', `RAN ${pb.runs}x`));
    return head;
  }

  function pbCard(x, p, pb) {
    const { C } = x;
    const card = el('div', `mem-card pb-card${pb.status === 'archived' ? ' is-retired' : ''}`);
    card.append(pbHead(pb));
    if (C.pbEdit === pb.id) {
      card.append(pbForm(x, p, pb));
      return card;
    }
    card.append(el('p', 'pb-name', pb.name));
    if (pb.description) card.append(el('p', 'mem-text', pb.description));
    card.append(el('p', 'pb-template', pb.title));
    const goal = el('details', 'pb-goal');
    goal.append(el('summary', '', 'WHAT THE TEAM DOES'), el('p', 'mem-text', pb.goal));
    if (pb.success_criteria) goal.append(el('p', 'mem-evidence', `done when: ${pb.success_criteria}`));
    card.append(goal);
    if (pb.variables && pb.variables.length) {
      const vs = el('div', 'pb-vars');
      for (const v of pb.variables) vs.append(el('span', 'pb-var', `{{${v.name}}}${v.default ? ' = ' + v.default : ''}`));
      card.append(vs);
    }
    const ev = pb.evidence || {};
    const meta = [];
    if ((ev.cards || []).length) meta.push(`from ${ev.cards.join(', ')}`);
    if (ev.drafted_by) meta.push(`drafted by ${ev.drafted_by}`);
    if (pb.last_run_at) meta.push(`last run ${rel(pb.last_run_at)}${pb.last_card ? ' (' + pb.last_card + ')' : ''}`);
    if (meta.length) card.append(el('div', 'mem-meta', meta.join(' · ')));
    if (pb.page && pb.page.url) {
      const a = el('a', 'board-wiki-link', 'ClickUp page ↗');
      a.href = pb.page.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      card.append(a);
    }
    if (C.pbRun === pb.id) card.append(runForm(x, p, pb));
    if (x.writable()) {
      const acts = el('div', 'mem-acts');
      const post = (body, ok) => x.act(() => x.post(pbUrl(p), body), ok);
      if (pb.status === 'proposed') {
        acts.append(
          chip('KEEP', () => post({ action: 'keep', id: pb.id }, `${pb.id} kept`), { cls: 'mem-go', disabled: C.busy }),
          chip('EDIT', () => { C.pbEdit = pb.id; C.pbRun = null; x.render(); }),
          chip('DISMISS', () => post({ action: 'dismiss', id: pb.id }, `${pb.id} dismissed: it will not be proposed again`), { cls: 'mem-no', disabled: C.busy }),
        );
      } else if (pb.status === 'active') {
        acts.append(
          chip('RUN', () => { C.pbRun = C.pbRun === pb.id ? null : pb.id; C.pbEdit = null; x.render(); }, { cls: 'mem-go' }),
          chip('EDIT', () => { C.pbEdit = pb.id; C.pbRun = null; x.render(); }),
          chip('ARCHIVE', () => post({ action: 'archive', id: pb.id }, `${pb.id} archived`), { cls: 'mem-no', disabled: C.busy }),
        );
      } else {
        acts.append(chip('RESTORE', () => post({ action: 'restore', id: pb.id }, `${pb.id} is active again`), { disabled: C.busy }));
      }
      card.append(acts);
    }
    return card;
  }

  // Values for the variables, then BACKLOG (the planner picks it up) or START NOW (READY).
  function runForm(x, p, pb) {
    const f = el('form', 'cfg-form pb-run');
    const inputs = {};
    for (const v of pb.variables || []) {
      const i = x.input(v.default || '', v.required ? 'required' : 'optional');
      inputs[v.name] = i;
      f.append(x.field(v.label || v.name, i, `{{${v.name}}}`));
    }
    if (!(pb.variables || []).length) f.append(el('p', 'cfg-hint', 'This playbook asks nothing: it makes the same card each time.'));
    const go = (column) => {
      const vars = {};
      for (const [k, i] of Object.entries(inputs)) vars[k] = i.value;
      x.act(() => x.post(pbUrl(p), { action: 'run', id: pb.id, vars, column }), (out) => `${out.result.id} "${out.result.title}" added to ${column === 'ready' ? 'READY' : 'BACKLOG'}`);
      x.C.pbRun = null;
    };
    const back = el('button', 'board-form-go', 'ADD TO BACKLOG');
    back.type = 'submit';
    back.disabled = x.C.busy;
    const now = chip('START NOW', () => go('ready'), { cls: 'mem-go', disabled: x.C.busy });
    f.append(x.row(back, now));
    f.addEventListener('submit', (e) => { e.preventDefault(); go('backlog'); });
    return f;
  }

  // New or edited playbook: the card it makes, its variables and an optional schedule.
  function pbForm(x, p, pb) {
    const { C } = x;
    const cur = pb || { name: '', description: '', role: (p.roles || [])[0] || 'worker', model: '', title: '', goal: '', success_criteria: '', labels: [], priority: 3, variables: [], schedule: null };
    const f = el('form', 'cfg-form pb-form');
    const name = x.input(cur.name, 'Weekly dependency update');
    const desc = x.input(cur.description, 'one sentence: when to use it');
    const role = x.select((C.pb.roles || []).filter((r) => !(p.roles || []).length || p.roles.includes(r)), cur.role);
    const model = x.select([['', 'planner decides'], ...C.pb.tiers.map((t) => [t, t])], cur.model || '');
    const prio = x.select([1, 2, 3, 4, 5].map((n) => [n, `P${n}`]), cur.priority || 3);
    const title = x.input(cur.title, 'card title; {{name}} for a value asked each time');
    const goal = area(cur.goal, 'what the team does each time', 5);
    const crit = area(cur.success_criteria, 'how to tell it is done', 2);
    const labels = x.input((cur.labels || []).join(', '), 'comma separated');
    const vars = el('div', 'pb-var-rows');
    const varRows = [];
    const addVar = (v) => {
      const r = el('div', 'cfg-row pb-var-row');
      const n = x.input(v ? v.name : '', 'name');
      const l = x.input(v ? v.label : '', 'label');
      const d = x.input(v ? v.default : '', 'default');
      const req = x.check('required', v ? v.required !== false : true);
      const rm = chip('×', () => { r.remove(); varRows.splice(varRows.indexOf(entry), 1); }, { title: 'remove' });
      const entry = { n, l, d, req };
      varRows.push(entry);
      r.append(n, l, d, req, rm);
      vars.append(r);
    };
    for (const v of cur.variables || []) addVar(v);
    const sch = x.check('Run it on a schedule (makes a card with the default values)', !!(cur.schedule && cur.schedule.enabled));
    const cron = x.input(cur.schedule ? cur.schedule.cron : '41 2 * * 0', 'cron: minute hour day month weekday');
    f.append(
      x.row(x.field('Name', name), x.field('Role', role), x.field('Model', model), x.field('Priority', prio)),
      x.field('Description', desc),
      x.field('Card title', title),
      x.field('What the team does', goal, 'Written as instructions; {{name}} where a value changes each time.'),
      x.field('Done when', crit),
      x.field('Labels', labels),
      x.sub('VALUES ASKED EACH TIME'),
      vars,
      x.row(chip('+ VALUE', () => addVar(null))),
      x.sub('SCHEDULE'),
      x.row(sch, x.field('When', cron, 'e.g. 41 2 * * 0 is Sundays at 02:41')),
    );
    const save = el('button', 'board-form-go', pb ? (pb.status === 'proposed' ? 'SAVE AND KEEP' : 'SAVE') : 'ADD PLAYBOOK');
    save.type = 'submit';
    save.disabled = !x.writable() || C.busy;
    const cancel = chip('CANCEL', () => { C.pbEdit = null; x.render(); });
    f.append(x.row(save, cancel));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const playbook = {
        name: name.value, description: desc.value, role: role.value, model: model.value || null, priority: Number(prio.value),
        title: title.value || name.value, goal: goal.value, success_criteria: crit.value,
        labels: labels.value.split(',').map((s) => s.trim()).filter(Boolean),
        variables: varRows.map((v) => ({ name: v.n.value.trim(), label: v.l.value.trim(), default: v.d.value, required: v.req.input.checked })).filter((v) => v.name),
        schedule: sch.input.checked ? { cron: cron.value.trim(), enabled: true } : (cur.schedule ? { cron: cur.schedule.cron, enabled: false } : null),
      };
      const action = !pb ? 'add' : pb.status === 'proposed' ? 'keep' : 'update';
      x.act(() => x.post(pbUrl(p), { action, id: pb ? pb.id : undefined, playbook }), (out) => `${out.result.id} saved`);
      C.pbEdit = null;
    });
    return f;
  }

  function pbEditor(x) {
    const { C } = x;
    const wrap = el('div', 'cfg-editor');
    const p = C.pb.projects.find((q) => `${q.customer}/${q.id}` === C.sel.project);
    if (!p) {
      wrap.append(el('p', 'cfg-hint', 'Pick a project on the left.'));
      return wrap;
    }
    wrap.append(el('h3', 'cfg-title', `${p.name}: playbooks`), el('p', 'cfg-hint', 'A playbook is a request you make again and again, saved as a card template. The team drafts one when you ask for the same kind of work three times; it waits here until you keep it. Running a playbook adds a card that goes through the same planning, critics and rules as any other.'));
    wrap.append(clickupLine(x, p));
    const waiting = p.playbooks.filter((b) => b.status === 'proposed');
    const active = p.playbooks.filter((b) => b.status === 'active');
    const archived = p.playbooks.filter((b) => b.status === 'archived');
    if (waiting.length) {
      wrap.append(x.sub(`WAITING FOR YOU (${waiting.length})`));
      for (const pb of waiting) wrap.append(pbCard(x, p, pb));
    }
    const head = el('div', 'cfg-row pb-head');
    head.append(x.sub(`ACTIVE (${active.length})`));
    if (x.writable()) head.append(chip('+ NEW PLAYBOOK', () => { C.pbEdit = 'new'; C.pbRun = null; x.render(); }, { cls: 'board-chip-btn' }));
    wrap.append(head);
    if (C.pbEdit === 'new') {
      const box = el('div', 'mem-card pb-card');
      box.append(pbForm(x, p, null));
      wrap.append(box);
    }
    if (!active.length && C.pbEdit !== 'new') wrap.append(el('p', 'cfg-hint', 'None yet. Add a starter below, write your own, or keep one the team proposes.'));
    for (const pb of active) wrap.append(pbCard(x, p, pb));
    const have = new Set(p.playbooks.filter((b) => b.status !== 'dismissed').map((b) => b.starter).filter(Boolean));
    const starters = C.pb.starters.filter((s) => !have.has(s.key));
    if (starters.length && x.writable()) {
      wrap.append(x.sub('STARTERS'));
      const box = el('div', 'pb-starters');
      for (const s of starters) {
        const b = el('div', 'pb-starter');
        b.append(el('span', 'pb-name', s.name), el('span', 'board-hint', s.description));
        b.append(chip('ADD', () => x.act(() => x.post(pbUrl(p), { action: 'starter', starter: s.key }), (out) => `${out.result.id} "${out.result.name}" added; turn on its schedule in EDIT if you want it to repeat`), { disabled: C.busy }));
        box.append(b);
      }
      wrap.append(box);
    }
    if (archived.length) {
      const d = el('details', 'pb-archived');
      d.append(el('summary', '', `ARCHIVED (${archived.length})`));
      for (const pb of archived) d.append(pbCard(x, p, pb));
      wrap.append(d);
    }
    return wrap;
  }

  /* ================= MODELS ================= */

  function modelsEditor(x) {
    const { C } = x;
    const m = C.models;
    const s = m.settings;
    const wrap = el('div', 'cfg-editor cfg-wide');
    wrap.append(el('h3', 'cfg-title', 'Local models'), el('p', 'cfg-hint', 'Amalia\'s small background jobs can run on a model on your own machine through Ollama: they cost nothing and their text stays on your network. Code work in runs always uses Claude.'));

    // Ollama: address, default model, test
    const f = el('form', 'cfg-form');
    const on = x.check('Use Ollama for the jobs routed to it below', s.ollama.enabled);
    const url = x.input(s.ollama.url, 'http://127.0.0.1:11434');
    const found = (C.modelTest && C.modelTest.ok ? C.modelTest.models : (m.status && m.status.ok ? m.status.models : [])) || [];
    const dl = el('datalist');
    dl.id = 'ollama-models';
    for (const mo of found) { const o = el('option'); o.value = mo.name; dl.append(o); }
    const model = x.input(s.ollama.model, 'qwen2.5:7b-instruct');
    model.setAttribute('list', 'ollama-models');
    const ctx = x.input(s.ollama.num_ctx, '8192', 'number');
    const tmo = x.input(s.ollama.timeout_s, '180', 'number');
    const fb = x.select([['claude', 'use Claude for that job'], ['wait', 'wait until Ollama is back']], s.fallback);
    f.append(x.sub('OLLAMA'), on, x.row(x.field('Address', url, 'This machine or your local network only. In Docker: host.docker.internal, or http://ollama:11434 with the ollama profile.'), x.field('Default model', model, 'ollama pull <name> first')), x.row(x.field('Context (tokens)', ctx), x.field('Timeout (seconds)', tmo), x.field('When Ollama cannot be reached', fb)), dl);
    const status = el('div', 'pb-clickup');
    const t = C.modelTest || m.status;
    if (t) {
      if (t.ok) status.append(el('span', 'pill p-ok', `REACHED ${C.modelTest ? 'NOW' : rel(t.at)}`), el('span', 'board-hint', `${(t.models || []).length} model${(t.models || []).length === 1 ? '' : 's'}: ${(t.models || []).map((mo) => mo.name).slice(0, 8).join(', ') || 'none installed'}`));
      else status.append(el('span', 'pill p-err', 'NOT REACHED'), el('span', 'board-hint', String(t.error || '')));
    } else status.append(el('span', 'pill p-dim', 'NOT CHECKED YET'));
    const test = chip('TEST CONNECTION', async () => {
      if (C.busy) return;
      C.busy = true;
      C.modelTest = null;
      x.render();
      try { C.modelTest = await x.post('/api/models/test', { url: url.value }); } catch (e) { C.modelTest = { ok: false, error: e.message }; }
      C.busy = false;
      C.forceRender = true;
      x.render();
    }, { disabled: !x.writable() || C.busy });
    status.append(test);
    f.append(status);
    const save = el('button', 'board-form-go', 'SAVE OLLAMA');
    save.type = 'submit';
    save.disabled = !x.writable() || C.busy;
    f.append(x.row(save));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      x.act(() => x.post('/api/models', { ollama: { enabled: on.input.checked, url: url.value.trim(), model: model.value.trim(), num_ctx: Number(ctx.value), timeout_s: Number(tmo.value) }, fallback: fb.value }), 'Saved: the runner uses it on its next job');
    });
    wrap.append(f);

    // Per job routing
    const jf = el('form', 'cfg-form');
    jf.append(x.sub('WHICH JOB RUNS WHERE'));
    const rows = {};
    for (const j of m.jobs) {
      const cur = s.jobs[j.id];
      const r = el('div', 'model-job');
      const prov = x.select([['ollama', 'Local (Ollama)'], ['claude', 'Claude']], cur.provider);
      const mo = x.input(cur.model, `default: ${s.ollama.model}`);
      mo.setAttribute('list', 'ollama-models');
      rows[j.id] = { prov, mo };
      const now = j.route === 'ollama' ? el('span', 'pill p-ok', 'RUNS LOCALLY') : el('span', 'pill p-dim', cur.provider === 'ollama' && !s.ollama.enabled ? 'CLAUDE (OLLAMA OFF)' : 'RUNS ON CLAUDE');
      r.append(el('div', 'model-job-name', j.id.toUpperCase()), el('div', 'board-hint', j.info), x.row(x.field('Model', prov), x.field('Local model', mo), now));
      jf.append(r);
    }
    const jsave = el('button', 'board-form-go', 'SAVE ROUTING');
    jsave.type = 'submit';
    jsave.disabled = !x.writable() || C.busy;
    jf.append(x.row(jsave));
    jf.addEventListener('submit', (e) => {
      e.preventDefault();
      const jobs = {};
      for (const [k, r] of Object.entries(rows)) jobs[k] = { provider: r.prov.value, model: r.mo.value.trim() };
      x.act(() => x.post('/api/models', { jobs }), 'Routing saved');
    });
    wrap.append(jf);

    // Use in the last 30 days
    const u = m.usage;
    const uf = el('div', 'cfg-form');
    uf.append(x.sub('LAST 30 DAYS'));
    if (!u || !u.rows.length) uf.append(el('p', 'cfg-hint', 'No background jobs have run yet.'));
    else {
      const tiles = el('div', 'model-tiles');
      const tile = (label, value, hint) => { const d = el('div', 'model-tile'); d.append(el('div', 'model-tile-v', value), el('div', 'model-tile-l', label)); if (hint) d.title = hint; return d; };
      tiles.append(
        tile('LOCAL CALLS', String(u.totals.local.calls)),
        tile('LOCAL TOKENS', A.fmtTokens ? A.fmtTokens(u.totals.local.tokens) : String(u.totals.local.tokens)),
        tile('CLAUDE CALLS', String(u.totals.claude.calls)),
        tile('CLAUDE COST', `$${u.totals.claude.cost.toFixed(2)}`),
        tile('SAVED', `$${(u.totals.saved_usd || 0).toFixed(2)}`, 'what the local tokens would have cost on Haiku'),
      );
      uf.append(tiles);
      const tbl = el('table', 'model-usage');
      const hr = el('tr');
      for (const h of ['JOB', 'WHERE', 'CALLS', 'TOKENS', 'COST', 'FAILED']) hr.append(el('th', '', h));
      tbl.append(hr);
      for (const r of u.rows) {
        const tr = el('tr');
        tr.append(el('td', '', r.job), el('td', '', r.provider === 'ollama' ? `local ${Object.keys(r.models).join(', ')}` : 'Claude'), el('td', '', String(r.calls)), el('td', '', String(r.tokens)), el('td', '', r.provider === 'ollama' ? '$0' : `$${r.cost.toFixed(2)}`), el('td', '', String(r.failed)));
        tbl.append(tr);
      }
      uf.append(tbl);
    }
    wrap.append(uf);
    return wrap;
  }

  /* ================= hooks for config.js ================= */

  window.AlbertConfigX = {
    async load(C, fetchJSON) {
      if (C.section === 'playbooks') {
        try { C.pb = await fetchJSON('/api/playbooks'); } catch (e) { C.pb = { available: false, projects: [] }; }
        // HOME's EDIT opens the playbook it came from
        let want = null;
        try { want = localStorage.getItem(PB_SEL); localStorage.removeItem(PB_SEL); } catch (e) { /* storage unavailable */ }
        if (want) {
          const [c, p, id] = want.split('/');
          C.sel.project = `${c}/${p}`;
          C.pbEdit = id || null;
          C.pbRun = null;
        }
        if (C.pb.available && !C.pb.projects.some((p) => `${p.customer}/${p.id}` === C.sel.project)) C.sel.project = C.pb.projects[0] ? `${C.pb.projects[0].customer}/${C.pb.projects[0].id}` : null;
      }
      if (C.section === 'models') {
        try { C.models = await fetchJSON('/api/models'); } catch (e) { C.models = { available: false }; }
      }
    },
    render(x) {
      const { C } = x;
      if (C.section === 'playbooks') {
        if (!C.pb || !C.pb.available) return [el('p', 'cfg-hint cfg-wide', 'Playbooks are not available to this console.')];
        return [pbList(x), pbEditor(x)];
      }
      if (C.section === 'models') {
        if (!C.models || !C.models.available) return [el('p', 'cfg-hint cfg-wide', 'Model settings are not available to this console.')];
        return [modelsEditor(x)];
      }
      return [];
    },
  };
})();
