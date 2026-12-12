// Runs in <head>, before first paint, so a light-theme user never sees a dark flash.
// looks.js owns the toggle; this only applies the saved (or system) choice early.
(function () {
  'use strict';
  let t = null;
  try { t = localStorage.getItem('albert.theme'); } catch (e) { /* storage unavailable */ }
  if (t !== 'light' && t !== 'dark') {
    t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.dataset.theme = t;
})();
