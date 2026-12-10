/* Fastrix: Android layer, injected by tools/build_android.py right after the local copy of Playgama Bridge.
 * The game runs in the Capacitor shell (android/): a Chromium WebView with the game files inside the app.
 * Like tools/cg_bridge.js it gives window.bridge the small surface tools/bridge_boot.js and tools/mp_patch.js use
 * (initialize, platform, device, storage, advertisement, analytics, multiplayer), so the boot layer, the game hooks
 * and the online layer stay one copy for every store.
 *
 *  - Storage: Capacitor Preferences (Android SharedPreferences, kept in the player's Google backup), not the WebView's
 *    localStorage, which Android may clear with the WebView data.
 *  - Ads: AdMob (native SDK). Same rule as everywhere (Ivan 28.11): an interstitial only after «Play again», before the
 *    next match is set up (bridge_boot __fxAdGate), plus the rewarded buttons. Never during a match, never over results.
 *    Google's consent form (UMP) comes first where the law asks for it. Test ad units until the AdMob account exists.
 *  - Pause and sound follow the app: in the background the match pauses and the sound stops.
 *  - Back button: in a match it opens the pause menu (a second press resumes), in the menus it closes what is on top
 *    (closeTop), and only on the lobby's main screen it sends the app to the background.
 *  - Online: Playgama Bridge SaaS rooms (the same rooms as the Playgama build) through the local Bridge copy; where it
 *    is not available mp_patch plays the usual match.
 *  - Analytics: the game's events stay in a small ring in the page (window.__fxAnLog) until an analytics account exists.
 */
