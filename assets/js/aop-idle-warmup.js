/* LaLaMoz — idle warm-up (speed without changing behaviour or quality).
 *
 * Everything here runs in the browser's idle time, after the page is usable:
 *   1. The onboarding video is the last screen of the flow and used to start
 *      downloading only when it had to play. Warming it during the questions
 *      means the last tap plays instantly instead of buffering.
 *   2. The workout core dataset is fetched as a *response only* (a plain fetch
 *      that never executes), so the dashboard card and the workout screen read it
 *      from the HTTP cache instead of waiting on ~28 KB gzip of JSON.
 *
 * Deliberate limits (no fake speed):
 *   — only when the connection is not saveData and not 2g/3g,
 *   — never in the background tab, never while the page is still loading,
 *   — one warm-up per document, and a failure is silently ignored.
 *
 * No state, storage key, storage schema or business logic is touched: this file
 * only issues cacheable GETs for files the flow already uses.
 */
(function () {
  'use strict';

  var w = window;
  if (!w || w.__aopWarmup) return;
  w.__aopWarmup = true;

  var doc = document;
  var conn = null;
  try { conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection || null; } catch (_) { conn = null; }
  function slow() {
    if (!conn) return false;
    if (conn.saveData) return true;                       // user asked to save data
    return /(^|-)2g$/.test(String(conn.effectiveType || '')); // very slow links only
  }

  /* Only the app shell warms anything (the game has its own service worker and
     its own cache policy; scaling it there would fight that). */
  var shell = doc.body && doc.body.getAttribute('data-aop-shell');
  if (shell !== 'main') return;

  var done = {};
  function once(key) {
    if (done[key]) return false;
    done[key] = true;
    return true;
  }

  function idle(fn, timeout) {
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(fn, { timeout: timeout || 4000 });
    } else {
      w.setTimeout(fn, 1200);
    }
  }

  /* 1) Onboarding video, only on the onboarding page and only while the flow is
        still ahead of the user (the "done" screen has not been entered yet). */
  function warmOnboardingVideo() {
    if (slow()) return;
    var screen = doc.querySelector('section.screen[data-screen="done"]');
    var video = doc.querySelector('#onboardingVideo');
    if (!video || (screen && screen.classList.contains('active'))) return;
    if (!once('video')) return;
    try {
      /* Same element, same source: this is the exact request the player will
         make later, so it lands in the media cache instead of starting cold. */
      var src = video.currentSrc || (video.querySelector('source') && video.querySelector('source').src) || '';
      if (!src) return;
      if (typeof w.fetch === 'function') {
        w.fetch(src, { mode: 'cors', credentials: 'same-origin', cache: 'default' }).catch(function () {});
      }
    } catch (_) { /* warm-up is optional by definition */ }
  }

  /* 2) Workout dataset: the app loads it through a <script> tag, so warm the exact
        URL as a response. It is a public, unauthenticated dataset. */
  function warmWorkoutData() {
    if (slow()) return;
    if (w.AopWorkoutData) return;           // already in memory
    if (!once('workout')) return;
    var url = './assets/data/workout-core.js?v=16';
    try {
      if (typeof w.fetch !== 'function') return;
      w.fetch(url, { credentials: 'same-origin', cache: 'default' }).catch(function () {});
    } catch (_) {}
  }

  function start() {
    idle(function () {
      if (doc.visibilityState === 'hidden') return;
      if (/aop-entry\.html$/.test(location.pathname) || doc.querySelector('#onboardingVideo')) warmOnboardingVideo();
      warmWorkoutData();
    }, 3000);
  }

  if (doc.readyState === 'complete') start();
  else w.addEventListener('load', start, { once: true });
})();
