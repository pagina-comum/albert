// Albert Console :: HOME view. The first screen: what needs you, who is working and on what,
// every customer and project at a glance, spend, alerts, what comes next, and two-way traffic:
// instructions to Albert (typed here or emailed) and notifications from it (here and by
// email). Everything comes from /api/home (harness/runtime/_home.mjs).
//
// Writes go through the console's board-write guard (--allow-board-writes plus the
// X-Albert-Board header). The console never sends email: settings and a TEST button are
// stored here, and the runner, which holds the SMTP and IMAP credentials, does the sending.
// Renders with DOM nodes and textContent only; nothing from the API becomes HTML.
(function () {
  'use strict';

  // The visible name and subject tag (ALBERT_BRAND_NAME on the server, via /brand.js).
  const BRAND_NAME = (window.AlbertBrand && window.AlbertBrand.name) || 'Amalia';
  const BRAND_TAG = (window.AlbertBrand && window.AlbertBrand.tag) || 'albert';
  // allowed_hours is stored as {start, end, days:[0..6], 0 = Sunday} so the dispatcher
  // can compare it directly; people read it as "07:00-23:00 Mon-Fri".
  const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function fmtHours(h) {
    if (!h || typeof h !== 'object') return String(h || '');
    const span = `${h.start || '00:00'}-${h.end || '24:00'}`;
    const d = Array.isArray(h.days) ? h.days.slice().sort((a, b) => a - b) : [];
    if (!d.length || d.length === 7) return span;
    const run = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
    return `${span} ${run ? `${DAY[d[0]]}-${DAY[d[d.length - 1]]}` : d.map((x) => DAY[x]).join(',')}`;
  }
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON, fmtRel } = A;
  const H = { data: null, error: '', msg: '', msgErr: false, answering: null, settingsOpen: false, draft: null, form: { text: '', target: '', action: 'backlog', card: '' } };
  const root = () => document.getElementById('view-home');

  const money = (x) => (x >= 100 ? `$${Math.round(x).toLocaleString()}` : `$${(x || 0).toFixed(2)}`);
  function tok(n) {
    n = n || 0;
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
    return String(n);
  }
  const rel = (iso) => (iso ? fmtRel(Date.parse(iso)) : '');
  const COLS = [
    ['needs_you', 'needs you'], ['in_progress', 'in progress'], ['review', 'review'], ['ready', 'ready'],
    ['backlog', 'backlog'], ['blocked', 'blocked'], ['done', 'done'],
  ];
  const KIND = {
    needs_you: 'NEEDS YOU', card_done: 'DONE', card_blocked: 'BLOCKED', sleeping: 'LIMIT', budget: 'BUDGET',
    sync_error: 'SYNC', instruction: 'INSTRUCTION', digest: 'DIGEST', test: 'TEST', pr_opened: 'PR', ci_failed: 'CI FAILED', pr_merged: 'MERGED', agent_fail: 'AGENT FAIL',
  };

  async function load() {
    try {
      H.data = await fetchJSON('/api/home');
      H.error = '';
    } catch (e) {
      H.error = e.message;
    }
    try { H.mem = await fetchJSON('/api/memory'); } catch (e) { H.mem = null; }
    try { H.pb = await fetchJSON('/api/playbooks'); } catch (e) { H.pb = null; }
  }

  async function show() {
    await load();
    render();
  }

  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Albert-Board': '1' }, body: JSON.stringify(body || {}) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    return out;
  }

  function say(text, isErr = false) {
    H.msg = text;
    H.msgErr = isErr;
  }

  async function act(fn, okText) {
    try {
      const out = await fn();
      say(typeof okText === 'function' ? okText(out) : okText);
    } catch (e) {
      say(e.message, true);
    }
    await load();
    render();
  }

  const openBoard = (c, p) => {
    if (window.AlbertViews && window.AlbertViews.board && window.AlbertViews.board.select) window.AlbertViews.board.select(c, p);
    A.setView('board');
  };
  const openTrace = (runId) => {
    if (window.AlbertViews && window.AlbertViews.trace) window.AlbertViews.trace.select(runId);
    A.setView('trace');
  };

  function panel(cls, title, extra) {
    const p = el('section', `panel home-panel ${cls}`);
    p.append(el('i', 'c4'));
    const head = el('div', 'home-panel-head');
    head.append(el('h3', 'section-title', title));
    if (extra) head.append(extra);
    p.append(head);
    return p;
  }

  function empty(text) {
    return el('p', 'board-hint home-empty', text);
  }

  function avatar(agent, size, mood, key) {
    if (!window.AlbertLooks || !window.AlbertLooks.ready || !agent || agent === 'controller') return null;
    return window.AlbertLooks.avatar(agent, { size, mood, key });
  }
  // A run's crew wears the run's state: typing while it runs, a question mark at a checkpoint,
  // asleep while it waits for a usage limit to reset.
  const RUN_MOOD = { running: 'working', checkpoint: 'waiting', awaiting_deploy_approval: 'waiting', sleeping: 'sleeping' };

  /* ---------------- tiles ---------------- */

  function kpi(label, value, sub, tone, onClick) {
    const t = el(onClick ? 'button' : 'div', `panel home-kpi${tone ? ' ' + tone : ''}`);
    if (onClick) {
      t.type = 'button';
      t.addEventListener('click', onClick);
    }
    t.append(el('i', 'c4'), el('div', 'cost-kpi-label', label), el('div', 'cost-kpi-value num', value), el('div', 'cost-kpi-sub', sub));
    return t;
  }

  // Seven days of spend as a small bar strip under the tile: one series, no axis, the tile
  // carries the number; the title gives each day's value for anyone who hovers.
  function spark(daily) {
    const days = (daily || []).slice(-7);
    const box = el('div', 'home-spark');
    box.setAttribute('aria-hidden', 'true');
    const max = Math.max(0.01, ...days.map((d) => d.cost));
    for (const d of days) {
      const b = el('i', 'home-spark-bar');
      b.style.height = `${Math.max(2, Math.round((d.cost / max) * 26))}px`;
      b.title = `${d.day}: ${money(d.cost)}`;
      box.append(b);
    }
    return box;
  }

  function tiles(d) {
    const t = d.totals;
    const row = el('div', 'home-kpis');
    const oldest = d.needs_you[0];
    row.append(
      kpi('NEEDS YOU', String(t.needs_you), oldest ? `oldest ${rel(oldest.since)}` : 'nothing waiting', t.needs_you ? 'tone-gold' : '',
        t.needs_you ? () => document.getElementById('home-needs')?.scrollIntoView({ behavior: 'smooth' }) : null),
      kpi('WORKING NOW', String(t.agents_working), `${t.running_runs} running, ${t.waiting_runs} waiting, ${t.sleeping_runs} sleeping`, t.running_runs ? 'tone-cyan' : ''),
      kpi('READY TO START', String(t.ready), `${t.backlog} in backlog, ${t.in_progress} in progress`),
      kpi('DONE THIS WEEK', String(t.done_week), `${t.blocked} blocked`, t.blocked ? 'tone-red' : ''),
      kpi('SPEND TODAY', money(d.spend.today.cost), `${tok(d.spend.today.tokens)} tokens`, '', () => A.setView('costs')),
    );
    const week = kpi('LAST 7 DAYS', money(d.spend.week.cost), `${tok(d.spend.week.tokens)} tokens`, '', () => A.setView('costs'));
    week.append(spark(d.spend.daily));
    row.append(week);
    return row;
  }

  /* ---------------- needs you ---------------- */

  function needsYou(d) {
    const p = panel('home-needs', `// NEEDS YOU  (${d.needs_you.length})`);
    p.id = 'home-needs';
    if (!d.needs_you.length) p.append(empty('Nothing is waiting for you.'));
    for (const n of d.needs_you) {
      const row = el('div', 'home-need');
      const top = el('div', 'home-need-top');
      const isTodo = n.kind === 'questions';
      const av = avatar(isTodo ? 'loop-product-owner' : n.role ? `loop-${n.role}` : null, 30, 'waiting');
      if (av) top.append(av);
      if (isTodo) top.append(el('span', 'pill p-run', 'TODO FOR YOU'));
      top.append(el('span', 'pill p-gold', n.card), el('b', 'home-need-title', n.title));
      top.append(el('span', 'board-hint', `${n.customer_name} / ${n.project_name}${n.since ? `, ${rel(n.since)}` : ''}`));
      row.append(top);
      if (isTodo && window.AlbertTodo) {
        // A todo from the Product Owner: its questions, answered right here.
        const open = (n.questions || []).filter((q) => q.answer == null).length;
        row.append(el('div', 'home-ask', `The Product Owner has ${open} question${open === 1 ? '' : 's'} for you before it plans this.`));
        row.append(window.AlbertTodo.form(n, { writable: d.writable, done: (m, err) => { say(m, err); load().then(render); } }));
        const t2 = el('div', 'home-need-tools');
        const ob = el('button', 'board-chip board-chip-btn', 'OPEN BOARD');
        ob.type = 'button';
        ob.addEventListener('click', () => openBoard(n.customer, n.project));
        t2.append(ob);
        row.append(t2);
        p.append(row);
        continue;
      }
      row.append(el('div', 'home-ask', n.ask || 'The run did not say what it needs; open the card.'));
      const tools = el('div', 'home-need-tools');
      const k = `${n.customer}/${n.project}/${n.card}`;
      const ans = el('button', 'board-chip board-chip-btn', H.answering === k ? 'CANCEL' : 'ANSWER');
      ans.type = 'button';
      ans.disabled = !d.writable;
      ans.title = d.writable ? 'Write an answer: it goes on the card and to the run' : 'Start the console with --allow-board-writes to answer here';
      ans.addEventListener('click', () => {
        H.answering = H.answering === k ? null : k;
        render();
      });
      const open = el('button', 'board-chip board-chip-btn', 'OPEN BOARD');
      open.type = 'button';
      open.addEventListener('click', () => openBoard(n.customer, n.project));
      tools.append(ans, open);
      if (n.run_id) {
        const tr = el('button', 'board-chip board-chip-btn', 'TRACE');
        tr.type = 'button';
        tr.addEventListener('click', () => openTrace(n.run_id));
        tools.append(tr);
      }
      row.append(tools);
      if (H.answering === k) {
        const f = el('form', 'home-answer');
        const ta = el('textarea');
        ta.rows = 3;
        ta.required = true;
        ta.maxLength = 4000;
        ta.placeholder = n.run_status === 'checkpoint' ? 'Your answer. The run resumes when the runner delivers it.' : 'Your answer. It is kept on the card and handed to the run.';
        ta.setAttribute('aria-label', `Answer for ${n.card}`);
        const go = el('button', 'board-form-go', 'SEND ANSWER');
        go.type = 'submit';
        f.append(ta, go);
        f.addEventListener('submit', (e) => {
          e.preventDefault();
          const text = ta.value.trim();
          if (!text) return;
          H.answering = null;
          act(() => post('/api/instructions', { text, action: 'answer', customer: n.customer, project: n.project, card: n.card }), (o) => o.result.result || 'Answer saved');
        });
        row.append(f);
        setTimeout(() => ta.focus(), 0);
      }
      p.append(row);
    }
    return p;
  }

  /* ---------------- working ---------------- */

  function working(d) {
    const p = panel('home-working', `// WORKING NOW  (${d.working.length} run${d.working.length === 1 ? '' : 's'})`);
    if (!d.working.length) p.append(empty('No run is active. Cards in READY start on the dispatcher\'s next tick.'));
    for (const w of d.working) {
      const row = el('button', 'home-work');
      row.type = 'button';
      row.title = 'Open this run in the trace view';
      row.addEventListener('click', () => openTrace(w.run_id));
      const head = el('div', 'home-work-head');
      const tone = w.status === 'running' ? 'p-run' : w.status === 'sleeping' ? 'p-dim' : 'p-gold';
      head.append(el('span', `pill ${tone}`, w.status.toUpperCase()));
      head.append(el('b', '', w.title || w.run_id));
      head.append(el('span', 'board-hint', [w.customer && `${w.customer}/${w.project}`, w.card, w.iteration != null ? `iteration ${w.iteration}` : null, `${tok(w.tokens)} tok`].filter(Boolean).join('  ·  ')));
      row.append(head);
      const crew = el('div', 'home-crew');
      const mood = RUN_MOOD[w.status] || 'idle';
      for (const a of w.actors) {
        const chip = el('span', 'home-crew-chip');
        const av = avatar(a, 24, mood, `home:${w.run_id}:${a}`);
        if (av) chip.append(av);
        chip.append(el('span', '', a.replace(/^loop-/, '')));
        crew.append(chip);
      }
      // Nobody on a span (asleep or at a checkpoint): the card's agent shows how it waits.
      if (!w.actors.length && w.role) {
        const av = avatar(`loop-${w.role}`, 28, mood);
        if (av) crew.append(av);
      }
      if (!w.actors.length) crew.append(el('span', 'board-hint', w.status === 'sleeping' ? `sleeping until ${w.sleeping_until ? w.sleeping_until.slice(11, 16) + ' UTC' : 'the limit resets'}` : w.status === 'checkpoint' ? 'paused at a checkpoint: waiting for you' : 'between wakes'));
      row.append(crew);
      if (w.doing) row.append(el('div', 'home-doing', w.doing));
      if (w.thought) row.append(el('div', 'home-thought', `"${w.thought}"`));
      p.append(row);
    }
    return p;
  }

  /* ---------------- customers and projects ---------------- */

  function colChips(counts) {
    const box = el('div', 'home-cols');
    let any = false;
    for (const [k, label] of COLS) {
      const n = counts[k] || 0;
      if (!n) continue;
      any = true;
      const c = el('span', `home-col c-${k}`);
      c.append(el('i', ''), el('span', 'num', String(n)), el('span', '', label));
      box.append(c);
    }
    if (!any) box.append(el('span', 'board-hint', 'no cards yet'));
    return box;
  }

  function budgetLine(spent, budget) {
    const w = el('div', 'home-budget');
    if (!budget) {
      w.append(el('span', 'board-hint num', `${money(spent)} this week, no budget`));
      return w;
    }
    const k = spent / budget;
    const track = el('div', 'cost-track');
    const fill = el('div', 'cost-fill' + (k >= 1 ? ' over' : k >= 0.8 ? ' near' : ''));
    fill.style.width = `${Math.min(100, Math.round(k * 100))}%`;
    track.append(fill);
    w.append(track, el('span', 'cost-budget-label num', `${money(spent)} of ${money(budget)}`));
    if (k >= 1) w.append(el('span', 'cost-status over', '! OVER'));
    else if (k >= 0.8) w.append(el('span', 'cost-status near', 'NEAR'));
    return w;
  }

  function customers(d) {
    const p = panel('home-customers', `// CUSTOMERS AND PROJECTS  (${d.totals.customers} / ${d.totals.projects})`);
    if (!d.customers.length) p.append(empty('No customers yet. Add one on the BOARD (+ CUSTOMER).'));
    for (const c of d.customers) {
      const block = el('div', 'home-cust');
      const head = el('div', 'home-cust-head');
      head.append(el('b', '', c.name));
      if (c.paused) head.append(el('span', 'pill p-err', 'PAUSED'));
      head.append(el('span', 'board-hint num', `${money(c.week.cost)} this week${c.budget.week_cost ? ` of ${money(c.budget.week_cost)}` : ''}  ·  ${tok(c.week.tokens)} tok`));
      if (c.allowed_hours) head.append(el('span', 'board-hint', `hours ${fmtHours(c.allowed_hours)}${c.timezone ? ` ${c.timezone}` : ''}`));
      block.append(head);
      const grid = el('div', 'home-projects');
      for (const pr of c.projects) {
        const tile = el('button', 'home-proj' + (pr.paused ? ' paused' : ''));
        tile.type = 'button';
        tile.title = `Open the ${pr.name} board`;
        tile.addEventListener('click', () => openBoard(c.id, pr.id));
        if (window.AlbertLooks && pr.background) window.AlbertLooks.applyFloor(tile, pr.background);
        const top = el('div', 'home-proj-top');
        top.append(el('b', '', pr.name));
        if (pr.paused) top.append(el('span', 'pill p-err', 'PAUSED'));
        for (const [k, v] of Object.entries(pr.integrations || {})) {
          const label = k === 'github' ? 'GH' : 'CU';
          top.append(el('span', `pill ${v.ok === false ? 'p-err' : v.ok ? 'p-ok' : 'p-dim'}`, v.ok === false ? `${label} !` : label));
        }
        tile.append(top, colChips(pr.counts));
        tile.append(budgetLine(pr.week.cost, pr.budget.week_cost));
        if (pr.budget.week_tokens) tile.append(el('div', 'board-hint num', `${tok(pr.week.tokens)} of ${tok(pr.budget.week_tokens)} tokens`));
        grid.append(tile);
      }
      block.append(grid);
      p.append(block);
    }
    return p;
  }

  /* ---------------- instruct ---------------- */

  function projectOptions(d, sel) {
    const s = el('select');
    s.append(new Option('choose a project', ''));
    for (const c of d.customers) {
      const g = document.createElement('optgroup');
      g.label = c.name;
      for (const p of c.projects) g.append(new Option(p.name, `${c.id}/${p.id}`));
      s.append(g);
    }
    s.value = sel || '';
    return s;
  }

  function instruct(d) {
    const p = panel('home-instruct', `// INSTRUCT ${BRAND_NAME.toUpperCase()}`);
    const f = el('form', 'home-form');
    const ta = el('textarea');
    ta.rows = 4;
    ta.maxLength = 4000;
    ta.placeholder = H.form.action === 'po'
      ? 'Tell the Product Owner what you want. It writes the backlog, or sends you a todo with its questions.'
      : 'What should happen? The first line becomes the card title.';
    ta.value = H.form.text;
    ta.setAttribute('aria-label', 'Instruction');
    ta.addEventListener('input', () => { H.form.text = ta.value; });
    const target = projectOptions(d, H.form.target);
    target.setAttribute('aria-label', 'Project');
    target.addEventListener('change', () => { H.form.target = target.value; render(); });
    const action = el('select');
    action.setAttribute('aria-label', 'What to do with it');
    for (const [v, label] of [['po', 'ask the Product Owner to plan it'], ['backlog', 'add to BACKLOG (plan later)'], ['ready', 'start now (READY)'], ['steer', 'steer a running card']]) action.append(new Option(label, v));
    action.value = H.form.action;
    action.addEventListener('change', () => { H.form.action = action.value; render(); });
    f.append(ta);
    const row = el('div', 'home-form-row');
    row.append(target, action);
    f.append(row);
    let cardSel = null;
    let askFirst = null;
    if (H.form.action === 'po') {
      // "Ask me first": the product owner answers with a todo of questions and its
      // orientation instead of cards; your answers then go back to it.
      const lab = el('label', 'home-check');
      askFirst = el('input');
      askFirst.type = 'checkbox';
      askFirst.checked = !!H.form.askFirst;
      askFirst.addEventListener('change', () => { H.form.askFirst = askFirst.checked; });
      lab.append(askFirst, el('span', '', 'Ask me questions first (a todo for me with questions and orientation)'));
      f.append(lab);
    }
    if (H.form.action === 'steer') {
      cardSel = el('select');
      cardSel.setAttribute('aria-label', 'Running card');
      const [c, pr] = (H.form.target || '/').split('/');
      const runs = d.working.filter((w) => w.card && (!H.form.target || (w.customer === c && w.project === pr)));
      cardSel.append(new Option(runs.length ? 'choose the running card' : 'no running card here', ''));
      for (const w of runs) cardSel.append(new Option(`${w.card} ${w.title || ''}`.slice(0, 60), `${w.customer}/${w.project}/${w.card}`));
      cardSel.value = H.form.card;
      cardSel.addEventListener('change', () => { H.form.card = cardSel.value; });
      f.append(cardSel);
    }
    const go = el('button', 'board-form-go', 'SEND');
    go.type = 'submit';
    go.disabled = !d.writable;
    f.append(go);
    if (!d.writable) f.append(el('p', 'board-hint', 'Read-only console: start it with --allow-board-writes to send instructions.'));
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return say('Write the instruction first.', true) || render();
      let body;
      if (H.form.action === 'steer') {
        const [c, pr, card] = (cardSel && cardSel.value ? cardSel.value : '').split('/');
        if (!card) return say('Choose the running card to steer.', true) || render();
        body = { text, action: 'steer', customer: c, project: pr, card };
      } else {
        const [c, pr] = (target.value || '').split('/');
        if (!pr) return say('Choose a project.', true) || render();
        body = { text, action: H.form.action, customer: c, project: pr };
        if (H.form.action === 'po') body.mode = askFirst && askFirst.checked ? 'questions' : 'auto';
      }
      H.form.text = '';
      act(() => post('/api/instructions', body), (o) => o.result.result || 'Sent');
    });
    p.append(f);
    const mail = d.dispatcher && d.dispatcher.mail;
    const inbound = d.notifications.settings.inbound;
    if (inbound.enabled && mail && mail.imap) {
      p.append(el('p', 'board-hint', `You can also email ${mail.inbox || mail.from || `the ${BRAND_NAME} mailbox`}. Put [${BRAND_TAG} customer/project] in the subject to name the project; emails wait below until you accept them. Replies to a notification answer that card directly.`));
    }
    return p;
  }

  function pending(d) {
    const items = d.instructions.recent.filter((i) => i.status === 'pending');
    if (!items.length) return null;
    const p = panel('home-pending', `// WAITING FOR APPROVAL  (${items.length})`);
    p.append(el('p', 'board-hint', 'Instructions that arrived by email. Senders can be forged, so nothing happens until you accept.'));
    for (const it of items) {
      const box = el('div', 'home-pend');
      box.append(el('div', 'home-pend-from', `${it.from}  ·  ${rel(it.ts)}`));
      if (it.subject) box.append(el('b', '', it.subject));
      box.append(el('div', 'home-pend-text', it.text.slice(0, 600)));
      if (it.result) box.append(el('div', 'board-error', it.result));
      const row = el('div', 'home-form-row');
      const target = projectOptions(d, it.target.customer && it.target.project ? `${it.target.customer}/${it.target.project}` : '');
      target.setAttribute('aria-label', 'Project for this instruction');
      const action = el('select');
      action.setAttribute('aria-label', 'Action');
      for (const [v, label] of [['backlog', 'to BACKLOG'], ['ready', 'start now']]) action.append(new Option(label, v));
      const ok = el('button', 'board-form-go', 'ACCEPT');
      ok.type = 'button';
      ok.disabled = !d.writable;
      ok.addEventListener('click', () => {
        const [c, pr] = (target.value || '').split('/');
        if (!pr) return say('Choose a project for the instruction.', true) || render();
        act(() => post(`/api/instructions/${encodeURIComponent(it.id)}/accept`, { customer: c, project: pr, action: action.value }), (o) => o.result.result || 'Accepted');
      });
      const no = el('button', 'board-chip board-chip-btn', 'REJECT');
      no.type = 'button';
      no.disabled = !d.writable;
      no.addEventListener('click', () => act(() => post(`/api/instructions/${encodeURIComponent(it.id)}/reject`, { reason: 'rejected on Home' }), 'Rejected'));
      row.append(target, action, ok, no);
      box.append(row);
      p.append(box);
    }
    return p;
  }

  /* ---------------- memory proposals ---------------- */

  // What finished cards proposed for the project memory: keep, drop, or edit in CONFIG.
  function memoryWaiting(d) {
    const m = H.mem;
    if (!m || !m.available || !m.proposals.length) return null;
    const items = m.proposals.slice(0, 6);
    const more = el('button', 'board-chip board-chip-btn', 'ALL MEMORY');
    more.type = 'button';
    more.addEventListener('click', () => A.setView('config', 'memory'));
    const p = panel('home-memory', `// MEMORY TO REVIEW  (${m.proposals.length})`, more);
    p.append(el('p', 'board-hint', 'What finished cards say the team should remember. Kept entries go into every run of the project.'));
    for (const x of items) {
      const e = x.entry;
      const box = el('div', `mem-card mkb-${e.kind}`);
      const head = el('div', 'mem-card-head');
      head.append(el('span', `mem-kind mk-${e.kind}`, e.kind.toUpperCase()), el('span', 'mem-id', `${x.customer}${x.project ? '/' + x.project : ''} · ${e.id}${e.card ? ' · from ' + e.card : ''} · ${rel(e.created)}`));
      box.append(head, el('p', 'mem-text', e.text));
      if (e.evidence) box.append(el('p', 'mem-evidence', `evidence: ${e.evidence}`));
      const url = x.project ? `/api/customers/${encodeURIComponent(x.customer)}/projects/${encodeURIComponent(x.project)}/memory` : `/api/customers/${encodeURIComponent(x.customer)}/memory`;
      const acts = el('div', 'mem-acts');
      const keep = el('button', 'board-chip mem-go', 'KEEP');
      keep.type = 'button';
      keep.disabled = !d.writable;
      keep.addEventListener('click', () => act(() => post(url, { action: 'keep', id: e.id }), `${e.id} kept: runs of ${x.project || x.customer} get it`));
      const edit = el('button', 'board-chip', 'EDIT');
      edit.type = 'button';
      edit.addEventListener('click', () => A.setView('config', 'memory'));
      const drop = el('button', 'board-chip mem-no', 'DROP');
      drop.type = 'button';
      drop.disabled = !d.writable;
      drop.addEventListener('click', () => act(() => post(url, { action: 'drop', id: e.id }), `${e.id} dropped`));
      acts.append(keep, edit, drop);
      box.append(acts);
      p.append(box);
    }
    if (m.proposals.length > items.length) p.append(el('p', 'board-hint', `${m.proposals.length - items.length} more in CONFIG > MEMORY.`));
    return p;
  }

  /* ---------------- playbook proposals ---------------- */

  // Playbooks the team drafted from requests you repeated: keep, edit in CONFIG, or dismiss.
  function playbooksWaiting(d) {
    const m = H.pb;
    if (!m || !m.available || !m.proposals.length) return null;
    const items = m.proposals.slice(0, 4);
    const more = el('button', 'board-chip board-chip-btn', 'ALL PLAYBOOKS');
    more.type = 'button';
    more.addEventListener('click', () => A.setView('config', 'playbooks'));
    const p = panel('home-playbooks', `// PLAYBOOKS TO REVIEW  (${m.proposals.length})`, more);
    p.append(el('p', 'board-hint', 'You asked for the same kind of work several times. Keep a playbook to run it again with one click; nothing runs until you do.'));
    for (const x of items) {
      const pb = x.playbook;
      const box = el('div', 'mem-card pb-card');
      const head = el('div', 'mem-card-head');
      head.append(el('span', 'mem-kind pb-kind', 'PLAYBOOK'), el('span', 'mem-id', `${x.customer}/${x.project} · ${pb.id} · ${rel(pb.created_at)}`));
      box.append(head, el('p', 'pb-name', pb.name));
      if (pb.description) box.append(el('p', 'mem-text', pb.description));
      box.append(el('p', 'pb-template', pb.title));
      const ev = pb.evidence || {};
      box.append(el('p', 'mem-evidence', `${(ev.cards || []).length ? `from ${ev.cards.join(', ')}` : ''}${ev.drafted_by ? ` · drafted by ${ev.drafted_by}` : ''}`));
      const url = `/api/customers/${encodeURIComponent(x.customer)}/projects/${encodeURIComponent(x.project)}/playbooks`;
      const acts = el('div', 'mem-acts');
      const keep = el('button', 'board-chip mem-go', 'KEEP');
      keep.type = 'button';
      keep.disabled = !d.writable;
      keep.addEventListener('click', () => act(() => post(url, { action: 'keep', id: pb.id }), `${pb.id} kept: run it from CONFIG > PLAYBOOKS or the board`));
      const edit = el('button', 'board-chip', 'EDIT');
      edit.type = 'button';
      edit.addEventListener('click', () => { try { localStorage.setItem('hc.config.playbook', `${x.customer}/${x.project}/${pb.id}`); } catch (e) { /* storage unavailable */ } A.setView('config', 'playbooks'); });
      const drop = el('button', 'board-chip mem-no', 'DISMISS');
      drop.type = 'button';
      drop.disabled = !d.writable;
      drop.addEventListener('click', () => act(() => post(url, { action: 'dismiss', id: pb.id }), `${pb.id} dismissed: the team will not propose it again`));
      acts.append(keep, edit, drop);
      box.append(acts);
      p.append(box);
    }
    if (m.proposals.length > items.length) p.append(el('p', 'board-hint', `${m.proposals.length - items.length} more in CONFIG > PLAYBOOKS.`));
    return p;
  }

  /* ---------------- alerts, next ---------------- */

  function alerts(d) {
    const p = panel('home-alerts', '// ATTENTION');
    if (!d.alerts.length) p.append(empty('All clear: dispatcher up, no limits, budgets and syncs fine.'));
    for (const a of d.alerts.slice(0, 12)) {
      const row = el('div', `home-alert lvl-${a.level}`);
      row.append(el('span', 'home-alert-tag', a.level === 'crit' ? '!! CRIT' : a.level === 'warn' ? '! WARN' : 'i INFO'), el('span', '', a.text));
      p.append(row);
    }
    const disp = d.dispatcher || {};
    const status = el('div', 'home-disp');
    status.append(el('span', `pill ${disp.alive ? 'p-ok' : disp.present ? 'p-err' : 'p-dim'}`, disp.alive ? 'DISPATCHER UP' : disp.present ? 'DISPATCHER DOWN' : 'NO DISPATCHER'));
    if (disp.updated_at) status.append(el('span', 'board-hint', `last tick ${rel(disp.updated_at)}`));
    if (disp.children && disp.children.length) status.append(el('span', 'board-hint', `${disp.children.length} wake${disp.children.length === 1 ? '' : 's'} running`));
    p.append(status);
    return p;
  }

  function upNext(d) {
    const p = panel('home-next', '// UP NEXT');
    if (!d.todo.length && !d.upcoming.length) p.append(empty(`Nothing queued. Add work with INSTRUCT ${BRAND_NAME.toUpperCase()} or on a board.`));
    for (const t of d.todo) {
      const row = el('button', 'home-todo');
      row.type = 'button';
      row.addEventListener('click', () => openBoard(t.customer, t.project));
      row.append(el('span', `pill ${t.column === 'ready' ? 'p-run' : 'p-dim'}`, t.column.toUpperCase()));
      const av = avatar(t.role ? `loop-${t.role}` : null, 20, t.ask && /budget|paused/i.test(t.ask) ? 'sleeping' : 'idle');
      if (av) row.append(av);
      row.append(el('span', 'home-todo-title', t.title), el('span', 'board-hint', `${t.customer}/${t.project} ${t.card}`));
      if (t.ask) row.append(el('span', 'board-hint home-todo-ask', t.ask));
      p.append(row);
    }
    if (d.upcoming.length) {
      p.append(el('div', 'home-sub', 'RECURRING'));
      for (const u of d.upcoming) {
        const row = el('div', 'home-todo');
        row.append(el('span', 'pill p-gold', 'CRON'), el('span', 'home-todo-title', u.title), el('span', 'board-hint num', `${u.next_run_at.slice(5, 16).replace('T', ' ')} UTC  ·  ${u.customer}/${u.project}`));
        p.append(row);
      }
    }
    return p;
  }

  /* ---------------- notifications ---------------- */

  function settingsForm(d) {
    const s = H.draft || JSON.parse(JSON.stringify(d.notifications.settings));
    H.draft = s;
    const f = el('form', 'home-settings');
    const check = (label, get, set) => {
      const l = el('label', 'home-check');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = !!get();
      c.addEventListener('change', () => set(c.checked));
      l.append(c, el('span', '', label));
      return l;
    };
    const text = (label, value, set, ph) => {
      const l = el('label', 'home-field');
      const i = el('input');
      i.value = value;
      i.placeholder = ph || '';
      i.addEventListener('input', () => set(i.value));
      l.append(el('span', '', label), i);
      return l;
    };
    f.append(el('div', 'home-sub', 'EMAIL NOTIFICATIONS'));
    f.append(check('Email me notifications', () => s.email.enabled, (v) => { s.email.enabled = v; }));
    f.append(text('Send to', s.email.to.join(', '), (v) => { s.email.to = v; }, 'you@example.com, team@example.com'));
    const evs = el('div', 'home-events');
    const names = { needs_you: 'needs you', card_done: 'card done', card_blocked: 'card blocked', pr_opened: 'pull request opened', ci_failed: 'checks failed on a pull request', pr_merged: 'pull request merged', agent_fail: 'an agent reported a failure', sleeping: 'usage limit', budget: 'budget reached', sync_error: 'sync failing', instruction: 'email instruction waiting', digest: 'daily digest' };
    for (const [k, label] of Object.entries(names)) evs.append(check(label, () => s.email.events[k], (v) => { s.email.events[k] = v; }));
    f.append(evs);
    const row = el('div', 'home-form-row');
    row.append(text('Digest hour', String(s.email.digest_hour), (v) => { s.email.digest_hour = v; }, '8'), text('Time zone', s.email.timezone, (v) => { s.email.timezone = v; }, 'Europe/Lisbon'));
    f.append(row);
    f.append(el('div', 'home-sub', 'INSTRUCTIONS BY EMAIL'));
    f.append(check(`Read the ${BRAND_NAME} mailbox for instructions and replies`, () => s.inbound.enabled, (v) => { s.inbound.enabled = v; }));
    f.append(text('Accept email from', s.inbound.allow_from.join(', '), (v) => { s.inbound.allow_from = v; }, 'empty: the addresses above'));
    const go = el('button', 'board-form-go', 'SAVE');
    go.type = 'submit';
    go.disabled = !d.writable;
    const test = el('button', 'board-chip board-chip-btn', 'SEND TEST EMAIL');
    test.type = 'button';
    test.disabled = !d.writable;
    test.addEventListener('click', () => act(() => post('/api/notifications/test', {}), 'Test email queued: the runner sends it on its next tick (about a minute).'));
    const btns = el('div', 'home-form-row');
    btns.append(go, test);
    f.append(btns);
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const body = { email: { ...s.email, digest_hour: Number(s.email.digest_hour) }, inbound: s.inbound };
      act(() => post('/api/notifications/settings', body), () => {
        H.draft = null;
        H.settingsOpen = false;
        return 'Notification settings saved';
      });
    });
    return f;
  }

  function notifications(d) {
    const btn = el('button', 'board-chip board-chip-btn', H.settingsOpen ? 'CLOSE SETTINGS' : 'EMAIL SETTINGS');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', String(H.settingsOpen));
    btn.addEventListener('click', () => {
      H.settingsOpen = !H.settingsOpen;
      H.draft = null;
      render();
    });
    const p = panel('home-notes', '// NOTIFICATIONS', btn);
    const s = d.notifications.settings;
    const mail = d.dispatcher && d.dispatcher.mail;
    const line = el('div', 'home-mail');
    line.append(el('span', `pill ${s.email.enabled ? 'p-ok' : 'p-dim'}`, s.email.enabled ? `EMAIL ON: ${s.email.to.length ? s.email.to.join(', ') : 'runner default'}` : 'EMAIL OFF'));
    if (mail) {
      line.append(el('span', `pill ${mail.smtp ? 'p-ok' : 'p-err'}`, mail.smtp ? (mail.provider === 'gmail' ? 'GMAIL OK' : 'SMTP OK') : 'NO EMAIL ACCOUNT'));
      if (mail.inbox) line.append(el('span', 'pill p-dim', `REPLIES TO ${mail.inbox}`));
      line.append(el('span', `pill ${mail.imap ? 'p-ok' : 'p-dim'}`, mail.imap ? (s.inbound.enabled ? 'READING MAIL' : 'IMAP SET, READING OFF') : 'NO IMAP'));
    } else {
      line.append(el('span', 'board-hint', 'The runner has not reported its mail setup yet.'));
    }
    p.append(line);
    if (H.settingsOpen) p.append(settingsForm(d));
    if (!d.notifications.feed.length) p.append(empty('No notifications yet. They appear here, and by email when it is on.'));
    for (const n of d.notifications.feed.slice(0, 12)) {
      const row = el('div', `home-note k-${n.kind}`);
      row.append(el('span', 'home-note-kind', KIND[n.kind] || n.kind.toUpperCase()));
      const body = el('div', 'home-note-body');
      body.append(el('span', '', n.title), el('span', 'board-hint', rel(n.ts)));
      row.append(body);
      const mailTag = n.email === 'sent' ? ['p-ok', 'EMAILED'] : n.email === 'failed' ? ['p-err', 'EMAIL FAILED'] : n.email === 'queued' ? ['p-gold', 'SENDING'] : null;
      if (mailTag) {
        const t = el('span', `pill ${mailTag[0]}`, mailTag[1]);
        if (n.error) t.title = n.error;
        row.append(t);
      }
      if (n.ref && n.ref.customer && n.ref.project) {
        row.classList.add('clickable');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        const go = () => openBoard(n.ref.customer, n.ref.project);
        row.addEventListener('click', go);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      }
      p.append(row);
    }
    return p;
  }

  function history(d) {
    const items = d.instructions.recent.filter((i) => i.status !== 'pending').slice(0, 8);
    if (!items.length) return null;
    const p = panel('home-history', '// RECENT INSTRUCTIONS');
    for (const it of items) {
      const row = el('div', 'home-hist');
      const tone = it.status === 'applied' ? 'p-ok' : it.status === 'rejected' ? 'p-dim' : it.status === 'queued' ? 'p-gold' : 'p-err';
      row.append(el('span', `pill ${tone}`, it.status.toUpperCase()), el('span', 'home-hist-src', it.source.toUpperCase()));
      const body = el('div', 'home-note-body');
      if (it.action === 'pr' && it.target) {
        // an APPROVE, CLOSE, FIX or feedback reply about a pull request
        const word = { merge: 'APPROVE', close: 'CLOSE', fix: 'FIX', feedback: 'FEEDBACK' }[it.pr_command] || 'PR';
        row.append(el('span', 'pill p-gold', `${word} #${it.target.pr}`));
        body.append(el('span', '', `${it.target.customer}/${it.target.project} ${it.target.card}${it.text ? ': ' + it.text.split('\n')[0].slice(0, 100) : ''}`));
      } else body.append(el('span', '', (it.text || '').split('\n')[0].slice(0, 120)));
      if (it.action === 'po' && it.po) {
        const st = { queued: 'PO: QUEUED', waiting: 'PO: WAITING', thinking: 'PO: THINKING', done: 'PO: REPLIED', failed: 'PO: FAILED' }[it.po.status] || 'PO';
        row.append(el('span', `pill ${it.po.status === 'done' ? 'p-ok' : it.po.status === 'failed' ? 'p-err' : 'p-gold'}`, st));
        if (it.po.reply) body.append(el('span', 'home-po-reply', `Product Owner: ${it.po.reply}`));
      }
      body.append(el('span', 'board-hint', [it.result, it.delivery && it.delivery.status !== 'pending' ? `run: ${it.delivery.status}${it.delivery.note ? ` (${it.delivery.note})` : ''}` : it.delivery ? 'waiting for the runner' : null, rel(it.ts)].filter(Boolean).join('  ·  ')));
      row.append(body);
      p.append(row);
    }
    return p;
  }

  /* ---------------- page ---------------- */

  function render() {
    const r = root();
    if (!r) return;
    r.textContent = '';
    const head = el('div', 'cost-head');
    head.append(el('h2', 'section-title', '// HOME'));
    const meta = el('div', 'home-meta');
    if (H.data) meta.append(el('span', 'board-hint', `updated ${rel(H.data.generated_at)}`));
    const refresh = el('button', 'board-chip board-chip-btn', 'REFRESH');
    refresh.type = 'button';
    refresh.addEventListener('click', show);
    meta.append(refresh);
    head.append(meta);
    r.append(head);
    if (H.msg) {
      const m = el('div', H.msgErr ? 'board-error home-msg' : 'home-msg', H.msg);
      m.setAttribute('role', 'status');
      r.append(m);
    }
    if (H.error || !H.data) {
      r.append(el('p', 'board-error', H.error ? `Home is unavailable: ${H.error}` : 'Loading...'));
      return;
    }
    const d = H.data;
    r.append(tiles(d));
    const grid = el('div', 'home-grid');
    const main = el('div', 'home-main');
    const side = el('div', 'home-side');
    main.append(needsYou(d));
    const mem = memoryWaiting(d);
    if (mem) main.append(mem);
    const pbw = playbooksWaiting(d);
    if (pbw) main.append(pbw);
    main.append(working(d), customers(d));
    for (const x of [instruct(d), pending(d), alerts(d), upNext(d), notifications(d), history(d)]) if (x) side.append(x);
    grid.append(main, side);
    r.append(grid);
  }

  let timer = null;
  function refreshSoon() {
    if (A.state.view !== 'home') return;
    if (timer) clearTimeout(timer);
    // Typing an answer or editing settings must not be wiped by a background refresh.
    timer = setTimeout(async () => {
      timer = null;
      if (H.answering || H.settingsOpen || document.activeElement?.closest?.('#view-home form, #view-home .todo') || (window.AlbertTodo && window.AlbertTodo.typing())) return;
      await load();
      render();
    }, 600);
  }
  for (const ev of ['albert:home', 'albert:board', 'albert:workspace', 'albert:dispatcher', 'albert:harness', 'albert:memory']) document.addEventListener(ev, refreshSoon);
  setInterval(refreshSoon, 30000);

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.home = { show };
})();
