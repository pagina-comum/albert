// Albert Console :: BOARD view. Customers, projects and the Kanban board the dispatcher works.
// Renders with textContent only (see app.js's escape choke point). Writes go through the
// server's board API, which enforces the same rules as the CLI: people move cards among
// backlog, ready and blocked, or reopen a done card with a note; the dispatcher owns the rest.
(function () {
  'use strict';

  // A card's agent wears the card's state: typing while in progress (asleep when its run waits
  // out a usage limit or the budget), a question mark when it needs you, angry when blocked,
  // a little celebration for a day after it is done.
  function cardMood(card) {
    const ask = String(card.ask || '');
    switch (card.column) {
      case 'in_progress': return /usage limit|sleep/i.test(ask) ? 'sleeping' : 'working';
      case 'needs_you': return 'waiting';
      case 'blocked': return 'angry';
      case 'done': return Date.now() - Date.parse(card.updated || 0) < 24 * 3600 * 1000 ? 'happy' : 'idle';
      case 'ready': return /budget|paused/i.test(ask) ? 'sleeping' : 'idle';
      default: return 'idle';
    }
  }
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
    editId: null, // card whose planning editor is open
    setup: null, // { kind: 'customer' } or { kind: 'project', customer }
    folders: null, // /api/project-folders, fetched when the project form opens
    error: '',
  };
  const ROLE_LIST = ['worker', 'designer', 'data-scientist', 'researcher', 'devops', 'documenter'];
  const TIER_LIST = ['haiku', 'sonnet', 'opus'];
  // Who planned a card, as the history records it; shown on the card in their words.
  const PLANNERS = { 'product-owner': 'PO', 'project-manager': 'PM', chat: 'CHAT', console: 'YOU', user: 'YOU' };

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
        'The board needs the ' + ((window.AlbertBrand && window.AlbertBrand.name) || 'Amalia') + ' runtime modules next to the run store. Install with install.ps1 or install.sh, or run the Docker stack (docs/docker.md).'));
      return;
    }
    const wrap = el('div', 'board-wrap');
    wrap.append(renderSide(), renderMain());
    r.append(wrap);
    const todo = B.todoId && B.data && (B.data.board.cards || []).find((c) => c.id === B.todoId && c.kind === 'questions');
    if (todo && window.AlbertTodo) r.append(renderTodo(todo));
  }

  // A todo from the Product Owner opens wide, over the board: a Kanban column is too narrow
  // for questions, options and answers.
  function renderTodo(card) {
    const [customer, project] = B.sel.split('/');
    const shade = el('div', 'todo-modal');
    const box = el('section', 'panel todo-modal-box');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', `${card.id} ${card.title}`);
    const head = el('div', 'todo-modal-head');
    if (window.AlbertLooks && window.AlbertLooks.ready) head.append(window.AlbertLooks.avatar('loop-product-owner', { size: 34, mood: card.column === 'needs_you' ? 'waiting' : 'happy' }));
    head.append(el('span', 'pill p-run', card.column === 'needs_you' ? 'TODO FOR YOU' : 'ANSWERED'), el('span', 'num', card.id), el('b', '', card.title));
    const close = el('button', 'board-chip board-chip-btn todo-modal-close', 'CLOSE');
    close.type = 'button';
    const shut = () => { B.todoId = null; render(); };
    close.addEventListener('click', shut);
    shade.addEventListener('click', (e) => { if (e.target === shade) shut(); });
    head.append(close);
    box.append(head);
    if (B.error) box.append(el('div', 'board-error', B.error));
    box.append(window.AlbertTodo.form({ customer, project, card: card.id, questions: card.questions, orientation: card.orientation, request: card.request }, {
      writable: !!B.ws.board_writes,
      done: (m, err) => {
        B.error = err ? m : '';
        if (!err) B.todoId = null;
        refreshSoon(true);
      },
    }));
    shade.append(box);
    setTimeout(() => { const f = box.querySelector('textarea'); if (f) f.focus(); }, 0);
    return shade;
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
    if (B.ws.board_writes) {
      const addCust = el('button', 'board-setup-btn', '+ CUSTOMER');
      addCust.type = 'button';
      addCust.addEventListener('click', () => { B.setup = B.setup && B.setup.kind === 'customer' ? null : { kind: 'customer' }; render(); });
      side.append(addCust);
      if (B.setup && B.setup.kind === 'customer') side.append(renderCustomerForm());
      if (B.setup && B.error) side.append(el('div', 'board-error', B.error));
    }
    if (!B.ws.customers.length) {
      side.append(el('p', 'board-hint', B.ws.board_writes
        ? 'No customers yet. Add one above, or ask the Project Manager in chat ("@pm set up a customer").'
        : 'No customers yet. Create one with:'));
      if (!B.ws.board_writes) side.append(el('code', 'board-code', 'node _workspace.mjs customer add <id> --name "<name>"'));
    }
    for (const c of B.ws.customers) {
      const block = el('div', 'board-cust');
      const head = el('div', 'board-cust-head');
      head.append(el('span', 'board-cust-name', c.name || c.id));
      if (c.allowed_hours) head.append(el('span', 'board-chip', `${c.allowed_hours.start}-${c.allowed_hours.end}`));
      if (B.ws.board_writes) {
        const addProj = el('button', 'board-add', '+');
        addProj.type = 'button';
        addProj.title = `Add a project to ${c.name || c.id}`;
        addProj.addEventListener('click', async () => {
          const open = B.setup && B.setup.kind === 'project' && B.setup.customer === c.id;
          B.setup = open ? null : { kind: 'project', customer: c.id };
          if (!open) {
            try { B.folders = await fetchJSON('/api/project-folders'); } catch (e) { B.folders = { available: false, folders: [] }; }
          }
          render();
        });
        head.append(addProj);
      }
      block.append(head);
      if (B.setup && B.setup.kind === 'project' && B.setup.customer === c.id) block.append(renderProjectForm(c));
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

  function field(label, input, hint) {
    const w = el('label', 'board-field');
    w.append(el('span', 'board-field-label', label), input);
    if (hint) w.append(el('span', 'board-hint', hint));
    return w;
  }

  function input(placeholder, value) {
    const i = el('input');
    i.placeholder = placeholder || '';
    if (value) i.value = value;
    return i;
  }

  function renderCustomerForm() {
    const f = el('form', 'board-form board-setup');
    const id = input('acme');
    id.required = true;
    id.pattern = '[a-z0-9][a-z0-9\\-]{0,39}';
    const name = input('Acme Retail');
    let tzGuess = '';
    try { tzGuess = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* no Intl zone */ }
    const tz = input('Europe/Lisbon', tzGuess);
    const hours = input('08:00-20:00');
    const days = input('1-5');
    const tokens = input('20000000');
    tokens.inputMode = 'numeric';
    const conv = el('textarea');
    conv.rows = 2;
    conv.placeholder = 'Conventions every run follows (optional)';
    const btn = el('button', 'board-form-go', 'CREATE CUSTOMER');
    btn.type = 'submit';
    f.append(
      field('ID', id, 'short lowercase word'), field('NAME', name), field('TIME ZONE', tz),
      field('ALLOWED HOURS', hours, 'when runs may start; empty = any time'), field('DAYS', days, '1-5 = Mon to Fri'),
      field('TOKENS / WEEK', tokens, 'empty = no cap'), conv, btn,
    );
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await post('/api/customers', {
          id: id.value.trim(), name: name.value.trim(), timezone: tz.value.trim(), allowed_hours: hours.value.trim(),
          days: days.value.trim(), week_tokens: Number(tokens.value) || 0, conventions: conv.value.trim(),
        });
        B.setup = null;
        B.error = '';
      } catch (err) {
        B.error = err.message;
      }
      await loadWorkspace();
      render();
    });
    setTimeout(() => id.focus(), 0);
    return f;
  }

  function renderProjectForm(c) {
    const f = el('form', 'board-form board-setup');
    const id = input('shop');
    id.required = true;
    id.pattern = '[a-z0-9][a-z0-9\\-]{0,39}';
    const name = input('Online shop');
    const fl = B.folders || { available: false, folders: [] };
    let folder;
    if (fl.available && fl.folders.length) {
      folder = select([''].concat(fl.folders), 'folder');
      folder.firstChild.textContent = 'pick a folder';
      folder.required = true;
      folder.addEventListener('change', () => { if (!id.value) id.value = folder.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); });
    } else {
      folder = input('folder name');
      folder.required = true;
    }
    const branch = input('main');
    const roles = el('div', 'board-roles-pick');
    for (const r of ROLE_LIST) {
      const lab = el('label', 'board-role-opt');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = r;
      cb.checked = true;
      lab.append(cb, el('span', '', r));
      roles.append(lab);
    }
    const cap = select(['opus', 'sonnet', 'haiku'], 'model cap');
    const btn = el('button', 'board-form-go', 'CREATE PROJECT');
    btn.type = 'submit';
    const where = fl.available ? `under ${fl.root}` : `the projects folder (${fl.root || 'ALBERT_PROJECTS_DIR'}) is not visible to the console; use the CLI`;
    f.append(
      field('FOLDER', folder, where), field('ID', id), field('NAME', name), field('BASE BRANCH', branch, 'empty = the repo default'),
      field('AGENTS', roles, 'roles this project may use'), field('MODEL CAP', cap), btn,
    );
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const out = await post(`/api/customers/${encodeURIComponent(c.id)}/projects`, {
          id: id.value.trim(), path: folder.value.trim(), name: name.value.trim(), base_branch: branch.value.trim(),
          allowed_roles: [...roles.querySelectorAll('input:checked')].map((x) => x.value), model_cap: cap.value,
        });
        B.setup = null;
        B.error = '';
        B.sel = `${c.id}/${out.project.id}`;
        saveSel(B.sel);
      } catch (err) {
        B.error = err.message;
      }
      await loadWorkspace();
      await loadBoard();
      render();
    });
    return f;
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
      main.append(emptyPanel('NO PROJECT', B.ws.board_writes
        ? 'Pick a project on the left, or add one with the + next to a customer. A project is a folder under your projects folder plus the agents it may use.'
        : 'Pick a project on the left, or add one with node _workspace.mjs project add.'));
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
    const plan = el('span', 'board-chip board-chip-plan', 'plan in chat: @po backlog, @pm assign');
    plan.title = 'In ' + ((window.AlbertBrand && window.AlbertBrand.name) || 'Amalia') + ' Chat, the Product Owner (@po) turns ideas into backlog cards and the Project Manager (@pm) assigns them to agents and starts them. @team asks both.';
    chips.append(plan);
    if ((roles.extra_gates || []).length) chips.append(el('span', 'board-chip', `gates: ${roles.extra_gates.join(', ')}`));
    if (background) {
      const floor = el('button', 'board-chip board-chip-btn', `floor: ${background.image || background.preset} (${background.source})`);
      floor.type = 'button';
      floor.title = 'Change floors and agent looks';
      floor.addEventListener('click', () => A.setView('looks'));
      chips.append(floor);
    }
    const integ = B.data.integrations;
    if (integ) {
      const on = ['github', 'clickup'].filter((k) => integ[k] && integ[k].enabled);
      const bad = on.some((k) => integ.last_sync && integ.last_sync[k] && integ.last_sync[k].ok === false);
      const ib = el('button', 'board-chip board-chip-btn' + (bad ? ' board-chip-warn' : ''), on.length ? `sync: ${on.join(' + ')}${bad ? ' (error)' : ''}` : 'connect GitHub / ClickUp');
      ib.type = 'button';
      ib.setAttribute('aria-expanded', String(!!B.integOpen));
      ib.title = 'Import GitHub issues or ClickUp tasks as backlog cards, and report progress back';
      ib.addEventListener('click', () => { B.integOpen = !B.integOpen; render(); });
      chips.append(ib);
    }
    // Requests the team can repeat: run one from CONFIG > PLAYBOOKS for this project.
    const pbBtn = el('button', 'board-chip board-chip-btn', 'run a playbook ›');
    pbBtn.type = 'button';
    pbBtn.title = 'Playbooks: requests you make again and again, saved as card templates';
    pbBtn.addEventListener('click', () => {
      try { localStorage.setItem('hc.config.playbook', `${B.sel}/`); } catch (e) { /* storage unavailable */ }
      A.setView('config', 'playbooks');
    });
    chips.append(pbBtn);
    head.append(chips);
    if (integ && B.integOpen) head.append(renderIntegrations(integ));
    // The team this project may staff, as they look in the world.
    if (window.AlbertLooks && window.AlbertLooks.ready) {
      const team = el('div', 'board-team');
      for (const r of roles.allowed_roles || []) {
        const who = el('span', 'board-team-member');
        who.title = r;
        // the team strip shows who is busy: working on an in-progress card, angry over a
        // blocked one, waiting on one that needs you, otherwise at rest
        const mine = board.cards.filter((c) => c.role === r);
        const mood = mine.some((c) => c.column === 'in_progress') ? 'working' : mine.some((c) => c.column === 'blocked') ? 'angry' : mine.some((c) => c.column === 'needs_you') ? 'waiting' : 'idle';
        who.append(window.AlbertLooks.avatar('loop-' + r, { size: 34, mood }), el('span', '', r));
        team.append(who);
      }
      head.append(team);
    }
    main.append(head);
    if (!board.cards.length) {
      main.append(el('p', 'board-hint board-start-hint', 'Empty board. Add a card with + in BACKLOG, or open the chat and write to the product team, for example: "@team we need a checkout page with card payments". The Product Owner writes the backlog and the Project Manager assigns it to agents.'));
    }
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
      const who = el('span', 'board-card-avatar' + (card.role ? '' : ' unassigned'));
      who.title = card.role ? `assigned to ${card.role}` : 'not assigned yet';
      if (card.kind === 'questions') {
        who.className = 'board-card-avatar';
        who.title = 'a todo for you from the Product Owner';
        who.append(window.AlbertLooks.avatar('loop-product-owner', { size: 26, mood: card.column === 'needs_you' ? 'waiting' : 'happy' }));
      } else if (card.role) who.append(window.AlbertLooks.avatar('loop-' + card.role, { size: 26, mood: cardMood(card) }));
      else who.append(el('span', 'board-card-noone', '?'));
      top.append(who);
    }
    top.append(el('span', 'board-card-id num', card.id));
    if (card.external) top.append(externalBadge(card.external));
    for (const pr of (card.prs || []).slice(-2)) top.append(prBadge(pr));
    if (card.initiator === 'schedule') top.append(el('span', 'board-tag t-sched', 'SCHEDULE'));
    if (card.initiator === 'event') top.append(el('span', 'board-tag t-event', 'EVENT'));
    if (card.kind === 'questions') top.append(el('span', 'board-tag t-todo', card.column === 'needs_you' ? 'TODO FOR YOU' : 'ANSWERED'));
    if (card.role) top.append(el('span', 'board-tag', card.role.toUpperCase()));
    if (card.model) top.append(el('span', 'board-tag t-model', card.model.toUpperCase()));
    k.append(top);
    k.append(el('div', 'board-card-title', card.title));
    if (card.labels && card.labels.length) {
      const labels = el('div', 'board-labels');
      for (const l of card.labels) if (!(card.playbook && l === 'playbook')) labels.append(el('span', 'board-label', l));
      if (card.playbook) labels.prepend(el('span', 'board-label board-label-pb', card.playbook));
      k.append(labels);
    }
    const deps = card.depends_on || [];
    if (deps.length) {
      const waiting = new Set(card.waiting_on || []);
      const d = el('div', 'board-deps');
      d.append(el('span', 'board-hint', 'after'));
      for (const id of deps) d.append(el('span', 'board-dep num' + (waiting.has(id) ? ' waiting' : ' met'), id));
      if (card.column === 'ready' && waiting.size) d.append(el('span', 'board-hint', 'waits'));
      k.append(d);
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
    // The latest word on the card: a planning change by the PO or PM, or the last note.
    const hist = (card.history || []).filter((h) => h.note && h.from === h.to);
    const lastPlan = hist[hist.length - 1];
    const lastNote = card.notes && card.notes.length ? card.notes[card.notes.length - 1] : null;
    const latest = lastPlan && (!lastNote || String(lastPlan.ts) >= String(lastNote.ts)) ? { by: lastPlan.by, text: lastPlan.note } : lastNote;
    // The documenter's pages, from the runner's "Published to the wiki" note: one link per page.
    const wikiNote = (card.notes || []).slice().reverse().find((x) => /^Published to the wiki:/.test(x.text || ''));
    if (wikiNote) {
      const w = el('div', 'board-wiki');
      w.append(el('span', 'board-note-by', 'WIKI'));
      for (const line of String(wikiNote.text).split('\n').slice(1)) {
        const m = /^(New|Updated): (.+) (https:\/\/\S+)$/.exec(line.trim());
        if (!m) continue;
        const a = el('a', 'board-wiki-link', (m[1] === 'New' ? '+ ' : '~ ') + m[2]);
        a.href = m[3];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.title = `${m[1]} page in the wiki`;
        a.addEventListener('click', (e) => e.stopPropagation());
        w.append(a);
      }
      k.append(w);
    }
    if (latest && latest !== wikiNote) {
      const n = el('div', 'board-note');
      n.append(el('span', 'board-note-by', PLANNERS[latest.by] || latest.by), document.createTextNode(' ' + latest.text));
      k.append(n);
    }
    k.title = card.goal || card.title;
    if (card.kind === 'questions' && window.AlbertTodo) {
      // A todo from the Product Owner: click to see its questions and answer them here.
      k.classList.add('editable', 'is-todo');
      k.addEventListener('click', (e) => {
        if (e.target.closest('.todo, button')) return;
        B.todoId = B.todoId === card.id ? null : card.id;
        render();
      });
      const open = (card.questions || []).filter((q) => q.answer == null).length;
      k.title = open ? 'Click to answer the Product Owner\'s questions' : 'Click to see the answers';
      if (!open) k.append(el('div', 'board-hint', card.dismissed ? 'Dismissed.' : 'Answered. Click to see the answers.'));
      return k;
    }
    const editable = B.ws.board_writes && human.has(card.column);
    if (editable) {
      k.classList.add('editable');
      k.addEventListener('click', (e) => {
        if (e.target.closest('.board-plan, button')) return;
        B.editId = B.editId === card.id ? null : card.id;
        render();
      });
      if (B.editId === card.id) k.append(renderPlanEditor(card));
    }
    return k;
  }

  // Assign a card to a role and model, order it, and say what it builds on. The same change
  // the Project Manager makes from the chat; the runtime enforces the project's roles.
  function renderPlanEditor(card) {
    const { roles, board } = B.data;
    const f = el('form', 'board-plan');
    const allowed = roles.allowed_roles || ROLE_LIST;
    const role = select([''].concat(allowed), 'role');
    role.firstChild.textContent = 'unassigned';
    role.value = card.role || '';
    const capIdx = TIER_LIST.indexOf(roles.model_cap || 'opus');
    const model = select([''].concat(TIER_LIST.slice(0, capIdx + 1)), 'model');
    model.firstChild.textContent = 'model: default';
    model.value = card.model || '';
    const prio = select(['1', '2', '3', '4', '5'], 'priority');
    prio.value = String(card.priority || 3);
    const deps = el('div', 'board-plan-deps');
    const others = board.cards.filter((c) => c.id !== card.id && (c.column !== 'done' || (card.depends_on || []).includes(c.id)));
    for (const o of others.slice(0, 40)) {
      const lab = el('label', 'board-role-opt');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = o.id;
      cb.checked = (card.depends_on || []).includes(o.id);
      lab.append(cb, el('span', 'num', o.id), el('span', 'board-plan-dep-title', o.title));
      deps.append(lab);
    }
    const save = el('button', 'board-form-go', 'SAVE');
    save.type = 'submit';
    const cancel = el('button', 'board-plan-cancel', 'CANCEL');
    cancel.type = 'button';
    cancel.addEventListener('click', () => { B.editId = null; render(); });
    const row = el('div', 'board-form-row');
    row.append(role, model, prio);
    f.append(row);
    if (others.length) f.append(el('span', 'board-field-label', 'AFTER (must be done first)'), deps);
    const btns = el('div', 'board-form-row');
    btns.append(save, cancel);
    f.append(btns);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await post(boardUrl(`cards/${encodeURIComponent(card.id)}`), {
          role: role.value || null, model: model.value || null, priority: Number(prio.value),
          depends_on: [...deps.querySelectorAll('input:checked')].map((x) => x.value),
        });
        B.editId = null;
        B.error = '';
      } catch (err) {
        B.error = err.message;
      }
      await loadBoard();
      render();
    });
    return f;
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
    const role = select(['', 'worker', 'designer', 'data-scientist', 'researcher', 'devops', 'documenter'], 'role');
    const model = select(['', 'haiku', 'sonnet', 'opus'], 'model');
    const prio = select(['3', '1', '2', '4', '5'], 'priority');
    const row = el('div', 'board-form-row');
    row.append(role, model, prio);
    // A documentation card: which kinds of wiki page to write. Shown only for the documenter.
    const DOC_KINDS = [['walkthrough', 'Screen walkthrough (with screenshots)'], ['feature', 'Feature guide'], ['faq', 'FAQ'], ['release-notes', 'Release notes'], ['process', 'Process analysis']];
    const kinds = el('div', 'board-doc-kinds');
    kinds.hidden = true;
    for (const [k, label] of DOC_KINDS) {
      const l = el('label', 'board-doc-kind');
      const c = el('input');
      c.type = 'checkbox';
      c.value = k;
      c.checked = k === 'walkthrough' || k === 'feature';
      l.append(c, document.createTextNode(' ' + label));
      kinds.append(l);
    }
    role.addEventListener('change', () => {
      kinds.hidden = role.value !== 'documenter';
      if (!kinds.hidden && !goal.value) goal.placeholder = 'What to document, for whom: e.g. guest checkout for the support team';
    });
    const btn = el('button', 'board-form-go', 'ADD TO ' + (COLUMN_LABEL[col] || col));
    btn.type = 'submit';
    f.append(title, goal, crit, row, kinds, btn);
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const docKinds = role.value === 'documenter' ? [...kinds.querySelectorAll('input:checked')].map((c) => c.value) : [];
        const docLine = docKinds.length ? `\n\nWiki pages to write or update: ${docKinds.join(', ')}. Audience: business users. Published to the project's wiki when this card is done.` : '';
        await post(boardUrl('cards'), {
          title: title.value, goal: (goal.value || title.value) + docLine, success_criteria: crit.value,
          role: role.value || undefined, model: model.value || undefined, priority: Number(prio.value), column: col,
          ...(docKinds.length ? { labels: ['docs', ...docKinds] } : {}),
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

  // A link back to the issue or task a card came from. Only https links are rendered: the URL
  // came from another system and must not become a javascript: link.
  // A pull request the card's runs opened, as the runner's watcher last saw it on GitHub.
  function prBadge(pr) {
    const word = pr.state === 'merged' ? 'MERGED' : pr.state === 'closed' ? 'CLOSED' : pr.checks === 'failure' ? 'CI FAIL' : pr.checks === 'pending' ? 'CI ...' : pr.checks === 'success' ? 'CI OK' : 'OPEN';
    const tone = pr.state === 'merged' ? 't-pr-ok' : pr.state === 'closed' ? 't-pr-dim' : pr.checks === 'failure' ? 't-pr-bad' : pr.checks === 'success' ? 't-pr-ok' : 't-pr-wait';
    const url = /^https:\/\//.test(String(pr.url || '')) ? pr.url : null;
    const b = el(url ? 'a' : 'span', `board-tag t-pr ${tone}`, `PR #${pr.number} ${word}`);
    if (url) {
      b.href = url;
      b.target = '_blank';
      b.rel = 'noopener noreferrer';
    }
    b.title = `${pr.title || 'pull request'}: ${pr.branch} -> ${pr.base}${(pr.failed_checks || []).length ? `; failed: ${pr.failed_checks.join(', ')}` : ''}`;
    return b;
  }

  function externalBadge(ext) {
    const label = ext.source === 'github' ? `GH ${String(ext.ref || '').split('#')[1] ? '#' + String(ext.ref).split('#')[1] : ''}` : 'CLICKUP';
    const url = /^https:\/\//.test(String(ext.url || '')) ? ext.url : null;
    const b = el(url ? 'a' : 'span', `board-tag t-ext t-${ext.source}`, label.trim());
    if (url) {
      b.href = url;
      b.target = '_blank';
      b.rel = 'noopener noreferrer';
    }
    b.title = `${ext.source === 'github' ? 'GitHub issue' : 'ClickUp task'} ${ext.ref || ''}${ext.done_noted ? ', told it is done' : ext.started_noted ? ', told it started' : ''}`;
    return b;
  }

  const INTEG_FIELDS = {
    github: [['enabled', 'bool', 'Sync this project with GitHub'], ['repository', 'text', 'owner/name'], ['labels', 'list', 'labels to import, e.g. albert'],
      ['write_back', 'bool', 'Comment on the issue as the card moves'], ['close_on_done', 'bool', 'Close the issue when the card is done']],
    clickup: [['enabled', 'bool', 'Sync this project with ClickUp'], ['list_id', 'text', 'list id (from the list URL)'], ['tags', 'list', 'tags to import, e.g. albert'],
      ['write_back', 'bool', 'Comment on the task as the card moves'], ['done_status', 'text', 'status to set when done, e.g. complete']],
  };

  function syncLine(r) {
    if (!r) return 'never synced';
    const when = new Date(r.at).toLocaleString();
    if (!r.ok) return `last sync ${when}: ${r.error}`;
    return `last sync ${when}: imported ${r.imported || 0}, wrote back ${r.written || 0}${r.note ? `. ${r.note}` : ''}`;
  }

  function renderIntegrations(integ) {
    const p = el('div', 'panel board-integ');
    p.append(el('i', 'c4'));
    const writable = !!B.ws.board_writes;
    B.integDraft = B.integDraft || {};
    for (const kind of ['github', 'clickup']) {
      const conf = integ[kind] || {};
      const draft = (B.integDraft[kind] = B.integDraft[kind] || {});
      const f = el('form', 'board-integ-kind');
      f.append(el('div', 'board-integ-title', kind === 'github' ? 'GITHUB ISSUES' : 'CLICKUP TASKS'));
      for (const [field, type, label] of INTEG_FIELDS[kind]) {
        const row = el('label', 'board-integ-row' + (type === 'bool' ? ' bool' : ''));
        const cur = field in draft ? draft[field] : conf[field];
        let input;
        if (type === 'bool') {
          input = el('input');
          input.type = 'checkbox';
          input.checked = !!cur;
          input.addEventListener('change', () => { draft[field] = input.checked; });
          row.append(input, el('span', '', label));
        } else {
          input = el('input');
          input.type = 'text';
          input.value = type === 'list' ? (Array.isArray(cur) ? cur.join(', ') : String(cur || '')) : String(cur || '');
          input.placeholder = label;
          input.addEventListener('input', () => { draft[field] = input.value; });
          row.append(el('span', 'board-integ-label', field.replace('_', ' ')), input);
        }
        input.disabled = !writable;
        input.setAttribute('aria-label', `${kind} ${field.replace('_', ' ')}`);
        f.append(row);
      }
      const r = integ.last_sync && integ.last_sync[kind];
      f.append(el('div', 'board-hint board-integ-status' + (r && r.ok === false ? ' bad' : ''), conf.enabled ? syncLine(r) : 'off'));
      if (writable) {
        const save = el('button', 'board-form-go', 'SAVE');
        save.type = 'submit';
        f.append(save);
        f.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await post(boardUrl(`integrations/${kind}`), draft);
            B.integDraft[kind] = {};
            B.error = '';
          } catch (err) {
            B.error = err.message;
          }
          await loadBoard();
          render();
        });
      }
      p.append(f);
    }
    const foot = el('div', 'board-integ-foot');
    foot.append(el('p', 'board-hint', 'The runner does the syncing with GH_TOKEN and CLICKUP_TOKEN from its environment (.env); tokens are never stored on the board. Issues and tasks arrive in BACKLOG as event cards: their text is treated as untrusted, and their runs cannot merge or deploy unless the project allows it.'));
    if (writable) {
      const now = el('button', 'board-form-go', 'SYNC NOW');
      now.type = 'button';
      now.title = 'Ask the runner to sync on its next tick';
      now.addEventListener('click', async () => {
        try {
          await post(boardUrl('integrations/sync'), {});
          B.error = '';
          B.integNote = 'asked the runner to sync on its next tick';
        } catch (err) {
          B.error = err.message;
        }
        await loadBoard();
        render();
      });
      foot.append(now);
      if (B.integNote) foot.append(el('span', 'board-hint', B.integNote));
    }
    p.append(foot);
    return p;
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
      // An answer being typed in a todo must not be wiped by a background refresh.
      if (B.todoId && window.AlbertTodo && window.AlbertTodo.typing()) return;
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
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && B.todoId && A.state.view === 'board') {
      B.todoId = null;
      render();
    }
  });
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
    // Home's project tiles open the board on that project.
    select(customer, project) {
      B.sel = `${customer}/${project}`;
      saveSel(B.sel);
    },
  };
})();
