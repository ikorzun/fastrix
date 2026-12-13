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
 *  - Online (only with build.py --mp-url): bridge.multiplayer over our own room relay, rooms reported to CrazyGames.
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

  // ----- online: our own room relay (tools/cg_mp), the same room surface tools/mp_patch.js uses on Playgama -----
  // On only when the build names a relay (build.py --mp-url). CrazyGames' Play with Friends: the room goes to the
  // SDK (updateRoom / leftRoom), an invite or a friend's join lands in that room on the same arena, and
  // Instant Multiplayer starts straight in a new private room.
  var MP_URL = String(window.__FX_MP_URL || '').replace(/\/+$/, '');
  EVENT_NAME.MULTIPLAYER_STATE_CHANGED = 'multiplayer_state_changed';
  EVENT_NAME.MULTIPLAYER_MESSAGE_RECEIVED = 'multiplayer_message_received';
  EVENT_NAME.MULTIPLAYER_PLAYER_JOINED = 'multiplayer_player_joined';
  EVENT_NAME.MULTIPLAYER_PLAYER_LEFT = 'multiplayer_player_left';
  EVENT_NAME.MULTIPLAYER_ROOM_LEFT = 'multiplayer_room_left';
  var ws = null, mpMax = 8, mpMap = null, wantRoom = null;   // wantRoom {room, map}: from an invite, a friend's join or Instant Multiplayer
  function rid(n) { var a = 'abcdefghijkmnpqrstuvwxyz23456789', s = ''; for (var i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
  function cgRoom() {
    if (!sdk || !mp.roomId) return;
    var open = mp.players.length + 1 < mpMax;
    call(function () { sdk.game.updateRoom({ roomId: mp.roomId, isJoinable: open, inviteParams: { room: mp.roomId, map: mpMap || '' } }); });
    log('room ' + mp.roomId + ' ' + (mp.players.length + 1) + '/' + mpMax + (open ? ' open' : ' full'));
  }
  function cgLeft() { if (sdk) { call(function () { sdk.game.leftRoom(); }); log('room left'); } }
  function wsBase() { return MP_URL.replace(/^http/, 'ws'); }
  function connect(room, max) {
    mpMax = max;
    return new Promise(function (ok, no) {
      var done = false, s;
      try { s = new WebSocket(wsBase() + '/room/' + room + '?max=' + max + '&name=' + encodeURIComponent(window.__fxNetName || '')); }
      catch (e) { no(e); return; }
      ws = s;
      var t = setTimeout(function () { if (!done) { done = true; try { s.close(); } catch (e) {} no(new Error('timeout')); } }, 15000);   // a phone busy loading the arena answers late
      emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'connecting');
      s.onmessage = function (e) {
        var m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (s !== ws) return;
        if (m.t === 'joined') {
          done = true; clearTimeout(t);
          mp.roomId = m.room; mp.playerId = m.id; mp.isHost = m.host === m.id; mp.players = m.players || [];
          emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'connected'); cgRoom(); ok(m.room);
        } else if (m.t === 'msg') emit(EVENT_NAME.MULTIPLAYER_MESSAGE_RECEIVED, { type: m.type, data: m.data, from: m.from });
        else if (m.t === 'pj') { mp.players.push({ id: m.id, name: m.name }); emit(EVENT_NAME.MULTIPLAYER_PLAYER_JOINED, { id: m.id, name: m.name }); cgRoom(); }
        else if (m.t === 'pl') { mp.players = mp.players.filter(function (p) { return p.id !== m.id; }); emit(EVENT_NAME.MULTIPLAYER_PLAYER_LEFT, { id: m.id }); cgRoom(); }
        else if (m.t === 'host') mp.isHost = m.id === mp.playerId;
        else if (m.t === 'err' && !done) { done = true; clearTimeout(t); no(new Error(m.code || 'error')); }
      };
      s.onclose = function () {
        if (!done) { done = true; clearTimeout(t); no(new Error('closed')); }
        if (s !== ws) return;
        ws = null;
        if (mp.roomId) { mp.roomId = null; mp.playerId = null; mp.isHost = false; mp.players = []; cgLeft(); emit(EVENT_NAME.MULTIPLAYER_ROOM_LEFT, null); }
        emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'disconnected');
      };
    });
  }
  function stableKey(f) { try { return JSON.stringify(Object.keys(f || {}).sort().map(function (k) { return [k, f[k]]; })); } catch (e) { return ''; } }
  var mp = {
    get isSupported() { return !!MP_URL; },
    roomId: null, playerId: null, isHost: false, players: [],
    on: on, off: off,
    joinOrCreateRoom: function (o) {
      o = o || {}; var max = o.maxPlayers || 8, f = o.filter || {};
      mpMap = f.map || null;
      if (ws) mp.leaveRoom();
      // a friend's room on this arena wins over matchmaking
      if (wantRoom && (!wantRoom.map || wantRoom.map === mpMap)) {
        var w = wantRoom; wantRoom = null;
        return connect(w.room, max).catch(function (e) { if (!wantRoom) wantRoom = w; log('friend room failed ' + w.room + ' ' + (e && e.message)); throw e; });   // kept for the next try
      }
      return fetch(MP_URL + '/match', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: stableKey(f), max: max }) })
        .then(function (r) { return r.json(); }).then(function (j) { if (!j || !j.room) throw new Error('no room'); return connect(j.room, max); });
    },
    joinRoom: function (id, o) { if (ws) mp.leaveRoom(); return connect(id, (o && o.maxPlayers) || 8); },
    send: function (type, data, o) { if (ws && ws.readyState === 1) try { ws.send(JSON.stringify({ t: 'msg', type: type, data: data, to: o && o.to })); } catch (e) {} },
    leaveRoom: function () { var s = ws; ws = null; try { if (s) s.close(); } catch (e) {} if (mp.roomId) { mp.roomId = null; mp.playerId = null; mp.isHost = false; mp.players = []; cgLeft(); emit(EVENT_NAME.MULTIPLAYER_ROOM_LEFT, null); } }
  };
  // Room map names are the arena names, but the Docks run on the Arena's geometry: room map 'arena-docks', card 'docks'
  function uiMap(m) { return m === 'arena-docks' ? 'docks' : m; }
  function roomMapOf(card) { return card === 'docks' ? 'arena-docks' : card; }
  function selMap() { var m = null; try { m = window.__fxStore && window.__fxStore.getItem('arenaMap'); } catch (e) {} return m || 'arena'; }
  // Taking the player into the friend's match from wherever they are: a running match or the results first go back to
  // the menu (the player chose to join the friend in the CrazyGames UI), then the arena's card, then «Fight!».
  // Online is deathmatch only: any other mode picked is switched to deathmatch for this start.
  function playMap(map) {
    var t0 = Date.now(), card0 = uiMap(map), backed = 0, started = false, target = wantRoom && wantRoom.room;
    (function step() {
      if (Date.now() - t0 > 30000) return;   // the window starts again after going back to the menu (a slow phone can take seconds there)
      var live = false; try { live = !!(window.__fx && window.__fx.live && window.__fx.live()); } catch (e) {}
      if (live && (!target || mp.roomId === target)) return;   // in the friend's match already
      if (live && !mp.roomId && Date.now() - t0 < 20000) { setTimeout(step, 700); return; }   // a match that just started is joining the room: let it (a busy phone needs 10 s and more)
      var card = card0 && document.querySelector('.map[data-m="' + card0 + '"]');
      var cardOn = !!(card && card.getClientRects().length);
      if (started && !live) { pressPlay(); setTimeout(step, 700); return; }   // Play pressed: loading, countdown or drop-in hide the cards; only a «Fight!» on the loadout picker may still need a press
      if ((live || (card0 && !cardOn)) && backed < 2 && window.__fx && window.__fx.toMenu) {   // twice at most: a failed first try may land in a stranger's match
        backed++; started = false; log('back to menu for a friend'); try { window.__fx.toMenu(); } catch (e) {}
        t0 = Date.now();
        setTimeout(step, 500); return;
      }
      if (target && mp.roomId && mp.roomId !== target) { log('leave ' + mp.roomId + ' for a friend'); mp.leaveRoom(); }
      if (target && !wantRoom && mp.roomId !== target) wantRoom = { room: target, map: map || null };   // the next start goes to the friend's room
      try { if (typeof window.mdSetMode === 'function') window.mdSetMode('dm'); } catch (e) {}
      if (cardOn) card.click();
      if (pressPlay()) started = true;
      setTimeout(step, 700);
    })();
    function pressPlay() {
      var bs = [].slice.call(document.querySelectorAll('button')).filter(function (b) { return b.getClientRects().length && /^(play|fight|go)\b/i.test((b.textContent || '').trim()); });
      if (bs.length) { bs[bs.length - 1].click(); return true; }
      return false;
    }
  }
  function wantFriend(p, from) {
    if (!MP_URL || !p || !p.room) return;
    wantRoom = { room: String(p.room).slice(0, 40), map: p.map ? roomMapOf(String(p.map)) : null }; log('join ' + from + ' ' + wantRoom.room + ' ' + (wantRoom.map || ''));
    if (!ready && wantRoom.map) window.__fxMap = uiMap(wantRoom.map);   // the first arena to load is the friend's
    if (ready) playMap(wantRoom.map); else whenReady = function () { playMap(wantRoom && wantRoom.map); };
  }
  // A player who comes through an invite or Instant Multiplayer skips the controls training (CrazyGames: no onboarding
  // for players joining a friend); their save says it is done, everything else about a newcomer stays.
  var skipTrain = false;
  function noTraining(v) {
    try {
      var d = v ? JSON.parse(v) : {}, pr = d.arenaProg ? JSON.parse(d.arenaProg) : {};
      if (pr.trn) return v;
      pr.trn = 2; d.arenaProg = JSON.stringify(pr); log('training skipped for a friend'); return JSON.stringify(d);
    } catch (e) { return v; }
  }
  // «Invite a friend»: outside a live match (menu, pause, results) while online works. Makes a CrazyGames invite link
  // to this player's room (a new private one on the chosen arena if none yet, and the match starts in it), copies it.
  var invBtn = null, toastT = 0;
  function inviteNow() {
    if (!sdk || !MP_URL) return;
    var room = mp.roomId, map = mpMap;
    if (!room) { room = 'p-' + rid(10); map = roomMapOf(selMap()); }
    var link = call(function () { return sdk.game.inviteLink({ room: room, map: map || '' }); });
    log('invite link ' + room);
    if (link) { try { navigator.clipboard.writeText(String(link)).catch(function () {}); } catch (e) {} }
    toast(link ? 'Invite link copied. Send it to a friend!' : 'Your friends can join you from the CrazyGames menu');
    if (!mp.roomId) wantFriend({ room: room, map: map }, 'button');
  }
  function toast(t) {
    var el = document.getElementById('cgToast');
    if (!el) { el = document.createElement('div'); el.id = 'cgToast'; el.className = 'notranslate';
      el.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 16px);transform:translateX(-50%);z-index:100001;' +
        'font:800 14px/1.2 Nunito,system-ui,sans-serif;color:#16131f;background:#fff;padding:10px 16px;border-radius:14px;box-shadow:0 4px 0 rgba(0,0,0,.25);pointer-events:none';
      document.body.appendChild(el); }
    el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { el.hidden = true; }, 3200);
  }
  // The button sits in the menu right under the left tab column (#pmTabs), so it turns with the menu on an upright
  // phone and goes away with it; outside the menu it is not shown.
  function drawInvite() {
    if (!sdk || !MP_URL || !ready || !document.body) return;
    var nav = document.getElementById('pmTabs'), box = nav && nav.parentElement;
    if (!invBtn) {
      invBtn = document.createElement('button'); invBtn.type = 'button'; invBtn.id = 'cgInvite'; invBtn.className = 'notranslate';
      invBtn.textContent = 'Invite a friend';
      invBtn.style.cssText = 'position:absolute;z-index:5;cursor:pointer;font:800 15px/1.1 Nunito,system-ui,sans-serif;color:#16131f;' +
        'background:#4ade80;border:0;border-radius:16px;box-shadow:0 4px 0 rgba(0,0,0,.25);padding:0 10px;white-space:nowrap';
      invBtn.addEventListener('click', function (e) { e.stopPropagation(); e.preventDefault(); inviteNow(); });
    }
    var vis = !!(nav && nav.getClientRects().length) && !live() && !adShowing && !adBusy;
    if (vis) {
      var h = Math.max(36, Math.min(48, nav.offsetHeight / 8)), room = box.clientHeight - (nav.offsetTop + nav.offsetHeight), st = invBtn.style;
      if (room >= h + 8) {          // a free strip under the tab column (desktop, tablets)
        if (invBtn.parentElement !== box) { if (getComputedStyle(box).position === 'static') box.style.position = 'relative'; box.appendChild(invBtn); }
        var top = nav.offsetTop + nav.offsetHeight + Math.min(14, room - h) + 'px';
        if (st.position !== 'absolute' || st.top !== top) { st.position = 'absolute'; st.margin = '0'; st.top = top; st.left = nav.offsetLeft + 'px'; st.width = nav.offsetWidth + 'px'; st.height = h + 'px'; }
      } else {                      // phones: the last entry of the (scrolling) tab column itself
        if (invBtn.parentElement !== nav) nav.appendChild(invBtn);
        if (st.position !== 'relative') { st.position = 'relative'; st.top = st.left = 'auto';
          // the tab column styles its buttons (and their order) on phones: ours stays green, last, full width
          [['width', 'calc(100% - 12px)'], ['height', '40px'], ['min-height', '40px'], ['margin', '8px 6px 6px'], ['flex', '0 0 auto'], ['order', '99'], ['font-size', '13px'],
           ['background', '#4ade80'], ['color', '#16131f'], ['border-radius', '14px'], ['justify-content', 'center'], ['text-align', 'center'], ['padding', '0 6px']]
            .forEach(function (kv) { st.setProperty(kv[0], kv[1], 'important'); }); }
      }
    }
    if (invBtn.hidden === vis) invBtn.hidden = !vis;
  }
  setInterval(drawInvite, 400);
  var whenReady = null;
  function cgMultiplayerInit() {
    if (!sdk || !MP_URL) return;
    call(function () { sdk.game.addJoinRoomListener(function (p) { wantFriend(p, 'listener'); }); });
    var inv = call(function () { return sdk.game.inviteParams; });
    if (inv && inv.room) wantFriend(inv, 'invite');
    else if (call(function () { return sdk.game.isInstantMultiplayer; })) wantFriend({ room: 'p-' + rid(10), map: 'arena' }, 'instant');
    skipTrain = !!wantRoom;
    // CrazyGames usernames in the room so friends recognise each other
    var gu = call(function () { return sdk.user.getUser(); });
    if (gu) Promise.resolve(gu).then(function (u) { if (u && u.username) { window.__fxNetName = String(u.username).slice(0, 20); log('name ' + window.__fxNetName); } }).catch(function () {});
  }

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
        cgMultiplayerInit();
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
        if (m === 'game_ready') { ready = true; try { delete window.__fxMap; } catch (e) { window.__fxMap = undefined; } if (sdk) { log('loadingStop'); call(function () { sdk.game.loadingStop(); }); } if (whenReady) { var w = whenReady; whenReady = null; setTimeout(w, 300); } }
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
        var vals = list.map(function (k) { var v = sGet(k); if (skipTrain && k === 'fastrix_save') v = noTraining(v); return v == null ? null : v; });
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
    multiplayer: mp,
    // CrazyGames' "happy moment" (a match won); the hook in build.py calls it, the SDK limits how often it shows
    happytime: function () { if (sdk) { log('happytime'); call(function () { sdk.game.happytime(); }); } }
  };
})();
