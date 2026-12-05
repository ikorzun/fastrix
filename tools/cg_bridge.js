/* Fastrix: CrazyGames layer, injected by tools/build.py --crazygames right after the CrazyGames HTML5 SDK v3.
 * It gives window.bridge the small surface tools/bridge_boot.js uses (initialize, platform, device, storage,
 * advertisement, analytics), built on window.CrazyGames.SDK, so the boot layer and the game hooks stay one copy
 * for both portals. No other portal's code, branding or analytics is in this build.
 *
 *  - SDK.init() first (15 s guard); environment 'disabled' (not on CrazyGames' domains) = a plain browser.
 *  - loadingStart at init, loadingStop at game_ready (the menu is usable).
 *  - gameplayStart / gameplayStop follow the live match: a match on screen, not paused, no ad, page visible.
 *  - Ads only where the game already asks for them: the midgame after «Play again» (bridge_boot __fxAdGate) and the
 *    opt-in rewarded buttons (__fxRewarded). Basic Launch (no ads) and the first 'adsDisabled' hide both.
 *    While an ad plays the game is paused and silent (adStarted), and comes back on adFinished / adError.
 *  - The site's muteAudio setting mutes the game.
 *  - Saves through the Data module (the player's CrazyGames account), localStorage if the module is off.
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
  function log() { try { if (window.__fxCgLog) window.__fxCgLog.push([].slice.call(arguments).join(' ')); } catch (e) {} }

  var sdk = null, starting = null, adsOn = false, adBusy = false, adShowing = false, muted = false, ready = false;

  // gameplayStart / gameplayStop: one call per change, never while an ad has the screen
  var said = false;
  function live() {
    try {
      if (!ready || adShowing || adBusy || document.hidden || window.__fxPaused || window.__fxAdOpen) return false;
      var fx = window.__fx;
      return fx && typeof fx.live === 'function' ? fx.live() : document.body.classList.contains('playing');
    } catch (e) { return false; }
  }
  function syncPlay() {
    if (!sdk) return;
    var now = live();
    if (now === said) return;
    said = now; log(now ? 'gameplayStart' : 'gameplayStop');
    call(function () { now ? sdk.game.gameplayStart() : sdk.game.gameplayStop(); });
  }
  (function loop() { syncPlay(); requestAnimationFrame(loop); })();
  document.addEventListener('visibilitychange', syncPlay);
  setInterval(syncPlay, 500);   // rAF stops in a hidden tab; this still sends the stop

  function audioOn() { return !adShowing && !muted; }
  function sound() { emit(EVENT_NAME.AUDIO_STATE_CHANGED, audioOn()); }
  function adsGone() {
    adsOn = false;
    try { delete window.__fxRewarded; } catch (e) { window.__fxRewarded = undefined; }   // the game hides its ad buttons
  }

  // One ad at a time. States as the boot layer expects them: loading, opened, rewarded, closed | failed.
  function adBreak(kind) {
    var ev = kind === 'rewarded' ? EVENT_NAME.REWARDED_STATE_CHANGED : EVENT_NAME.INTERSTITIAL_STATE_CHANGED;
    if (adBusy) { emit(ev, 'failed'); return; }
    if (!sdk || !adsOn) { emit(ev, 'failed'); return; }
    adBusy = true; syncPlay();
    var opened = false, done = false;
    emit(ev, 'loading');
    function over(paid, why) {
      if (done) return;
      done = true; adBusy = false; var was = adShowing; adShowing = false;
      log('ad ' + kind + ' ' + (why || 'end'));
      if (was) { emit(EVENT_NAME.PAUSE_STATE_CHANGED, false); sound(); }
      if (opened) { if (paid) emit(ev, 'rewarded'); emit(ev, 'closed'); } else emit(ev, 'failed');
      syncPlay();
    }
    try {
      sdk.ad.requestAd(kind === 'rewarded' ? 'rewarded' : 'midgame', {
        adStarted: function () {
          if (opened || done) return;
          opened = adShowing = true; log('ad ' + kind + ' started');
          emit(ev, 'opened'); emit(EVENT_NAME.PAUSE_STATE_CHANGED, true); sound();
        },
        adFinished: function () { over(kind === 'rewarded', 'finished'); },
        adError: function (err) {
          var code = String((err && err.code) || err || '');
          if (/^adsDisabled/.test(code)) adsGone();
          over(false, 'error ' + code);
        }
      });
    } catch (e) { over(false, 'threw'); }
  }
  // CrazyGames runs full screen itself (no custom full screen): the game's own requests on the first tap and on
  // «Play» find no method here and skip, the same path as a browser without the API.
  try { ['requestFullscreen', 'webkitRequestFullscreen'].forEach(function (k) {
    Object.defineProperty(document.documentElement, k, { value: undefined, configurable: true }); }); } catch (e) {}

  // keys never reach the game while an ad is on screen
  window.addEventListener('keydown', function (e) { if (adShowing) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);

  // Data module (same calls as localStorage, kept in the player's account); when the game has it switched off its
  // calls throw, so pick the store once after init.
  var store = null;
  function pickStore() {
    try { var d = sdk.data; d.getItem('fastrix_probe'); log('store data'); return d; }
    catch (e) { log('store local'); try { return window.localStorage; } catch (e2) { return null; } }
  }
  var mem = {};
  function sGet(k) { try { if (store) return store.getItem(k); } catch (e) {} return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; }
  function sSet(k, v) { try { if (store) { store.setItem(k, v); return; } } catch (e) {} mem[k] = v; }

  function within(p, ms) { return Promise.race([p, new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); }

  window.bridge = {
    EVENT_NAME: EVENT_NAME,
    initialize: function () {
      if (starting) return starting;
      var SDK = window.CrazyGames && window.CrazyGames.SDK;
      if (!SDK) { store = call(function () { return window.localStorage; }) || null; return (starting = Promise.resolve()); }
      starting = within(Promise.resolve(call(function () { return SDK.init(); })), 15000).then(function () {
        if (SDK.environment === 'disabled') throw new Error('not on CrazyGames');
        sdk = SDK; log('init ' + SDK.environment);
        call(function () { sdk.game.loadingStart(); });
        // Basic Launch has no ads: its SDK refuses every request. Read the flow defensively, and the first
        // 'adsDisabled' turns ads off as well.
        var flow = call(function () { return sdk.ad.initInfo.launchFlow; });
        adsOn = flow !== 'basic';
        muted = !!call(function () { return sdk.game.settings.muteAudio; });
        call(function () { sdk.game.addSettingsChangeListener(function (s) { muted = !!(s && s.muteAudio); sound(); }); });
        store = pickStore();
      }).catch(function (e) {
        sdk = null; adsOn = false; log('no sdk: ' + (e && e.message));
        store = call(function () { return window.localStorage; }) || null;
      });
      return starting;
    },
    platform: {
      id: 'crazygames',
      language: 'en',   // the game is English only (Ivan 27.11)
      get isAudioEnabled() { return audioOn(); },
      get isPaused() { return adShowing; },
      on: on, off: off,
      sendMessage: function (m) {
        if (m === 'game_ready') { ready = true; if (sdk) { log('loadingStop'); call(function () { sdk.game.loadingStop(); }); } }
        setTimeout(syncPlay, 0);
        return Promise.resolve();
      }
    },
    device: {
      get type() {
        var t = sdk && call(function () { return sdk.user.systemInfo.device.type; });
        return t === 'mobile' || t === 'tablet' || t === 'desktop' ? t : '';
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
      get isInterstitialSupported() { return adsOn; },
      get isRewardedSupported() { return adsOn; },
      on: on, off: off,
      showInterstitial: function () { adBreak('interstitial'); },
      showRewarded: function () { adBreak('rewarded'); }
    },
    // the game's own analytics events stay in the page: nothing is sent anywhere from this build
    analytics: { send: function () {} },
    // CrazyGames' "happy moment" (a match won); the hook in build.py calls it, the SDK limits how often it shows
    happytime: function () { if (sdk) { log('happytime'); call(function () { sdk.game.happytime(); }); } }
  };
})();