(function () {
  'use strict';
  var CFG = window.__fxAndroid || {};
  var pg = window.bridge || null;   // Playgama Bridge (local file, mock platform outside Playgama): online rooms only
  var Cap = window.Capacitor || null;
  var NATIVE = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  function P(name) { try { return NATIVE && Cap.Plugins ? Cap.Plugins[name] || null : null; } catch (e) { return null; } }
  var App = P('App'), Prefs = P('Preferences'), Ads = P('AdMob'), Splash = P('SplashScreen');
  function log() { try { var s = '[fastrix-android] ' + [].slice.call(arguments).join(' '); console.log(s); (window.__fxAndLog = window.__fxAndLog || []).push(s); if (window.__fxAndLog.length > 200) window.__fxAndLog.shift(); } catch (e) {} }
  function call(fn) { try { return fn(); } catch (e) { return undefined; } }
  function within(p, ms) { return Promise.race([Promise.resolve(p), new Promise(function (_, no) { setTimeout(function () { no(new Error('timeout')); }, ms); })]); }

  var EVENT_NAME = { AUDIO_STATE_CHANGED: 'audio_state_changed', PAUSE_STATE_CHANGED: 'pause_state_changed',
    INTERSTITIAL_STATE_CHANGED: 'interstitial_state_changed', REWARDED_STATE_CHANGED: 'rewarded_state_changed' };
  if (pg && pg.EVENT_NAME) for (var k in pg.EVENT_NAME) if (!(k in EVENT_NAME)) EVENT_NAME[k] = pg.EVENT_NAME[k];
  var listeners = {};
  function on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); }
  function off(name, fn) { listeners[name] = (listeners[name] || []).filter(function (f) { return f !== fn; }); }
  function emit(name, v) { (listeners[name] || []).slice().forEach(function (fn) { try { fn(v); } catch (e) { setTimeout(function () { throw e; }); } }); }

  var active = true, adShowing = false, ready = false;
  function audioOn() { return active && !adShowing; }
  function pauseState() { emit(EVENT_NAME.PAUSE_STATE_CHANGED, !active || adShowing); emit(EVENT_NAME.AUDIO_STATE_CHANGED, audioOn()); }

  // ---------- storage ----------
  var mem = {}, local = call(function () { return window.localStorage; }) || null;
  function sGet(k) {
    if (Prefs) return Prefs.get({ key: k }).then(function (r) { return r && r.value != null ? r.value : null; }, function () { return null; });
    try { if (local) return Promise.resolve(local.getItem(k)); } catch (e) {}
    return Promise.resolve(Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null);
  }
  function sSet(k, v) {
    if (Prefs) return Prefs.set({ key: k, value: v }).catch(function (e) { log('save failed', e && e.message); });
    try { if (local) { local.setItem(k, v); return Promise.resolve(); } } catch (e) {}
    mem[k] = v; return Promise.resolve();
  }

  // ---------- ads (AdMob) ----------
  var AD = CFG.ads || {};
  var TEST_UNITS = { interstitial: 'ca-app-pub-3940256099942544/1033173712', rewarded: 'ca-app-pub-3940256099942544/5224354917' };
  var units = { interstitial: AD.interstitial || TEST_UNITS.interstitial, rewarded: AD.rewarded || TEST_UNITS.rewarded };
  var testing = !AD.interstitial || !AD.rewarded || !!AD.testing;
  var adsOn = false, adBusy = false, lastInter = 0, npa = false;
  var loaded = { interstitial: false, rewarded: false }, loading = { interstitial: null, rewarded: null };
  var INTER_GAP_MS = (AD.interstitialGapSec || 90) * 1000;   // at most one interstitial per this many seconds
  var adL = {};   // AdMob event name -> handler of the ad on screen
  function adListen(name) { if (adL[name]) return; adL[name] = true; call(function () { Ads.addListener(name, function (info) { var h = adL['h_' + name]; if (h) h(info); }); }); }
  function prepare(kind) {
    if (!Ads || !adsOn) return Promise.reject(new Error('ads off'));
    if (loaded[kind]) return Promise.resolve();
    if (loading[kind]) return loading[kind];
    var opts = { adId: units[kind], isTesting: testing, npa: npa, immersiveMode: true };
    var p = kind === 'rewarded' ? Ads.prepareRewardVideoAd(opts) : Ads.prepareInterstitial(opts);
    loading[kind] = within(p, 20000).then(function () { loaded[kind] = true; loading[kind] = null; },
      function (e) { loading[kind] = null; log('ad load failed', kind, e && (e.message || e.code)); throw e; });
    return loading[kind];
  }
  var EV = {
    interstitial: { shown: 'interstitialAdShowed', failShow: 'interstitialAdFailedToShow', closed: 'interstitialAdDismissed' },
    rewarded: { shown: 'onRewardedVideoAdShowed', failShow: 'onRewardedVideoAdFailedToShow', closed: 'onRewardedVideoAdDismissed', paid: 'onRewardedVideoAdReward' }
  };
  function adBreak(kind) {
    var ev = kind === 'rewarded' ? EVENT_NAME.REWARDED_STATE_CHANGED : EVENT_NAME.INTERSTITIAL_STATE_CHANGED;
    if (adBusy || !Ads || !adsOn) { emit(ev, 'failed'); return; }
    if (kind === 'interstitial' && Date.now() - lastInter < INTER_GAP_MS) { log('interstitial skipped: gap'); emit(ev, 'failed'); return; }
    adBusy = true;
    var opened = false, paid = false, done = false, E = EV[kind];
    emit(ev, 'loading');
    function over(why) {
      if (done) return;
      done = true; adBusy = false; loaded[kind] = false;
      Object.keys(E).forEach(function (n) { adL['h_' + E[n]] = null; });
      var was = adShowing; adShowing = false;
      log('ad', kind, why);
      if (was) pauseState();
      if (opened) { if (paid) emit(ev, 'rewarded'); emit(ev, 'closed'); if (kind === 'interstitial') lastInter = Date.now(); } else emit(ev, 'failed');
      setTimeout(function () { prepare(kind).catch(function () {}); }, 3000);   // the next one waits in memory
    }
    Object.keys(E).forEach(function (n) { adListen(E[n]); });
    adL['h_' + E.shown] = function () { if (opened || done) return; opened = adShowing = true; emit(ev, 'opened'); pauseState(); };
    adL['h_' + E.failShow] = function () { over('failed to show'); };
    adL['h_' + E.closed] = function () { over('closed'); };
    if (E.paid) adL['h_' + E.paid] = function () { paid = true; };
    prepare(kind).then(function () {
      if (done) return;
      var shown = kind === 'rewarded' ? Ads.showRewardVideoAd() : Ads.showInterstitial();
      // showInterstitial resolves as soon as the ad is up and showRewardVideoAd when the reward is earned: the end of
      // the ad is only the Dismissed event (bridge_boot has its own rescue if that never comes)
      Promise.resolve(shown).then(function (item) { if (kind === 'rewarded' && item) paid = true; },
        function (e) { over('show error ' + (e && (e.message || e.code))); });
    }, function () { over('not loaded'); });
    setTimeout(function () { if (!opened) over('timeout'); }, 25000);
  }
  // UMP: where consent is required (EEA/UK), Google wants a way to change it later: a row in the game's settings
  function privNeed(c) { if (c && c.privacyOptionsRequirementStatus) window.__fxPrivReq = c.privacyOptionsRequirementStatus === 'REQUIRED'; }
  window.__fxPrivacy = function () {
    if (!Ads || !Ads.showPrivacyOptionsForm) return Promise.resolve(false);
    return Ads.showPrivacyOptionsForm().then(function () { return within(Ads.requestConsentInfo(), 8000); })
      .then(function (c) { privNeed(c); npa = !!(c && c.canRequestAds === false); log('privacy options closed', c && c.status); return true; })
      .catch(function (e) { log('privacy options failed', e && e.message); return false; });
  };
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-fxpriv]');
    if (!b) return; e.preventDefault(); e.stopPropagation(); window.__fxPrivacy();
  }, true);
  function adsInit() {
    if (!Ads) return Promise.resolve();
    var consent = function () {
      return within(Ads.requestConsentInfo(), 8000).then(function (c) {
        log('consent', c && c.status, c && c.isConsentFormAvailable, c && c.privacyOptionsRequirementStatus);
        privNeed(c);
        if (c && c.status === 'REQUIRED' && c.isConsentFormAvailable) return Ads.showConsentForm();
        return c;
      }).then(function (c) { privNeed(c); if (c && c.canRequestAds === false) { npa = true; } }).catch(function (e) { log('consent skipped', e && e.message); });
    };
    return consent().then(function () { return within(Ads.initialize({ initializeForTesting: testing }), 10000); }).then(function () {
      adsOn = true; log('ads on', testing ? '(test units)' : '');
      prepare('interstitial').catch(function () {}); setTimeout(function () { prepare('rewarded').catch(function () {}); }, 1500);
    }).catch(function (e) { adsOn = false; log('ads off', e && e.message); try { delete window.__fxRewarded; } catch (e2) {} });
  }

  // ---------- app life: pause, sound, back button ----------
  // Back in the menus closes whatever is on top, the way its own close or Back button does: a popup (legendary, quests,
  // shop, wheel...), the gun card, the Hero or News screen, the Arsenal or Settings view, the loadout picker; on the
  // results screen it is the «Menu» button (no ad on that path). The rewards screen after it takes the rewards and goes
  // to the lobby (window.__fxA.rewards, no ad either); a chest being opened moves one step per press, its last page's
  // «Claim» closes it. The highest layer goes first (z-index of the control and its parents, then the later one in the
  // page). Only the lobby's main screen, with nothing open, sends the app to the background (lobbyShown).
  function lobbyShown() {
    var l = document.getElementById('lobby');
    if (!l || l.closest('[hidden]') || !l.getClientRects().length) return false;
    return getComputedStyle(l).visibility !== 'hidden';
  }
  function closeTop() {
    var V = function (e) { if (!e || !e.getClientRects().length || e.closest('[hidden]')) return false;
      var s = getComputedStyle(e); return s.visibility !== 'hidden' && s.pointerEvents !== 'none'; };
    var zOf = function (e) { var z = 0; for (var n = e; n && n !== document.body; n = n.parentElement) { var v = parseInt(getComputedStyle(n).zIndex, 10); if (!isNaN(v) && v > z) z = v; } return z; };
    var c = [].slice.call(document.querySelectorAll('[data-a="close"], .mpop .shade, .hBk, .nBk, #loPick .lx, #lobBack, #resMenu, #rwd, #chOpen')).filter(V);
    if (!c.length) return '';
    var best = c[0], bz = zOf(best);
    for (var i = 1; i < c.length; i++) { var z = zOf(c[i]); if (z >= bz) { best = c[i]; bz = z; } }
    if (best.id === 'chOpen') { var tk = best.querySelector('[data-a="take"]'); if (V(tk)) { tk.click(); return 'chest claimed'; } best.click(); return 'chest next'; }
    if (best.id === 'rwd') { var A = window.__fxA, r = A && A.rewards ? A.rewards() : ''; return 'rewards ' + (r || 'none'); }
    var host = best.closest('[id]'); best.click();
    return 'close ' + ((host && host.id) || String(best.className) || 'control');
  }
  if (App) {
    call(function () { App.addListener('appStateChange', function (s) { var a = !!(s && s.isActive); if (a === active) return; active = a; log(a ? 'foreground' : 'background'); pauseState(); }); });
    // every press says in the log what it did: the emulator smoke test reads it to tell a lost key from a handled one
    call(function () { App.addListener('backButton', function () {
      if (adShowing || adBusy) { log('back: ignored, ad ' + (adShowing ? 'on screen' : 'loading')); return; }
      var A = window.__fxA, fx = window.__fx;
      if (A && A.paused()) { A.resume(); log('back: resume'); return; }                       // pause menu: back to the match
      if (A && A.live() && fx && fx.pause) { fx.pause('back'); window.__fxHostMenu = false; log('back: pause menu'); return; }   // match: pause menu, it stays open
      if (A && (A.live() || A.paused())) { log('back: ignored, match state'); return; }
      var shut = ''; try { shut = closeTop(); } catch (e) {}
      if (shut) { log('back: ' + shut); return; }
      // nothing to close: only the lobby's main screen (or the loading screen before it) sends the app to the background.
      // Any other screen keeps the app open: the results while their buttons still fade in (v181: 1.5-2.5 s with no
      // clickable control), a loading stage between matches, a screen this code does not know yet.
      if (ready && !lobbyShown()) { log('back: ignored, nothing to close'); return; }
      log('back: minimize');
      call(function () { App.minimizeApp(); });                          // the lobby's main screen: the app goes to the background
    }); });
  }
  document.addEventListener('visibilitychange', function () { var a = !document.hidden; if (a === active || App) return; active = a; pauseState(); });
  // the shell is full screen by itself (immersive mode): the game's own full-screen requests find no method and skip
  try { ['requestFullscreen', 'webkitRequestFullscreen'].forEach(function (key) {
    Object.defineProperty(document.documentElement, key, { value: undefined, configurable: true }); }); } catch (e) {}

  // ---------- analytics ----------
  var anLog = window.__fxAnLog = [];
  function anSend(name, data) { try { anLog.push([Date.now(), name, data || {}]); if (anLog.length > 300) anLog.shift(); if (CFG.debug) console.debug('[fastrix-an]', name, JSON.stringify(data || {})); } catch (e) {} }

  var starting = null;
  window.bridge = {
    EVENT_NAME: EVENT_NAME,
    MULTIPLAYER_TARGET: pg && pg.MULTIPLAYER_TARGET,
    initialize: function () {
      if (starting) return starting;
      var t0 = Date.now();
      // the game's own loading screen is in the page from the first paint: the native splash can go now
      requestAnimationFrame(function () { call(function () { if (Splash) Splash.hide({ fadeOutDuration: 200 }); }); });
      // Playgama's own init only matters for online rooms: never let it hold the game (offline start must be instant)
      var pgInit = pg && typeof pg.initialize === 'function' ? within(pg.initialize(), 6000).then(function () { log('rooms layer ready', pg.platform && pg.platform.id, 'mp', !!(pg.multiplayer && pg.multiplayer.isSupported)); },
        function (e) { log('rooms layer off', e && e.message); }) : Promise.resolve();
      window.__fxPgInit = pgInit;
      adsInit();   // in the background; the ad buttons work once it is done
      starting = within(pgInit, 2500).catch(function () {}).then(function () { log('init', Date.now() - t0, 'ms', NATIVE ? 'native' : 'browser'); });
      return starting;
    },
    platform: {
      id: 'android',
      language: 'en',   // the game is English only (Ivan 27.11)
      get isAudioEnabled() { return audioOn(); },
      get isPaused() { return !active || adShowing; },
      on: on, off: off,
      sendMessage: function (m) {
        if (m === 'game_ready' && !ready) { ready = true; log('game ready'); call(function () { if (Splash) Splash.hide({ fadeOutDuration: 200 }); }); try { if (window.__fxUpd) window.__fxUpd.ready(); } catch (e) {} }
        return Promise.resolve();
      }
    },
    device: {
      get type() { var s = Math.min(screen.width || 0, screen.height || 0); return s >= 600 ? 'tablet' : 'mobile'; }
    },
    storage: {
      get: function (keys) {
        var many = Array.isArray(keys), list = many ? keys : [keys];
        return Promise.all(list.map(sGet)).then(function (vals) { return many ? vals : vals[0]; });
      },
      set: function (keys, values) {
        var many = Array.isArray(keys), list = many ? keys : [keys], vs = many ? values : [values];
        return Promise.all(list.map(function (k, i) { return sSet(k, typeof vs[i] === 'string' ? vs[i] : JSON.stringify(vs[i])); })).then(function () {});
      }
    },
    advertisement: {
      get isInterstitialSupported() { return adsOn; },
      get isRewardedSupported() { return adsOn; },
      on: on, off: off,
      showInterstitial: function () { adBreak('interstitial'); },
      showRewarded: function () { adBreak('rewarded'); }
    },
    analytics: { send: anSend },
    // online rooms: the local Playgama Bridge's SaaS multiplayer; mp_patch reads this once and checks isSupported
    // each time it opens a room, so a slow start of the rooms layer only delays online, it never turns it off
    get multiplayer() { return (pg && pg.multiplayer) || undefined; }
  };
})();
