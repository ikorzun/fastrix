/* Fastrix: Poki layer, injected by tools/build.py --poki right after the Poki SDK v2 script.
 * It gives window.bridge the small surface tools/bridge_boot.js uses (initialize, platform, device, storage,
 * advertisement, analytics), built on window.PokiSDK, so the boot layer and the game hooks stay one copy for every
 * portal. No other portal's code, branding or analytics is in this build, and it talks to no other host.
 *
 * Poki's rules (developers.poki.com/guide/requirements-quality, sdk-html5) and how this layer keeps them:
 *  - PokiSDK.init() first (15 s guard); a failed or blocked SDK (ad blocker) still loads the game as a plain page.
 *  - gameLoadingFinished at game_ready (the menu or the first fight is usable).
 *  - gameplayStart only after the player's first input (never on load), then gameplayStart / gameplayStop follow the
 *    live match: on screen, not paused, no ad, page visible. Never twice in a row, never while an ad plays.
 *  - commercialBreak only where the game already asks for an ad: after «Play again» on the way into the next match
 *    (bridge_boot __fxAdGate; Ivan's ad rule), never inside a match or over the results. Poki decides if one plays.
 *  - rewardedBreak for the opt-in reward buttons (__fxRewarded); the reward only when Poki says the video played.
 *  - While an ad plays the game is held, silent and gets no keys.
 *  - Saves in localStorage behind try/catch (incognito), kept in memory when the browser refuses.
 *  - Space, arrows and the wheel never scroll Poki's page around the game; Esc pauses the match (Poki asks for it).
 *  - No own full screen (Poki has its own button). Phones and tablets get the touch controls (getDeviceInfo).
 */
