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
  var launchRoom = null;   // an invite's room for the squad (mp_patch reads bridge.multiplayer.launchRoomId)
  function invParams() {   // a squad moves between arenas with the same room: its link names the arena it plays now
    var P = window.__fxParty, m = P && P.on && P.map ? roomMapOf(String(P.map)) : mpMap;
    return { room: mp.roomId, map: m || '' };
  }
  function rid(n) { var a = 'abcdefghijkmnpqrstuvwxyz23456789', s = ''; for (var i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
  // Room ids are codes the players read and type: UPPERCASE in the game and in invite links, lowercase on the relay.
  function up(s) { return String(s == null ? '' : s).toUpperCase(); }
  function mpErr(c) { var e = new Error(c); e.code = c; return e; }
  function bridgeErr(e) {   // relay and socket failures as Bridge's error codes (the squad sheet shows them)
    var m = e && (e.code || e.message);
    return mpErr(/^MULTIPLAYER_/.test(m || '') ? m : m === 'full' ? 'MULTIPLAYER_ROOM_FULL' : 'MULTIPLAYER_CONNECTION_FAILED');
  }
  function cgRoom() {
    if (!sdk || !mp.roomId) return;
    var open = mp.players.length + 1 < mpMax;
    call(function () { sdk.game.updateRoom({ roomId: mp.roomId, isJoinable: open, inviteParams: invParams() }); });
    log('room ' + mp.roomId + ' ' + (mp.players.length + 1) + '/' + mpMax + (open ? ' open' : ' full'));
    cgInvite(open);
  }
  function cgLeft() { if (sdk) { cgInvite(false); call(function () { sdk.game.leftRoom(); }); log('room left'); } }
  function wsBase() { return MP_URL.replace(/^http/, 'ws'); }
  var joining = 0;   // a room connect under way (playMap waits for it instead of going back to the menu again)
  // mustExist (joining by code): a room nobody is in does not exist, so the socket that would make it is closed again
  function connect(room, max, mustExist) {
    mpMax = max; joining++;
    var p = new Promise(function (ok, no) {
      var done = false, s;
      try { s = new WebSocket(wsBase() + '/room/' + String(room).toLowerCase() + '?max=' + max + '&name=' + encodeURIComponent(window.__fxNetName || '')); }
      catch (e) { no(e); return; }
      ws = s;
      var t = setTimeout(function () { if (!done) { done = true; log('connect ' + room + ' timeout'); try { s.close(); } catch (e) {} no(new Error('timeout')); } }, 30000);   // a phone busy loading the arena answers late (the socket's open waits for 5-8 s long tasks; 15 s was marginal)
      emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'connecting');
      s.onmessage = function (e) {
        var m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (s !== ws) return;
        if (m.t === 'joined') {
          done = true; clearTimeout(t);
          if (mustExist && !(m.players && m.players.length)) { ws = null; try { s.close(); } catch (x) {} emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'disconnected'); no(mpErr('MULTIPLAYER_ROOM_NOT_FOUND')); return; }
          mp.roomId = up(m.room); mp.playerId = m.id; mp.isHost = m.host === m.id; mp.players = m.players || [];
          emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'connected'); cgRoom(); ok(mp.roomId);
        } else if (m.t === 'msg') emit(EVENT_NAME.MULTIPLAYER_MESSAGE_RECEIVED, { type: m.type, data: m.data, from: m.from });
        else if (m.t === 'pj') { mp.players.push({ id: m.id, name: m.name }); emit(EVENT_NAME.MULTIPLAYER_PLAYER_JOINED, { id: m.id, name: m.name }); cgRoom(); }
        else if (m.t === 'pl') { mp.players = mp.players.filter(function (p) { return p.id !== m.id; }); emit(EVENT_NAME.MULTIPLAYER_PLAYER_LEFT, { id: m.id }); cgRoom(); }
        else if (m.t === 'host') mp.isHost = m.id === mp.playerId;
        else if (m.t === 'err' && !done) { done = true; clearTimeout(t); log('connect ' + room + ' ' + (m.code || 'error')); no(new Error(m.code || 'error')); }
      };
      s.onclose = function () {
        if (!done) { done = true; clearTimeout(t); log('connect ' + room + ' closed' + (s !== ws ? ' (another room call)' : '')); no(new Error('closed')); }
        if (s !== ws) return;
        ws = null;
        if (mp.roomId) { mp.roomId = null; mp.playerId = null; mp.isHost = false; mp.players = []; cgLeft(); emit(EVENT_NAME.MULTIPLAYER_ROOM_LEFT, null); }
        emit(EVENT_NAME.MULTIPLAYER_STATE_CHANGED, 'disconnected');
      };
    });
    var end = function () { joining = Math.max(0, joining - 1); };
    p.then(end, end);
    return p;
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
    // «Play with friends» (tools/mp_patch.js squad): a private room by code. createRoom makes one nobody can match into
    // (only /match rooms are public), joinRoom goes into one that has players, with Bridge's error codes.
    createRoom: function (o) {
      o = o || {}; var pr = o.properties || {};
      if (ws) mp.leaveRoom();
      if (pr.map) mpMap = roomMapOf(String(pr.map));
      launchRoom = null;
      return connect(rid(8), o.maxPlayers || 8).catch(function (e) { throw bridgeErr(e); });
    },
    joinRoom: function (id, o) {
      if (!id) return Promise.reject(mpErr('MULTIPLAYER_ROOM_NOT_FOUND'));
      if (ws) mp.leaveRoom();
      if (launchRoom) { log('launch room ' + launchRoom + (up(id) === launchRoom ? '' : ' replaced by ' + up(id))); launchRoom = null; }
      return connect(up(id), (o && o.maxPlayers) || 8, true).catch(function (e) { throw bridgeErr(e); });
    },
    // the squad's Invite: CrazyGames' link to this room (a friend who opens it starts in this room, see launchRoomId)
    get isInviteSupported() { return !!(sdk && MP_URL); },
    inviteToRoom: function () {
      if (!sdk || !mp.roomId) return Promise.reject(mpErr('MULTIPLAYER_NOT_SUPPORTED'));
      return Promise.resolve(call(function () { return sdk.game.inviteLink(invParams()); }))
        .then(function (u) { if (typeof u !== 'string' || !u) throw mpErr('MULTIPLAYER_NOT_SUPPORTED'); log('invite link ' + mp.roomId); return u; });
    },
    // the room of the CrazyGames invite this page was opened with, until the squad's first room call (it keeps the room from then on)
    get launchRoomId() { return launchRoom; },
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
      if (Date.now() - t0 > (target && mp.roomId === target ? 45000 : 30000)) return;   // in the friend's room but not playing yet: a little longer to start   // the window starts again after going back to the menu (a slow phone can take seconds there)
      var live = false; try { live = !!(window.__fx && window.__fx.live && window.__fx.live()); } catch (e) {}
      if (live && (!target || mp.roomId === target)) return;   // in the friend's match already
      if (live && !mp.roomId && (joining || Date.now() - t0 < 20000)) { setTimeout(step, 700); return; }   // a match that just started is joining the room: let it (a busy phone needs 10 s and more)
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
    wantRoom = { room: up(p.room).slice(0, 40), map: p.map ? roomMapOf(String(p.map)) : null }; log('join ' + from + ' ' + wantRoom.room + ' ' + (wantRoom.map || ''));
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
  // No own «Invite a friend» button in the game (Ivan 15.12: off the main screen). Friends come in through CrazyGames'
  // own invite button (showInviteButton, on their page, while this player sits in an open room), Play with Friends /
  // Instant Multiplayer and the join listener. inviteLink is still made once per room, so the link exists for the portal.
  var invRoom = null;
  function cgInvite(open) {
    if (!sdk) return;
    if (open && invRoom !== mp.roomId) {
      invRoom = mp.roomId;
      var params = invParams();
      call(function () { return sdk.game.inviteLink(params); });
      call(function () { return sdk.game.showInviteButton(params); });
      log('invite button on ' + mp.roomId);
    } else if (!open && invRoom) { invRoom = null; call(function () { sdk.game.hideInviteButton(); }); log('invite button off'); }
  }
  var whenReady = null;
  // The game's squad (window.__fxParty.join / .open, tools/mp_patch.js «Play with friends») takes friends when the arena has it;
  // an arena without it gets the older way: straight into the friend's room and match (wantFriend / playMap).
  function partyFn(k) { var P = window.__fxParty; return P && typeof P[k] === 'function' ? P[k] : null; }
  function viaParty(k, arg, old) {   // after game_ready: the squad code is set up by then (waits a little for it all the same)
    var t0 = Date.now();
    (function go() {
      if (!ready) { setTimeout(go, 300); return; }
      var f = partyFn(k);
      if (f) { log('squad ' + k + ' ' + (arg || '')); try { f(arg, 'cg'); } catch (e) { log('squad ' + k + ' failed'); } return; }
      if (Date.now() - t0 < 3000) { setTimeout(go, 300); return; }
      old();
    })();
  }
  function cgMultiplayerInit() {
    if (!sdk || !MP_URL) return;
    // a friend joined from CrazyGames' own UI while this player is in the game
    call(function () { sdk.game.addJoinRoomListener(function (p) {
      if (!p || !p.room) return;
      if (ready && partyFn('join')) { log('join listener ' + up(p.room)); try { partyFn('join')(up(p.room), 'cg'); } catch (e) {} return; }
      if (!ready) { viaParty('join', up(p.room), function () { wantFriend(p, 'listener'); }); return; }
      wantFriend(p, 'listener');
    }); });
    var inv = call(function () { return sdk.game.inviteParams; });
    if (inv && inv.room) {
      // opened from an invite: the squad reads launchRoomId when the arena loads; the friend's arena loads first
      launchRoom = up(inv.room).slice(0, 40); skipTrain = true; window.__fxNoAuto = 1;
      if (inv.map) window.__fxMap = uiMap(roomMapOf(String(inv.map)));
      log('invite ' + launchRoom + ' ' + (inv.map || ''));
      var t0 = 0;
      whenReady = function chk() {   // the squad has read it by now; an arena without the squad goes the older way
        if (!launchRoom) return;
        if (partyFn('join')) { launchRoom = null; return; }
        if (!t0) t0 = Date.now();
        if (Date.now() - t0 < 3000) { setTimeout(chk, 300); return; }
        var r = launchRoom; launchRoom = null; wantFriend({ room: r, map: inv.map }, 'invite');
      };
    } else if (call(function () { return sdk.game.isInstantMultiplayer; })) {
      // Instant Multiplayer: the squad sheet opens with a new private room and its invite; no squad, a private room's match
      skipTrain = true; window.__fxNoAuto = 1; log('instant');
      viaParty('open', 'instant', function () { wantFriend({ room: rid(8), map: 'arena' }, 'instant'); });
    }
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
