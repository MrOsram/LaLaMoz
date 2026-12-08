/* Lazy milestone video celebrations:
   1) Two completed quests (`aop.reward.two-quests.v1` -> `./VID_20261202_192047_882.mp4`, Escape allowed).
   2) First glass of water ever recorded (`aop.reward.first-water.v1` -> `./WATER.mp4`, mandatory, no controls/buttons/Escape).
   No media request is issued before eligibility. */
(function () {
  'use strict';

  const QUEST_KEY = 'aop.reward.two-quests.v1';
  const WATER_KEY = 'aop.reward.first-water.v1';

  let running = false;
  let questAttempted = false;
  let waterPlayed = false;
  let waterAttempted = false;
  let baselineKnown = false;
  let prevTotalWater = 0;

  try { questAttempted = localStorage.getItem(QUEST_KEY) === 'played'; } catch (_) {}
  try {
    waterPlayed = localStorage.getItem(WATER_KEY) === 'played';
    waterAttempted = waterPlayed;
  } catch (_) {}

  function totalWaterOf(state) {
    const health = state && state.health;
    if (!health || typeof health !== 'object') return 0;
    let sum = 0;
    const days = Object.values(health);
    for (let i = 0; i < days.length; i++) {
      const w = Number(days[i] && days[i].water);
      if (Number.isFinite(w) && w > 0) sum += w;
    }
    return sum;
  }

  function seedWaterBaseline(state) {
    if (baselineKnown) return;
    baselineKnown = true;
    prevTotalWater = totalWaterOf(state);
    // Existing users who already recorded water before this feature shipped do not get a retroactive interruption.
    if (prevTotalWater > 0 && !waterPlayed) {
      waterPlayed = true;
      waterAttempted = true;
      try { localStorage.setItem(WATER_KEY, 'played'); } catch (_) {}
    }
  }

  try {
    const raw = localStorage.getItem('aop.state.v1');
    if (raw) seedWaterBaseline(JSON.parse(raw));
  } catch (_) {}

  function playOverlay(opts) {
    if (running) return false;
    running = true;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fade = reduced ? 0 : 800;
    const layer = document.createElement('div');
    layer.className = 'aop-quest-reward' + (opts.extraClass ? ' ' + opts.extraClass : '');
    if (opts.mandatory) {
      layer.setAttribute('aria-label', opts.label);
    } else {
      layer.setAttribute('role', 'dialog');
      layer.setAttribute('aria-modal', 'true');
      layer.setAttribute('aria-label', opts.label);
    }
    layer.tabIndex = -1;

    const focus = document.activeElement;
    const siblings = [...document.body.children].filter(
      el => el instanceof HTMLElement && !['SCRIPT', 'STYLE', 'LINK'].includes(el.tagName)
    );
    const inert = siblings.map(el => [el, el.inert]);
    siblings.forEach(el => { el.inert = true; });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.appendChild(layer);
    layer.focus({ preventScroll: true });

    let video, started = false, ended = false, watchdog, startTimer, fadeTimer;

    const blockKey = e => {
      if (opts.mandatory) {
        if (e.key === 'Escape' || e.key === ' ' || e.key === 'Spacebar' || e.key === 'k' || e.key === 'K' ||
            e.key === 'MediaPlayPause' || e.key === 'MediaStop' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish();
      }
    };

    const finish = () => {
      if (ended) return;
      ended = true;
      clearTimeout(watchdog); clearTimeout(startTimer); clearTimeout(fadeTimer);
      document.removeEventListener('keydown', blockKey, true);
      if (video) {
        video.dataset.closing = '1';
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      layer.classList.remove('is-visible');
      setTimeout(() => {
        layer.remove();
        inert.forEach(([el, value]) => { el.inert = value; });
        document.body.style.overflow = overflow;
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        running = false;
        if (typeof opts.onDone === 'function') opts.onDone();
      }, fade);
    };

    document.addEventListener('keydown', blockKey, true);

    requestAnimationFrame(() => {
      if (ended) return;
      layer.classList.add('is-visible');
      // Wait for full black fade, then 100ms before requesting playback.
      fadeTimer = setTimeout(() => {
        startTimer = setTimeout(() => {
          if (ended) return;
          video = document.createElement('video');
          video.className = 'aop-quest-reward-video';
          video.playsInline = true;
          video.setAttribute('playsinline', '');
          video.setAttribute('webkit-playsinline', '');
          video.preload = 'none';
          video.controls = false;
          video.setAttribute('disablepictureinpicture', '');
          video.setAttribute('controlslist', 'nodownload nofullscreen noremoteplayback noplaybackrate');

          if (opts.mandatory) {
            video.addEventListener('contextmenu', e => e.preventDefault());
            video.addEventListener('dblclick', e => e.preventDefault());
            ['requestFullscreen', 'webkitRequestFullscreen', 'webkitEnterFullscreen', 'webkitEnterFullScreen'].forEach(m => {
              try { video[m] = function () { return Promise.resolve(); }; } catch (_) {}
            });
            video.addEventListener('pause', () => {
              if (ended || video.ended || video.dataset.closing || !started) return;
              requestAnimationFrame(() => {
                if (ended || video.ended || video.dataset.closing) return;
                const p = video.play();
                if (p?.catch) p.catch(() => {
                  clearTimeout(watchdog);
                  watchdog = setTimeout(finish, 5000);
                });
              });
            });
          }

          video.addEventListener('playing', () => {
            started = true;
            opts.onStarted?.();
            try { localStorage.setItem(opts.storageKey, 'played'); } catch (_) {}
            clearTimeout(watchdog);
          });
          video.addEventListener('ended', finish);
          video.addEventListener('error', finish);
          const stalled = () => {
            if (!started) return;
            clearTimeout(watchdog);
            watchdog = setTimeout(finish, 10000);
          };
          video.addEventListener('waiting', stalled);
          video.addEventListener('stalled', stalled);

          video.src = opts.src;
          layer.appendChild(video);
          watchdog = setTimeout(finish, 10000);

          const startPlayback = () => {
            const play = video.play();
            if (play?.catch) {
              play.catch(() => {
                if (opts.mandatory && !video.muted && !ended) {
                  // Mandatory playback fallback when unmuted autoplay is blocked by browser policy.
                  video.muted = true;
                  const retry = video.play();
                  if (retry?.catch) retry.catch(finish);
                } else {
                  finish();
                }
              });
            }
          };
          startPlayback();
        }, 100);
      }, fade);
    });
    return true;
  }

  function evaluate(state) {
    if (!state || typeof state !== 'object') return;
    if (!baselineKnown) seedWaterBaseline(state);

    const currentWater = totalWaterOf(state);
    const crossedFirstWater = prevTotalWater === 0 && currentWater >= 1;
    prevTotalWater = currentWater;

    if (!state.settings?.onboarded) return;

    // 1) First glass of water ever recorded in the site (mandatory WATER.mp4).
    if (!running && !waterPlayed && !waterAttempted && crossedFirstWater) {
      waterAttempted = true;
      playOverlay({
        src: './WATER.mp4',
        storageKey: WATER_KEY,
        mandatory: true,
        extraClass: 'aop-water-reward',
        label: 'ویدئوی اولین لیوان آب',
        onStarted() { waterPlayed = true; }
      });
      return;
    }

    // 2) Two completed quests celebration.
    if (!running && !questAttempted &&
        Array.isArray(state.quests) && state.quests.filter(q => q.status === 'done').length >= 2) {
      questAttempted = true;
      playOverlay({
        src: './VID_20261202_192047_882.mp4',
        storageKey: QUEST_KEY,
        mandatory: false,
        label: 'ویدئوی پاداش تکمیل دو مأموریت؛ خروج با Escape',
        onStarted() { questAttempted = true; }
      });
    }
  }

  // Subscribe directly to window.AOP.store when available so water registration triggers immediately
  // even before debounced localStorage persistence or React effects settle.
  let storeSubscribed = false;
  function attachStore() {
    if (storeSubscribed) return;
    const store = window.AOP && window.AOP.store;
    if (store && typeof store.subscribe === 'function' && typeof store.get === 'function') {
      storeSubscribed = true;
      store.subscribe(() => {
        try { evaluate(store.get()); } catch (_) {}
      });
    }
  }
  if (document.readyState === 'complete') setTimeout(attachStore, 0);
  else window.addEventListener('load', attachStore, { once: true });

  window.AopQuestReward = {
    update(state) {
      attachStore();
      evaluate(state);
    }
  };
})();
