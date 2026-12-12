// Console :: OFFICE view (the view id stays 'world'). Hosts the Godot office (a web export served at /world/) in an
// iframe. The world opens its own same-origin EventSource on /events and reads /api/runs and
// /api/runs/<id>/trace, so this file only decides whether there is a world to show.
(function () {
  'use strict';
  const A = window.Albert;
  if (!A) return;
  const { el, fetchJSON } = A;
  const W = { config: null, frame: null };
  const root = () => document.getElementById('view-world');

  // The Godot web export needs WebGL 2. Without it the engine shows a blank canvas, so say why
  // and point at the views that still work instead.
  function hasWebGL2() {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch (e) {
      return false;
    }
  }

  async function show() {
    if (!W.config) {
      try { W.config = await fetchJSON('/api/config'); } catch (e) { W.config = { world: false }; }
    }
    const r = root();
    if (!r) return;
    if (W.config.world && !hasWebGL2()) {
      const p = el('div', 'panel board-empty world-empty');
      p.append(el('i', 'c4'), el('div', 'section-title', '// OFFICE NEEDS WEBGL 2'));
      p.append(el('p', 'board-empty-body', 'This browser has WebGL 2 turned off or unavailable, so the Godot office cannot start here. The GRAPH and TRACE tabs show the same run. Turning on hardware acceleration in the browser settings usually fixes it.'));
      r.replaceChildren(p);
      return;
    }
    if (W.config.world) {
      // Keep one iframe alive across tab switches: reloading the engine costs seconds.
      if (!W.frame) {
        W.frame = el('iframe', 'world-frame');
        W.frame.title = ((window.AlbertBrand && window.AlbertBrand.name) || 'Amalia') + ' office';
        // the world reads ?theme once at boot, then follows the console's toggle live
        // and ?brand once, for its titles and the orchestrator's label
        const brand = (window.AlbertBrand && window.AlbertBrand.name) || 'Amalia';
        W.frame.src = '/world/?theme=' + encodeURIComponent(document.documentElement.dataset.theme || 'dark') + '&brand=' + encodeURIComponent(brand);
        W.frame.setAttribute('allow', 'fullscreen');
        r.replaceChildren(W.frame);
      }
      return;
    }
    const p = el('div', 'panel board-empty world-empty');
    p.append(el('i', 'c4'), el('div', 'section-title', '// OFFICE NOT BUILT'));
    p.append(el('p', 'board-empty-body', 'The office view is a Godot 4 web export of the project in world/. The Docker console image builds it by default. Without Docker:'));
    p.append(el('code', 'board-code', 'python3 tools/fetch-godot-web-template.py --out <godot export_templates>/4.8.stable'));
    p.append(el('code', 'board-code', 'godot --headless --path world --export-release "Web" ../console/world/index.html'));
    p.append(el('p', 'board-hint', 'or open world/ in the Godot editor and run it directly: on desktop it connects to http://127.0.0.1:4400 by itself.'));
    r.replaceChildren(p);
  }

  window.AlbertViews = window.AlbertViews || {};
  window.AlbertViews.world = { show };
})();
