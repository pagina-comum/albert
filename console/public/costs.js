// Albert Console :: COSTS view. Tokens and estimated cost per customer and project, a daily
// chart, the model-tier split and the most expensive runs, with the weekly budgets and pause
// switches the dispatcher checks before it starts a card.
//
// Numbers come from /api/costs (harness/runtime/_costs.mjs): run tokens priced with a blended
// rate per model tier from pricing.json. On a subscription they are API-equivalent estimates.
// Customers keep one color for as long as the workspace lists them in the same order: color
// follows the customer, never its rank. Renders with DOM nodes and textContent only.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;
  const NS = 'http://www.w3.org/2000/svg';
  const SLOTS = 6; // validated categorical slots; more customers fold into "other"
  const C = { data: null, days: 30, open: new Set(), msg: '', error: '' };

  const root = () => document.getElementById('view-costs');
  const s = (tag, attrs) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  };
  const money = (x) => (x >= 100 ? `$${Math.round(x).toLocaleString()}` : `$${(x || 0).toFixed(2)}`);
  function tok(n) {
    n = n || 0;
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
    return String(n);
  }

  async function load() {
    try {
      C.data = await fetchJSON(`/api/costs?days=${C.days}`);
      C.error = '';
    } catch (e) {
      C.data = null;
      C.error = e.message;
    }
  }

  async function show() {
    await load();
    render();
  }

  function seriesOf(id) {
    if (id === 'unassigned') return 'var(--series-other)';
    const i = (C.data.customers || []).findIndex((c) => c.id === id);
    return i >= 0 && i < SLOTS ? `var(--series-${i + 1})` : 'var(--series-other)';
  }

  /* ---------------- tooltip ---------------- */

  let tip = null;
  function showTip(e, lines) {
    if (!tip) {
      tip = el('div', 'cost-tip');
      tip.setAttribute('role', 'tooltip');
      document.body.append(tip);
    }
    tip.textContent = '';
    for (const [i, l] of lines.entries()) tip.append(el('div', i === 0 ? 'cost-tip-head' : '', l));
    tip.hidden = false;
    const w = tip.offsetWidth || 220;
    const x = e.clientX + 14 + w > window.innerWidth - 8 ? e.clientX - 14 - w : e.clientX + 14;
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };

  /* ---------------- pieces ---------------- */

  function kpi(label, cur, sub) {
    const t = el('div', 'panel cost-kpi');
    t.append(el('i', 'c4'), el('div', 'cost-kpi-label', label), el('div', 'cost-kpi-value num', cur), el('div', 'cost-kpi-sub', sub));
    return t;
  }

  // Stacked daily bars by customer. One y-axis in dollars, recessive grid, 2px gaps between
  // segments, rounded data end on the top segment only, a tooltip per day column.
  function dailyChart(d) {
    const W = 960, H = 240, L = 52, R = 12, T = 14, B = 28;
    const days = d.daily;
    const max = Math.max(0.01, ...days.map((x) => x.cost));
    const step = niceStep(max / 4);
    const top = Math.ceil(max / step) * step;
    const y = (v) => T + (H - T - B) * (1 - v / top);
    const bw = (W - L - R) / days.length;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cost-chart', role: 'img', 'aria-label': `Estimated cost per day for the last ${days.length} days, stacked by customer` });
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg.append(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? 'cost-axis' : 'cost-grid' }));
      const t = s('text', { x: L - 8, y: y(v) + 4, class: 'cost-tick', 'text-anchor': 'end' });
      t.textContent = money(v);
      svg.append(t);
    }
    const order = [...(d.customers || []).map((c) => c.id), 'unassigned'];
    days.forEach((day, i) => {
      const x = L + i * bw + Math.max(1, bw * 0.18);
      const w = Math.max(2, bw * 0.64);
      let acc = 0;
      const parts = order.map((id) => [id, day.by_customer[id] || 0]).filter(([, v]) => v > 0);
      parts.forEach(([id, v], k) => {
        const y0 = y(acc);
        const y1 = y(acc + v);
        acc += v;
        const h = Math.max(0, y0 - y1 - (k > 0 ? 2 : 0)); // 2px surface gap between stacked fills
        if (h <= 0) return;
        const last = k === parts.length - 1;
        const r = last ? Math.min(4, w / 2, h) : 0;
        const yTop = y1 + (k > 0 ? 0 : 0);
        const path = `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + w - r} Q${x + w},${yTop} ${x + w},${yTop + r} V${yTop + h} Z`;
        svg.append(s('path', { d: path, fill: seriesOf(id) }));
      });
      // a hit target the full height of the column, bigger than the marks
      const hit = s('rect', { x: L + i * bw, y: T, width: bw, height: H - T - B, fill: 'transparent', class: 'cost-hit' });
      const lines = [`${day.day}: ${money(day.cost)} (${tok(day.tokens)} tokens)`];
      for (const [id, v] of parts) lines.push(`${nameOf(id)}  ${money(v)}`);
      hit.addEventListener('mousemove', (e) => showTip(e, lines));
      hit.addEventListener('mouseleave', hideTip);
      svg.append(hit);
      const every = Math.ceil(days.length / 8);
      // label every few days and the last day, unless the last would crowd the one before it
      if ((i % every === 0 && days.length - 1 - i >= every / 2) || i === days.length - 1) {
        const t = s('text', { x: L + i * bw + bw / 2, y: H - 8, class: 'cost-tick', 'text-anchor': 'middle' });
        t.textContent = day.day.slice(5);
        svg.append(t);
      }
    });
    return svg;
  }

  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * p) return m * p;
    return 10 * p;
  }

  const nameOf = (id) => (id === 'unassigned' ? 'unassigned runs' : ((C.data.customers || []).find((c) => c.id === id) || { name: id }).name);

  function legend(d) {
    const l = el('div', 'cost-legend');
    const ids = (d.customers || []).map((c) => c.id);
    if (d.daily.some((x) => x.by_customer.unassigned)) ids.push('unassigned');
    for (const id of ids) {
      const item = el('span', 'cost-legend-item');
      const sw = el('i', 'cost-swatch');
      sw.style.background = seriesOf(id);
      item.append(sw, el('span', '', nameOf(id)));
      l.append(item);
    }
    return l;
  }

  // Spend against a weekly budget: a track, a fill, and a status word when it is close or over.
  function budgetBar(spent, budget, fmt) {
    const w = el('div', 'cost-budget');
    if (!budget) {
      w.append(el('span', 'cost-budget-none', 'no budget'));
      return w;
    }
    const k = spent / budget;
    const track = el('div', 'cost-track');
    const fill = el('div', 'cost-fill' + (k >= 1 ? ' over' : k >= 0.8 ? ' near' : ''));
    fill.style.width = `${Math.min(100, k * 100).toFixed(1)}%`;
    track.append(fill);
    const label = el('span', 'cost-budget-label num', `${fmt(spent)} of ${fmt(budget)}`);
    w.append(track, label);
    if (k >= 1) w.append(el('span', 'cost-status over', '! OVER'));
    else if (k >= 0.8) w.append(el('span', 'cost-status near', 'NEAR'));
    return w;
  }

  function controls(cust, proj, cur) {
    const writable = C.data.controls_writable;
    const box = el('div', 'cost-controls');
    const pause = el('button', 'cost-pause' + (cur.paused ? ' on' : ''), cur.paused ? 'RESUME' : 'PAUSE');
    pause.type = 'button';
    pause.disabled = !writable;
    pause.title = cur.paused ? 'Let the dispatcher start new cards again' : 'Stop the dispatcher from starting new cards (runs in flight finish)';
    pause.setAttribute('aria-pressed', String(!!cur.paused));
    pause.setAttribute('aria-label', `${cur.paused ? 'Resume' : 'Pause'} ${proj ? `project ${proj}` : `customer ${cust}`}`);
    pause.addEventListener('click', () => {
      const reason = cur.paused ? undefined : window.prompt('Why pause? (shown on the board)', 'paused from the costs view');
      if (!cur.paused && reason === null) return;
      save(cust, proj, cur.paused ? { paused: false } : { paused: true, paused_reason: reason || 'paused from the costs view' });
    });
    const form = el('form', 'cost-budget-form');
    const usd = el('input');
    usd.type = 'number';
    usd.min = '0';
    usd.step = '1';
    usd.placeholder = '$ / week';
    usd.value = cur.week_cost_budget || '';
    usd.disabled = !writable;
    usd.setAttribute('aria-label', `weekly cost budget in dollars for ${proj || cust}`);
    const tk = el('input');
    tk.type = 'number';
    tk.min = '0';
    tk.step = '100000';
    tk.placeholder = 'tokens / week';
    tk.value = cur.week_token_budget || '';
    tk.disabled = !writable;
    tk.setAttribute('aria-label', `weekly token budget for ${proj || cust}`);
    const go = el('button', 'board-form-go', 'SET');
    go.type = 'submit';
    go.disabled = !writable;
    form.append(usd, tk, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      save(cust, proj, { week_cost_budget: usd.value, week_token_budget: tk.value });
    });
    box.append(pause, form);
    if (cur.paused && cur.paused_reason) box.append(el('span', 'board-hint', cur.paused_reason));
    return box;
  }

  async function save(cust, proj, patch) {
    try {
      const res = await fetch('/api/costs/controls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Albert-Board': '1' },
        body: JSON.stringify({ customer: cust, project: proj, ...patch }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      C.msg = `saved ${proj ? `${cust}/${proj}` : cust}`;
      C.error = '';
    } catch (e) {
      C.error = e.message;
    }
    await load();
    render();
  }

  function customerTable(d) {
    const p = el('div', 'panel cost-table');
    p.append(el('i', 'c4'), el('div', 'section-title', '// CUSTOMERS AND PROJECTS  (last 7 days)'));
    const head = el('div', 'cost-row cost-row-head');
    for (const h of ['', 'CUSTOMER / PROJECT', 'COST', 'TOKENS', 'WEEKLY COST BUDGET', 'WEEKLY TOKEN BUDGET', 'CONTROLS']) head.append(el('span', '', h));
    p.append(head);
    if (!d.customers.length) p.append(el('p', 'board-hint', 'No customers yet. Add one in the BOARD view.'));
    for (const c of d.customers) {
      const row = el('div', 'cost-row cost-row-cust' + (c.paused ? ' paused' : ''));
      const tg = el('button', 'cost-expand', C.open.has(c.id) ? '-' : '+');
      tg.type = 'button';
      tg.setAttribute('aria-expanded', String(C.open.has(c.id)));
      tg.setAttribute('aria-label', `${C.open.has(c.id) ? 'Hide' : 'Show'} projects of ${c.name}`);
      tg.addEventListener('click', () => { C.open.has(c.id) ? C.open.delete(c.id) : C.open.add(c.id); render(); });
      const name = el('span', 'cost-name');
      const sw = el('i', 'cost-swatch');
      sw.style.background = seriesOf(c.id);
      name.append(sw, el('b', '', c.name), el('span', 'board-hint', ` ${c.projects.length} project${c.projects.length === 1 ? '' : 's'}`));
      if (c.paused) name.append(el('span', 'pill p-err', 'PAUSED'));
      row.append(tg, name, el('span', 'num', money(c.week.cost)), el('span', 'num', tok(c.week.tokens)),
        budgetBar(c.week.cost, c.week_cost_budget, money), budgetBar(c.week.tokens, c.week_token_budget, tok), controls(c.id, null, c));
      p.append(row);
      if (!C.open.has(c.id)) continue;
      for (const pr of c.projects) {
        const r = el('div', 'cost-row cost-row-proj' + (pr.paused ? ' paused' : ''));
        const nm = el('span', 'cost-name');
        nm.append(el('span', '', pr.name), el('span', 'board-hint', ` ${pr.runs} run${pr.runs === 1 ? '' : 's'}`));
        if (pr.paused) nm.append(el('span', 'pill p-err', 'PAUSED'));
        r.append(el('span', ''), nm, el('span', 'num', money(pr.week.cost)), el('span', 'num', tok(pr.week.tokens)),
          budgetBar(pr.week.cost, pr.week_cost_budget, money), budgetBar(pr.week.tokens, pr.week_token_budget, tok), controls(c.id, pr.id, pr));
        p.append(r);
      }
    }
    return p;
  }

  // Ordered tiers on one sequential hue: haiku light, opus dark.
  function tierPanel(d) {
    const p = el('div', 'panel cost-tiers');
    p.append(el('i', 'c4'), el('div', 'section-title', `// BY MODEL TIER  (last ${d.days} days)`));
    const max = Math.max(0.01, ...Object.values(d.tiers).map((t) => t.cost));
    for (const [name, t] of Object.entries(d.tiers)) {
      const r = el('div', 'cost-tier');
      r.append(el('span', 'cost-tier-name', name.toUpperCase()));
      const track = el('div', 'cost-tier-track');
      const bar = el('div', `cost-tier-bar t-${name}`);
      bar.style.width = `${((t.cost / max) * 100).toFixed(1)}%`;
      track.append(bar);
      r.append(track, el('span', 'num', money(t.cost)), el('span', 'board-hint num', `${tok(t.tokens)} tok, ~${money(t.rate)}/M`));
      p.append(r);
    }
    return p;
  }

  function topRuns(d) {
    const p = el('div', 'panel cost-runs');
    p.append(el('i', 'c4'), el('div', 'section-title', '// MOST EXPENSIVE RUNS'));
    if (!d.top_runs.length) p.append(el('p', 'board-hint', 'No runs yet.'));
    for (const r of d.top_runs) {
      const row = el('div', 'cost-run');
      const link = el('button', 'board-run num', r.run_id);
      link.type = 'button';
      link.title = 'Open this run in the trace view';
      link.addEventListener('click', () => {
        if (window.AlbertViews && window.AlbertViews.trace) window.AlbertViews.trace.select(r.run_id);
        A.setView('trace');
      });
      row.append(link, el('span', 'board-hint', r.customer ? `${r.customer}/${r.project}${r.card ? ` ${r.card}` : ''}` : 'unassigned'));
      if (r.status) row.append(A.makePill(r.status));
      row.append(el('span', 'num cost-run-cost', money(r.cost)), el('span', 'board-hint num', `${tok(r.tokens)} tok`));
      p.append(row);
    }
    return p;
  }

  function render() {
    const v = root();
    if (!v) return;
    v.textContent = '';
    const head = el('div', 'cost-head');
    head.append(el('h2', 'section-title', '// COSTS'));
    const range = el('div', 'cost-range');
    range.setAttribute('role', 'group');
    range.setAttribute('aria-label', 'Time range');
    for (const n of [7, 30, 90]) {
      const b = el('button', 'board-chip board-chip-btn' + (C.days === n ? ' on' : ''), `${n} DAYS`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(C.days === n));
      b.addEventListener('click', async () => { C.days = n; await show(); });
      range.append(b);
    }
    head.append(range);
    v.append(head);
    if (!C.data) {
      v.append(el('p', 'board-error', C.error || 'Loading...'));
      return;
    }
    const d = C.data;
    v.append(el('p', 'board-hint cost-note', `Estimates: run tokens priced per model tier at API list prices (${d.pricing.as_of}), blended ${Math.round(d.pricing.blend.cache_read * 100)}% cache reads, ${Math.round(d.pricing.blend.input * 100)}% input, ${Math.round(d.pricing.blend.cache_write * 100)}% cache writes, ${Math.round(d.pricing.blend.output * 100)}% output. On a Claude subscription this is what the work would cost on the API, not your bill. Edit pricing.json in the workspace to change prices or the blend.`));
    if (C.error) v.append(el('div', 'board-error', C.error));
    else if (C.msg) v.append(el('div', 'board-hint', C.msg));
    if (!d.controls_writable) v.append(el('p', 'board-hint', 'Read-only console: budgets and pause switches show here but change only from a console started with --allow-board-writes, or with node _workspace.mjs spend set.'));
    const kpis = el('div', 'cost-kpis');
    kpis.append(
      kpi('TODAY', money(d.totals.today.cost), `${tok(d.totals.today.tokens)} tokens`),
      kpi('LAST 7 DAYS', money(d.totals.week.cost), `${tok(d.totals.week.tokens)} tokens`),
      kpi(`LAST ${d.days} DAYS`, money(d.totals.month.cost), `${tok(d.totals.month.tokens)} tokens`),
      kpi('NOT ON A BOARD (7 DAYS)', money(d.totals.unassigned_week.cost), 'runs started by hand, outside any project'),
    );
    v.append(kpis);
    const chart = el('div', 'panel cost-chart-panel');
    chart.append(el('i', 'c4'), el('div', 'section-title', `// COST PER DAY BY CUSTOMER  (last ${d.days} days)`), legend(d), dailyChart(d));
    v.append(chart);
    v.append(customerTable(d));
    const lower = el('div', 'cost-lower');
    lower.append(tierPanel(d), topRuns(d));
    v.append(lower);
  }

  document.addEventListener('albert:board', () => {
    if (A.state.view === 'costs') show();
  });

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.costs = { show };
})();
