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
  const PART_LABEL = { body: 'BODY', eyes: 'EYES', accessory: 'WEARS', color: 'COLOR', style: 'STYLE' };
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

  // The soft style shades every body part with a radial gradient lit from the top left, like
  // the world's _ball/_shape. Gradients live in the avatar's own <defs>, so ids only need to be
  // unique per page: a counter does that.
  let gradSeq = 0;
  const R = { defs: null, soft: true, cache: null };
  function fillOf(col) {
    if (!R.soft || !R.defs || !/^#[0-9a-f]{6}$/i.test(col)) return col;
    if (R.cache.has(col)) return R.cache.get(col);
    const id = `alg${++gradSeq}`;
    const gr = s('radialGradient', { id, cx: '0.36', cy: '0.3', r: '0.78', fx: '0.32', fy: '0.24' });
    gr.append(s('stop', { offset: '0', 'stop-color': tint(col, 0.36) }), s('stop', { offset: '0.55', 'stop-color': col }), s('stop', { offset: '1', 'stop-color': shade(col, 0.32) }));
    R.defs.append(gr);
    const url = `url(#${id})`;
    R.cache.set(col, url);
    return url;
  }
  function poly(points, fill, flat) {
    return s('polygon', { points: points.map(([x, y]) => P(x, y)).join(' '), fill: flat ? fill : fillOf(fill) });
  }
  // Godot's draw_arc: angles in radians, y down, from a0 to a1.
  function arc(cx, cy, r, a0, a1, stroke, w) {
    const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
    const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return s('path', { d: `M${P(x0, y0)} A${r} ${r} 0 ${large} 1 ${P(x1, y1)}`, fill: 'none', stroke, 'stroke-width': w, 'stroke-linecap': 'round' });
  }
  const flatCircle = (cx, cy, r, fill) => s('circle', { cx, cy, r, fill });
  // A shaded ball in soft style: gradient fill plus the specular glint the world draws.
  function circle(cx, cy, r, fill) {
    const c = s('circle', { cx, cy, r, fill: fillOf(fill) });
    if (!R.soft || r < 5) return c;
    const g = s('g', {});
    g.append(c, s('circle', { cx: cx - r * 0.3, cy: cy - r * 0.41, r: r * 0.13, fill: 'rgba(255,255,255,0.5)' }));
    return g;
  }
  function rect(x, y, w, h, fill, rr) {
    const a = { x, y, width: w, height: h, fill: fillOf(fill) };
    if (R.soft) a.rx = a.ry = rr === undefined ? Math.min(6, w / 2, h / 2) : rr;
    return s('rect', a);
  }
  const flatRect = (x, y, w, h, fill) => s('rect', { x, y, width: w, height: h, fill });
  const line = (x0, y0, x1, y1, stroke, w) => s('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke, 'stroke-width': w, 'stroke-linecap': 'round' });
  const ellipse = (cx, cy, rx, ry, fill) => s('ellipse', { cx, cy, rx, ry, fill: fillOf(fill) });
  function semi(cx, cy, r) {
    const pts = [];
    for (let i = 0; i <= 12; i++) {
      const a = Math.PI + (Math.PI * i) / 12;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return pts;
  }
  const HORN = '#f2e6c9';
  // Godot's Color.from_hsv(h + 0.45) iris: a complementary hue so eyes pop on any body.
  function iris(col) {
    const [r, g, b] = hexToRgb(col).map((v) => v / 255);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h / 6 + 0.45 + 1) % 1;
    const v = 0.72, sat = 0.55, k = (n) => (n + h * 6) % 6;
    const f = (n) => v - v * sat * Math.max(0, Math.min(k(n), 4 - k(n), 1));
    return rgbToHex([f(5) * 255, f(3) * 255, f(1) * 255]);
  }

  function drawBody(g, body, col) {
    const sh = shade(col, 0.3);
    const c = [0, -30];
    switch (body) {
      case 'round':
        g.append(circle(0, -20, 19, col), circle(-8, -2, 4, sh), circle(8, -2, 4, sh));
        return { h: [0, -26], r: 16, neck: -10 };
      case 'boxy':
        g.append(rect(-17, -21, 34, 25, col, 5), rect(-15, -44, 30, 24, col), rect(-19, -37, 4, 9, sh, 2), rect(15, -37, 4, 9, sh, 2), rect(-6, -15, 12, 8, sh, 2));
        return { h: [0, -32], r: 14, neck: -20 };
      case 'slim':
        g.append(rect(-10, -36, 20, 40, col, 9), circle(0, -36, 10, col), line(-10, -18, 10, -18, sh, 2));
        return { h: [0, -34], r: 10, neck: -22 };
      case 'drone': {
        const hy = -34;
        g.append(rect(-20, hy - 1, 40, 4, sh, 2), circle(0, hy, 15, col), line(0, hy - 15, 0, hy - 21, sh, 2), line(-15, hy - 22, 15, hy - 22, tint(col, 0.25), 2.5), flatCircle(0, hy + 19, 3.5, 'rgba(245,179,0,0.35)'));
        return { h: [0, hy], r: 15, neck: hy + 15, noAntenna: true };
      }
      case 'cat':
        g.append(rect(-12, -22, 24, 24, col, 9),
          poly([[-13, -33], [-11, -51], [-2, -41]], col), poly([[13, -33], [11, -51], [2, -41]], col), circle(0, -30, 13, col),
          poly([[-10, -38], [-10, -47], [-5, -41]], R.soft ? '#f4a3b5' : tint(col, 0.3), true), poly([[10, -38], [10, -47], [5, -41]], R.soft ? '#f4a3b5' : tint(col, 0.3), true),
          arc(20, -10, 9, Math.PI * 0.5, Math.PI * 1.7, col, 3.5), line(-4, -25, -14, -26, sh, 1), line(4, -25, 14, -26, sh, 1));
        return { h: [0, -30], r: 13, neck: -18, noAntenna: true };
      case 'owl':
        g.append(poly([[-15, -34], [-13, -46], [-6, -39]], col), poly([[15, -34], [13, -46], [6, -39]], col),
          circle(0, -22, 18, col), circle(0, -15, 11, tint(col, 0.28)),
          poly([[-3, -27], [3, -27], [0, -22]], '#f5b300', true));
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
      case 'blob': {
        const by = -24;
        g.append(poly([[-13, by - 15], [-9, by - 26], [-4, by - 18]], tint(col, 0.15)), poly([[13, by - 15], [9, by - 26], [4, by - 18]], tint(col, 0.15)), ellipse(0, by, 23, 21, col));
        return { h: [0, by - 3], r: 17, neck: by + 14, noAntenna: true };
      }
      case 'furball': {
        const fy = -24;
        const fur = [];
        for (let i = 0; i < 40; i++) {
          const a = (Math.PI * 2 * i) / 40, rad = 21 + (i % 2 === 0 ? 3.5 : 0);
          fur.push([Math.cos(a) * rad, fy + Math.sin(a) * rad]);
        }
        g.append(poly([[-9, fy - 18], [-14, fy - 31], [-3, fy - 20]], HORN), poly([[9, fy - 18], [14, fy - 31], [3, fy - 20]], HORN), poly(fur, col));
        return { h: [0, fy - 3], r: 17, neck: fy + 14, noAntenna: true };
      }
      case 'horned': {
        g.append(rect(-22, -32, 44, 36, col, 15), ellipse(0, -11, 12, 10, tint(col, 0.3)));
        for (const sx of [-1, 1]) {
          g.append(poly([[sx * 10, -45], [sx * 21, -52], [sx * 25, -64], [sx * 18, -57], [sx * 6, -49]], HORN), poly([[sx * 14, -35], [sx * 23, -41], [sx * 15, -31]], shade(col, 0.1)));
        }
        g.append(circle(0, -34, 16, col));
        return { h: [0, -34], r: 16, neck: -18, noAntenna: true };
      }
      case 'slime': {
        const sy = -22;
        const pts = [];
        for (let i = 0; i <= 16; i++) {
          const a = Math.PI + (Math.PI * i) / 16;
          pts.push([Math.cos(a) * 21, sy + Math.sin(a) * 22]);
        }
        for (let i = 0; i < 9; i++) pts.push([21 - (i * 42) / 8, sy + 20 + (i % 3 === 1 ? 5 : 0)]);
        const sp = poly(pts, col);
        sp.setAttribute('fill-opacity', '0.9');
        g.append(sp, flatCircle(-9, sy + 8, 1.6, 'rgba(255,255,255,0.3)'), flatCircle(2, sy - 2, 2, 'rgba(255,255,255,0.3)'));
        return { h: [0, sy - 6], r: 17, neck: sy + 10, noAntenna: true };
      }
      case 'octo': {
        for (let i = 0; i < 6; i++) {
          const x0 = -15 + i * 6;
          const pts = [];
          for (let j = 0; j < 7; j++) pts.push(P(x0 + Math.sin(i + j * 0.7) * 2.5 * j / 6 + x0 * 0.04 * j, -22 + j * 4.5));
          g.append(s('polyline', { points: pts.join(' '), fill: 'none', stroke: shade(col, 0.12), 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        }
        g.append(circle(0, -32, 18, col));
        return { h: [0, -30], r: 16, neck: -16, noAntenna: true };
      }
      case 'yeti': {
        const ty = -36;
        const pts = [];
        for (let i = 0; i <= 12; i++) {
          const a = Math.PI + (Math.PI * i) / 12, rr = 17 + (i % 2 === 0 ? 2.5 : 0);
          pts.push([Math.cos(a) * rr, ty + Math.sin(a) * rr]);
        }
        for (let i = 0; i <= 10; i++) pts.push([19 + (i % 2 === 0 ? 2.5 : 0), ty + i * 4]);
        for (let i = 0; i <= 10; i++) pts.push([-19 - (i % 2 === 0 ? 2.5 : 0), ty + 40 - i * 4]);
        g.append(poly(pts, col), ellipse(0, -34, 12.5, 11.5, tint(col, 0.45)));
        return { h: [0, -35], r: 12, neck: -20, noAntenna: true };
      }
      case 'dino': {
        const spike = shade(col, 0.15);
        g.append(poly([[12, -12], [31, -17], [15, -2]], col));
        for (const [x, y, a] of [[4, -47, -1.3], [11, -42, -0.8], [15, -33, -0.3], [18, -23, 0.1]]) {
          const dx = Math.cos(a), dy = Math.sin(a);
          g.append(poly([[x + dy * 4, y - dx * 4], [x + dx * 8, y + dy * 8], [x - dy * 4, y + dx * 4]], spike));
        }
        g.append(circle(2, -16, 16, col), ellipse(0, -11, 8, 9, tint(col, 0.3)), circle(-2, -34, 14, col));
        return { h: [-2, -34], r: 14, neck: -20, noAntenna: true };
      }
      case 'mushroom': {
        const cap = [];
        for (let i = 0; i <= 16; i++) {
          const a = Math.PI + (Math.PI * i) / 16;
          cap.push([Math.cos(a) * 25, -28 + Math.sin(a) * 19]);
        }
        for (let i = 1; i <= 5; i++) cap.push([25 - (i * 50) / 6, -28 + 3 * Math.sin((Math.PI * i) / 6)]);
        g.append(rect(-12, -30, 24, 34, isLight() ? '#efe2c8' : '#f3e9d6', 10), poly(cap, col));
        for (const [x, y] of [[-12, -36], [3, -42], [14, -33], [-3, -31]]) g.append(flatCircle(x, y, y < -35 ? 3.2 : 2.4, 'rgba(255,255,255,0.85)'));
        return { h: [0, -17], r: 11, neck: -6, noAntenna: true };
      }
      case 'queen': {
        // The queen of all the monsters: a crimson cape with an ermine hem behind a plump body,
        // an ermine collar, curled horns under a jewelled crown, and a scepter at her side.
        const cape = '#b3123f', ermine = '#fbf7ee', spot = '#1b1b22';
        const capePts = [[-13, -32]];
        for (let i = 0; i <= 8; i++) capePts.push([-27 + (54 * i) / 8, -3 + Math.sin((Math.PI * i) / 8) * 2.5]);
        capePts.push([13, -32]);
        g.append(poly(capePts, cape), rect(-27, -6, 54, 6, ermine, 3));
        for (const x of [-20, -9, 2, 13, 22]) g.append(ellipse(x, -3, 1, 1.8, spot));
        g.append(ellipse(0, -16, 17, 16, col), ellipse(0, -12, 9, 8, tint(col, 0.3)), ellipse(0, -26, 15, 5, ermine));
        for (const x of [-8, 0, 8]) g.append(ellipse(x, -26, 0.9, 1.6, spot));
        for (const sx of [-1, 1]) g.append(poly([[sx * 10, -45], [sx * 19, -53], [sx * 18, -46], [sx * 13, -42]], HORN));
        g.append(circle(0, -36, 15, col));
        // the scepter: a gold rod with an orb, held in a small hand
        g.append(line(21, -5, 24, -38, '#c99a1c', 2.6), circle(24.3, -41, 3.6, '#f2c230'), flatCircle(24.3, -41, 1.3, '#e5484d'), circle(21, -17, 3.4, col));
        // the crown: five points, a band, pearls on the tips and three jewels
        const cy = -48;
        g.append(poly([[-11, cy + 2], [-12.5, cy - 10], [-6.5, cy - 4], [0, cy - 14], [6.5, cy - 4], [12.5, cy - 10], [11, cy + 2]], '#f2c230'),
          rect(-11.5, cy - 1, 23, 4, '#d9a514', 1.5));
        for (const [x, y] of [[-12.5, cy - 10], [0, cy - 14], [12.5, cy - 10]]) g.append(flatCircle(x, y, 1.7, '#fff8e7'));
        g.append(flatCircle(0, cy + 1, 1.7, '#e5484d'), flatCircle(-6, cy + 1, 1.2, '#3b82f6'), flatCircle(6, cy + 1, 1.2, '#22c55e'));
        return { h: [0, -36], r: 15, neck: -22, noAntenna: true };
      }
      default:
        g.append(rect(-13, -24, 26, 26, col, 7), circle(c[0], c[1], 13, col));
        return { h: [0, -30], r: 13, neck: -18 };
    }
  }

  function glossyEye(g, x, y, er, col, e) {
    g.append(flatCircle(x, y + 0.8, er + 0.9, 'rgba(0,0,0,0.18)'), flatCircle(x, y, er, '#fff'), flatCircle(x, y, er * 0.62, iris(col)), flatCircle(x, y, er * 0.34, e),
      flatCircle(x + er * 0.22, y - er * 0.28, Math.max(er * 0.2, 1), 'rgba(255,255,255,0.95)'));
  }

  function drawEyes(g, eyes, h, r, col) {
    const e = isLight() ? '#0d1219' : '#02080d';
    const d = r * 0.42;
    const [hx, hy] = h;
    switch (eyes) {
      case 'visor':
        g.append(flatRect(hx - r * 0.72, hy - 4, r * 1.44, 7, e), flatCircle(hx + r * 0.2, hy - 0.5, 2.2, tint(col, 0.5)));
        return;
      case 'wide':
        for (const sx of [-1, 1]) g.append(flatCircle(hx + sx * d, hy - 1, 4.6, '#fff'), flatCircle(hx + sx * d, hy - 1, 2.3, e));
        return;
      case 'sleepy':
        for (const sx of [-1, 1]) g.append(line(hx + sx * d - 3.5, hy, hx + sx * d + 3.5, hy, e, 2));
        return;
      case 'happy':
        for (const sx of [-1, 1]) g.append(arc(hx + sx * d, hy + 1, 3.5, Math.PI, Math.PI * 2, e, 2));
        return;
      case 'mono':
        g.append(flatCircle(hx, hy - 1, 6, '#fff'), flatCircle(hx, hy - 1, 3, e));
        return;
      case 'big': {
        const er = Math.max(r * 0.31, 4);
        for (const sx of [-1, 1]) glossyEye(g, hx + sx * r * 0.41, hy - 1, er, col, e);
        return;
      }
      case 'cyclops':
        glossyEye(g, hx, hy - 2, Math.max(r * 0.5, 6), col, e);
        return;
      case 'googly': {
        const gr = Math.max(r * 0.3, 4);
        for (const sx of [-1, 1]) {
          const x = hx + sx * r * 0.42, y = hy - 2;
          g.append(flatCircle(x, y, gr, '#fff'), s('circle', { cx: x, cy: y, r: gr, fill: 'none', stroke: e, 'stroke-opacity': 0.6, 'stroke-width': 1 }),
            flatCircle(x + sx * gr * 0.2, y + gr * 0.3, gr * 0.46, e));
        }
        return;
      }
      default:
        g.append(flatRect(hx - d - 2, hy - 3, 4, 5, e), flatRect(hx + d - 2, hy - 3, 4, 5, e));
    }
  }

  // Soft style faces get a mouth and blush, like _draw_face in the world. The mouth follows
  // the mood: a smile at rest, an "o" of concentration at work, a wide grin when happy, a
  // frown when angry, a little "o" snore asleep, a flat line while waiting.
  function drawFace(g, look, h, r, mood, soft) {
    if (look.eyes === 'visor' || ['drone', 'owl', 'boxy'].includes(look.body)) return;
    const e = isLight() ? '#0d1219' : '#02080d';
    const [hx, hy] = h;
    const my = hy + r * (look.eyes === 'cyclops' ? 0.74 : 0.52);
    if (soft && look.body !== 'mushroom') {
      const blush = mood === 'angry' ? 'rgba(255,60,60,0.45)' : mood === 'happy' ? 'rgba(255,107,128,0.42)' : 'rgba(255,107,128,0.28)';
      for (const sx of [-1, 1]) g.append(flatCircle(hx + sx * r * 0.66, hy + r * 0.3, r * 0.15, blush));
    }
    switch (mood) {
      case 'happy': {
        const pts = [];
        for (let i = 0; i <= 8; i++) {
          const a = (Math.PI * i) / 8;
          pts.push([hx + Math.cos(a) * r * 0.3, my - r * 0.06 + Math.sin(a) * r * 0.26]);
        }
        g.append(poly(pts, '#5a1a24', true), flatCircle(hx, my + r * 0.1, r * 0.1, '#f27a8c'));
        return;
      }
      case 'angry':
        g.append(arc(hx, my + r * 0.26, r * 0.22, Math.PI * 1.15, Math.PI * 1.85, e, 1.8));
        return;
      case 'working':
        g.append(flatCircle(hx, my, r * 0.08 + 0.7, '#5a1a24'));
        return;
      case 'sleeping':
        g.append(s('ellipse', { cx: hx, cy: my, rx: r * 0.07 + 0.6, ry: r * 0.1 + 0.8, fill: '#5a1a24', class: 'av-snore' }));
        return;
      case 'waiting':
        g.append(line(hx - r * 0.14, my, hx + r * 0.14, my, e, 1.6));
        return;
      default:
        if (soft) g.append(arc(hx, my - r * 0.1, r * 0.2, Math.PI * 0.15, Math.PI * 0.85, e, 1.6));
    }
  }

  // Eyes for the moods that change them: shut (asleep), "^ ^" (happy). Angry keeps the eyes
  // and adds brows; the rest keep the look's own eyes.
  function moodEyes(g, look, h, r, mood) {
    const e = isLight() ? '#0d1219' : '#02080d';
    const [hx, hy] = h;
    const one = ['mono', 'cyclops'].includes(look.eyes);
    const xs = one ? [0] : [-1, 1];
    const d = one ? 0 : look.eyes === 'big' || look.eyes === 'googly' ? r * 0.41 : r * 0.42;
    const w = one ? 5 : 3.6;
    for (const sx of xs) {
      const x = hx + sx * d;
      if (mood === 'sleeping') g.append(arc(x, hy - 2.5, w, Math.PI * 0.15, Math.PI * 0.85, e, 2));
      else g.append(arc(x, hy + 1.5, w, Math.PI * 1.15, Math.PI * 1.85, e, 2.2));
    }
  }

  function moodBrows(g, look, h, r) {
    const e = isLight() ? '#0d1219' : '#02080d';
    const [hx, hy] = h;
    const one = ['mono', 'cyclops'].includes(look.eyes);
    const d = r * 0.42;
    const y = hy - Math.max(r * 0.42, 6.5);
    if (one) {
      g.append(line(hx - 6, y - 2, hx, y + 1.5, e, 2.2), line(hx, y + 1.5, hx + 6, y - 2, e, 2.2));
      return;
    }
    // inner ends low: the classic cartoon scowl
    for (const sx of [-1, 1]) g.append(line(hx + sx * (d + 4.5), y - 2.5, hx + sx * (d - 3.5), y + 1.5, e, 2.2));
  }

  // Everything that moves around the agent rather than with it: the laptop and hands at work,
  // rising Zs asleep, steam and an anger mark when something broke, sparkles on a pass, a
  // question mark while it waits for you. Classes drive the CSS animations in v2.css.
  function moodFx(fx, mood, f, col) {
    const [hx, hy] = f.h;
    const r = f.r;
    const top = hy - r;
    switch (mood) {
      case 'working': {
        const lap = s('g', { class: 'av-laptop' });
        lap.append(
          s('rect', { x: -16, y: -1, width: 32, height: 3.5, rx: 1.5, fill: isLight() ? '#8a96a8' : '#3a4656' }),
          s('rect', { x: -12, y: -15, width: 24, height: 14.5, rx: 2, fill: isLight() ? '#5b6778' : '#222c38' }),
          s('rect', { x: -10, y: -13, width: 20, height: 10.5, rx: 1, fill: col, class: 'av-screen' }),
          s('rect', { x: -7, y: -11, width: 8, height: 1.5, fill: '#ffffff', opacity: 0.85, class: 'av-code av-code1' }),
          s('rect', { x: -7, y: -8.4, width: 12, height: 1.5, fill: '#ffffff', opacity: 0.6, class: 'av-code av-code2' }),
          s('rect', { x: -7, y: -5.8, width: 6, height: 1.5, fill: '#ffffff', opacity: 0.75, class: 'av-code av-code3' }),
        );
        fx.append(lap,
          s('circle', { cx: -10, cy: -1, r: 3.2, fill: shade(col, 0.1), class: 'av-hand av-hand-l' }),
          s('circle', { cx: 10, cy: -1, r: 3.2, fill: shade(col, 0.1), class: 'av-hand av-hand-r' }),
          s('path', { d: `M${P(hx + r * 0.95, top + r * 0.35)} q 2.4 3.6 0 5 q -2.4 -1.4 0 -5 z`, fill: '#7fd6ff', class: 'av-sweat' }));
        // now and then a light bulb: it just had an idea
        const bulb = s('g', { class: 'av-idea' });
        bulb.append(s('circle', { cx: hx - r * 0.2, cy: top - 9, r: 4.2, fill: '#ffd84a' }),
          s('rect', { x: hx - r * 0.2 - 2, y: top - 5.4, width: 4, height: 2.6, rx: 0.6, fill: '#8a96a8' }),
          s('circle', { cx: hx - r * 0.2 - 1.3, cy: top - 10.3, r: 1.2, fill: '#ffffff', opacity: 0.8 }));
        fx.append(bulb);
        return;
      }
      case 'sleeping':
        for (let i = 1; i <= 3; i++) {
          const z = s('text', { x: hx + r * 0.45 + i * 4.5, y: top + 2 - i * 4.5, class: `av-z av-z${i}`, 'font-size': 7 + i * 2.6 });
          z.textContent = 'z';
          fx.append(z);
        }
        return;
      case 'angry': {
        fx.append(s('ellipse', { cx: hx, cy: hy - r * 0.15, rx: r * 0.9, ry: r * 0.6, fill: '#ff3b3b', class: 'av-flush' }));
        const vx = hx + r * 0.72, vy = top + 2;
        const vein = s('g', { class: 'av-vein' });
        for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) vein.append(arc(vx + a * 2.6, vy + b * 2.6, 2.4, Math.atan2(-b, -a) - 0.9, Math.atan2(-b, -a) + 0.9, '#ff2d2d', 1.6));
        fx.append(vein);
        for (const sx of [-1, 1]) fx.append(s('circle', { cx: hx + sx * r * 0.85, cy: top + 3, r: 3.4, fill: isLight() ? '#c7ced8' : '#e8eef6', class: `av-steam av-steam${sx < 0 ? 'l' : 'r'}` }));
        return;
      }
      case 'happy': {
        const star = (x, y, k, cls) => s('path', { d: `M${P(x, y - k)} Q ${P(x, y)} ${P(x + k, y)} Q ${P(x, y)} ${P(x, y + k)} Q ${P(x, y)} ${P(x - k, y)} Q ${P(x, y)} ${P(x, y - k)} z`, fill: '#ffd23f', class: `av-spark ${cls}` });
        fx.append(star(hx - r - 5, top + 3, 5, 'av-spark1'), star(hx + r + 6, top, 6, 'av-spark2'), star(hx + r * 0.25, top - 10, 4, 'av-spark3'));
        // a little confetti falling past
        ['#ff6b8b', '#5ad1ff', '#7cf29a', '#ffd54a'].forEach((c, i) => fx.append(s('rect', { x: hx - 14 + i * 9, y: top - 14, width: 2.6, height: 1.6, rx: 0.4, fill: c, class: `av-conf av-conf${i + 1}` })));
        return;
      }
      case 'waiting': {
        const q = s('text', { x: hx + r * 0.7, y: top + 1, class: 'av-q', 'font-size': 15 });
        q.textContent = '?';
        fx.append(q);
        return;
      }
      default:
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
        g.append(arc(hx, hy, r + 3, Math.PI * 1.08, Math.PI * 1.92, dark, 3), flatRect(hx - r - 5, hy - 5, 6, 11, dark), flatRect(hx + r - 1, hy - 5, 6, 11, dark),
          line(hx + r + 1, hy + 5, hx + r * 0.4, hy + r * 0.75, dark, 1.5), flatCircle(hx + r * 0.4, hy + r * 0.75, 2.2, dark));
        return;
      case 'cap': {
        const cc = col.toLowerCase() === red ? '#4c9dff' : red;
        g.append(poly(semi(hx, hy - r * 0.3, r + 1), cc), flatRect(hx, hy - r * 0.34, r + 10, 3.5, shade(cc, 0.2)));
        return;
      }
      case 'glasses':
        for (const sx of [-1, 1]) g.append(arc(hx + sx * d, hy - 1, 5, 0, Math.PI * 2 - 0.001, dark, 1.6));
        g.append(line(hx - d + 5, hy - 1, hx + d - 5, hy - 1, dark, 1.6));
        return;
      case 'beret': {
        const bc = isLight() ? '#5a4a8b' : '#3a2f5b';
        const be = s('ellipse', { cx: hx - 2, cy: hy - r * 0.82, rx: r * 1.02, ry: r * 0.38, fill: fillOf(bc), transform: `rotate(-10 ${hx - 2} ${hy - r * 0.82})` });
        g.append(be, flatCircle(hx - 1, hy - r * 1.22, 2.2, bc));
        return;
      }
      case 'hardhat':
        g.append(poly(semi(hx, hy - r * 0.22, r + 2), gold), flatRect(hx - r - 5, hy - r * 0.26, 2 * r + 10, 3.5, shade(gold, 0.15)), line(hx, hy - r * 1.22 - 1, hx, hy - r * 0.3, shade(gold, 0.25), 2));
        return;
      case 'bowtie': {
        const ny = neck + 2;
        g.append(poly([[hx, ny], [hx - 8, ny - 5], [hx - 8, ny + 5]], red), poly([[hx, ny], [hx + 8, ny - 5], [hx + 8, ny + 5]], red), flatCircle(hx, ny, 2.4, shade(red, 0.25)));
        return;
      }
      case 'crown': {
        const y = hy - r + 1;
        g.append(poly([[hx - 10, y], [hx - 11, y - 10], [hx - 5, y - 4], [hx, y - 12], [hx + 5, y - 4], [hx + 11, y - 10], [hx + 10, y]], gold), flatCircle(hx, y - 12, 1.8, red));
        return;
      }
      case 'monocle':
        g.append(arc(hx + d, hy - 1, 5.5, 0, Math.PI * 2 - 0.001, gold, 1.8), line(hx + d + 4, hy + 3, hx + r * 0.7, hy + r + 6, gold, 1));
        return;
      case 'scarf': {
        const [rr, gg, bb] = hexToRgb(col);
        const sc = rgbToHex([255 - rr * 0.6, 255 - gg * 0.6, 255 - bb * 0.6]);
        g.append(rect(hx - r * 0.95, neck - 2, r * 1.9, 6, sc, 3), rect(hx + r * 0.25, neck + 2, 5, 13, shade(sc, 0.1), 2));
        return;
      }
      case 'horns':
        for (const sx of [-1, 1]) g.append(poly([[hx + sx * r * 0.35, hy - r * 0.8], [hx + sx * r * 0.95, hy - r * 1.55], [hx + sx * r * 0.8, hy - r * 0.7]], HORN));
        return;
      case 'bow': {
        const bw = '#ff6fa8', bx = hx + r * 0.45, by = hy - r * 0.88;
        g.append(poly([[bx, by], [bx - 9, by - 6], [bx - 9, by + 6]], bw), poly([[bx, by], [bx + 9, by - 6], [bx + 9, by + 6]], bw), flatCircle(bx, by, 2.6, shade(bw, 0.15)));
        return;
      }
      case 'flower': {
        const fx = hx - r * 0.5, fy = hy - r * 0.9;
        for (let i = 0; i < 5; i++) {
          const a = (Math.PI * 2 * i) / 5;
          g.append(flatCircle(fx + Math.cos(a) * 4.2, fy + Math.sin(a) * 4.2, 3.2, '#fff4fb'));
        }
        g.append(flatCircle(fx, fy, 2.8, gold));
        return;
      }
      case 'partyhat': {
        const top = [hx + r * 0.2, hy - r * 2.1], bl = [hx - r * 0.55, hy - r * 0.78], br = [hx + r * 0.75, hy - r * 0.62];
        const at = (p, k) => [p[0] + (top[0] - p[0]) * k, p[1] + (top[1] - p[1]) * k];
        const [a1, b1, a2, b2] = [at(bl, 0.4), at(br, 0.4), at(bl, 0.7), at(br, 0.7)];
        g.append(poly([bl, top, br], '#7b61ff'), line(a1[0], a1[1], b1[0], b1[1], '#ffd23f', 2), line(a2[0], a2[1], b2[0], b2[1], '#3ddc97', 2), flatCircle(top[0], top[1], 3, '#ff5d8f'));
        return;
      }
      case 'goggles':
        g.append(line(hx - r - 1, hy - r * 0.45, hx + r + 1, hy - r * 0.45, '#3b3b46', 3));
        for (const sx of [-1, 1]) {
          const gx = hx + sx * d, gy = hy - r * 0.55;
          g.append(circle(gx, gy, 5.6, '#c9a227'), flatCircle(gx, gy, 4, 'rgba(127,214,255,0.85)'), flatCircle(gx - 1.4, gy - 1.6, 1.2, 'rgba(255,255,255,0.9)'));
        }
        return;
      default:
    }
  }

  const MOODS = ['idle', 'working', 'sleeping', 'angry', 'happy', 'waiting'];
  // The last mood drawn per place (opts.key), so an avatar whose mood just changed pops and
  // shows an emote once, like a double take, instead of silently swapping.
  const lastMood = new Map();

  // A thought balloon with the new mood's sign: a heart, an anger mark, a z, a ? or a !.
  function emote(mood, f) {
    const [hx, hy] = f.h;
    const x = hx + f.r * 0.95, y = hy - f.r - 13;
    const g = s('g', { class: 'av-emote', 'aria-hidden': 'true' });
    g.append(s('circle', { cx: x, cy: y, r: 8.5, fill: isLight() ? '#ffffff' : '#1b2430', stroke: '#b07cff', 'stroke-width': 1 }),
      s('circle', { cx: x - 6, cy: y + 8, r: 2, fill: isLight() ? '#ffffff' : '#1b2430', stroke: '#b07cff', 'stroke-width': 0.8 }));
    if (mood === 'happy') g.append(s('path', { d: `M${P(x, y + 4.5)} L ${P(x - 4.6, y)} A 2.4 2.4 0 0 1 ${P(x, y - 2.4)} A 2.4 2.4 0 0 1 ${P(x + 4.6, y)} Z`, fill: '#ff5a7a' }));
    else if (mood === 'angry') for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) g.append(arc(x + a * 2.2, y + b * 2.2, 2.1, Math.atan2(-b, -a) - 0.9, Math.atan2(-b, -a) + 0.9, '#ff2d2d', 1.5));
    else {
      const t = s('text', { x, y: y + 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: mood === 'sleeping' ? '#b07cff' : '#f2c230', 'font-family': 'monospace' });
      t.textContent = { sleeping: 'z', waiting: '?', working: '!' }[mood] || '…';
      g.append(t);
    }
    return g;
  }
  const MOOD_WORD = { idle: 'idle', working: 'working', sleeping: 'asleep', angry: 'angry', happy: 'happy', waiting: 'waiting for you' };
  // Each avatar starts its loops at a different point, so a grid of agents never moves in step.
  function phaseOf(name) {
    let h = 0;
    for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return ((h % 1000) / 1000) * 4;
  }

  /**
   * An agent as an SVG element; look defaults to the saved/default look for name.
   * opts.mood: idle | working | sleeping | angry | happy | waiting (animated in v2.css).
   */
  function avatar(name, opts = {}) {
    const look = opts.look || L.looks[name] || { body: 'classic', eyes: 'dots', accessory: 'none', color: 'class', style: 'soft' };
    const cls = opts.cls || classOf(name);
    const col = ink(lookColor(look.color, cls));
    const size = opts.size || 48;
    const soft = look.style !== 'flat';
    const mood = MOODS.includes(opts.mood) ? opts.mood : 'idle';
    let popped = false;
    if (opts.key) {
      const prev = lastMood.get(opts.key);
      lastMood.set(opts.key, mood);
      popped = prev !== undefined && prev !== mood;
    }
    const svg = s('svg', {
      viewBox: '-32 -66 64 72', width: size, height: size, class: `avatar mood-${mood}${popped ? ' av-pop' : ''}`, role: 'img',
      'aria-label': `${name}: ${look.body}, ${look.eyes} eyes, ${look.accessory}${soft ? '' : ', flat'}, ${MOOD_WORD[mood]}`,
      style: `--av-phase:-${phaseOf(name).toFixed(2)}s`,
    });
    svg.dataset.mood = mood;
    const defs = s('defs', {});
    svg.append(defs);
    R.defs = defs;
    R.soft = soft;
    R.cache = new Map();
    try {
      if (soft) svg.append(s('ellipse', { cx: 0, cy: 3, rx: 20, ry: 4, fill: 'rgba(0,0,0,0.18)', class: 'av-shadow' }));
      // av-rig moves as one (hop, shake, breathe); av-eyes blinks; av-fx floats around it.
      const g = s('g', { class: 'av-rig' });
      const f = drawBody(g, look.body, col);
      if (!f.noAntenna) g.append(line(f.h[0], f.h[1] - f.r, f.h[0], f.h[1] - f.r - 7, col, 2), circle(f.h[0], f.h[1] - f.r - 8, 3, mood === 'working' ? '#f2c230' : mood === 'angry' ? '#ff4d4d' : col));
      const eyes = s('g', { class: 'av-eyes' });
      if ((mood === 'sleeping' || mood === 'happy') && look.eyes !== 'visor') moodEyes(eyes, look, f.h, f.r, mood);
      else drawEyes(eyes, look.eyes, f.h, f.r, col);
      g.append(eyes);
      if (mood === 'angry') moodBrows(g, look, f.h, f.r);
      drawFace(g, look, f.h, f.r, mood, soft);
      drawAccessory(g, look.accessory, f.h, f.r, f.neck, col);
      svg.append(g);
      if (mood !== 'idle') {
        const fx = s('g', { class: 'av-fx', 'aria-hidden': 'true' });
        moodFx(fx, mood, f, col);
        svg.append(fx);
      }
      if (popped) svg.append(emote(mood, f));
    } finally {
      R.defs = null;
      R.cache = null;
    }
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
      ? 'Pick a body (classic or monster), eyes, something to wear, a color and a style (soft shaded or flat) for each agent. Changes save to looks.json in the workspace and show in the office and on the board at once.'
      : 'This console is read-only (started without --allow-board-writes): changes preview here but are not saved. Or run: node _workspace.mjs look set <agent> --body owl'));
    wrap.append(head);
    const names = Object.keys(L.looks).sort((a, b) => order(a) - order(b) || a.localeCompare(b));
    wrap.append(moodsSection(names));
    const grid = el('div', 'looks-grid');
    for (const n of names) grid.append(lookCard(n));
    wrap.append(grid);
    wrap.append(floorsSection());
    r.replaceChildren(wrap);
  }

  // Every mood side by side for one agent, as it shows on the board, in Fleet and on HOME.
  const MOOD_CAPTION = { idle: 'idle', working: 'working', sleeping: 'sleeping', angry: 'something broke', happy: 'passed', waiting: 'needs you' };
  function moodsSection(names) {
    const sec = el('section', 'panel look-moods-panel');
    sec.append(el('i', 'c4'));
    const head = el('div', 'looks-head');
    head.append(el('h3', 'section-title', '// MOODS'));
    const pick = el('select');
    pick.setAttribute('aria-label', 'Agent to show in every mood');
    for (const n of names) {
      const o = el('option', '', n.replace(/^loop-/, ''));
      o.value = n;
      if (n === (L.moodAgent || 'loop-worker')) o.selected = true;
      pick.append(o);
    }
    head.append(pick);
    sec.append(head);
    sec.append(el('p', 'board-hint', 'Agents act out what they are doing: typing on a laptop while working, snoring through a usage limit or a quiet night, fuming when work fails or a card is blocked, hopping when it passes, and holding up a question mark when a card needs you.'));
    const strip = el('div', 'mood-strip');
    const fill = () => {
      strip.textContent = '';
      for (const m of MOODS) {
        const fig = el('figure');
        fig.append(avatar(pick.value, { size: 96, mood: m }), el('figcaption', '', MOOD_CAPTION[m]));
        strip.append(fig);
      }
    };
    pick.addEventListener('change', () => { L.moodAgent = pick.value; fill(); });
    fill();
    sec.append(strip);
    return sec;
  }

  function order(name) {
    return ['orchestrator', 'planner', 'producer', 'critic', 'maintainer', 'guest'].indexOf(classOf(name));
  }

  function lookCard(name) {
    const card = el('article', 'panel look-card');
    card.append(el('i', 'c4'));
    const stage = el('div', 'look-stage');
    stage.append(avatar(name, { size: 92 }));
    card.append(stage);
    const title = el('div', 'look-name');
    const shown = name === 'albert' ? ((window.AlbertBrand && window.AlbertBrand.name) || 'Amalia') : name.replace(/^loop-/, '');
    title.append(el('span', '', shown), el('span', 'board-chip', name === 'albert' ? 'queen' : classOf(name)));
    card.append(title);
    const look = L.looks[name];
    const lists = { body: L.catalog.bodies, eyes: L.catalog.eyes, accessory: L.catalog.accessories, color: L.catalog.colors, style: L.catalog.styles || ['soft', 'flat'] };
    const monsters = new Set(L.catalog.monsters || []);
    for (const part of ['body', 'eyes', 'accessory', 'color', 'style']) {
      const row = el('label', 'look-row');
      row.append(el('span', 'look-part', PART_LABEL[part]));
      const sel = el('select');
      sel.setAttribute('aria-label', `${name} ${PART_LABEL[part].toLowerCase()}`);
      // bodies split into the classic cast and the monsters, so the long list stays scannable
      const groups = part === 'body' && monsters.size
        ? [['Classic', lists.body.filter((b) => !monsters.has(b))], ['Monsters', lists.body.filter((b) => monsters.has(b))]]
        : [[null, lists[part]]];
      for (const [label, opts] of groups) {
        const parent = label ? el('optgroup') : sel;
        if (label) { parent.label = label; sel.append(parent); }
        for (const opt of opts) {
          const o = el('option', '', opt);
          o.value = opt;
          if ((look[part] || (part === 'style' ? 'soft' : '')) === opt) o.selected = true;
          parent.append(o);
        }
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
    sec.append(el('p', 'board-hint', 'Each customer has a floor; a project can override it. The board and the office draw the project\'s floor, else its customer\'s. Images go in the workspace\'s backgrounds/ folder.'));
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

  window.AlbertLooks = { avatar, applyFloor, classOf, load, MOODS, get ready() { return L.ready; }, get looks() { return L.looks; }, toggleTheme };
  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.looks = { show };
})();
