/* Fastrix: Playgama Bridge boot layer, injected by tools/build.py.
 * Runs right after the Bridge SDK script in <head>. The game's own scripts are
 * parked as type="text/x-fastrix" and run here only after bridge.initialize()
 * and the save load finish (Bridge required steps 2 and 4).
 */
(function () {
  var SAVE_KEY = 'fastrix_save';

  // Browser-storage stand-in: the build rewrites the game's browser-storage calls to
  // window.__fxStore. All settings and progress live in one Bridge storage key,
  // written at most once a second and when the page is hidden.
  var store = window.__fxStore = {
    _d: {}, _t: 0, _dirty: false,
    getItem: function (k) { return Object.prototype.hasOwnProperty.call(this._d, k) ? this._d[k] : null; },
    setItem: function (k, v) { v = String(v); if (this._d[k] === v) return; this._d[k] = v; this._queue(); },
    removeItem: function (k) { if (!(k in this._d)) return; delete this._d[k]; this._queue(); },
    _queue: function () { var s = this; s._dirty = true; clearTimeout(s._t); s._t = setTimeout(function () { s.flush(); }, 1000); },
    flush: function () {
      if (!this._dirty) return; this._dirty = false; clearTimeout(this._t);
      try { return window.bridge.storage.set(SAVE_KEY, JSON.stringify(this._d)).catch(function () {}); } catch (e) {}
    }
  };
  // For the game: call before a page reload so the last change is not lost.
  // Returns a promise that settles when Bridge storage has the data.
  window.__fxBridge = true;
  window.__fxSaveNow = function () { return Promise.resolve(store.flush()); };
  addEventListener('pagehide', function () { store.flush(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) store.flush(); });

  // Rule 1.5.2: the browser reserves Esc for leaving full screen, so the game never
  // reacts to it here (P pauses; every popup has its own close button). Registered
  // before any game script, so it runs first and stops the game's Esc handlers.
  // Leaving pointer lock with Esc still pauses through the game's pointerlockchange.
  // Poki asks the other way round (Esc pauses and resumes): its layer sets window.__fxKeepEsc and the game's Esc stays.
  addEventListener('keydown', function (e) { if ((e.code === 'Escape' || e.key === 'Escape') && !window.__fxKeepEsc) e.stopImmediatePropagation(); }, true);

  // Loading order (Ivan 29.11): the Bridge loading screen plays first and alone, then ours. Our screen
  // (#fxLoad) is in the page from the first paint, so the whole page except Bridge's own elements stays
  // invisible until Bridge has removed its overlay (#loading-overlay, it goes ~0.7 s after initialize plus
  // a 1.4 s fade). The game scripts already load behind it, so the wait costs no load time.
  // No overlay at once (another platform, or none) means go on.
  var GATE = 'fxBridgeGate';
  document.documentElement.classList.add(GATE);
  try { var gs = document.createElement('style'); gs.id = 'fxBridgeGateCss';
    gs.textContent = 'html.' + GATE + ':root #fxLoad#fxLoad#fxLoad{visibility:hidden!important}html.' + GATE + ' body{background:#000}'
      + 'html.' + GATE + ' body>*:not(#loading-overlay):not([id^="bridge-"]){visibility:hidden!important}';
    (document.head || document.documentElement).appendChild(gs); } catch (e) {}
  function openGate() { document.documentElement.classList.remove(GATE); try { window.__fxT.mark('bridge_loader_gone'); } catch (e) {} }
  function afterBridgeLoader(cb) {
    var done = false, mo = null;
    var go = function () { if (done) return; done = true; if (mo) mo.disconnect(); openGate(); cb(); };
    var el = document.getElementById('loading-overlay');
    if (!el) return go();                          // no Bridge loader here
    // the overlay's removal is seen in the same task, before the next paint: no black frame between the two screens
    try { mo = new MutationObserver(function () { if (!document.getElementById('loading-overlay')) go(); });
      mo.observe(document.body, { childList: true }); } catch (e) {}
    setTimeout(go, 8000);                          // never wait longer than that (slow phones stretch Bridge's timers)
  }

  // ---- Telemetry (Ivan 29.11 12:19: see where players drop off, how the game loads, errors, FPS) ----
  // Session-level, so it lives through arena switches; the game-side hooks (build.py HOOKS_JS) feed it.
  // Events go through bridge.analytics.send with fixed names and bounded values, no texts, URLs or ids.
  // Bridge already sends sessions, game_ready, gameplay_30s/60s, ads and rooms; we do not repeat those.
  var T = window.__fxT = (function () {
    var t0 = performance.now(), VER = '__FX_VER__', marks = {}, lastMark = 'boot', errN = 0, ERR_CAP = 12;
    var win = { js: 0, rej: 0, gl: 0, asset: 0 }, tel = null, telReady = false;
    // __dth: 1 keeps the game's own match_abandoned wrapper (core patch127p) off. It wrapped send and matchStart of this
    // page-wide object from inside the first arena, and that closure kept the whole first arena in memory after every
    // switch (review v145: +25 MB, 22 scenes instead of 11). The deaths are merged here instead, through window.__fxDth.
    var api = { n: 0, match: null, ctx: function () { return {}; }, saves: 0, __dth: 1 };
    var abArms = {}, abStr = '';
    function abHash(id) { var h = 0; id = String(id); for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973; return h; }
    function abOf(bucket, id, pct) { var h = (((bucket | 0) + 1) * 73856093) ^ (abHash(id) * 19349663 + 83492791); h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16; return ((h >>> 0) % 100) < pct; }
    function send(name, data) { data = data || {}; try { if (tel && tel.ab != null) { if (data.ab == null) data.ab = tel.ab; if (abStr && data.ab_arms == null) data.ab_arms = abStr; } } catch (e) {}
      try { if (window.__fxTelTap) window.__fxTelTap.push([name, data]); } catch (e) {} try { var B = window.bridge; if (B && B.analytics && B.analytics.send) B.analytics.send(name, data); } catch (e) {} }
    function dev() { try { var B = window.bridge; return String((B && B.device && B.device.type) || ''); } catch (e) { return ''; } }
    function ctx() { var o = {}; try { o = api.ctx() || {}; } catch (e) {} o.device = dev(); o.game_version = VER; return o; }
    function merge(a, b) { for (var k in b) if (Object.prototype.hasOwnProperty.call(b, k)) a[k] = b[k]; return a; }
    function phase() { if (!window.__fxReady) return 'load'; try { return document.body.classList.contains('playing') ? 'match' : 'menu'; } catch (e) { return 'menu'; } }
    function dth(d) { try { var f = window.__fxDth; if (typeof f !== 'function') return; var x = f(d.how) || {}; for (var k in x) if (!(k in d)) d[k] = x[k]; } catch (e) {} }
    api.send = function (name, data) { data = data || {}; if (name === 'match_abandoned') dth(data);
      if (name === 'match_abandoned' || name === 'match_ended') { var pz = api.pz(); if (pz) for (var pk in pz) if (data[pk] == null) data[pk] = pz[pk];
        var nb = api.nb(); if (nb) for (var nk in nb) if (data[nk] == null) data[nk] = nb[nk]; }
      if (name === 'pace_sample' && api.match && !api.match.end && data.match_n == null) data.match_n = api.match.n;   // direction review 6.12
      send(name, merge(ctx(), data)); };
    // Menu-button taps (phones thread, core phonepause patch): window.__fxPz.n, small whole numbers only.
    // Lives here, page-wide, so no arena closure is kept by it (LEAK RULE).
    api.pz = function () { try { var n = window.__fxPz && window.__fxPz.n; if (!n) return undefined; var o = {};
      ['btn', 'btnMiss', 'menu', 'menuBlocked', 'back'].forEach(function (k) { o['pz_' + k] = Math.min(999, Math.max(0, n[k] | 0)); }); return o; } catch (e) { return undefined; } };
    // Newbie easing (core bots/patch_newbie, desktop): window.fxNewbie.stat + firstKill, game seconds, -1 = never
    api.nb = function () { try { var X = window.fxNewbie, st = X && X.stat; if (!st || (st.phase | 0) < 0) return undefined;
      var sec = function (v) { v = +v; return isFinite(v) && v >= 0 ? Math.min(3600, Math.round(v)) : -1; };
      return { nb_phase: Math.min(9, st.phase | 0), nb_baits: Math.min(99, Math.max(0, st.baits | 0)), nb_bait_seen: sec(st.baitSeen), nb_first_kill: sec(X.firstKill) }; } catch (e) { return undefined; } };
    api.mark = function (k) { if (marks[k] == null) { marks[k] = Math.round(performance.now() - t0); lastMark = k; } };

    // errors: one event per error up to 12 a session, counts per window in performance_sample
    // msg (first 120 chars) + at (file:line:col, file name only) for the first 5 distinct errors a session (review 16.12)
    var errSeen = {}, errDet = 0;
    function short(u) { u = String(u || '').split('#')[0].split('?')[0]; return u.slice(u.lastIndexOf('/') + 1).slice(0, 40); }
    function err(kind, m, at) {
      win[kind] = (win[kind] || 0) + 1;
      if (errN >= ERR_CAP) return; errN++;
      var d = { kind: kind, phase: phase(), device: dev(), game_version: VER };
      if (m || at) { var key = kind + '|' + m + '|' + at;
        if (!errSeen[key] && errDet < 5) { errSeen[key] = 1; errDet++;
          if (m) d.msg = String(m).replace(/https?:\/\/\S+/g, function (u) { return short(u); }).replace(/\s+/g, ' ').slice(0, 120);
          if (at) d.at = String(at).slice(0, 60); } }
      send('error_occurred', d);
    }
    function why(r) { try { return r && (r.message || r.name) ? String(r.name || 'Error') + ': ' + String(r.message || '') : String(r); } catch (e) { return ''; } }
    addEventListener('error', function (e) {
      var t = e && e.target; if (t && t !== window && t.nodeType === 1) {   // a failed file; an <img> with an empty src (the page's own URL) is not one
        var u = String(t.currentSrc || t.src || t.href || ''), pg = location.href.split('#')[0];
        if (u && u.split('#')[0] !== pg && u.indexOf('data:') !== 0 && /^(IMG|SCRIPT|LINK|AUDIO|VIDEO|SOURCE)$/.test(t.tagName)) err('asset'); return; }
      var at = ''; try { if (e && e.filename) at = short(e.filename) + ':' + (e.lineno | 0) + ':' + (e.colno | 0); } catch (x) {}
      err('js', e && (e.message || why(e.error)), at);
    }, true);
    addEventListener('unhandledrejection', function (e) { err('rej', e && why(e.reason), ''); });
    // An arena switch retires the old instance and frees its GPU on purpose (__fxKill: forceContextLoss),
    // which fires webglcontextlost too; those are not errors. Only a loss we did not cause is counted.
    var killAt = 0, killFn = null;
    try { Object.defineProperty(window, '__fxKill', { configurable: true,
      get: function () { return killFn; },
      set: function (f) { killFn = typeof f !== 'function' ? f : function () { killAt = Date.now(); return f.apply(this, arguments); }; } }); } catch (e) {}
    document.addEventListener('webglcontextlost', function () { if (Date.now() - killAt > 3000) err('gl'); }, true);

    // player-level state in the save: funnel steps done, sessions, first and last day
    function day() { return Math.floor(Date.now() / 864e5); }
    function telSave() { try { store.setItem('fxTel', JSON.stringify(tel)); } catch (e) {} }
    api.init = function () {
      if (telReady) return;
      try { tel = JSON.parse(store.getItem('fxTel') || 'null'); } catch (e) { tel = null; }
      if (!tel || typeof tel !== 'object') {
        var vet = 0; try { var p = JSON.parse(store.getItem('arenaProg') || 'null'); vet = p && (p.lvl | 0) > 1 ? 1 : 0; } catch (e) {}
        tel = { f: {}, s: 0, d0: day(), dl: day(), ms: 0, mc: 0, vet: vet };   // vet: played before telemetry, no newbie funnel
      }
      if (tel.ab == null || tel.ab < 0 || tel.ab > 99) tel.ab = Math.floor(Math.random() * 100);
      var d = day(), since = d - (tel.dl || d); tel.s = (tel.s | 0) + 1;
      send('session_started', { session_n: Math.min(tel.s, 100), days_since_first: Math.min(d - (tel.d0 || d), 90), days_since_last: Math.min(since, 90), device: dev(), game_version: VER });
      if (tel.s > 1 && since >= 1) api.step('returned_next_day');
      tel.dl = d; telReady = true; telSave();
    };
    var STEPS = ['menu_shown', 'match1_started', 'tut_move', 'tut_look', 'tut_shoot', 'tut_jump', 'tut_goal', 'tutorial_done',
      'first_kill', 'match1_completed', 'match2_started', 'match2_completed', 'match5_completed', 'returned_next_day'];
    api.step = function (id) {
      if (!telReady || tel.vet || tel.f[id]) return; var i = STEPS.indexOf(id); if (i < 0) return;
      tel.f[id] = 1; telSave(); api.send('progression_completed', { step_id: id, step_index: i + 1 });
    };
    api.matchStart = function (info) {
      api.n++; if (telReady) { tel.ms = (tel.ms | 0) + 1; telSave(); }
      if (api.match && !api.match.end) api.send('match_abandoned', { how: 'restart', sec: Math.round((Date.now() - api.match.t) / 1000), match_n: api.match.n });
      api.match = { t: Date.now(), n: api.n, end: false };
      try { if (typeof window.__fxDthReset === 'function') window.__fxDthReset(); } catch (e) {}   // deaths count per match
      if (telReady && tel.ms === 1) api.step('match1_started'); if (telReady && tel.ms === 2) api.step('match2_started');
      return api.n;
    };
    api.matchEnd = function () {
      if (api.match) api.match.end = true; if (!telReady) return; tel.mc = (tel.mc | 0) + 1; telSave();
      if (tel.mc === 1) api.step('match1_completed'); if (tel.mc === 2) api.step('match2_completed'); if (tel.mc === 5) api.step('match5_completed');
    };
    addEventListener('pagehide', function () {
      if (!window.__fxReady) { send('load_abandoned', { stage: lastMark, sec: Math.round((performance.now() - t0) / 1000), device: dev(), game_version: VER }); return; }
      if (api.match && !api.match.end && phase() === 'match') api.send('match_abandoned', { how: 'left', sec: Math.round((Date.now() - api.match.t) / 1000), match_n: api.match.n });
    });

    // loading: one event when the menu is usable, with the time of each stage since the page started
    api.loaded = function () {
      api.mark('ready');
      send('load_completed', { bridge_init_ms: marks.bridge_init | 0, save_ms: marks.save_loaded | 0, scripts_ms: marks.scripts_run | 0,
        loader_gone_ms: marks.bridge_loader_gone | 0, ready_ms: marks.ready | 0, returning: tel && tel.s > 1 ? 1 : 0, device: dev(), game_version: VER });
      api.step('menu_shown');
    };

    // tutorial steps, read from the coach on screen (patch74t): 1 move, 2 look, 3 shoot, 4 jump, then the goal
    var TUT = [null, 'tut_move', 'tut_look', 'tut_shoot', 'tut_jump', 'tut_goal'];
    setInterval(function () {
      if (!telReady || tel.vet) return;
      var el = document.getElementById('fxCoach'); if (!el || !el.classList.contains('on')) return;
      var k = el.classList.contains('goal') ? 5 : parseInt((el.querySelector('.n b') || {}).textContent, 10) || 0;
      for (var j = 1; j <= k && j < TUT.length; j++) api.step(TUT[j]);
    }, 500);

    // performance_sample: frames during visible, unpaused gameplay only, one aggregate about every 30 s
    // Frame times come from the game's own frame counter window.__fxFrames when the build has it (game frames, so a
    // 120 Hz phone that renders every 2nd browser frame reports its real rate); else from browser frames. raf_hz = browser rate.
    // Long tasks count only during live gameplay (phones audit 16.12).
    var ft = [], wStart = performance.now(), active = 0, prev = 0, rafN = 0, gfLast = -1, gfAt = 0, lt = { n: 0, ms: 0, max: 0 };
    try { new PerformanceObserver(function (l) { if (!live()) return; l.getEntries().forEach(function (e) { lt.n++; lt.ms += e.duration; if (e.duration > lt.max) lt.max = e.duration; }); }).observe({ type: 'longtask', buffered: false }); lt.ok = true; } catch (e) {}
    function live() { try { return window.__fxReady && !document.hidden && !window.__fxPaused && !window.__fxAdOpen && document.body.classList.contains('playing'); } catch (e) { return false; } }
    function pct(a, p) { if (!a.length) return 0; var i = Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1)))); return a[i]; }
    function flush(now) {
      var n = ft.length, wnd = now - wStart;
      if (n >= 30 && active >= 5000) {
        var s = ft.slice().sort(function (a, b) { return a - b; }), sum = 0, o = [0, 0, 0, 0, 0], fps = [];
        for (var i = 0; i < n; i++) { var d = ft[i]; sum += d; if (d > 50) o[0]++; if (d > 100) o[1]++; if (d > 250) o[2]++; if (d > 500) o[3]++; if (d > 1000) o[4]++; fps.push(1000 / d); }
        fps.sort(function (a, b) { return a - b; });
        var r = function (x) { return Math.round(x * 10) / 10; };
        var data = { frame_source: typeof window.__fxFrames === 'number' ? 'game' : 'raf', raf_hz: active > 0 ? r(rafN * 1000 / active) : 0, target_fps: 60, window_ms: Math.round(wnd), active_ms: Math.round(active), frame_count: n, fps_avg: r(n * 1000 / sum), fps_p10: r(pct(fps, 0.1)),
          frame_time_p50_ms: r(pct(s, 0.5)), frame_time_p95_ms: r(pct(s, 0.95)), frame_time_p99_ms: r(pct(s, 0.99)), frame_time_max_ms: r(s[n - 1]),
          frames_over_50ms: o[0], frames_over_100ms: o[1], frames_over_250ms: o[2], frames_over_500ms: o[3], frames_over_1000ms: o[4],
          js_error_count: win.js, unhandled_rejection_count: win.rej, webgl_context_loss_count: win.gl, asset_load_error_count: win.asset };
        if (lt.ok) { data.long_task_count = lt.n; data.long_task_total_ms = Math.round(lt.ms); data.long_task_max_ms = Math.round(lt.max); }
        // render resolution: adaptive scale (__fxDs, 0.5-1, newer builds only) and the canvas's real pixel ratio
        // __fxFm().ds is the scale the game really uses (touch too); __fxDs is the older desktop-only reading
        try { var ds = 0, fm = typeof window.__fxFm === 'function' ? window.__fxFm() : null; if (fm && +fm.ds > 0) ds = +fm.ds; else if (typeof window.__fxDs === 'function') ds = +window.__fxDs();
          if (ds > 0) data.render_scale = Math.round(ds * 100) / 100; } catch (e) {}
        // the game's canvas (#game), not the biggest one: the effects layer can be larger
        try { var cv = document.getElementById('game'), cs = document.getElementsByTagName('canvas'); if (cv && (cv.tagName !== 'CANVAS' || !cv.clientWidth)) cv = null;
          if (!cv) for (var k = 0; k < cs.length; k++) if (cs[k].clientWidth && (!cv || cs[k].width * cs[k].height > cv.width * cv.height)) cv = cs[k];
          if (cv) { data.pixel_ratio = Math.round(cv.width / cv.clientWidth * 100) / 100; data.render_width = cv.width; data.render_height = cv.height; }
          data.device_pixel_ratio = Math.round((window.devicePixelRatio || 1) * 100) / 100; } catch (e) {}
        try { if (performance.memory) { data.memory_used_mb = Math.round(performance.memory.usedJSHeapSize / 1048576); data.memory_measurement_supported = true; data.memory_measurement_type = 'js_heap'; } } catch (e) {}
        api.send('performance_sample', data);
      }
      ft = []; active = 0; rafN = 0; wStart = now; lt.n = 0; lt.ms = 0; lt.max = 0; win = { js: 0, rej: 0, gl: 0, asset: 0 };
    }
    (function tick(now) {
      var gf = typeof window.__fxFrames === 'number' ? window.__fxFrames : -1;
      if (live()) { if (prev) { var d = now - prev; active += d; rafN++;
          if (gf < 0) ft.push(d); else if (gf !== gfLast && gfAt) { ft.push(now - gfAt); } }
        if (gf >= 0 && (gf !== gfLast || !gfAt)) gfAt = now; prev = now; }
      else { prev = 0; gfAt = 0; }   // a gap while not live is never a frame
      gfLast = gf;
      if (now - wStart >= 30000) flush(now);
      requestAnimationFrame(tick);
    })(performance.now());
    window.__fxAB = { bucket: function () { return tel && tel.ab != null ? tel.ab : -1; }, of: abOf,
      arm: function (id, pct) { if (!tel || tel.ab == null) return false; var on = abOf(tel.ab, id, +pct || 0);
        if (abArms[id] == null && Object.keys(abArms).length < 3) { abArms[id] = on ? 1 : 0; abStr = Object.keys(abArms).map(function (k) { return k + ':' + abArms[k]; }).join(',').slice(0, 40); }
        return on; } };
    return api;
  })();

  // Game hooks (window.__fx) are defined at the end of the game script.
  var paused = false, audioOn = true;
  window.__fxPaused = false;
  function applyAudio() { if (window.__fx) window.__fx.audio(audioOn && !paused); }

  // Return from an ad (Ivan 29.11 18:05: «после рекламы … мёртвое»). Bridge keeps the game paused and muted
  // while any source says so (platform, interstitial). If the host never sends the closing state or the
  // resume, the frame hook stays frozen for good. So: 1.2 s after our ad gate has finished, a pause or mute
  // still left on a visible page is lifted; and any tap or key on the game while paused lifts the pause
  // (a player touching the game means nothing covers it). Each forced lift is counted in telemetry.
  var adEndAt = 0, adOpenAt = 0, adFinishFn = null, pAgg = null, aAgg = null;
  function unstick(why) {
    var muteFromAd = !audioOn && Date.now() - adEndAt < 60000;
    if (!paused && !muteFromAd) return;
    // clear the sources the host left on in Bridge as well, or the next change there would freeze the game again
    [pAgg, aAgg].forEach(function (agg) { if (agg) ['interstitial', 'rewarded', 'platform'].forEach(function (k) { try { agg.setState(k, false); } catch (e) {} }); });
    paused = false; window.__fxPaused = false; if (muteFromAd) audioOn = true; applyAudio();
    try { T.send('ad_resume_forced', { reason: why, game_version: '__FX_VER__' }); } catch (e) {}
  }
  function adEnded() {
    adEndAt = Date.now(); adOpenAt = 0; adFinishFn = null;
    setTimeout(function () { if (!document.hidden && !window.__fxAdOpen) grabFocus('ad'); }, 300);
    // retry every second for 15 s (a mobile ad can still hide the page at +1.2 s), plus one check when the page comes back (core 8.12)
    var n = 0, chk = function () { if (!document.hidden && !window.__fxAdOpen) unstick(n ? 'retry' : 'timer'); if (++n < 15 && adEndAt) setTimeout(chk, 1000); };
    setTimeout(chk, 1200);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && adEndAt && Date.now() - adEndAt < 60000 && !window.__fxAdOpen) setTimeout(function () { if (!document.hidden && !window.__fxAdOpen) unstick('visible'); }, 700);
  });
  // Keyboard after an ad (Ivan 9.12 15:10: «клавиатура, после стандартной рекламы окончания уровня»). The host's ad
  // takes keyboard focus into the Playgama page; when it closes, the game takes the mouse back by itself (pointer
  // lock needs no click after a lock the game released), so the mouse works while keys still go to the host page.
  // A click on a locked canvas does not move focus either. So the game frame takes focus back itself: on any press,
  // when the mouse is captured, and after an ad. Each real recovery is counted (focus_fix) to see it in the field.
  var focN = 0;
  function grabFocus(why) {
    var had = true; try { had = document.hasFocus(); } catch (e) {}
    if (had) return;
    try { window.focus(); } catch (e) {}
    try { var c = document.querySelector('canvas'); if (c && document.activeElement && document.activeElement !== document.body && document.activeElement !== c) document.activeElement.blur(); } catch (e) {}
    var now = false; try { now = document.hasFocus(); } catch (e) {}
    if (focN < 8) { focN++; try { T.send('focus_fix', { reason: why, ok: now ? 1 : 0, game_version: '__FX_VER__' }); } catch (e) {} }
  }
  window.__fxGrabFocus = grabFocus;
  ['pointerdown', 'mousedown', 'touchstart'].forEach(function (ev) { window.addEventListener(ev, function () { if (!window.__fxAdOpen) grabFocus('press'); }, true); });
  document.addEventListener('pointerlockchange', function () { if (document.pointerLockElement && !window.__fxAdOpen) grabFocus('lock'); });
  ['pointerdown', 'touchstart', 'mousedown', 'keydown'].forEach(function (ev) {
    window.addEventListener(ev, function () {
      if (window.__fxAdOpen) { if (adOpenAt && Date.now() - adOpenAt > 1500 && adFinishFn) adFinishFn('tap'); return; }
      if (paused && !document.hidden) unstick('tap');
    }, true);
  });

  // Loading progress for the platform (Bridge required startup order: initialize, then load the game while
  // reporting bridge.setGameLoadingProgress(0..100), then game_ready). Monotonic, whole numbers:
  // 5 Bridge ready, 10 save read, 10-60 game scripts, 60-99 the game's own loading screen, 100 at game_ready.
  var progN = -1;
  function prog(v) {
    v = Math.max(0, Math.min(100, Math.round(v)));
    if (v <= progN) return; progN = v;
    try { var B = window.bridge; if (B && typeof B.setGameLoadingProgress === 'function') B.setGameLoadingProgress(v); } catch (e) {}
  }
  window.__fxProg = function () { return progN; };

  function runGame() {
    var parked = Array.prototype.slice.call(document.querySelectorAll('script[type="text/x-fastrix"]'));
    var i = 0;
    (function next() {
      prog(10 + 50 * (parked.length ? i / parked.length : 1));
      if (i >= parked.length) return started();
      var old = parked[i++], s = document.createElement('script');
      if (old.dataset.src) { s.src = old.dataset.src; s.onload = next; s.onerror = next; old.parentNode.replaceChild(s, old); }
      else { s.textContent = old.textContent; old.parentNode.replaceChild(s, old); next(); }
    })();
  }

  function started() {
    T.mark('scripts_run');
    applyAudio();
    var B = window.bridge;
    // Pause and mute (review 1.12, Ivan «почему игра в некоторые моменты ставится на паузу»). Bridge pauses while
    // any source says so: interstitial, rewarded, visibility, platform, rate. Its "visibility" source also turns on
    // at window blur, i.e. whenever focus leaves the game frame while the page stays on screen (a click on the
    // Playgama page around the game, a host overlay taking focus, a system popup). That froze the match and opened
    // our pause menu with nothing covering the game; online, a frozen host froze the whole room. So a blur alone on
    // a visible page no longer pauses or mutes; a hidden page, an ad, the host's own pause and its rating window
    // still do. When the host's pause ends, the pause menu it opened closes by itself (window.__fx.unpause).
    function setPaused(p, src) {
      if (p === paused) return;
      paused = p; window.__fxPaused = p;
      if (p) { try { T.send('game_paused', { source: src || 'other' }); } catch (e) {} if (window.__fx) window.__fx.pause(src); }
      else if (window.__fx && window.__fx.unpause) window.__fx.unpause();
      applyAudio();
    }
    var pb = null;
    try { pb = B.advertisement && B.advertisement._platformBridge || B.platform && B.platform._platformBridge || null; } catch (e) {}
    pAgg = pb && pb._pauseStateAggregator; aAgg = pb && pb._audioStateAggregator;
    var SRC = ['interstitial', 'rewarded', 'platform', 'rate', 'visibility'];
    function on(agg) { var r = []; for (var i = 0; i < SRC.length; i++) { try { if (agg.getState(SRC[i])) r.push(SRC[i]); } catch (e) {} } return r; }
    function blurOnly(list) { return !document.hidden && list.length === 1 && list[0] === 'visibility'; }
    function reeval() {
      var ps = on(pAgg), as = on(aAgg);
      setPaused(ps.length > 0 && !blurOnly(ps), ps[0] === 'visibility' && document.hidden ? 'hidden' : ps[0]);
      var a = !(as.length > 0 && !blurOnly(as));   // the host's own mute is the "platform" source; isAudioEnabled would count the blur too
      if (a !== audioOn) { audioOn = a; applyAudio(); }
    }
    var hooked = false;
    try {
      if (pAgg && aAgg && typeof pAgg.setState === 'function' && typeof pAgg.getState === 'function') {
        [pAgg, aAgg].forEach(function (agg) { var ss = agg.setState; agg.setState = function () { var r = ss.apply(this, arguments); setTimeout(reeval, 0); return r; }; });
        document.addEventListener('visibilitychange', function () { setTimeout(reeval, 0); });
        hooked = true; reeval();
      }
    } catch (e) { hooked = false; }
    try {
      B.platform.on(B.EVENT_NAME.PAUSE_STATE_CHANGED, function (p) { if (hooked) reeval(); else setPaused(!!p, 'bridge'); });
      B.platform.on(B.EVENT_NAME.AUDIO_STATE_CHANGED, function (on2) { if (hooked) reeval(); else { audioOn = !!on2; applyAudio(); } });
    } catch (e) {}
    // game_ready once the menu is usable: two frames after the loading screen (window.__fxL, v22+) is gone,
    // or after 12 s at most, so Playgama's load time matches when a player can really press «Играть».
    var t0 = Date.now(), sent = false;
    try {
      var L = window.__fxL;
      if (L && typeof L.set === 'function' && !L.__fxProg) {
        var ls = L.set; L.set = function (v) { try { if (typeof v === 'number') prog(60 + 39 * Math.min(1, v)); } catch (e) {} return ls.apply(this, arguments); };
        L.__fxProg = 1;
      }
    } catch (e) {}
    var ready = function () {
      if (sent) return; sent = true;
      prog(100);
      try { B.platform.sendMessage('game_ready'); window.__fxReady = true; } catch (e) { console.warn('[fastrix] game_ready failed', e); }
      try { T.loaded(); } catch (e) {}
    };
    (function wait() {
      if ((window.__fxL && window.__fxL.on) && Date.now() - t0 < 12000) { setTimeout(wait, 100); return; }
      requestAnimationFrame(function () { requestAnimationFrame(ready); });
    })();
  }

  // Interstitial gate (hook in build.py): called only between matches, after «Play again». The next
  // match starts only when the ad is closed or failed, or when nothing happened within 1.5 s (the SDK
  // skipped it, e.g. its minimum delay), or after 8 s of loading. So an ad can never open mid-match.
  // While it runs the platform pause freezes the game without opening our pause menu (window.__fxAdOpen).
  window.__fxAdGate = function (cb) {
    var B = window.bridge, done = false, t = null;
    var finish = function () { if (done) return; done = true; clearTimeout(t); window.__fxAdOpen = false; try { B && B.advertisement.off && B.advertisement.off(B.EVENT_NAME.INTERSTITIAL_STATE_CHANGED, on); } catch (e) {} adEnded(); cb(); };
    var arm = function (ms) { clearTimeout(t); t = setTimeout(finish, ms); };
    var on = function (st) {
      if (st === 'loading') arm(8000);
      else if (st === 'opened') { clearTimeout(t); t = setTimeout(finish, 90000); adOpenAt = Date.now(); adFinishFn = function () { setTimeout(finish, 0); }; }
      else if (st === 'closed' || st === 'failed') setTimeout(finish, 150);
    };
    if (!B || !B.advertisement) return cb();
    try {
      window.__fxAdOpen = true;
      B.advertisement.on(B.EVENT_NAME.INTERSTITIAL_STATE_CHANGED, on);
      arm(1500);
      B.advertisement.showInterstitial();
    } catch (e) { finish(); }
  };

  // Rewarded ads (opt-in, e.g. "x2 coins"). The game shows its button only when
  // window.__fxRewarded exists, so platforms without rewarded ads never see it.
  // cb(true) only in the "rewarded" state; cb(false) if closed or failed first.
  function setupRewarded(B) {
    try { if (!B.advertisement.isRewardedSupported) return; } catch (e) { return; }
    var pending = null, granted = false;
    B.advertisement.on(B.EVENT_NAME.REWARDED_STATE_CHANGED, function (st) {
      if (st === 'closed' || st === 'failed') adEnded();   // the same rescue as after an interstitial (telemetry 30.11: rewarded left the pause on)
      if (!pending) return;
      if (st === 'rewarded') { granted = true; var cb = pending; pending = null; cb(true); }
      else if (st === 'closed' || st === 'failed') { var cb2 = pending; pending = null; if (!granted) cb2(false); }
    });
    window.__fxRewarded = function (cb) {
      if (pending) return; pending = cb; granted = false;
      try { B.advertisement.showRewarded(); } catch (e) { pending = null; cb(false); }
    };
  }

  function boot() {
    var B = window.bridge;
    if (!B) { openGate(); return runGame(); } // SDK failed to load: still let the game run
    try { B.gameVersion = '__FX_VER__'; } catch (e) {} // Bridge error reports (get_game_errors) carry our version
    B.initialize()
      .then(function () {
        window.__fxLang = B.platform.language || 'en';
        // Rule 1.5.4: touch controls by Bridge device.type (a touchscreen laptop gets mouse+keyboard).
        try { var dt = B.device.type; if (dt) window.__fxTouch = (dt === 'mobile' || dt === 'tablet'); } catch (e) {}
        audioOn = B.platform.isAudioEnabled !== false;
        setupRewarded(B);
        T.mark('bridge_init'); prog(5);
        return B.storage.get([SAVE_KEY]);
      })
      .then(function (v) {
        var raw = Array.isArray(v) ? v[0] : v;
        if (raw) { try { var o = typeof raw === 'string' ? JSON.parse(raw) : raw; if (o && typeof o === 'object') store._d = o; } catch (e) {} }
        T.mark('save_loaded'); prog(10); try { T.init(); } catch (e) {}
      })
      .catch(function (e) { console.warn('[fastrix] bridge init/storage failed', e); })
      .then(function () { try { T.init(); } catch (e) {} afterBridgeLoader(function () {}); runGame(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
