// CONFIG: every setting of the workspace in one place, under the rail's CONFIG menu.
//
// Sections (the menu's items, and tabs at the top of the view):
// - CUSTOMERS: new and edit. Name, time zone, working hours and days, conventions, pause,
//   weekly budgets, background.
// - PROJECTS: new and edit, per customer. Name, folder, base branch, roles the board may
//   assign, model cap, cards in progress at once, per-run limits, pause, weekly budgets,
//   background.
// - MEMORY: what the team learned per customer and project; proposals from runs to keep or
//   drop, pins, retire and forget, the run budget, and what a run gets.
// - PLAYBOOKS and MODELS: drawn by automation.js (requests the team can repeat, saved in
//   ClickUp; which background jobs run on a local model).
// - INTEGRATIONS: GitHub and ClickUp per project, and a "sync now" request.
// - EMAIL: notifications and instructions by email (the same settings as Home).
// - LOOKS lives in its own view; the menu links to it.
//
// Writes go through the console's guarded endpoints (--allow-board-writes and the
// X-Albert-Board header). Tokens and passwords are never edited here: they live in the
// runner's .env.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;

  const SECTIONS = [
    ['customers', 'CUSTOMERS'],
    ['projects', 'PROJECTS'],
    ['goals', 'GOALS & RULES'],
    ['memory', 'MEMORY'],
    ['playbooks', 'PLAYBOOKS'],
    ['models', 'MODELS'],
    ['integrations', 'INTEGRATIONS'],
    ['email', 'EMAIL'],
  ];
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const SEC_KEY = 'hc.config.section';

  const C = {
    section: 'customers',
    data: null,
    notify: null,
    mail: null,
    sel: { customer: null, project: null }, // the record open in the editor; "new" for a new one
    msg: '',
    msgErr: false,
    busy: false,
  };
  try { const s = localStorage.getItem(SEC_KEY); if (SECTIONS.some(([k]) => k === s)) C.section = s; } catch (e) { /* storage unavailable */ }

  const root = () => document.getElementById('view-config');
  const enc = encodeURIComponent;
  const writable = () => !!(C.data && C.data.board_writes);

  async function post(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Albert-Board': '1' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out;
  }

  async function load() {
    try { C.data = await fetchJSON('/api/setup'); } catch (e) { C.data = { available: false, customers: [], projects: [] }; }
    if (C.section === 'memory') {
      try { C.mem = await fetchJSON('/api/memory'); } catch (e) { C.mem = { available: false, kinds: [], customers: [], projects: [], proposals: [] }; }
    }
    if (window.AlbertConfigX) await window.AlbertConfigX.load(C, fetchJSON);
    if (C.section === 'email') {
      try { C.notify = await fetchJSON('/api/notifications/settings'); } catch (e) { C.notify = null; }
      try { const h = await fetchJSON('/api/home'); C.mail = h.dispatcher && h.dispatcher.mail; } catch (e) { C.mail = null; }
      try { C.agentNames = (await fetchJSON('/api/audit/agents')).agents || []; } catch (e) { C.agentNames = []; }
    }
    const cs = C.data.customers;
    if (C.sel.customer !== 'new' && !cs.some((c) => c.id === C.sel.customer)) C.sel.customer = cs[0] ? cs[0].id : 'new';
    const ps = C.data.projects;
    if (C.sel.project !== 'new' && !ps.some((p) => `${p.customer}/${p.id}` === C.sel.project)) C.sel.project = ps[0] ? `${ps[0].customer}/${ps[0].id}` : 'new';
  }

  // One write at a time; the message under the tabs says how it went, and the view reloads.
  async function act(fn, ok) {
    if (C.busy) return;
    C.busy = true;
    C.msg = 'Saving...';
    C.msgErr = false;
    render();
    try {
      const out = await fn();
      C.msg = typeof ok === 'function' ? ok(out) : ok;
      C.msgErr = false;
      await load();
    } catch (e) {
      C.msg = e.message;
      C.msgErr = true;
    }
    C.busy = false;
    render();
  }

  /* ---------------- form pieces ---------------- */

  function field(label, input, hint) {
    const l = el('label', 'cfg-field');
    l.append(el('span', 'cfg-label', label), input);
    if (hint) l.append(el('span', 'cfg-hint', hint));
    return l;
  }
  function input(value, ph, type) {
    const i = el('input');
    i.type = type || 'text';
    i.value = value == null ? '' : String(value);
    if (ph) i.placeholder = ph;
    return i;
  }
  function select(options, value) {
    const s = el('select');
    for (const o of options) {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      const opt = el('option', '', label);
      opt.value = v;
      if (String(v) === String(value)) opt.selected = true;
      s.append(opt);
    }
    return s;
  }
  function check(label, on) {
    const l = el('label', 'cfg-check');
    const c = el('input');
    c.type = 'checkbox';
    c.checked = !!on;
    l.append(c, el('span', '', label));
    l.input = c;
    return l;
  }
  function row(...kids) {
    const r = el('div', 'cfg-row');
    r.append(...kids);
    return r;
  }
  function sub(text) {
    return el('div', 'cfg-sub', text);
  }
  function saveBtn(text) {
    const b = el('button', 'board-form-go', text || 'SAVE');
    b.type = 'submit';
    b.disabled = !writable() || C.busy;
    return b;
  }
  const hoursText = (h) => (h ? `${h.start}-${h.end}` : '');
  const daysText = (h) => (h && Array.isArray(h.days) ? h.days.join(',') : '');
  const daysWords = (h) => (h && Array.isArray(h.days) ? (h.days.length === 7 ? 'every day' : h.days.map((d) => DAY[d]).join(' ')) : 'any time');
  const num = (v) => (v === '' || v == null ? null : Number(v));

  // A background picker: preset, optional tint, optional image from the workspace folder.
  function backgroundForm(bg, url, who) {
    const f = el('form', 'cfg-form cfg-bg');
    const preset = select((C.data.background_presets || []).map((p) => [p, p]), bg ? bg.preset : 'grid');
    const tint = input(bg && bg.tint ? bg.tint : '', '#1b3a5c or empty');
    const image = input(bg && bg.image ? bg.image : '', 'file in backgrounds/ (optional)');
    const sw = el('span', 'cfg-swatch');
    const paint = () => { sw.style.background = /^#[0-9a-fA-F]{6}$/.test(tint.value) ? tint.value : 'transparent'; };
    tint.addEventListener('input', paint);
    paint();
    f.append(sub(`BACKGROUND OF ${who}`), row(field('Preset', preset), field('Tint', tint), field('Image', image)), sw);
    const clear = el('button', 'board-chip board-chip-btn', 'USE THE DEFAULT');
    clear.type = 'button';
    clear.disabled = !writable() || C.busy || !bg;
    clear.addEventListener('click', () => act(() => post(url, { clear: true }), 'Background cleared'));
    f.append(row(saveBtn('SAVE BACKGROUND'), clear));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { preset: preset.value };
      if (tint.value.trim()) body.tint = tint.value.trim();
      if (image.value.trim()) body.image = image.value.trim();
      act(() => post(url, body), 'Background saved');
    });
    return f;
  }

  // Pause switch and weekly budgets, for a customer or one of its projects.
  function spendForm(customer, project, cur, who) {
    const f = el('form', 'cfg-form');
    const paused = check('Paused: no new cards start (runs in flight finish)', cur.paused);
    const reason = input(cur.paused_reason || '', 'why, shown on the board');
    const tok = input(cur.week_tokens ?? '', 'empty: no cap', 'number');
    const cost = input(cur.week_cost ?? '', 'empty: no cap', 'number');
    cost.step = '0.01';
    f.append(sub(`SPEND AND PAUSE FOR ${who}`), paused, row(field('Reason', reason), field('Weekly token budget', tok), field('Weekly cost budget (USD)', cost)), row(saveBtn('SAVE SPEND')));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { customer, paused: paused.input.checked, paused_reason: reason.value, week_token_budget: num(tok.value), week_cost_budget: num(cost.value) };
      if (project) body.project = project;
      act(() => post('/api/costs/controls', body), 'Spend controls saved');
    });
    return f;
  }

  /* ---------------- customers ---------------- */

  function customerList() {
    const list = el('div', 'cfg-list');
    const add = el('button', `cfg-item cfg-new${C.sel.customer === 'new' ? ' is-sel' : ''}`, '+ NEW CUSTOMER');
    add.type = 'button';
    add.addEventListener('click', () => { C.sel.customer = 'new'; render(); });
    list.append(add);
    for (const c of C.data.customers) {
      const b = el('button', `cfg-item${C.sel.customer === c.id ? ' is-sel' : ''}`);
      b.type = 'button';
      const n = C.data.projects.filter((p) => p.customer === c.id).length;
      b.append(el('span', 'cfg-item-name', c.name), el('span', 'cfg-item-sub', `${c.id} · ${n} project${n === 1 ? '' : 's'}${c.paused ? ' · PAUSED' : ''}`));
      b.addEventListener('click', () => { C.sel.customer = c.id; render(); });
      list.append(b);
    }
    return list;
  }

  function customerEditor() {
    const isNew = C.sel.customer === 'new';
    const c = isNew ? { id: '', name: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, allowed_hours: null, conventions: '' } : C.data.customers.find((x) => x.id === C.sel.customer);
    const wrap = el('div', 'cfg-editor');
    if (!c) return wrap;
    wrap.append(el('h3', 'cfg-title', isNew ? 'New customer' : c.name), el('p', 'cfg-hint', isNew
      ? 'A customer groups projects. Its working hours and budgets apply to every project under it.'
      : `Id ${c.id} (fixed). Works ${hoursText(c.allowed_hours) || 'any time'}, ${daysWords(c.allowed_hours)}, ${c.timezone || 'local time'}.`));
    const f = el('form', 'cfg-form');
    const id = input(c.id, 'short lowercase id, e.g. acme');
    id.disabled = !isNew;
    const name = input(c.name, 'Acme Retail');
    const tz = input(c.timezone || '', 'Europe/Lisbon');
    const hours = input(hoursText(c.allowed_hours), '07:00-23:00, empty: any time');
    const days = input(daysText(c.allowed_hours), '1-5 for Mon-Fri, empty: every day');
    const conv = el('textarea');
    conv.rows = 3;
    conv.value = c.conventions || '';
    conv.placeholder = 'House rules every run for this customer follows (style, review, language...)';
    f.append(row(field('Id', id), field('Name', name), field('Time zone', tz)),
      row(field('Working hours', hours, 'The dispatcher starts cards only inside these hours.'), field('Days', days, '0 is Sunday. 1-5 is Monday to Friday.')),
      field('Conventions', conv), row(saveBtn(isNew ? 'CREATE CUSTOMER' : 'SAVE CUSTOMER')));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (isNew) {
        const body = { id: id.value.trim(), name: name.value.trim(), timezone: tz.value.trim(), allowed_hours: hours.value.trim(), days: days.value.trim(), conventions: conv.value };
        act(async () => { await post('/api/customers', body); C.sel.customer = body.id; }, `Customer ${body.id} created. Add its first project under PROJECTS.`);
      } else {
        const body = { name: name.value.trim(), timezone: tz.value.trim(), allowed_hours: hours.value.trim(), days: days.value.trim(), conventions: conv.value };
        act(() => post(`/api/customers/${enc(c.id)}/settings`, body), 'Customer saved');
      }
    });
    wrap.append(f);
    if (!isNew) {
      wrap.append(spendForm(c.id, null, { paused: c.paused, paused_reason: c.paused_reason, week_tokens: c.week_token_budget, week_cost: c.week_cost_budget }, c.name.toUpperCase()));
      wrap.append(backgroundForm(c.background, `/api/customers/${enc(c.id)}/background`, c.name.toUpperCase()));
      const projects = C.data.projects.filter((p) => p.customer === c.id);
      const pl = el('div', 'cfg-chips');
      pl.append(sub('PROJECTS'));
      for (const p of projects) {
        const b = el('button', 'board-chip board-chip-btn', p.name);
        b.type = 'button';
        b.addEventListener('click', () => { C.sel.project = `${p.customer}/${p.id}`; A.setView('config', 'projects'); });
        pl.append(b);
      }
      const np = el('button', 'board-chip board-chip-btn', '+ NEW PROJECT');
      np.type = 'button';
      np.addEventListener('click', () => { C.sel.project = 'new'; C.newFor = c.id; A.setView('config', 'projects'); });
      pl.append(np);
      wrap.append(pl);
    }
    return wrap;
  }

  /* ---------------- projects ---------------- */

  function projectList() {
    const list = el('div', 'cfg-list');
    const add = el('button', `cfg-item cfg-new${C.sel.project === 'new' ? ' is-sel' : ''}`, '+ NEW PROJECT');
    add.type = 'button';
    add.addEventListener('click', () => { C.sel.project = 'new'; render(); });
    list.append(add);
    for (const c of C.data.customers) {
      const ps = C.data.projects.filter((p) => p.customer === c.id);
      if (!ps.length) continue;
      list.append(el('div', 'cfg-group', c.name.toUpperCase()));
      for (const p of ps) {
        const k = `${p.customer}/${p.id}`;
        const b = el('button', `cfg-item${C.sel.project === k ? ' is-sel' : ''}`);
        b.type = 'button';
        const cnt = p.counts || {};
        const open = (cnt.ready || 0) + (cnt.in_progress || 0) + (cnt.backlog || 0);
        b.append(el('span', 'cfg-item-name', p.name), el('span', 'cfg-item-sub', `${p.path} · ${open} open${p.roles.paused ? ' · PAUSED' : ''}`));
        b.addEventListener('click', () => { C.sel.project = k; render(); });
        list.append(b);
      }
    }
    return list;
  }

  function folderInput(value) {
    const pr = C.data.projects_root || {};
    if (!pr.available) {
      const i = input(value, 'folder under the projects folder');
      i.disabled = true;
      return [i, `The projects folder (${pr.root || 'not set'}) is not available to the console; set ALBERT_PROJECTS_DIR, or register projects from the command line.`];
    }
    const folders = (pr.folders || []).slice();
    if (value && !folders.includes(value)) folders.unshift(value);
    return [select([['', 'pick a folder...'], ...folders.map((f) => [f, f])], value), `Folders in ${pr.root}`];
  }

  function projectEditor() {
    const isNew = C.sel.project === 'new';
    const [cid, pid] = isNew ? [C.newFor || (C.data.customers[0] && C.data.customers[0].id), null] : C.sel.project.split('/');
    const p = isNew
      ? { id: '', customer: cid, name: '', path: '', base_branch: '', platform: '', roles: { allowed_roles: C.data.roles.slice(), model_cap: 'opus', telemetry: 'summaries', relax_for_schedule: false, wip: { in_progress: 1 }, budget: { max_iterations_per_run: 30, max_tokens_per_run: 3000000, wall_hours_per_run: 24 } } }
      : C.data.projects.find((x) => x.customer === cid && x.id === pid);
    const wrap = el('div', 'cfg-editor');
    if (!p) return wrap;
    if (!C.data.customers.length) {
      wrap.append(el('p', 'cfg-hint', 'Create a customer first: projects live under a customer.'));
      return wrap;
    }
    const cust = C.data.customers.find((c) => c.id === p.customer);
    wrap.append(el('h3', 'cfg-title', isNew ? 'New project' : `${p.name}`), el('p', 'cfg-hint', isNew
      ? 'A project is one code folder with its own board, team and limits.'
      : `${cust ? cust.name : p.customer} / ${p.id} (fixed). Folder ${p.path}.`));
    const f = el('form', 'cfg-form');
    const owner = select(C.data.customers.map((c) => [c.id, c.name]), p.customer);
    owner.disabled = !isNew;
    const id = input(p.id, 'short lowercase id, e.g. store');
    id.disabled = !isNew;
    const name = input(p.name, 'Acme web store');
    const [folder, folderHint] = folderInput(p.path);
    const branch = input(p.base_branch || '', 'main');
    const platform = select([['', 'as the runner'], ['linux', 'linux'], ['windows', 'windows'], ['macos', 'macos']], p.platform || '');
    f.append(row(field('Customer', owner), field('Id', id), field('Name', name)),
      row(field('Folder', folder, folderHint), field('Base branch', branch), field('Platform', platform)));
    // the team: which roles the board may assign, and how big a model they may use
    const r = p.roles;
    const roleBox = el('div', 'cfg-roles');
    const roleChecks = C.data.roles.map((role) => {
      const ch = check(role, r.allowed_roles.includes(role));
      if (window.AlbertLooks && window.AlbertLooks.ready) ch.prepend(window.AlbertLooks.avatar('loop-' + role, { size: 28 }));
      roleBox.append(ch);
      return [role, ch];
    });
    const cap = select(C.data.tiers, r.model_cap);
    const tele = select(C.data.telemetry, r.telemetry);
    const wip = input(r.wip && r.wip.in_progress ? r.wip.in_progress : 1, '1', 'number');
    wip.min = '1';
    wip.max = '10';
    const relax = check('Scheduled and event runs may merge or deploy like yours (off: they never do)', r.relax_for_schedule);
    const b = r.budget || {};
    const iters = input(b.max_iterations_per_run ?? '', '30', 'number');
    const toks = input(b.max_tokens_per_run ?? '', '3000000', 'number');
    const hrs = input(b.wall_hours_per_run ?? '', '24', 'number');
    f.append(sub('TEAM'), roleBox, row(field('Model cap', cap, 'No run uses a bigger model than this.'), field('Cards in progress at once', wip), field('Telemetry', tele, 'narrated adds the thought bubbles in the office')), relax,
      sub('LIMITS PER RUN'), row(field('Max iterations', iters), field('Max tokens', toks), field('Max hours', hrs)),
      row(saveBtn(isNew ? 'CREATE PROJECT' : 'SAVE PROJECT')));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const allowed = roleChecks.filter(([, ch]) => ch.input.checked).map(([role]) => role);
      const limits = { max_iterations_per_run: num(iters.value), max_tokens_per_run: num(toks.value), wall_hours_per_run: num(hrs.value) };
      for (const k of Object.keys(limits)) if (limits[k] == null) delete limits[k];
      const team = { allowed_roles: allowed, model_cap: cap.value, telemetry: tele.value, relax_for_schedule: relax.input.checked, wip_in_progress: Number(wip.value) || 1, ...limits };
      if (isNew) {
        const body = { id: id.value.trim(), name: name.value.trim(), path: folder.value, base_branch: branch.value.trim(), allowed_roles: allowed, model_cap: cap.value };
        act(async () => {
          await post(`/api/customers/${enc(owner.value)}/projects`, body);
          const k = `${owner.value}/${body.id}`;
          await post(`/api/customers/${enc(owner.value)}/projects/${enc(body.id)}/settings`, { platform: platform.value || undefined, telemetry: team.telemetry, relax_for_schedule: team.relax_for_schedule, wip_in_progress: team.wip_in_progress, ...limits });
          C.sel.project = k;
          C.newFor = null;
        }, `Project ${owner.value}/${id.value.trim()} created. Its board is ready on BOARD.`);
      } else {
        const body = { name: name.value.trim(), base_branch: branch.value.trim(), ...team };
        if (platform.value) body.platform = platform.value;
        if (folder.value && folder.value !== p.path) body.path = folder.value;
        act(() => post(`/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/settings`, body), 'Project saved');
      }
    });
    wrap.append(f);
    if (!isNew) {
      wrap.append(spendForm(p.customer, p.id, { paused: p.roles.paused, paused_reason: p.roles.paused_reason, week_tokens: p.roles.budget && p.roles.budget.week_tokens, week_cost: p.roles.budget && p.roles.budget.week_cost }, p.name.toUpperCase()));
      wrap.append(backgroundForm(p.background, `/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/background`, p.name.toUpperCase()));
      const links = row();
      const ib = el('button', 'board-chip board-chip-btn', 'GITHUB AND CLICKUP');
      ib.type = 'button';
      ib.addEventListener('click', () => A.setView('config', 'integrations'));
      const bb = el('button', 'board-chip board-chip-btn', 'OPEN BOARD');
      bb.type = 'button';
      bb.addEventListener('click', () => {
        A.setView('board');
        if (window.AlbertViews && window.AlbertViews.board && window.AlbertViews.board.select) window.AlbertViews.board.select(p.customer, p.id);
      });
      links.append(ib, bb);
      wrap.append(links);
    }
    return wrap;
  }

  /* ---------------- integrations ---------------- */

  function syncLine(last) {
    if (!last) return el('span', 'pill p-dim', 'NEVER SYNCED');
    const ok = !last.error;
    const when = last.at ? A.fmtRel(Date.parse(last.at)) : '';
    return el('span', `pill ${ok ? 'p-ok' : 'p-err'}`, ok ? `SYNCED ${when}${last.imported != null ? `, ${last.imported} imported` : ''}` : `SYNC FAILED ${when}: ${String(last.error).slice(0, 80)}`);
  }

  function integrationForm(p, kind) {
    const cfg = p.integrations[kind];
    const gh = kind === 'github';
    const f = el('form', 'cfg-form cfg-integ');
    const on = check(gh ? 'Connect this project to GitHub issues' : 'Connect this project to a ClickUp list', cfg.enabled);
    const where = input(gh ? cfg.repository : cfg.list_id, gh ? 'owner/name' : 'list id, e.g. 901234567');
    const tags = input((gh ? cfg.labels : cfg.tags).join(', '), gh ? 'issues with these labels' : 'tasks with these tags');
    const imp = check(gh ? 'Import matching issues into BACKLOG' : 'Import matching tasks into BACKLOG', cfg.import);
    const back = check('Comment back when a card starts, needs you or finishes', cfg.write_back);
    const done = gh ? check('Close the issue when its card is done', cfg.close_on_done) : null;
    const status = gh ? null : input(cfg.done_status || '', 'status to set when done, e.g. complete');
    f.append(el('div', 'cfg-integ-head', gh ? 'GITHUB' : 'CLICKUP'), syncLine((p.integrations.last_sync || {})[kind]), on,
      row(field(gh ? 'Repository' : 'List', where), field(gh ? 'Labels' : 'Tags', tags), ...(status ? [field('Done status', status)] : [])),
      imp, back, ...(done ? [done] : []),
      el('p', 'cfg-hint', gh ? 'The runner reads GH_TOKEN from its .env; the console never sees it.' : 'The runner reads CLICKUP_TOKEN from its .env; the console never sees it.'),
      row(saveBtn(`SAVE ${gh ? 'GITHUB' : 'CLICKUP'}`)));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = gh
        ? { enabled: on.input.checked, repository: where.value.trim(), labels: tags.value, import: imp.input.checked, write_back: back.input.checked, close_on_done: done.input.checked }
        : { enabled: on.input.checked, list_id: where.value.trim(), tags: tags.value, import: imp.input.checked, write_back: back.input.checked, done_status: status.value.trim() };
      act(() => post(`/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/integrations/${kind}`, body), `${gh ? 'GitHub' : 'ClickUp'} settings saved`);
    });
    return f;
  }

  function integrationsEditor() {
    const wrap = el('div', 'cfg-editor');
    const p = C.data.projects.find((x) => `${x.customer}/${x.id}` === C.sel.project);
    if (!p) {
      wrap.append(el('p', 'cfg-hint', 'Pick a project on the left.'));
      return wrap;
    }
    wrap.append(el('h3', 'cfg-title', `${p.name}: integrations`), el('p', 'cfg-hint', 'Issues or tasks that match arrive in BACKLOG as cards; Amalia comments back as they move. Imported text is treated as untrusted, so those runs never merge or deploy unless the project allows it.'));
    const sync = el('button', 'board-chip board-chip-btn', 'SYNC NOW');
    sync.type = 'button';
    sync.disabled = !writable() || C.busy || !(p.integrations.github.enabled || p.integrations.clickup.enabled);
    sync.addEventListener('click', () => act(() => post(`/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/integrations/sync`, {}), 'Sync requested: the runner syncs on its next tick.'));
    wrap.append(row(sync, p.integrations.sync_requested_at ? el('span', 'board-hint', `requested ${A.fmtRel(Date.parse(p.integrations.sync_requested_at))}`) : el('span')));
    wrap.append(integrationForm(p, 'github'), integrationForm(p, 'clickup'), wikiForm(p), wikiPages(p));
    return wrap;
  }

  // The project's wiki: where the documenter's pages go. Pages are published by the runner
  // once a documenter card is done; this form only holds ids, never the token.
  function wikiForm(p) {
    const w = p.integrations.wiki || {};
    const lp = p.integrations.last_publish;
    const f = el('form', 'cfg-form cfg-integ');
    const on = check('Publish the documenter\'s pages to ClickUp Docs', !!w.enabled);
    const ws = input(w.workspace_id || '', 'workspace id, e.g. 9012345678');
    const doc = input(w.doc_id || '', 'Doc id, from the Doc link after /dc/');
    const parent = input(w.parent_page_id || '', 'optional: page to put the sections under');
    const assets = input(w.assets_task_id || '', 'optional: task that holds the screenshots');
    const status = !lp ? el('span', 'pill p-dim', 'NOTHING PUBLISHED YET')
      : lp.ok === false ? el('span', 'pill p-err', `PUBLISH ${lp.gave_up ? 'GAVE UP' : 'FAILED'} ${A.fmtRel(Date.parse(lp.at))} (${lp.card}): ${String(lp.error).slice(0, 90)}`)
        : el('span', 'pill p-ok', `PUBLISHED ${lp.pages} PAGE${lp.pages === 1 ? '' : 'S'} ${A.fmtRel(Date.parse(lp.at))} (${lp.card})`);
    const kids = [el('div', 'cfg-integ-head', 'WIKI (CLICKUP DOCS)'), status, on,
      row(field('Workspace', ws), field('Doc', doc)),
      row(field('Parent page', parent), field('Screenshots task', assets)),
      el('p', 'cfg-hint', 'Pages are published when a documenter card is done: one section per kind (Walkthroughs, Feature guides, FAQ, Release notes, Process analysis) and one page per guide, updated in place by later cards. Screenshots are uploaded to the screenshots task and shown on the page; without one the page names each screenshot instead. The runner reads CLICKUP_TOKEN from its .env.')];
    if (lp && lp.ok === false) {
      const again = el('button', 'board-chip board-chip-btn', 'PUBLISH AGAIN');
      again.type = 'button';
      again.disabled = !writable() || C.busy;
      again.addEventListener('click', () => act(() => post(`/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/wiki/retry`, { card: lp.card }), 'The runner publishes again on its next tick.'));
      kids.push(row(again));
    }
    kids.push(row(saveBtn('SAVE WIKI')));
    f.append(...kids);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      act(() => post(`/api/customers/${enc(p.customer)}/projects/${enc(p.id)}/integrations/wiki`, {
        enabled: on.input.checked, provider: 'clickup', workspace_id: ws.value.trim(), doc_id: doc.value.trim(), parent_page_id: parent.value.trim(), assets_task_id: assets.value.trim(),
      }), 'Wiki settings saved');
    });
    return f;
  }

  function wikiPages(p) {
    const pages = p.wiki_pages || [];
    const box = el('div', 'cfg-form cfg-wiki-pages');
    box.append(el('div', 'cfg-integ-head', `WIKI PAGES (${pages.length})`));
    if (!pages.length) {
      box.append(el('p', 'cfg-hint', 'None yet. Ask for documentation by adding a card with the documenter role, for example "Walkthrough of guest checkout with screenshots", or tell the Product Owner what you need documented.'));
      return box;
    }
    for (const pg of pages) {
      const r = el('div', 'cfg-wiki-row');
      const a = el('a', 'cfg-wiki-link', pg.title);
      a.href = pg.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      r.append(el('span', `pill p-dim wk-${pg.kind}`, String(pg.kind).toUpperCase()), a, el('span', 'board-hint', `${pg.card || ''} ${pg.published_at ? A.fmtRel(Date.parse(pg.published_at)) : ''}`));
      box.append(r);
    }
    return box;
  }

  /* ---------------- goals and rules ---------------- */

  // An editable list: one row per item, a text box, optional extras, and a remove button.
  function itemList(items, { placeholder, extra, addLabel }) {
    const box = el('div', 'cfg-items');
    const rows = [];
    const addRow = (it) => {
      const r = el('div', 'cfg-item-row');
      const t = input(it.text || '', placeholder);
      t.className = 'cfg-item-text';
      const ex = extra ? extra(it) : null;
      const rm = el('button', 'board-chip board-chip-btn cfg-item-rm', 'REMOVE');
      rm.type = 'button';
      rm.title = 'Remove this line';
      const rec = { t, ex };
      rm.addEventListener('click', () => { r.remove(); rows.splice(rows.indexOf(rec), 1); });
      r.append(t);
      if (ex) r.append(ex.node);
      r.append(rm);
      rows.push(rec);
      box.insertBefore(r, addBtn);
      return rec;
    };
    const addBtn = el('button', 'board-chip board-chip-btn cfg-item-add', addLabel);
    addBtn.type = 'button';
    addBtn.addEventListener('click', () => { addRow({}).t.focus(); });
    box.append(addBtn);
    for (const it of items) addRow(it);
    box.values = () => rows.map(({ t, ex }) => ({ text: t.value.trim(), ...(ex ? ex.value() : {}) })).filter((x) => x.text);
    return box;
  }

  const MERGE_LABELS = [['card', 'each card decides (default: leave the pull request open)'], ['human', 'people merge: the run never merges'], ['auto_on_signoff', 'merge when code review and QA sign off']];

  function goalsEditor() {
    const wrap = el('div', 'cfg-editor');
    const key = C.sel.goals || (C.data.projects[0] ? `${C.data.projects[0].customer}/${C.data.projects[0].id}` : C.data.customers[0] && C.data.customers[0].id);
    if (!key) {
      wrap.append(el('p', 'cfg-hint', 'Add a customer first.'));
      return wrap;
    }
    const [cust, proj] = key.split('/');
    const customer = C.data.customers.find((c) => c.id === cust);
    const project = proj ? C.data.projects.find((p) => p.customer === cust && p.id === proj) : null;
    const stored = (project ? project.goals : customer && customer.goals) || { goals: [], rules: [], delivery: {} };
    if (!customer || (proj && !project) || !customer.goals) {
      wrap.append(el('p', 'cfg-hint', 'Goals are not available (the workspace module is older than this console).'));
      return wrap;
    }
    const who = project ? `${customer.name} / ${project.name}` : `${customer.name} (all its projects)`;
    wrap.append(el('h3', 'cfg-title', `Goals and rules: ${who}`),
      el('p', 'cfg-hint', project
        ? 'These add to the customer\'s goals and rules. Delivery settings here override the customer\'s.'
        : 'These apply to every project of this customer. A project can add its own and override the delivery settings.'));
    const f = el('form', 'cfg-form');
    const goals = itemList(stored.goals, {
      placeholder: 'What the work is for, e.g. One-page checkout live',
      addLabel: '+ ADD GOAL',
      extra: (it) => { const t = input(it.target || '', 'target, e.g. by 31 March'); t.className = 'cfg-item-extra'; return { node: t, value: () => (t.value.trim() ? { target: t.value.trim() } : {}) }; },
    });
    const rules = itemList(stored.rules, {
      placeholder: 'How it must be done, e.g. No new runtime dependencies without a note',
      addLabel: '+ ADD RULE',
      extra: (it) => { const c = check('check on every task', it.check); c.title = 'A reviewer checks every task against this rule. Costs one review per task.'; return { node: c, value: () => (c.input.checked ? { check: true } : {}) }; },
    });
    const d = stored.delivery || {};
    const base = input(project ? project.base_branch || '' : d.base_branch || '', project ? 'set in PROJECTS' : 'e.g. development');
    if (project) { base.disabled = true; base.title = 'A project\'s base branch is set in CONFIG > Projects'; }
    const merge = select([['', project ? 'as the customer says' : 'each card decides'], ...MERGE_LABELS], d.merge || '');
    const reqPr = select([['', project ? 'as the customer says' : 'yes (default)'], ['true', 'yes: code reaches the base branch only through a pull request'], ['false', 'no']], d.require_pr === undefined ? '' : String(d.require_pr));
    const prot = input((d.protected_branches || []).join(', '), 'e.g. main, release');
    f.append(sub('GOALS'), el('p', 'cfg-hint', 'What the work is for. The Product Owner plans toward them, and every run reads them.'), goals,
      sub('RULES'), el('p', 'cfg-hint', 'Hard constraints on every card. A diff that breaks one fails review. Tick "check on every task" for a dedicated review per task.'), rules,
      sub('DELIVERY: WHERE CODE GOES'),
      row(field('Base branch (pull request target)', base), field('Who merges', merge)),
      row(field('Pull requests only', reqPr), field('Other protected branches', prot, 'Runs can never push to these, nor to the base branch.')),
      row(saveBtn('SAVE GOALS AND RULES')));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const delivery = {};
      if (!project) delivery.base_branch = base.value.trim() || null;
      if (merge.value) delivery.merge = merge.value;
      if (reqPr.value) delivery.require_pr = reqPr.value === 'true';
      delivery.protected_branches = prot.value;
      const url = project ? `/api/customers/${enc(cust)}/projects/${enc(proj)}/goals` : `/api/customers/${enc(cust)}/goals`;
      act(() => post(url, { goals: goals.values(), rules: rules.values(), delivery }), 'Goals and rules saved: every new run gets them');
    });
    wrap.append(f);
    if (project && project.effective_goals) wrap.append(goalsPreview(project.effective_goals, project));
    return wrap;
  }

  // What a run of this project receives, after the customer and project are combined.
  function goalsPreview(g, project) {
    const p = el('div', 'cfg-preview');
    p.append(sub('WHAT EVERY RUN OF THIS PROJECT GETS'));
    const d = g.delivery || {};
    const lines = el('ul', 'cfg-preview-list');
    const li = (t, cls) => lines.append(el('li', cls || '', t));
    if (d.base_branch) li(d.require_pr ? `Pull requests against ${d.base_branch}; never a direct push.` : `Base branch ${d.base_branch}; direct pushes allowed.`, 'is-key');
    else li('No base branch: set one in CONFIG > Projects (for example development).', 'is-warn');
    if ((d.protected_branches || []).length) li(`Protected (pushes refused by a git hook in dispatcher runs): ${d.protected_branches.join(', ')}`);
    li(({ card: 'Merging: each card decides; by default the pull request stays open for you.', human: 'Merging: people only. gh pr merge is blocked in dispatcher runs.', auto_on_signoff: 'Merging: automatic when code review and QA sign off.' })[d.merge || 'card']);
    for (const x of g.goals || []) li(`Goal (${x.scope}): ${x.text}${x.target ? `, target ${x.target}` : ''}`);
    for (const x of g.rules || []) li(`Rule (${x.scope}): ${x.text}${x.check ? ' [checked on every task]' : ''}`);
    if (!(g.goals || []).length && !(g.rules || []).length) li('No goals or rules yet.', 'is-dim');
    p.append(lines);
    return p;
  }

  function goalsList() {
    const list = el('div', 'cfg-list');
    const cur = C.sel.goals || (C.data.projects[0] ? `${C.data.projects[0].customer}/${C.data.projects[0].id}` : C.data.customers[0] && C.data.customers[0].id);
    for (const c of C.data.customers) {
      const b = el('button', `cfg-item${cur === c.id ? ' is-sel' : ''}`);
      b.type = 'button';
      const n = c.goals ? c.goals.goals.length + c.goals.rules.length : 0;
      b.append(el('span', 'cfg-item-name', c.name), el('span', 'cfg-item-sub', `all projects · ${n} goal${n === 1 ? '' : 's'} and rules`));
      b.addEventListener('click', () => { C.sel.goals = c.id; render(); });
      list.append(b);
      for (const p of C.data.projects.filter((x) => x.customer === c.id)) {
        const k = `${p.customer}/${p.id}`;
        const pb = el('button', `cfg-item cfg-item-child${cur === k ? ' is-sel' : ''}`);
        pb.type = 'button';
        const base = p.effective_goals && p.effective_goals.delivery.base_branch;
        pb.append(el('span', 'cfg-item-name', p.name), el('span', 'cfg-item-sub', base ? `PRs to ${base}` : 'no base branch'));
        pb.addEventListener('click', () => { C.sel.goals = k; render(); });
        list.append(pb);
      }
    }
    return list;
  }

  /* ---------------- memory ---------------- */

  // What the team learned per customer and project. C.mem is /api/memory; C.sel.memory is
  // "<customer>" or "<customer>/<project>". Proposals from runs wait here and on HOME.
  const KIND_HINT = {
    architecture: 'where things live and how they fit',
    convention: 'how code is written here',
    decision: 'a choice made, and why',
    pitfall: 'what went wrong, and how to avoid it',
    command: 'how to build, test or run',
    glossary: 'a word with a special meaning here',
  };
  const ago = (iso) => (iso ? A.fmtRel(Date.parse(iso)) : '');

  function memScope() {
    const m = C.mem;
    if (!m || !m.available) return null;
    const k = C.sel.memory || (m.projects[0] ? `${m.projects[0].customer}/${m.projects[0].id}` : m.customers[0] && m.customers[0].id);
    if (!k) return null;
    const [cust, proj] = k.split('/');
    const scope = proj ? m.projects.find((p) => p.customer === cust && p.id === proj) : m.customers.find((c) => c.id === cust);
    if (!scope) return null;
    const url = proj ? `/api/customers/${enc(cust)}/projects/${enc(proj)}/memory` : `/api/customers/${enc(cust)}/memory`;
    return { key: k, cust, proj: proj || null, scope, url, name: proj ? scope.name : scope.name };
  }

  function memCounts(entries) {
    const n = { active: 0, proposed: 0, retired: 0 };
    for (const e of entries || []) n[e.status] = (n[e.status] || 0) + 1;
    return n;
  }

  function memoryList() {
    const list = el('div', 'cfg-list');
    const cur = memScope();
    for (const c of C.mem.customers) {
      const n = memCounts(c.memory.entries);
      const b = el('button', `cfg-item${cur && cur.key === c.id ? ' is-sel' : ''}`);
      b.type = 'button';
      b.append(el('span', 'cfg-item-name', c.name), el('span', 'cfg-item-sub', `customer-wide · ${n.active} kept${n.proposed ? ` · ${n.proposed} waiting` : ''}`));
      b.addEventListener('click', () => { C.sel.memory = c.id; C.memEdit = null; render(); });
      list.append(b);
      for (const p of C.mem.projects.filter((x) => x.customer === c.id)) {
        const k = `${p.customer}/${p.id}`;
        const pn = memCounts(p.memory.entries);
        const pb = el('button', `cfg-item cfg-item-child${cur && cur.key === k ? ' is-sel' : ''}`);
        pb.type = 'button';
        pb.append(el('span', 'cfg-item-name', p.name), el('span', 'cfg-item-sub', `${pn.active} kept${pn.proposed ? ` · ${pn.proposed} waiting` : ''}${p.preview && p.preview.hash ? ` · ${p.preview.tokens} tok` : ''}`));
        if (pn.proposed) pb.append(el('span', 'mem-dot', String(pn.proposed)));
        pb.addEventListener('click', () => { C.sel.memory = k; C.memEdit = null; render(); });
        list.append(pb);
      }
    }
    return list;
  }

  function memPost(s, body, ok) {
    return act(() => post(s.url, body), ok);
  }

  function kindTag(kind) {
    const t = el('span', `mem-kind mk-${kind}`, kind.toUpperCase());
    t.title = KIND_HINT[kind] || '';
    return t;
  }

  // One entry as a card: kind, text, where it came from, how much it is used, and actions.
  function memCard(s, e, stale) {
    const card = el('div', `mem-card${e.pinned ? ' is-pinned' : ''}${e.status === 'retired' ? ' is-retired' : ''} mkb-${e.kind}`);
    const head = el('div', 'mem-card-head');
    head.append(kindTag(e.kind), el('span', 'mem-id', e.id));
    if (e.pinned) head.append(el('span', 'pill p-ok mem-pill', 'PINNED'));
    if (stale) head.append(el('span', 'pill p-dim mem-pill', 'UNUSED 90D'));
    if (e.status === 'retired') head.append(el('span', 'pill p-dim mem-pill', e.decided === 'drop' ? 'DROPPED' : 'RETIRED'));
    card.append(head);
    if (C.memEdit === e.id) {
      card.append(memEditForm(s, e));
      return card;
    }
    card.append(el('p', 'mem-text', e.text));
    if (e.evidence) card.append(el('p', 'mem-evidence', `evidence: ${e.evidence}`));
    const src = String(e.source || 'you').replace(/^run:/, 'run ');
    card.append(el('div', 'mem-meta', `${src}${e.card ? ` · ${e.card}` : ''}${e.status === 'proposed' ? '' : ` · used ${e.uses || 0}x${e.last_used ? `, last ${ago(e.last_used)}` : ''}`} · added ${ago(e.created)}`));
    if (writable()) {
      const acts = el('div', 'mem-acts');
      const btn = (label, fn, cls) => {
        const b = el('button', `board-chip${cls ? ' ' + cls : ''}`, label);
        b.type = 'button';
        b.disabled = C.busy;
        b.addEventListener('click', fn);
        acts.append(b);
      };
      if (e.status === 'proposed') {
        btn('KEEP', () => memPost(s, { action: 'keep', id: e.id }, `${e.id} kept`), 'mem-go');
        btn('EDIT', () => { C.memEdit = e.id; render(); });
        btn('DROP', () => memPost(s, { action: 'drop', id: e.id }, `${e.id} dropped`), 'mem-no');
      } else if (e.status === 'active') {
        btn(e.pinned ? 'UNPIN' : 'PIN', () => memPost(s, { action: 'update', id: e.id, pinned: !e.pinned }, e.pinned ? `${e.id} unpinned` : `${e.id} pinned: every run gets it first`));
        btn('EDIT', () => { C.memEdit = e.id; render(); });
        btn('RETIRE', () => memPost(s, { action: 'retire', id: e.id }, `${e.id} retired: runs no longer get it`));
      } else {
        btn('RESTORE', () => memPost(s, { action: 'restore', id: e.id }, `${e.id} restored`));
        btn('FORGET', () => {
          if (window.confirm(`Forget ${e.id} for good? It is removed from the memory file.`)) memPost(s, { action: 'forget', id: e.id }, `${e.id} forgotten`);
        }, 'mem-no');
      }
      card.append(acts);
    }
    return card;
  }

  function memEditForm(s, e) {
    const f = el('form', 'mem-edit');
    const kind = select(C.mem.kinds.map((k) => [k, k]), e.kind);
    const text = el('textarea');
    text.rows = 3;
    text.value = e.text;
    const ev = input(e.evidence || '', 'evidence (optional)');
    f.append(row(field('Kind', kind), field('Evidence', ev)), field('Text', text));
    const go = saveBtn(e.status === 'proposed' ? 'KEEP AS EDITED' : 'SAVE');
    const cancel = el('button', 'board-chip', 'CANCEL');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { C.memEdit = null; render(); });
    f.append(row(go, cancel));
    f.addEventListener('submit', (ev2) => {
      ev2.preventDefault();
      C.memEdit = null;
      const body = e.status === 'proposed'
        ? { action: 'keep', id: e.id, text: text.value, kind: kind.value }
        : { action: 'update', id: e.id, text: text.value, kind: kind.value, evidence: ev.value };
      memPost(s, body, `${e.id} saved`);
    });
    return f;
  }

  function memAddForm(s) {
    const f = el('form', 'cfg-form');
    f.append(sub(`ADD TO ${s.proj ? 'THIS PROJECT' : 'EVERY PROJECT OF THIS CUSTOMER'}`));
    const kind = select(C.mem.kinds.map((k) => [k, `${k}: ${KIND_HINT[k]}`]), 'convention');
    const text = el('textarea');
    text.rows = 2;
    text.placeholder = 'e.g. Run the tests with TZ=UTC npm test; date tests fail in other time zones.';
    const ev = input('', 'where it shows, e.g. a file or a failed check (optional)');
    const pin = check('Pin: every run gets it first', false);
    f.append(row(field('Kind', kind), field('Evidence', ev)), field('Text', text, 'Never paste passwords, tokens or keys: entries that look like one are refused.'), pin, saveBtn('ADD'));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      memPost(s, { action: 'add', kind: kind.value, text: text.value, evidence: ev.value, pinned: pin.input.checked }, (o) => (o.result && o.result.duplicate ? `Already there as ${o.result.id}` : `Added ${o.result.id}`));
    });
    return f;
  }

  function memSettings(s) {
    const st = s.scope.memory.settings || { budget_tokens: 2000, auto_accept: [] };
    const f = el('form', 'cfg-form');
    f.append(sub('SETTINGS'));
    const budget = input(st.budget_tokens, '2000', 'number');
    budget.min = 200;
    budget.max = 20000;
    const auto = el('div', 'cfg-roles');
    const boxes = C.mem.kinds.map((k) => {
      const c = check(k, (st.auto_accept || []).includes(k));
      auto.append(c);
      return [k, c];
    });
    f.append(field('Memory budget per run (tokens)', budget, 'The most a run gets; pinned entries first, then the most used. About four characters per token.'),
      el('span', 'cfg-label', 'Accept without asking (entries a run proposes of these kinds go straight in)'), auto, saveBtn('SAVE SETTINGS'));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      memPost(s, { action: 'settings', budget_tokens: Number(budget.value), auto_accept: boxes.filter(([, c]) => c.input.checked).map(([k]) => k) }, 'Memory settings saved');
    });
    return f;
  }

  function memPreview(s) {
    const pv = s.scope.preview;
    const d = el('details', 'mem-preview');
    const sm = el('summary', '', pv && pv.hash ? `WHAT A RUN GETS: ${pv.entries.length} entries, ${pv.tokens} of ${pv.budget} tokens${pv.left_out ? `, ${pv.left_out} left out` : ''} · ${pv.hash}` : 'WHAT A RUN GETS: nothing yet');
    d.append(sm, el('pre', 'mem-pre', pv && pv.text ? `## Project memory\n${pv.text}` : '(empty)'));
    return d;
  }

  function memoryEditor() {
    const wrap = el('div', 'cfg-editor');
    const s = memScope();
    if (!s) {
      wrap.append(el('p', 'cfg-hint', 'Add a customer first.'));
      return wrap;
    }
    const entries = s.scope.memory.entries || [];
    const n = memCounts(entries);
    wrap.append(el('h3', 'cfg-title', `Memory: ${s.name}${s.proj ? '' : ' (every project)'}`),
      el('p', 'cfg-hint', s.proj
        ? 'What the team learned about this project. Every run gets the kept entries (with the customer-wide ones) in its goal, within the budget below. After each finished card a small model proposes up to three new entries; they wait here and on HOME.'
        : 'Entries here go to every project of this customer, next to the project\'s own.'));
    const pills = row(el('span', 'pill p-ok', `${n.active} KEPT`), el('span', `pill ${n.proposed ? 'p-warn' : 'p-dim'}`, `${n.proposed} WAITING`), el('span', 'pill p-dim', `${n.retired} RETIRED`));
    wrap.append(pills);
    if (s.proj) wrap.append(memPreview(s));
    const waiting = entries.filter((e) => e.status === 'proposed');
    if (waiting.length) {
      const w = el('div', 'mem-waiting');
      w.append(sub(`WAITING FOR YOU (${waiting.length})`));
      for (const e of waiting) w.append(memCard(s, e, false));
      wrap.append(w);
    }
    // filters: kind chips and kept/retired
    const f = C.memFilter || (C.memFilter = { kind: '', status: 'active' });
    const chips = el('div', 'cfg-chips');
    for (const k of ['', ...C.mem.kinds]) {
      const count = entries.filter((e) => e.status === f.status && (!k || e.kind === k)).length;
      const b = el('button', `board-chip${f.kind === k ? ' is-on' : ''}`, `${k ? k.toUpperCase() : 'ALL'} ${count}`);
      b.type = 'button';
      b.addEventListener('click', () => { f.kind = k; render(); });
      chips.append(b);
    }
    const stSel = select([['active', 'kept'], ['retired', 'retired']], f.status);
    stSel.addEventListener('change', () => { f.status = stSel.value; render(); });
    chips.append(stSel);
    wrap.append(chips);
    const stale = new Set(s.scope.stale || []);
    const shown = entries.filter((e) => e.status === f.status && (!f.kind || e.kind === f.kind));
    const grid = el('div', 'mem-grid');
    for (const e of shown) grid.append(memCard(s, e, stale.has(e.id)));
    if (!shown.length) grid.append(el('p', 'mem-empty', f.status === 'active' ? 'Nothing kept yet. Add what a new teammate should know on day one, or let finished cards propose it.' : 'Nothing retired.'));
    wrap.append(grid);
    if (writable()) {
      wrap.append(memAddForm(s));
      if (s.proj) wrap.append(memSettings(s));
    }
    return wrap;
  }

  /* ---------------- email ---------------- */

  function emailEditor() {
    const wrap = el('div', 'cfg-editor cfg-wide');
    const s = C.notify;
    wrap.append(el('h3', 'cfg-title', 'Email'), el('p', 'cfg-hint', 'Notifications by email, and instructions you send by email. The account and its password (or Gmail app password) live in the runner\'s .env: ALBERT_GMAIL_ADDRESS and ALBERT_GMAIL_APP_PASSWORD, or the ALBERT_SMTP_* and ALBERT_IMAP_* lines.'));
    const st = row();
    const m = C.mail;
    if (m) {
      st.append(el('span', `pill ${m.smtp ? 'p-ok' : 'p-err'}`, m.smtp ? (m.provider === 'gmail' ? 'GMAIL OK' : 'SMTP OK') : 'NO EMAIL ACCOUNT'),
        el('span', `pill ${m.imap ? 'p-ok' : 'p-dim'}`, m.imap ? 'IMAP OK' : 'NO IMAP'));
      if (m.inbox) st.append(el('span', 'pill p-dim', `REPLIES TO ${m.inbox}`));
    } else st.append(el('span', 'board-hint', 'The runner has not reported its mail setup yet.'));
    wrap.append(st);
    if (!s || !s.email) {
      wrap.append(el('p', 'cfg-hint', 'Email settings are not available (the notifications module did not load).'));
      return wrap;
    }
    const f = el('form', 'cfg-form');
    const on = check('Email me notifications', s.email.enabled);
    const to = input((s.email.to || []).join(', '), 'you@example.com, team@example.com');
    const names = { needs_you: 'needs you', card_done: 'card done', card_blocked: 'card blocked', pr_opened: 'pull request opened', ci_failed: 'checks failed on a pull request', pr_merged: 'pull request merged', agent_fail: 'an agent reported a failure', sleeping: 'usage limit', budget: 'budget reached', sync_error: 'sync failing', instruction: 'email instruction waiting', digest: 'daily digest' };
    const evs = el('div', 'cfg-roles');
    const evChecks = Object.entries(names).map(([k, label]) => {
      const ch = check(label, s.email.events && s.email.events[k]);
      evs.append(ch);
      return [k, ch];
    });
    // Scope: which projects and which agents email you (empty: all of them)
    const scopeP = el('div', 'cfg-roles');
    const pChecks = C.data.projects.map((p) => {
      const k = `${p.customer}/${p.id}`;
      const ch = check(k, (s.email.projects || []).includes(k));
      scopeP.append(ch);
      return [k, ch];
    });
    const agents = input((s.email.agents || []).join(', '), 'empty: every agent, e.g. loop-qa, code-reviewer');
    agents.setAttribute('list', 'cfg-agent-names');
    const dl = el('datalist');
    dl.id = 'cfg-agent-names';
    for (const a of C.agentNames || []) { const o = el('option'); o.value = a; dl.append(o); }
    const hour = input(s.email.digest_hour ?? 8, '8', 'number');
    const tz = input(s.email.timezone || '', 'Europe/Lisbon');
    const inb = check('Read the mailbox for instructions and replies', s.inbound && s.inbound.enabled);
    const allow = input(((s.inbound && s.inbound.allow_from) || []).join(', '), 'empty: the addresses above');
    const newMail = select([['approve', 'wait on Home until I accept it'], ['direct', 'create the card at once (allowed, authenticated senders only)']], (s.inbound && s.inbound.new_mail) || 'approve');
    const test = el('button', 'board-chip board-chip-btn', 'SEND TEST EMAIL');
    test.type = 'button';
    test.disabled = !writable() || C.busy;
    test.addEventListener('click', () => act(() => post('/api/notifications/test', {}), 'Test email queued: the runner sends it on its next tick (about a minute).'));
    f.append(sub('NOTIFICATIONS'), on, field('Send to', to), sub('WHAT TO SEND'), evs,
      sub('ONLY THESE PROJECTS'), el('p', 'cfg-hint', 'Tick none to hear about every project.'), scopeP,
      field('Only these agents', agents, 'For "pull request opened" and "an agent reported a failure". Empty: every agent.'), dl,
      row(field('Digest hour', hour), field('Time zone', tz)),
      sub('INSTRUCTIONS BY EMAIL'), inb, field('Accept email from', allow),
      field('A new email tagged with a project', newMail, 'Subject [amalia customer/project] adds to BACKLOG; add "ready" to start it or "po" for the Product Owner, e.g. [amalia acme/store ready] Add a sitemap.'),
      el('p', 'cfg-hint', 'Replies to pull request emails act on GitHub: APPROVE merges (green checks only, authenticated sender), CLOSE closes, FIX sends it back to the team, any other text is review feedback. Needs GH_TOKEN in the runner and the project connected to GitHub.'), row(saveBtn('SAVE EMAIL'), test));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const events = Object.fromEntries(evChecks.map(([k, ch]) => [k, ch.input.checked]));
      const projects = pChecks.filter(([, ch]) => ch.input.checked).map(([k]) => k);
      const body = { email: { ...s.email, enabled: on.input.checked, to: to.value, events, projects, agents: agents.value, digest_hour: Number(hour.value), timezone: tz.value.trim() }, inbound: { ...(s.inbound || {}), enabled: inb.input.checked, allow_from: allow.value, new_mail: newMail.value } };
      act(() => post('/api/notifications/settings', body), 'Email settings saved');
    });
    wrap.append(f);
    return wrap;
  }

  /* ---------------- the view ---------------- */

  function render() {
    const r = root();
    if (!r) return;
    // keep the user's typing when a background refresh lands mid-edit
    const typing = r.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (typing && !C.busy && !C.forceRender) return;
    C.forceRender = false;
    r.innerHTML = '';
    const head = el('div', 'cfg-head');
    head.append(el('h2', 'section-title', '// CONFIGURATION'));
    const tabs = el('div', 'cfg-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [k, label] of SECTIONS) {
      const t = el('button', `cfg-tab${C.section === k ? ' is-sel' : ''}`, label);
      t.type = 'button';
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-selected', String(C.section === k));
      t.addEventListener('click', () => A.setView('config', k));
      tabs.append(t);
    }
    const lk = el('button', 'cfg-tab', 'LOOKS ›');
    lk.type = 'button';
    lk.addEventListener('click', () => A.setView('looks'));
    tabs.append(lk);
    head.append(tabs);
    r.append(head);
    if (!C.data) {
      r.append(el('p', 'cfg-hint', 'Loading...'));
      return;
    }
    if (!C.data.available) {
      r.append(el('p', 'cfg-hint', 'The workspace module is not available to this console.'));
      return;
    }
    if (!writable()) r.append(el('p', 'cfg-note', 'READ ONLY: start the console with --allow-board-writes to change settings here.'));
    if (C.msg) r.append(el('p', `cfg-msg${C.msgErr ? ' is-err' : ''}`, C.msg));
    const body = el('div', 'cfg-body');
    if (C.section === 'customers') body.append(customerList(), customerEditor());
    else if (C.section === 'projects') body.append(projectList(), projectEditor());
    else if (C.section === 'goals') body.append(goalsList(), goalsEditor());
    else if (C.section === 'memory') {
      if (!C.mem || !C.mem.available) body.append(el('p', 'cfg-hint cfg-wide', 'Project memory is not available to this console.'));
      else body.append(memoryList(), memoryEditor());
    }
    else if (C.section === 'playbooks' || C.section === 'models') {
      if (window.AlbertConfigX) body.append(...window.AlbertConfigX.render({ C, el, field, input, select, check, row, sub, post, act, writable, render }));
    }
    else if (C.section === 'integrations') {
      const list = projectList();
      list.firstChild.remove(); // no "new project" here
      body.append(list, integrationsEditor());
    } else body.append(emailEditor());
    r.append(body);
  }

  async function show(section) {
    if (section && SECTIONS.some(([k]) => k === section)) {
      C.section = section;
      try { localStorage.setItem(SEC_KEY, section); } catch (e) { /* storage unavailable */ }
      C.msg = '';
    }
    C.forceRender = true;
    render();
    await load();
    C.forceRender = true;
    render();
  }

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.config = { show, get section() { return C.section; } };
  // other tabs or the chat changed the workspace: refresh while the view is up
  for (const name of ['albert:workspace', 'albert:board', 'albert:memory']) {
    document.addEventListener(name, () => {
      if (A.state.view === 'config' && !C.busy) load().then(render);
    });
  }
})();
