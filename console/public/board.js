// Albert Console :: BOARD view. Customers, projects and the Kanban board the dispatcher works.
// Renders with textContent only (see app.js's escape choke point). Writes go through the
// server's board API, which enforces the same rules as the CLI: people move cards among
// backlog, ready and blocked, or reopen a done card with a note; the dispatcher owns the rest.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;

  const COLUMN_LABEL = {
    backlog: 'BACKLOG', ready: 'READY', in_progress: 'IN PROGRESS', review: 'REVIEW',
    needs_you: 'NEEDS YOU', done: 'DONE', blocked: 'BLOCKED',
  };
  const SEL_KEY = 'hc.board.sel';

  const B = {
    ws: null,
    sel: null, // "customer/project"
    data: null, // board payload for sel
    dispatcher: null,
    dragId: null,
    formCol: null,
    error: '',
  };

  const root = () => document.getElementById('view-board');

  function restoreSel() {
    try { return localStorage.getItem(SEL_KEY); } catch (e) { return null; }
  }
  function saveSel(v) {
    try { localStorage.setItem(SEL_KEY, v); } catch (e) { /* storage unavailable */ }
  }

  async function loadWorkspace() {
    try {
      B.ws = await fetchJSON('/api/workspace');
    } catch (e) {
      B.ws = { available: false, customers: [], projects: [] };
    }
    if (!B.sel || !B.ws.projects.some((p) => key(p) === B.sel)) {
      const saved = restoreSel();
      B.sel = B.ws.projects.some((p) => key(p) === saved) ? saved : (B.ws.projects[0] ? key(B.ws.projects[0]) : null);
    }
  }

  async function loadBoard() {
    if (!B.sel) { B.data = null; return; }
    const [c, p] = B.sel.split('/');
    try {
      B.data = await fetchJSON(`/api/customers/${encodeURIComponent(c)}/projects/${encodeURIComponent(p)}/board`);
    } catch (e) {
      B.data = null;
    }
  }

  async function loadDispatcher() {
    try { B.dispatcher = await fetchJSON('/api/dispatcher'); } catch (e) { B.dispatcher = null; }
  }

  const key = (p) => `${p.customer}/${p.id}`;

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

  function boardUrl(rest) {
    const [c, p] = B.sel.split('/');
    return `/api/customers/${encodeURIComponent(c)}/projects/${encodeURIComponent(p)}/${rest}`;
  }

  async function moveCard(card, to) {
    let note;
    if (card.column === 'done' && to === 'ready') {
      note = window.prompt('Reopen this card: what is still not done? (becomes part of its goal)');
      if (!note) return;
    }
    try {
      await post(boardUrl(`cards/${encodeURIComponent(card.id)}/move`), { to, note });
      B.error = '';
    } catch (e) {
      B.error = e.message;
    }
    await loadBoard();
    render();
  }

  /* ---------------- render ---------------- */

  function render() {
    const r = root();
    if (!r) return;
    r.replaceChildren();
    if (!B.ws || !B.ws.available) {
      r.append(emptyPanel('WORKSPACE OFFLINE',
        'The board needs the Albert runtime modules next to the run store. Install with install.ps1 or install.sh, or run the Docker stack (docs/docker.md).'));
      return;
    }
    const wrap = el('div', 'board-wrap');
    wrap.append(renderSide(), renderMain());
    r.append(wrap);
  }

  function emptyPanel(title, body) {
    const p = el('div', 'panel board-empty');
    p.append(el('i', 'c4'), el('div', 'section-title', title), el('p', 'board-empty-body', body));
    return p;
  }

  function renderSide() {
    const side = el('aside', 'panel board-side');
    side.append(el('i', 'c4'), el('div', 'section-title', '// WORKSPACE'));
    side.append(renderDispatcher());
    if (!B.ws.customers.length) {
      side.append(el('p', 'board-hint', 'No customers yet. Create one with:'),
        el('code', 'board-code', 'node _workspace.mjs customer add <id> --name "<name>"'));
    }
    for (const c of B.ws.customers) {
      const block = el('div', 'board-cust');
      const head = el('div', 'board-cust-head');
      head.append(el('span', 'board-cust-name', c.name || c.id));
      if (c.allowed_hours) head.append(el('span', 'board-chip', `${c.allowed_hours.start}-${c.allowed_hours.end}`));
      block.append(head);
      for (const p of B.ws.projects.filter((x) => x.customer === c.id)) {
        const b = el('button', 'board-proj' + (key(p) === B.sel ? ' active' : ''));
        b.type = 'button';
        b.append(el('span', 'board-proj-name', p.name || p.id));
        const counts = p.counts || {};
        const live = (counts.in_progress || 0) + (counts.review || 0);
        const need = counts.needs_you || 0;
        const meta = el('span', 'board-proj-meta');
        if (live) meta.append(el('span', 'board-dot live', String(live)));
        if (need) meta.append(el('span', 'board-dot need', String(need)));
        meta.append(el('span', 'board-dot', String(counts.ready || 0)));
        b.append(meta);
        b.title = `ready ${counts.ready || 0}, in flight ${live}, needs you ${need}`;
        b.addEventListener('click', async () => {
          B.sel = key(p);
          saveSel(B.sel);
          await loadBoard();
          render();
        });
        block.append(b);
      }
      side.append(block);
    }
    return side;
  }

  function renderDispatcher() {
    const d = B.dispatcher;
    const box = el('div', 'board-disp');
    let label = 'DISPATCHER OFF', cls = 'p-dim';
    if (d && d.present) {
      label = d.alive ? 'DISPATCHER UP' : 'DISPATCHER DOWN';
      cls = d.alive ? 'p-ok' : 'p-err';
    }
    box.append(el('span', 'pill ' + cls, label));
    if (d && d.alive && d.paused) {
      box.append(el('span', 'pill p-gold', 'NOT LAUNCHING'));
      box.append(el('p', 'board-hint', d.paused.reason));
    }
    if (d && d.children && d.children.length) box.append(el('span', 'board-hint', `${d.children.length} run(s) awake`));
    if (d && d.rate_limit && !d.rate_limit.expired) {
      const lim = el('div', 'board-limit');
      lim.append(el('span', 'pill p-sleep', 'USAGE LIMIT'));
      const until = Date.parse(d.rate_limit.wake_at || d.rate_limit.resets_at || '');
      lim.append(el('span', 'board-hint', Number.isFinite(until) ? `no new runs until ${new Date(until).toLocaleTimeString()}` : 'no new runs until the reset'));
      box.append(lim);
    }
    if (!d || !d.present) {
      box.append(el('p', 'board-hint', 'Cards wait in READY until a dispatcher runs: docker compose up runner, or node _dispatch.mjs run.'));
    }
    return box;
  }

  function renderMain() {
    const main = el('section', 'board-main');
    if (!B.data) {
      main.append(emptyPanel('NO PROJECT', 'Pick a project on the left, or add one with node _workspace.mjs project add.'));
      return main;
    }
    const { project, roles, board, schedules, customer, background } = B.data;
    // The project's floor (else its customer's) sits behind the columns, as in the world.
    if (window.AlbertLooks) window.AlbertLooks.applyFloor(main, background);
    const head = el('div', 'board-head');
    const title = el('h2', 'section-title', `// ${customer ? customer.name : project.customer} / ${project.name || project.id}`);
    head.append(title);
    const chips = el('div', 'board-chips');
    chips.append(el('span', 'board-chip', `roles: ${(roles.allowed_roles || []).join(', ')}`));
    chips.append(el('span', 'board-chip', `model cap: ${roles.model_cap}`));
    chips.append(el('span', 'board-chip', `wip: ${(roles.wip && roles.wip.in_progress) || 1}`));
    chips.append(el('span', 'board-chip', `telemetry: ${roles.telemetry}`));
    if ((roles.extra_gates || []).length) chips.append(el('span', 'board-chip', `gates: ${roles.extra_gates.join(', ')}`));
    if (background) {
      const floor = el('button', 'board-chip board-chip-btn', `floor: ${background.image || background.preset} (${background.source})`);
      floor.type = 'button';
      floor.title = 'Change floors and agent looks';
      floor.addEventListener('click', () => A.setView('looks'));
      chips.append(floor);
    }
    head.append(chips);
    // The team this project may staff, as they look in the world.
    if (window.AlbertLooks && window.AlbertLooks.ready) {
      const team = el('div', 'board-team');
      for (const r of roles.allowed_roles || []) {
        const who = el('span', 'board-team-member');
        who.title = r;
        who.append(window.AlbertLooks.avatar('loop-' + r, { size: 34 }), el('span', '', r));
        team.append(who);
      }
      head.append(team);
    }
    main.append(head);
    if (B.error) {
      const err = el('div', 'board-error', B.error);
      main.append(err);
    }
    const cols = el('div', 'board-cols');
    const human = new Set(B.ws.human_columns || ['backlog', 'ready', 'blocked']);
    for (const col of B.ws.columns || Object.keys(COLUMN_LABEL)) {
      cols.append(renderColumn(col, board.cards.filter((c) => c.column === col), human));
    }
    main.append(cols);
    main.append(renderSchedules(schedules));
    return main;
  }

  function renderColumn(col, cards, human) {
    const c = el('div', 'panel board-col col-' + col);
    c.append(el('i', 'c4'));
    const head = el('div', 'board-col-head');
    head.append(el('span', 'board-col-name', COLUMN_LABEL[col] || col.toUpperCase()), el('span', 'board-col-count num', String(cards.length)));
    if (B.ws.board_writes && (col === 'backlog' || col === 'ready')) {
      const add = el('button', 'board-add', '+');
      add.type = 'button';
      add.title = 'Add a card';
      add.addEventListener('click', () => { B.formCol = B.formCol === col ? null : col; render(); });
      head.append(add);
    }
    c.append(head);
    if (B.formCol === col) c.append(renderForm(col));
    const list = el('div', 'board-list');
    cards.sort((a, b) => (a.priority || 3) - (b.priority || 3) || String(b.updated).localeCompare(String(a.updated)));
    for (const card of cards) list.append(renderCard(card, human));
    c.append(list);
    // Drop target: only the columns a person may move into.
    const droppable = B.ws.board_writes && (human.has(col) || col === 'ready');
    if (droppable) {
      c.addEventListener('dragover', (e) => { e.preventDefault(); c.classList.add('drop'); });
      c.addEventListener('dragleave', () => c.classList.remove('drop'));
      c.addEventListener('drop', (e) => {
        e.preventDefault();
        c.classList.remove('drop');
        const card = B.data.board.cards.find((x) => x.id === B.dragId);
        B.dragId = null;
        if (card && card.column !== col) moveCard(card, col);
      });
    }
    return c;
  }

  function renderCard(card, human) {
    const k = el('article', 'board-card prio-' + (card.priority || 3));
    const movable = B.ws.board_writes && (human.has(card.column) || card.column === 'done');
    if (movable) {
      k.draggable = true;
      k.addEventListener('dragstart', () => { B.dragId = card.id; });
    }
    const top = el('div', 'board-card-top');
    if (window.AlbertLooks && window.AlbertLooks.ready) {
      const who = el('span', 'board-card-avatar');
      who.append(window.AlbertLooks.avatar('loop-' + (card.role || 'worker'), { size: 26 }));
      top.append(who);
    }
    top.append(el('span', 'board-card-id num', card.id));
    if (card.initiator === 'schedule') top.append(el('span', 'board-tag t-sched', 'SCHEDULE'));
    if (card.initiator === 'event') top.append(el('span', 'board-tag t-event', 'EVENT'));
    if (card.role) top.append(el('span', 'board-tag', card.role.toUpperCase()));
    if (card.model) top.append(el('span', 'board-tag t-model', card.model.toUpperCase()));
    k.append(top);
    k.append(el('div', 'board-card-title', card.title));
    if (card.labels && card.labels.length) {
      const labels = el('div', 'board-labels');
      for (const l of card.labels) labels.append(el('span', 'board-label', l));
      k.append(labels);
    }
    if (card.column === 'needs_you' && card.ask) {
      k.append(el('div', 'board-ask', card.ask));
    }
    if (card.sleeping_until) {
      const until = Date.parse(card.sleeping_until);
      const z = el('div', 'board-sleep');
      z.append(el('span', 'pill p-sleep', 'SLEEPING'), el('span', 'board-hint', Number.isFinite(until) ? `wakes ${new Date(until).toLocaleTimeString()}` : 'until the limit resets'));
      k.append(z);
    } else if (card.column === 'ready' && card.ask) {
      k.append(el('div', 'board-hint', card.ask));
    }
    const runId = card.active_run_id || (card.run_ids && card.run_ids[card.run_ids.length - 1]);
    if (runId) {
      const foot = el('div', 'board-card-foot');
      const link = el('button', 'board-run num', runId);
      link.type = 'button';
      link.title = 'Open this run in the trace view';
      link.addEventListener('click', () => {
        if (window.AlbertViews && window.AlbertViews.trace) window.AlbertViews.trace.select(runId);
        A.setView('trace');
      });
      foot.append(link);
      if (card.last_run_status) foot.append(A.makePill(card.last_run_status));
      k.append(foot);
    }
    if (card.notes && card.notes.length) {
      const last = card.notes[card.notes.length - 1];
      const n = el('div', 'board-note', `${last.by}: ${last.text}`);
      k.append(n);
    }
    k.title = card.goal || card.title;
    return k;
  }

  function renderForm(col) {
    const f = el('form', 'board-form');
    const title = el('input');
    title.placeholder = 'Title';
    title.required = true;
    title.maxLength = 120;
    const goal = el('textarea');
    goal.placeholder = 'Goal: what done looks like';
    goal.rows = 3;
    const crit = el('textarea');
    crit.placeholder = 'Acceptance criteria (optional, one per line)';
    crit.rows = 2;
    const role = select(['', 'worker', 'designer', 'data-scientist', 'researcher', 'devops'], 'role');
    const model = select(['', 'haiku', 'sonnet', 'opus'], 'model');
    const prio = select(['3', '1', '2', '4', '5'], 'priority');
    const row = el('div', 'board-form-row');
    row.append(role, model, prio);
    const btn = el('button', 'board-form-go', 'ADD TO ' + (COLUMN_LABEL[col] || col));
    btn.type = 'submit';
    f.append(title, goal, crit, row, btn);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await post(boardUrl('cards'), {
          title: title.value, goal: goal.value || title.value, success_criteria: crit.value,
          role: role.value || undefined, model: model.value || undefined, priority: Number(prio.value), column: col,
        });
        B.formCol = null;
        B.error = '';
      } catch (err) {
        B.error = err.message;
      }
      await loadBoard();
      render();
    });
    setTimeout(() => title.focus(), 0);
    return f;
  }

  function select(options, label) {
    const s = el('select');
    s.title = label;
    for (const o of options) {
      const opt = el('option', null, o || `${label}: any`);
      opt.value = o;
      s.append(opt);
    }
    return s;
  }

  function renderSchedules(s) {
    const p = el('div', 'panel board-sched');
    p.append(el('i', 'c4'), el('div', 'section-title', '// RECURRING AND TRIGGERS'));
    if (!s.schedules.length && !s.triggers.length) {
      p.append(el('p', 'board-hint', `None yet. node _workspace.mjs schedule add <customer> <project> --cron "30 7 * * 1-5" --title "..." (floor: every ${s.min_interval_minutes} min, at most ${s.max_enabled} enabled).`));
      return p;
    }
    const t = el('div', 'board-sched-list');
    for (const x of s.schedules) {
      const r = el('div', 'board-sched-row');
      r.append(el('span', 'board-card-id num', x.id), el('span', 'board-sched-cron num', x.cron), el('span', 'board-sched-title', x.title));
      r.append(el('span', 'pill ' + (x.enabled ? 'p-ok' : 'p-err'), x.enabled ? 'ON' : 'PAUSED'));
      const next = Date.parse(x.next_run_at || '');
      r.append(el('span', 'board-hint', x.enabled && Number.isFinite(next) ? `next ${new Date(next).toLocaleString()}` : (x.paused_reason || '')));
      if (x.consecutive_failures) r.append(el('span', 'board-hint', `${x.consecutive_failures} failed in a row`));
      t.append(r);
    }
    for (const x of s.triggers) {
      const r = el('div', 'board-sched-row');
      r.append(el('span', 'board-card-id num', x.id), el('span', 'board-sched-cron num', x.kind === 'github' ? `github ${x.repository}` : 'webhook'), el('span', 'board-sched-title', x.title));
      r.append(el('span', 'pill ' + (x.enabled ? 'p-ok' : 'p-err'), x.enabled ? 'ON' : 'OFF'));
      t.append(r);
    }
    p.append(t);
    return p;
  }

  /* ---------------- live updates ---------------- */

  let pending = null;
  function refreshSoon(full) {
    if (pending) clearTimeout(pending);
    pending = setTimeout(async () => {
      pending = null;
      if (full) await loadWorkspace();
      await loadBoard();
      if (A.state.view === 'board') render();
    }, 250);
  }

  document.addEventListener('albert:board', (e) => {
    const d = e.detail || {};
    // Counts in the sidebar change with any board; the main panel only for the shown one.
    refreshSoon(true);
    void d;
  });
  document.addEventListener('albert:workspace', () => refreshSoon(true));
  document.addEventListener('albert:dispatcher', (e) => {
    B.dispatcher = e.detail;
    if (A.state.view === 'board') render();
  });
  document.addEventListener('albert:init', (e) => {
    if (e.detail && e.detail.dispatcher) B.dispatcher = e.detail.dispatcher;
    refreshSoon(true);
  });

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.board = {
    async show() {
      await Promise.all([loadWorkspace(), loadDispatcher()]);
      await loadBoard();
      render();
    },
  };
})();