(function () {
  'use strict';
  var EVENT_NAME = { AUDIO_STATE_CHANGED: 'audio_state_changed', PAUSE_STATE_CHANGED: 'pause_state_changed',
    INTERSTITIAL_STATE_CHANGED: 'interstitial_state_changed', REWARDED_STATE_CHANGED: 'rewarded_state_changed' };
  var listeners = {};
  function on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); }
  function off(name, fn) { listeners[name] = (listeners[name] || []).filter(function (f) { return f !== fn; }); }
  function emit(name, v) { (listeners[name] || []).slice().forEach(function (fn) { try { fn(v); } catch (e) { setTimeout(function () { throw e; }); } }); }
  function call(fn) { try { return fn(); } catch (e) { return undefined; } }
  function log() { try { if (window.__fxPokiLog) window.__fxPokiLog.push([].slice.call(arguments).join(' ')); } catch (e) {} }

  var sdk = null, starting = null, adBusy = false, adShowing = false, ready = false, touched = false;

  // Esc pauses and resumes the match here (bridge_boot swallows it for Playgama, where the browser reserves it)
  window.__fxKeepEsc = true;

  // gameplayStart / gameplayStop: one call per change, nothing before the first input, nothing while an ad has the screen
  var said = false;
  function live() {
    try {
      if (!ready || !touched || adShowing || adBusy || document.hidden || window.__fxPaused || window.__fxAdOpen) return false;
      var fx = window.__fx;
      return fx && typeof fx.live === 'function' ? fx.live() : document.body.classList.contains('playing');
    } catch (e) { return false; }
  }
  function syncPlay() {
    if (!sdk) return;
    var now = live();
    if (now === said) return;
    said = now; log(now ? 'gameplayStart' : 'gameplayStop');
    call(function () { now ? sdk.gameplayStart() : sdk.gameplayStop(); });
  }
  (function loop() { syncPlay(); requestAnimationFrame(loop); })();
  document.addEventListener('visibilitychange', syncPlay);
  setInterval(syncPlay, 500);   // rAF stops in a hidden tab; this still sends the stop
  // the player's first input: a returning player is dropped straight into a fight on open (Ivan 15.12), but Poki
  // counts play from the first press, so gameplayStart waits for it
  ['keydown', 'pointerdown', 'touchstart', 'mousedown'].forEach(function (ev) {
    window.addEventListener(ev, function (e) { if (touched || adShowing || !e.isTrusted) return; touched = true; log('first input ' + ev); setTimeout(syncPlay, 0); }, true);
  });

  function sound() { emit(EVENT_NAME.AUDIO_STATE_CHANGED, !adShowing); }

  // One ad at a time. States as the boot layer expects them: loading, opened, rewarded, closed | failed.
  // Poki resolves a commercialBreak at once when it decides no ad is due: that is 'failed' (nothing opened).
  function adBreak(kind) {
    var ev = kind === 'rewarded' ? EVENT_NAME.REWARDED_STATE_CHANGED : EVENT_NAME.INTERSTITIAL_STATE_CHANGED;
    if (adBusy || !sdk) { emit(ev, 'failed'); return; }
    adBusy = true; syncPlay();
    var opened = false, done = false;
    emit(ev, 'loading');
    function started() {
      if (opened || done) return;
      opened = adShowing = true; log('ad ' + kind + ' started');
      emit(ev, 'opened'); emit(EVENT_NAME.PAUSE_STATE_CHANGED, true); sound();
    }
    function over(paid, why) {
      if (done) return;
      done = true; adBusy = false; var was = adShowing; adShowing = false;
      log('ad ' + kind + ' ' + why);
      if (was) { emit(EVENT_NAME.PAUSE_STATE_CHANGED, false); sound(); }
      // a rewarded video that played pays even if the start callback never came (Poki: "might not always get called")
      if (opened || paid) { if (paid) emit(ev, 'rewarded'); emit(ev, 'closed'); } else emit(ev, 'failed');
      syncPlay();
    }
    try {
      var p = kind === 'rewarded' ? sdk.rewardedBreak({ size: 'medium', onStart: started }) : sdk.commercialBreak(started);
      Promise.resolve(p).then(function (ok) { over(kind === 'rewarded' && ok === true, kind === 'rewarded' ? (ok === true ? 'rewarded' : 'no reward') : 'done'); },
        function () { over(false, 'error'); });
    } catch (e) { over(false, 'threw'); }
  }

  // Poki's page has its own full screen button: the game's own requests (first tap, «Play») find no method here and
  // skip, the same path as a browser without the API.
  try { ['requestFullscreen', 'webkitRequestFullscreen'].forEach(function (k) {
    Object.defineProperty(document.documentElement, k, { value: undefined, configurable: true }); }); } catch (e) {}

  // keys never reach the game while an ad is on screen; Esc in a running match opens the pause menu (the game's own
  // Esc handler would close it again in the same press, so it stops here)
  window.addEventListener('keydown', function (e) {
    if (adShowing) { e.stopImmediatePropagation(); e.preventDefault(); return; }
    if ((e.code === 'Escape' || e.key === 'Escape') && !e.repeat && window.__fx && window.__fx.escPause && window.__fx.escPause()) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);

  // The game sits inside a longer page on Poki: space, arrows and page keys must not scroll it, and neither may the
  // wheel, except inside a game panel that scrolls itself (Arsenal, shop lists).
  var SCROLL_KEYS = { ' ': 1, Spacebar: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1, PageUp: 1, PageDown: 1, Home: 1, End: 1 };
  window.addEventListener('keydown', function (e) {
    var t = e.target, tag = t && t.tagName;
    if (SCROLL_KEYS[e.key] && !(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable))) e.preventDefault();
  });
  function scrolls(el, dx, dy) {
    for (; el && el.nodeType === 1 && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      var s = getComputedStyle(el);
      if (dy && /(auto|scroll|overlay)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1
        && (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1)) return true;
      if (dx && /(auto|scroll|overlay)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1
        && (dx < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1)) return true;
    }
    return false;
  }
  window.addEventListener('wheel', function (e) { if (!scrolls(e.target, e.deltaX, e.deltaY)) e.preventDefault(); }, { passive: false });
  // Poki's reward-button rules: every rewarded button carries a clear video icon and is never green. The results
  // card's «×2» already has the game's video icon but sits on mint: it takes the yellow of the game's other ad buttons
  // (.pb.ad: chest speed-up, wheel spin, streak restore, shop gift), and those get the same video icon in front.
  var VIDEO_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='2' y='4' width='20' height='16' rx='4' fill='%23fff' stroke='%231b1036' stroke-width='2.5'/%3E%3Cpath d='M10 8.5v7l6-3.5z' fill='%231b1036'/%3E%3C/svg%3E\")";
  try { var st = document.createElement('style'); st.id = 'fxPoki';
    st.textContent = 'html,body{overscroll-behavior:none}'
      + '#rwd .x2{background:var(--ds-color-yellow,#ffd23f)!important}'
      + '.pb.ad::before{content:"";flex:none;display:inline-block;width:1.25em;height:1.25em;background:' + VIDEO_ICON + ' center/contain no-repeat}';
    (document.head || document.documentElement).appendChild(st); } catch (e) {}

  // localStorage behind try/catch: incognito and strict settings can refuse it, then the save lives for the session
  var store = null, mem = {};
  function sGet(k) { try { if (store) return store.getItem(k); } catch (e) {} return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; }
  function sSet(k, v) { mem[k] = v; try { if (store) store.setItem(k, v); } catch (e) {} }

  function within(p, ms) { return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); }

  window.bridge = {
    EVENT_NAME: EVENT_NAME,
    initialize: function () {
      if (starting) return starting;
      store = call(function () { var s = window.localStorage; s.getItem('fastrix_probe'); return s; }) || null;
      var SDK = window.PokiSDK;
      if (!SDK || typeof SDK.init !== 'function') { log('no sdk'); return (starting = Promise.resolve()); }
      // Poki's own sample loads the game whether init resolves or rejects; the SDK calls stay on in both cases
      starting = within(Promise.resolve(call(function () { return SDK.init(); })), 15000).then(function () {
        sdk = SDK; log('init');
      }, function (e) {
        sdk = typeof SDK.gameplayStart === 'function' ? SDK : null; log('init failed: ' + (e && e.message) + (sdk ? ', sdk kept' : ''));
      });
      return starting;
    },
    platform: {
      id: 'poki',
      language: 'en',   // the game is English only (Ivan 27.11)
      get isAudioEnabled() { return !adShowing; },
      get isPaused() { return adShowing; },
      on: on, off: off,
      sendMessage: function (m) {
        if (m === 'game_ready' && !ready) { ready = true; if (sdk) { log('gameLoadingFinished'); call(function () { sdk.gameLoadingFinished(); }); } }
        setTimeout(syncPlay, 0);
        return Promise.resolve();
      }
    },
    device: {
      get type() {   // Poki: tablets play with the touch controls too
        var c = sdk && call(function () { return sdk.getDeviceInfo().category; });
        return c === 'mobile' || c === 'tablet' || c === 'desktop' ? c : '';
      }
    },
    storage: {
      get: function (keys) {
        var many = Array.isArray(keys), list = many ? keys : [keys];
        var vals = list.map(function (k) { var v = sGet(k); return v == null ? null : v; });
        return Promise.resolve(many ? vals : vals[0]);
      },
      set: function (keys, values) {
        var many = Array.isArray(keys), list = many ? keys : [keys], vs = many ? values : [values];
        list.forEach(function (k, i) { sSet(k, typeof vs[i] === 'string' ? vs[i] : JSON.stringify(vs[i])); });
        return Promise.resolve();
      }
    },
    advertisement: {
      get isInterstitialSupported() { return !!sdk; },
      get isRewardedSupported() { return !!sdk; },
      on: on, off: off,
      showInterstitial: function () { adBreak('interstitial'); },
      showRewarded: function () { adBreak('rewarded'); }
    },
    // The game's own analytics stay in the page. Only its error reports go to Poki (captureError), so they show in
    // the game's error list in Poki for Developers; nothing else leaves the page.
    analytics: { send: function (name, data) {
      if (name !== 'error_occurred' || !sdk) return;
      var m = String((data && (data.msg || data.kind)) || 'error') + (data && data.at ? ' @ ' + data.at : '');
      call(function () { sdk.captureError(m); });
    } }
  };
})();
