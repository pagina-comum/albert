// Albert Console :: agent looks, floors and the theme.
//
// - AlbertLooks.avatar(name, cls, size) draws an agent as SVG with the same geometry as the
//   Godot world (world/scripts/agent.gd), so a robot looks the same on the board, in Fleet,
//   in the editor and in the world.
// - The LOOKS view edits every agent's look and every customer's and project's floor. Writes
//   go through the console API with the same X-Albert-Board guard as board edits; on a
//   read-only console the editor still previews, and says nothing was saved.
// - The theme (dark or light) lives on <html data-theme>, persists in localStorage, and the
//   world's iframe follows it live.
// Renders with textContent and DOM nodes only, like the rest of the console.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;
  const NS = 'http://www.w3.org/2000/svg';

  const CLASS_COLOR = {
    orchestrator: '#22d3ee', planner: '#22d3ee', producer: '#f5b300',
    critic: '#b07aff', maintainer: '#2ed67a', guest: '#8094a3',
  };
  // Agents the roster may not list (it only carries loop-*), classed like the world does.
  const CLASS_OF = {
    'loop-planner': 'planner', 'loop-product-owner': 'planner', 'loop-project-manager': 'planner',
    'loop-verifier-dev': 'critic', 'loop-qa': 'critic', 'loop-skeptic-research': 'critic',
    'code-reviewer': 'critic', 'security-reviewer': 'critic', 'performance-reviewer': 'critic',
    'loop-cleanup': 'maintainer', 'loop-scribe': 'maintainer', 'doc-writer': 'maintainer', 'codebase-locator': 'maintainer',
  };
  const PART_LABEL = { body: 'BODY', eyes: 'EYES', accessory: 'WEARS', color: 'COLOR' };
  const THEME_KEY = 'albert.theme';

  const L = { catalog: null, looks: {}, writable: false, ready: false, bgs: null, ws: null, msg: {} };

  /* ---------------- theme ---------------- */

  function preferredTheme() {
    try {
      const t = localStorage.getItem(THEME_KEY);
      if (t === 'light' || t === 'dark') return t;
    } catch (e) { /* storage unavailable */ }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', t);
    const btn = document.getElementById('themeBtn');
    if (btn) {
      btn.textContent = t === 'light' ? 'DARK' : 'LIGHT';
      btn.setAttribute('aria-label', `Switch to the ${t === 'light' ? 'dark' : 'light'} theme`);
    }
    window.dispatchEvent(new CustomEvent('albert:theme', { detail: t }));
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* storage unavailable */ }
    applyTheme(next);
  }

  function mountThemeButton() {
    const bar = document.getElementById('topbar');
    if (!bar || document.getElementById('themeBtn')) return;
    const b = el('button', 'theme-btn');
    b.id = 'themeBtn';
    b.type = 'button';
    b.addEventListener('click', toggleTheme);
    bar.append(b);
    applyTheme(document.documentElement.dataset.theme || preferredTheme());
  }

  const isLight = () => document.documentElement.dataset.theme === 'light';

  /* ---------------- colors ---------------- */

  function hexToRgb(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex([r, g, b]) {
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  const shade = (h, k) => rgbToHex(hexToRgb(h).map((v) => v * (1 - k)));
  const tint = (h, k) => rgbToHex(hexToRgb(h).map((v) => v + (255 - v) * k));
  function luminance(h) {
    const [r, g, b] = hexToRgb(h).map((v) => v / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  // Same rule as WorldPalette.ink: bright hues go darker on the light theme.
  function ink(h) {
    if (!isLight()) return h;
    return shade(h, luminance(h) > 0.55 ? 0.28 : 0.12);
  }

  function classOf(name) {
    const r = (A.state.roster || []).find((a) => a.name === name);
    if (name === 'albert') return 'orchestrator';
    return CLASS_OF[name] || (r && r.class) || 'producer';
  }

  function lookColor(spec, cls) {
    const pal = (L.catalog && L.catalog.palette) || {};
    if (!spec || spec === 'class') return CLASS_COLOR[cls] || CLASS_COLOR.guest;
    if (pal[spec]) return pal[spec];
    if (/^#[0-9a-fA-F]{6}$/.test(spec)) return spec;
    return CLASS_COLOR[cls] || CLASS_COLOR.guest;
  }

  /* ---------------- avatar (mirror of agent.gd) ---------------- */

  function s(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    return n;
  }
  const P = (x, y) => `${x.toFixed(2)},${y.toFixed(2)}`;
  function poly(points, fill) {
    return s('polygon', { points: points.map(([x, y]) => P(x, y)).join(' '), fill });
  }
  // Godot's draw_arc: angles in radians, y down, from a0 to a1.
  function arc(cx, cy, r, a0, a1, stroke, w) {
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
    const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return s('path', { d: `M${P(x0, y0)} A${r} ${r} 0 ${large} 1 ${P(x1, y1)}`, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round' });
  }
  const circle = (cx, cy, r, fill) => s('circle', { cx, cy, r, fill });
  const rect = (x, y, w, h, fill) => s('rect', { x, y, width: w, height: h, fill });
  const line = (x0, y0, x1, y1, stroke, w) => s('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke, 'stroke-width': w, 'stroke-linecap': 'round' });
  function semi(cx, cy, r) {
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI + (Math.PI * i) / 12;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return pts;
  }

  function drawBody(g, body, col) {
    const sh = shade(col, 0.3);
    const c = [0, -30];
    switch (body) {
      case 'round':
        g.append(circle(0, -20, 19, col), circle(-8, -2, 4, sh), circle(8, -2, 4, sh));
        return { h: [0, -26], r: 16, neck: -10 };
      case 'boxy':
        g.append(rect(-17, -21, 34, 25, col), rect(-15, -44, 30, 24, col), rect(-19, -37, 4, 9, sh), rect(15, -37, 4, 9, sh), rect(-6, -15, 12, 8, sh));
        return { h: [0, -32], r: 14, neck: -20 };
      case 'slim':
        g.append(circle(0, -36, 10, col), rect(-10, -36, 20, 40, col), line(-10, -18, 10, -18, sh, 2));
        return { h: [0, -34], r: 10, neck: -22 };
      case 'drone': {
        const hy = -34;
        g.append(circle(0, hy, 15, col), rect(-20, hy - 1, 40, 4, sh), line(0, hy - 15, 0, hy - 21, sh, 2), line(-15, hy - 22, 15, hy - 22, tint(col, 0.25), 2.5), circle(0, hy + 19, 3.5, 'rgba(245,179,0,0.35)'));
        return { h: [0, hy], r: 15, neck: hy + 15, noAntenna: true };
      }
      case 'cat':
        g.append(rect(-12, -22, 24, 24, col), circle(0, -30, 13, col),
          poly([[-13, -33], [-11, -51], [-2, -41]], col), poly([[13, -33], [11, -51], [2, -41]], col),
          poly([[-10, -36], [-10, -46], [-5, -40]], tint(col, 0.3)), poly([[10, -36], [10, -46], [5, -40]], tint(col, 0.3)),
          arc(20, -10, 9, Math.PI * 0.5, Math.PI * 1.7, col, 3), line(-4, -25, -14, -26, sh, 1), line(4, -25, 14, -26, sh, 1));
        return { h: [0, -30], r: 13, neck: -18, noAntenna: true };
      case 'owl':
        g.append(circle(0, -22, 18, col), circle(0, -15, 11, tint(col, 0.28)),
          poly([[-15, -34], [-13, -46], [-6, -39]], col), poly([[15, -34], [13, -46], [6, -39]], col),
          poly([[-3, -27], [3, -27], [0, -22]], '#f5b300'));
        return { h: [0, -31], r: 15, neck: -14, noAntenna: true };
      case 'ghost': {
        const pts = [];
        for (let i = 0; i <= 12; i++) {
          const a = Math.PI + (Math.PI * i) / 12;
          pts.push([Math.cos(a) * 14, -30 + Math.sin(a) * 14]);
        }
        for (let i = 0; i < 7; i++) pts.push([14 - (i * 28) / 6, -30 + 28 + (i % 2 === 0 ? 4 : -1)]);
        const gp = poly(pts, col);
        gp.setAttribute('fill-opacity', '0.92');
        g.append(gp);
        return { h: [0, -28], r: 14, neck: -16, noAntenna: true };
      }
      default:
        g.append(rect(-13, -24, 26, 26, col), circle(c[0], c[1], 13, col));
        return { h: [0, -30], r: 13, neck: -18 };
    }
  }

  function drawEyes(g, eyes, h, r, col) {
    const e = isLight() ? '#0d1219' : '#02080d';
    const d = r * 0.42;
    const [hx, hy] = h;
    switch (eyes) {
      case 'visor':
        g.append(rect(hx - r * 0.72, hy - 4, r * 1.44, 7, e), circle(hx + r * 0.2, hy - 0.5, 2.2, tint(col, 0.5)));
        return;
      case 'wide':
        for (const sx of [-1, 1]) g.append(circle(hx + sx * d, hy - 1, 4.6, '#fff'), circle(hx + sx * d, hy - 1, 2.3, e));
        return;
      case 'sleepy':
        for (const sx of [-1, 1]) g.append(line(hx + sx * d - 3.5, hy, hx + sx * d + 3.5, hy, e, 2));
        return;
      case 'happy':
        for (const sx of [-1, 1]) g.append(arc(hx + sx * d, hy + 1, 3.5, Math.PI, Math.PI * 2, e, 2));
        return;
      case 'mono':
        g.append(circle(hx, hy - 1, 6, '#fff'), circle(hx, hy - 1, 3, e));
        return;
      default:
        g.append(rect(hx - d - 2, hy - 3, 4, 5, e), rect(hx + d - 2, hy - 3, 4, 5, e));
    }
  }

  function drawAccessory(g, acc, h, r, neck, col) {
    const dark = isLight() ? '#0d1219' : '#02080d';
    const red = '#e5484d';
    const gold = '#f2c230';
    const d = r * 0.42;
    const [hx, hy] = h;
    switch (acc) {
      case 'headset':
        g.append(arc(hx, hy, r + 3, Math.PI * 1.08, Math.PI * 1.92, dark, 3), rect(hx - r - 5, hy - 5, 6, 11, dark), rect(hx + r - 1, hy - 5, 6, 11, dark),
          line(hx + r + 1, hy + 5, hx + r * 0.4, hy + r * 0.75, dark, 1.5), circle(hx + r * 0.4, hy + r * 0.75, 2.2, dark));
        return;
      case 'cap': {
        const cc = col.toLowerCase() === red ? '#4c9dff' : red;
        g.append(poly(semi(hx, hy - r * 0.3, r + 1), cc), rect(hx, hy - r * 0.34, r + 10, 3.5, shade(cc, 0.2)));
        return;
      }
      case 'glasses':
        for (const sx of [-1, 1]) g.append(arc(hx + sx * d, hy - 1, 5, 0, Math.PI * 2 - 0.001, dark, 1.6));
        g.append(line(hx - d + 5, hy - 1, hx + d - 5, hy - 1, dark, 1.6));
        return;
      case 'beret': {
        const bc = isLight() ? '#5a4a8b' : '#3a2f5b';
        const e = s('ellipse', { cx: hx - 2, cy: hy - r * 0.82, rx: r * 1.02, ry: r * 0.38, fill: bc, transform: `rotate(-10 ${hx - 2} ${hy - r * 0.82})` });
        g.append(e, circle(hx - 1, hy - r * 1.22, 2.2, bc));
        return;
      }
      case 'hardhat':
        g.append(poly(semi(hx, hy - r * 0.22, r + 2), gold), rect(hx - r - 5, hy - r * 0.26, 2 * r + 10, 3.5, shade(gold, 0.15)), line(hx, hy - r * 1.22 - 1, hx, hy - r * 0.3, shade(gold, 0.25), 2));
        return;
      case 'bowtie': {
        const ny = neck + 2;
        g.append(poly([[hx, ny], [hx - 8, ny - 5], [hx - 8, ny + 5]], red), poly([[hx, ny], [hx + 8, ny - 5], [hx + 8, ny + 5]], red), circle(hx, ny, 2.4, shade(red, 0.25)));
        return;
      }
      case 'crown': {
        const y = hy - r + 1;
        g.append(poly([[hx - 10, y], [hx - 11, y - 10], [hx - 5, y - 4], [hx, y - 12], [hx + 5, y - 4], [hx + 11, y - 10], [hx + 10, y]], gold), circle(hx, y - 12, 1.8, red));
        return;
      }
      case 'monocle':
        g.append(arc(hx + d, hy - 1, 5.5, 0, Math.PI * 2 - 0.001, gold, 1.8), line(hx + d + 4, hy + 3, hx + r * 0.7, hy + r + 6, gold, 1));
        return;
      case 'scarf': {
        const [rr, gg, bb] = hexToRgb(col);
        const sc = rgbToHex([255 - rr * 0.6, 255 - gg * 0.6, 255 - bb * 0.6]);
        g.append(rect(hx - r * 0.95, neck - 2, r * 1.9, 6, sc), rect(hx + r * 0.25, neck + 2, 5, 13, shade(sc, 0.1)));
        return;
      }
      default:
    }
  }

  /** An agent as an SVG element; look defaults to the saved/default look for name. */
  function avatar(name, opts = {}) {
    const look = opts.look || L.looks[name] || { body: 'classic', eyes: 'dots', accessory: 'none', color: 'class' };
    const cls = opts.cls || classOf(name);
    const col = ink(lookColor(look.color, cls));
    const size = opts.size || 48;
    const svg = s('svg', { viewBox: '-32 -60 64 66', width: size, height: size, class: 'avatar', role: 'img', 'aria-label': `${name}: ${look.body}, ${look.eyes} eyes, ${look.accessory}` });
    const g = s('g', {});
    const f = drawBody(g, look.body, col);
    if (!f.noAntenna) g.append(line(f.h[0], f.h[1] - f.r, f.h[0], f.h[1] - f.r - 7, col, 2), circle(f.h[0], f.h[1] - f.r - 8, 3, col));
    drawEyes(g, look.eyes, f.h, f.r, col);
    drawAccessory(g, look.accessory, f.h, f.r, f.neck, col);
    svg.append(g);
    return svg;
  }

  /* ---------------- floors ---------------- */

  /** Applies a background {preset, tint, image} to an element as CSS. */
  function applyFloor(node, bg) {
    const b = bg || { preset: 'grid' };
    node.classList.add('floor');
    node.dataset.floor = b.preset || 'grid';
    node.style.setProperty('--floor-tint', b.tint || 'transparent');
    node.style.setProperty('--floor-tint-k', b.tint ? (isLight() ? '10%' : '7%') : '0%');
    if (b.image) node.style.setProperty('--floor-image', `url("/api/backgrounds/${encodeURIComponent(b.image)}")`);
    else node.style.removeProperty('--floor-image');
    node.classList.toggle('floor-has-image', !!b.image);
  }

  /* ---------------- data ---------------- */

  async function load() {
    try {
      const r = await fetchJSON('/api/looks');
      L.catalog = r.catalog;
      L.looks = r.looks || {};
      L.writable = !!r.writable;
      L.ready = true;
    } catch (e) {
      L.ready = false;
    }
    window.dispatchEvent(new CustomEvent('albert:looks-changed'));
  }

  async function post(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Albert-Board': '1' },
      body: JSON.stringify(body),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || `HTTP ${res.status}`), { status: res.status });
    return out;
  }

  /* ---------------- LOOKS view ---------------- */

  const root = () => document.getElementById('view-looks');

  async function show() {
    if (!L.ready) await load();
    try { L.bgs = await fetchJSON('/api/backgrounds'); } catch (e) { L.bgs = { presets: [], images: [] }; }
    try { L.ws = await fetchJSON('/api/workspace'); } catch (e) { L.ws = { available: false, customers: [], projects: [] }; }
    render();
  }

  function render() {
    const r = root();
    if (!r) return;
    if (!L.ready) {
      const p = el('div', 'panel board-empty');
      p.append(el('i', 'c4'), el('div', 'section-title', '// LOOKS UNAVAILABLE'), el('p', 'board-empty-body', 'The console could not load the runtime modules that hold agent looks.'));
      r.replaceChildren(p);
      return;
    }
    const wrap = el('div', 'looks-wrap');
    const head = el('div', 'looks-head');
    head.append(el('h2', 'section-title', '// AGENT LOOKS'));
    head.append(el('p', 'board-hint', L.writable
      ? 'Pick a body, eyes, something to wear and a color for each agent. Changes save to looks.json in the workspace and show in the world and on the board at once.'
      : 'This console is read-only (started without --allow-board-writes): changes preview here but are not saved. Or run: node _workspace.mjs look set <agent> --body owl'));
    wrap.append(head);
    const grid = el('div', 'looks-grid');
    const names = Object.keys(L.looks).sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    for (const n of names) grid.append(lookCard(n));
    wrap.append(grid);
    wrap.append(floorsSection());
    r.replaceChildren(wrap);
  }

  function order(name) {
    return ['planner', 'producer', 'critic', 'maintainer', 'guest'].indexOf(classOf(name));
  }

  function lookCard(name) {
    const card = el('article', 'panel look-card');
    card.append(el('i', 'c4'));
    const stage = el('div', 'look-stage');
    stage.append(avatar(name, { size: 92 }));
    card.append(stage);
    const title = el('div', 'look-name');
    title.append(el('span', '', name.replace(/^loop-/, '')), el('span', 'board-chip', classOf(name)));
    card.append(title);
    const look = L.looks[name];
    const lists = { body: L.catalog.bodies, eyes: L.catalog.eyes, accessory: L.catalog.accessories, color: L.catalog.colors };
    for (const part of ['body', 'eyes', 'accessory', 'color']) {
      const row = el('label', 'look-row');
      row.append(el('span', 'look-part', PART_LABEL[part]));
      const sel = el('select');
      sel.setAttribute('aria-label', `${name} ${PART_LABEL[part].toLowerCase()}`);
      for (const opt of lists[part]) {
        const o = el('option', '', opt);
        o.value = opt;
        if (look[part] === opt) o.selected = true;
        sel.append(o);
      }
      sel.addEventListener('change', () => change(name, part, sel.value));
      row.append(sel);
      card.append(row);
    }
    const swatches = el('div', 'look-swatches');
    for (const cname of L.catalog.colors) {
      const b = el('button', 'look-swatch' + (look.color === cname ? ' on' : ''));
      b.type = 'button';
      b.title = cname;
      b.setAttribute('aria-label', `${name} color ${cname}`);
      b.style.setProperty('--sw', cname === 'class' ? CLASS_COLOR[classOf(name)] : L.catalog.palette[cname]);
      b.addEventListener('click', () => change(name, 'color', cname));
      swatches.append(b);
    }
    card.append(swatches);
    const foot = el('div', 'look-foot');
    const reset = el('button', 'board-form-go', 'RESET');
    reset.type = 'button';
    reset.disabled = !look.customized;
    reset.addEventListener('click', () => resetLook(name));
    foot.append(reset);
    if (L.msg[name]) foot.append(el('span', 'board-hint look-msg', L.msg[name]));
    card.append(foot);
    return card;
  }

  async function change(name, part, value) {
    L.looks[name] = { ...L.looks[name], [part]: value };
    try {
      const out = await post(`/api/looks/${encodeURIComponent(name)}`, { [part]: value });
      L.looks[name] = out.look;
      L.msg[name] = 'saved';
    } catch (e) {
      L.msg[name] = e.status === 403 ? 'preview only: console is read-only' : e.message;
    }
    render();
    window.dispatchEvent(new CustomEvent('albert:looks-changed'));
  }

  async function resetLook(name) {
    try {
      const out = await post(`/api/looks/${encodeURIComponent(name)}`, { reset: true });
      L.looks[name] = out.look;
      L.msg[name] = 'reset to default';
    } catch (e) {
      L.msg[name] = e.status === 403 ? 'read-only console' : e.message;
    }
    render();
    window.dispatchEvent(new CustomEvent('albert:looks-changed'));
  }

  function floorsSection() {
    const sec = el('section', 'looks-floors');
    sec.append(el('h2', 'section-title', '// FLOORS'));
    sec.append(el('p', 'board-hint', 'Each customer has a floor; a project can override it. The board and the world draw the project\'s floor, else its customer\'s. Images go in the workspace\'s backgrounds/ folder.'));
    if (!L.ws || !L.ws.available || !L.ws.customers.length) {
      sec.append(el('p', 'board-hint', 'No customers yet.'));
      return sec;
    }
    const grid = el('div', 'floors-grid');
    for (const c of L.ws.customers) {
      grid.append(floorCard(`${c.name || c.id}`, 'customer', c.background, `/api/customers/${encodeURIComponent(c.id)}/background`, null));
      for (const p of L.ws.projects.filter((x) => x.customer === c.id)) {
        grid.append(floorCard(`${c.name || c.id} / ${p.name || p.id}`, 'project', p.background, `/api/customers/${encodeURIComponent(c.id)}/projects/${encodeURIComponent(p.id)}/background`, p.effective_background));
      }
    }
    sec.append(grid);
    return sec;
  }

  function floorCard(title, level, own, url, effective) {
    const card = el('article', 'panel floor-card');
    card.append(el('i', 'c4'));
    const prev = el('div', 'floor-preview');
    applyFloor(prev, own || effective || { preset: 'grid' });
    const mini = el('div', 'floor-mini');
    for (const n of ['loop-worker', 'loop-qa', 'loop-scribe']) if (L.looks[n]) mini.append(avatar(n, { size: 40 }));
    prev.append(mini);
    card.append(prev);
    const head = el('div', 'look-name');
    head.append(el('span', '', title), el('span', 'board-chip', own ? level : level === 'project' ? `inherits ${effective ? effective.source : 'default'}` : 'default'));
    card.append(head);

    const preset = el('select');
    preset.setAttribute('aria-label', `${title} floor preset`);
    if (level === 'project') {
      const o = el('option', '', 'inherit');
      o.value = '';
      if (!own) o.selected = true;
      preset.append(o);
    }
    for (const pr of L.bgs.presets || []) {
      const o = el('option', '', pr);
      o.value = pr;
      if (own && own.preset === pr) o.selected = true;
      preset.append(o);
    }
    const tintSel = el('select');
    tintSel.setAttribute('aria-label', `${title} floor tint`);
    const none = el('option', '', 'no tint');
    none.value = '';
    tintSel.append(none);
    for (const [n, hex] of Object.entries(L.bgs.palette || {})) {
      const o = el('option', '', n);
      o.value = hex;
      if (own && own.tint === hex) o.selected = true;
      tintSel.append(o);
    }
    const img = el('select');
    img.setAttribute('aria-label', `${title} floor image`);
    const noImg = el('option', '', 'no image');
    noImg.value = '';
    img.append(noImg);
    for (const f of L.bgs.images || []) {
      const o = el('option', '', f);
      o.value = f;
      if (own && own.image === f) o.selected = true;
      img.append(o);
    }
    const save = async () => {
      const body = preset.value === '' ? { clear: true } : { preset: preset.value, tint: tintSel.value || null, image: img.value || null };
      try {
        await post(url, body);
        L.ws = await fetchJSON('/api/workspace');
      } catch (e) {
        card.dataset.err = e.status === 403 ? 'read-only console: not saved' : e.message;
      }
      render();
    };
    for (const [label, sel] of [['FLOOR', preset], ['TINT', tintSel], ['IMAGE', img]]) {
      const row = el('label', 'look-row');
      row.append(el('span', 'look-part', label), sel);
      sel.addEventListener('change', save);
      card.append(row);
    }
    if (card.dataset.err) card.append(el('span', 'board-hint', card.dataset.err));
    return card;
  }

  /* ---------------- boot ---------------- */

  applyTheme(preferredTheme());
  document.addEventListener('DOMContentLoaded', mountThemeButton);
  if (document.readyState !== 'loading') mountThemeButton();
  // the avatars follow the theme (ink), so redraw whatever shows them
  window.addEventListener('albert:theme', () => {
    if (A.state.view === 'looks') render();
    window.dispatchEvent(new CustomEvent('albert:looks-changed'));
  });
  load();
  // another tab, the world's customiser or the CLI changed a look: reload, then redraw
  document.addEventListener('albert:looks', async () => {
    await load();
    if (A.state.view === 'looks') render();
  });
  document.addEventListener('albert:workspace', async () => {
    if (A.state.view !== 'looks') return;
    try { L.ws = await fetchJSON('/api/workspace'); } catch (e) { /* keep the last copy */ }
    render();
  });

  window.AlbertLooks = { avatar, applyFloor, classOf, load, get ready() { return L.ready; }, get looks() { return L.looks; }, toggleTheme };
  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.looks = { show };
})();
