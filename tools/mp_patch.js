;/* ===== FASTRIX ONLINE (tools/mp_patch.js, injected by tools/build_mp.py) =====
 * Live players in one arena, free-for-all.
 * Modes:
 *   auto      Playgama build (window.__fxBridge, no ?mp): every fresh start («Play») looks for players
 *             in a Playgama Bridge room for this map while the 3-2-1 countdown runs. Somebody there:
 *             the match goes online. Nobody: the match runs as usual, and a deathmatch keeps the room
 *             open, so a player who comes later joins it in the middle.
 *             An online match left alone for 6 s turns back into a usual one (the opponents stay where they are).
 *   bridge    ?mp=bridge or the /mp/ test page: online from load, Bridge rooms.
 *   local     ?mp=local: online from load, BroadcastChannel (two tabs, no servers).
 *   autolocal ?mp=autolocal: auto mode over BroadcastChannel, for tests.
 * Model: each client owns its own player (position, health, death). Shots are checked
 * by the shooter and sent to the victim as 'hit'; the victim applies them with hurtPlayer.
 * Mixed rooms (review of v75): the room always has 12 fighters. One client hosts the computer opponents
 * (the earliest one in the room that is in a match right now): it runs their AI as offline, keeps
 * 11 minus the other players of them, and sends their state 10 times a second ('bs'). Everybody else shows
 * them as puppets. A player's hit on one goes to the host ('bh'); the host's opponents fight players like
 * they fight each other, and their hits go to that player ('hit' with 'by'). When the host leaves or stops
 * playing, the next player takes the opponents over where they stand. Remote players are puppets too,
 * driven by the network with 120 ms interpolation. Scores: each player sends its own, the host sends the
 * opponents'.
 */
(function () {
  const Q = new URLSearchParams(location.search);
  const MODE = Q.get('mp') || (/\/mp\/(index\.html)?$/.test(location.pathname) ? 'bridge' : (window.__fxBridge ? 'auto' : ''));
  if (!MODE) return;
  const AUTO = MODE === 'auto' || MODE === 'autolocal', LOCAL = MODE === 'local' || MODE === 'autolocal';
  try { setup(); } catch (e) { console.error('[fastrix mp] setup failed', e); }
  function setup() {
  const SEND_MS = 66, BS_MS = 100, INTERP_MS = 120, PEER_TIMEOUT = 4000, NPC_TIMEOUT = 6000, SEARCH_MS = 3000, ALONE_MS = 6000, ROOM = 12;
  // core v72 Docks (?docks / fxDocks): another geometry of the Arena, so its players get their own rooms
  const roomMap = () => MAP + (window.__fxDocks && MAP === 'arena' ? '-docks' : '');
  const NET = window.__net = { mode: MODE, on: false, state: 'подключение…', peers: new Map(), npcs: new Map(), host: false, hostId: null,
    rtt: null, sent: 0, recv: 0, room: null, searching: false };
  let myName = (window.__fxNetName && String(window.__fxNetName).slice(0, 20)) || nickOne(), ON = false, T = null, aloneMs = 0, since = 0, lifeAt = 0;
  const myId = () => (T && T.id) || 'me';
  const myPl = () => { try { return playing && matchOver <= 0 && !pauseOpen ? 1 : 0; } catch (e) { return 1; } };
  const lobbyOK = () => { try { return !ladderPicked() && MD.mode === 'dm'; } catch (e) { return false; } };

  // ----- status chip (auto mode: only while a match is online) -----
  const chip = document.createElement('div');
  chip.id = 'netChip'; chip.setAttribute('translate', 'no'); chip.className = 'notranslate';
  chip.style.cssText = 'position:fixed;right:12px;top:calc(env(safe-area-inset-top,0px) + 64px);z-index:99999;pointer-events:none;' +
    'font:700 12px/1.2 Nunito,system-ui,sans-serif;color:#fff;background:rgba(22,19,31,.72);padding:4px 10px;border-radius:999px;white-space:nowrap';
  document.body.appendChild(chip);
  const EN = { 'подключение…': 'connecting…', 'в комнате (локально)': 'in a room (local)', 'онлайн недоступен на этой платформе': 'online is not available on this platform',
    'ищу комнату…': 'looking for a room…', 'в комнате': 'in a room', 'в комнате (хост)': 'in a room (host)', 'вне комнаты': 'out of the room' };
  function drawChip() {
    chip.hidden = AUTO && !ON;
    const n = NET.peers.size + 1, en = /^en/.test(document.documentElement.lang || '');
    let txt;
    if (AUTO) txt = en ? 'Online · players ' + n + (NET.rtt != null ? ' · ping ' + NET.rtt + ' ms' : '') : 'Онлайн · игроков ' + n + (NET.rtt != null ? ' · пинг ' + NET.rtt + ' мс' : '');
    else {
      const st = en ? (EN[NET.state] || NET.state.replace('связь: ', 'link: ').replace('ошибка: ', 'error: ')) : NET.state;
      txt = en ? 'Online: ' + st + ' · players ' + n + (NET.rtt != null ? ' · ping ' + NET.rtt + ' ms' : '')
               : 'Онлайн: ' + st + ' · игроков ' + n + (NET.rtt != null ? ' · пинг ' + NET.rtt + ' мс' : '');
    }
    if (chip.textContent !== txt) chip.textContent = txt;
  }
  setInterval(drawChip, 500);

  // the board code expects at least one opponent; with nobody joined yet it must not throw
  { const _drawBoard = drawBoard; drawBoard = function () { try { return _drawBoard.apply(this, arguments); } catch (e) {} }; }

  // ----- the room's characters: ALL is every character object of the page (11). On the host the computer
  // opponents among them run their AI (b.net null); on the others they are puppets (b.npc, b.net 'n:'+name).
  let ALL = [], savedMode = null;
  const free = () => ALL.filter(b => bots.indexOf(b) < 0);
  function rebuildBoard() {
    if (typeof initBoard !== 'function' || !meF) return;
    const keep = new Map(fighters.map(f => [f.me ? '__me' : f, [f.sk, f.sd]]));
    initBoard();
    for (const f of fighters) { const s = keep.get(f.me ? '__me' : f); if (s) { f.sk = s[0]; f.sd = s[1]; } }
    drawBoard();
  }
  function parkBot(b) {
    b.dead = 1e9; b.g.visible = false; b.net = null; b.npc = false; b.foe = null; b.team = null; b.rv = null; b.hunting = false; b.spotT = 0;
    if (b.aimLine) b.aimLine.visible = false;
    const i = bots.indexOf(b); if (i >= 0) bots.splice(i, 1);
  }
  function freshName() {
    const used = new Set(bots.map(b => b.name).concat([...NET.peers.values()].map(p => p.name), [myName]));
    for (let g = 0; g < 30; g++) { const n = nickOne(); if (!used.has(n)) return n; }
    return nickOne() + ' ' + (1 + Math.random() * 9 | 0);
  }
  function fillRoom() {                           // the host keeps 11 minus the other players of the computer opponents
    const want = Math.max(0, Math.min(ALL.length, ROOM - 1) - (ON ? NET.peers.size : 0));
    let ai = bots.filter(b => !b.net), changed = false;
    while (ai.length > want) {                    // a dead one first, else the one farthest from me
      ai.sort((x, y) => (y.dead > 0) - (x.dead > 0) || Math.hypot(y.pos.x - player.pos.x, y.pos.z - player.pos.z) - Math.hypot(x.pos.x - player.pos.x, x.pos.z - player.pos.z));
      parkBot(ai.shift()); changed = true;
    }
    while (ai.length < want) {
      const b = free()[0]; if (!b) break;
      b.net = null; b.npc = false; b.name = freshName(); if (b.blk) b.blk.name = b.name; b.team = null; b.rv = null; b.foe = null;
      b.dead = 1.2; b.g.visible = false; b.spawned = false; b.sk = 0; b.sd = 0; bots.push(b); ai.push(b); changed = true;   // the AI loop spawns it
    }
    if (changed) rebuildBoard();
  }
  function toAI(b) {                              // a puppet of the old host's opponent carries on as our own, where it stands
    b.net = null; b.npc = false; b.mode = 'roam'; b.foe = null; b.hunting = false; b.vx = 0; b.vz = 0; b.vy = 0;
    b.fireCd = 0.6 + Math.random(); b.burst = 0; b.charged = false; b.chargeT = 0; b.stuckT = 0; b.coverT = 0; b.lastSeen = -99; b.seeT = 0; b.bfW = null;
    if (b.dead > 0) b.dead = 1.5; else try { pickGoal(b); } catch (e) {}
  }
  function toNpc(b) {                             // our opponent becomes a puppet of the new host's one with the same name
    const now = performance.now();
    b.net = 'n:' + b.name; b.npc = true; b.mode = 'net'; b.foe = null; b.hunting = false; b.charged = false; b.chargeT = 0;
    if (b.aimLine) b.aimLine.visible = false;
    NET.npcs.set(b.name, { id: b.net, name: b.name, npc: true, b, last: now,
      buf: [{ t: now, x: b.pos.x, y: b.pos.y, z: b.pos.z, yw: b.g.rotation.y, w: b.wpn, dd: b.dead > 0 ? 1 : 0, hp: b.hp, g: 1 }] });
  }
  function dropNpc(p) { const b = p.b; NET.npcs.delete(p.name); if (b) parkBot(b); }
  function setRole(host) {
    if (NET.host === host) return;
    NET.host = host;
    if (host) { for (const p of NET.npcs.values()) if (p.b) toAI(p.b); NET.npcs.clear(); fillRoom(); }
    else for (const b of bots.slice()) if (!b.net) toNpc(b);
    rebuildBoard();
    if (!host) setTimeout(clockAsk, 50);
  }
  function elect() {                              // the earliest in the room among those in a match hosts the opponents
    let best = myPl() ? { id: myId(), si: since } : null;
    for (const p of NET.peers.values()) if (p.pl && p.si) {
      if (!best || p.si < best.si || (p.si === best.si && p.id < best.id)) best = { id: p.id, si: p.si };
    }
    if (!best) return;                            // nobody is playing right now: keep the roles
    NET.hostId = best.id; setRole(best.id === myId());
  }
  function enable() {
    if (ON) return; ON = true; NET.on = true; aloneMs = 0;
    try { AA_ONLINE = true; } catch (e) {}        // capped aim help (core v47 AA_ONLINE_CFG)
    // slow motion stays on (Ivan 29.11 10:56): it slows the computer opponents only, never real players
    try { mdInit(); savedMode = MD.mode; MD.mode = 'dm'; MD.cur = 'dm'; MD.win = null; MD.sc.A = 0; MD.sc.B = 0; } catch (e) {}
    try { if (typeof ldOff === 'function') ldOff(); } catch (e) {}   // core v66 Ladder is offline only
    document.body.classList.add('fxNetOn');
    ALL = bots.slice();
    for (const b of bots) { b.team = null; b.rv = null; b.foe = null; b.net = null; b.npc = false; }
    NET.host = true; NET.hostId = myId();          // until the others say when they came: the match we are in carries on
    try { MD.boardMode = 'dm'; } catch (e) {}
    rebuildBoard();
    sendState(); drawChip();
  }
  function disable() {                            // back to a usual match: the opponents stay where they are
    if (!ON) return;
    for (const q of [...NET.peers.values()]) removePeer(q);
    for (const p of [...NET.npcs.values()]) if (p.b) toAI(p.b);
    NET.npcs.clear();
    ON = false; NET.on = false; NET.host = false; NET.hostId = null;
    clkOff = 0; clkHost = null; clkS = []; NET.clock = null;
    document.body.classList.remove('fxNetOn');
    try { AA_ONLINE = false; } catch (e) {}
    const back = savedMode && savedMode !== 'dm';
    try { if (savedMode) MD.mode = savedMode; MD.boardMode = null; _mdApply(); } catch (e) {}
    fillRoom();
    if (back) { try { nickAll(); } catch (e) {} for (const b of bots) { b.dead = 0; try { spawnBot(b); } catch (e) {} } try { initBoard(); } catch (e) {} }
    else rebuildBoard();
    if (!(AUTO && lobbyOK())) leaveRoom();        // a deathmatch keeps its room open for players who come later
    drawChip();
  }
  // core v48 match modes: online is deathmatch only
  const _mdApply = typeof mdApply === 'function' ? mdApply : function () {};
  if (typeof mdApply === 'function') {
    mdApply = function () {
      if (!ON) return _mdApply.apply(this, arguments);
      try { mdInit(); MD.mode = 'dm'; MD.cur = 'dm'; MD.win = null; MD.sc.A = 0; MD.sc.B = 0;
        for (const b of bots) { b.team = null; b.rv = null; b.foe = null; }
        if (MD.boardMode !== 'dm') { MD.boardMode = 'dm'; rebuildBoard(); } } catch (e) {}
    };
  }
  if (typeof mdSetMode === 'function') { const _ms = mdSetMode; mdSetMode = function (m) { if (!ON || m === 'dm') return _ms.apply(this, arguments); }; }
  if (typeof nickAll === 'function') { const _na = nickAll; nickAll = function () { if (!ON) return _na.apply(this, arguments); }; }   // names in the room are shared

  function dress(b, id, name, npc) {
    b.net = id; b.npc = !!npc; b.name = name; if (b.blk) b.blk.name = name; b.dead = 0; b.hp = b.maxHp = 100; b.dmgByMe = 0; b.spawned = true; b.sk = 0; b.sd = 0;
    try { restoreDebris(b); } catch (e) {}
    b.g.visible = true; b.mats.forEach(m => m.emissive && m.emissive.setHex(0));
    b.mode = 'net'; b.foe = null; b.team = null; b.rv = null; b.hunting = false; b.charged = false; b.chargeT = 0; b.localKillMs = 0; b.awaitDD = 0;
    if (b.aimLine) b.aimLine.visible = false;
    bots.push(b);
  }
  function takePuppet(p) {
    const b = free()[0]; if (!b) return null;
    dress(b, p.id, p.name, false); rebuildBoard(); return b;
  }
  function dropPuppet(p) {
    const b = p.b; if (!b) return; p.b = null;
    parkBot(b); rebuildBoard();
  }

  // ----- transports: send(type, data, to?), leave(); incoming messages go to onMsg({type, data, from}) -----
  function localTransport() {
    const id = Math.random().toString(36).slice(2, 10);
    const bc = new BroadcastChannel('fastrix-mp-' + roomMap());
    const t = { id, ready: Promise.resolve(), send(type, data, to) { try { bc.postMessage({ type, data, from: id, to: to || null }); } catch (e) {} },
      leave() { t.send('bye', {}); try { bc.close(); } catch (e) {} } };
    bc.onmessage = e => { const m = e.data; if (!m || (m.to && m.to !== id) || T !== t) return; onMsg(m); };
    NET.state = 'в комнате (локально)'; NET.room = 'local-' + roomMap();
    return t;
  }
  const B = window.bridge, M = B && B.multiplayer;
  let bridgeHooked = false;
  function bridgeTransport() {
    if (!M || !M.isSupported) { NET.state = 'онлайн недоступен на этой платформе'; return null; }
    const E = B.EVENT_NAME;
    if (!bridgeHooked) {
      bridgeHooked = true;
      // bridge.multiplayer lives for the whole page: each handler retires with this arena (__LS, emptied by __fxKill),
      // or every arena switch would keep the old arena alive and answering room messages (review v145: +25 MB a switch)
      const mpOn = (ev, f) => { M.on(ev, f); if (typeof __LS !== 'undefined') __LS.push([{ removeEventListener() { try { M.off(ev, f); } catch (e) {} } }]); };
      mpOn(E.MULTIPLAYER_STATE_CHANGED, s => { if (!M.roomId) NET.state = 'связь: ' + s; });
      mpOn(E.MULTIPLAYER_MESSAGE_RECEIVED, m => { if (T && T.bridge) onMsg({ type: m.type, data: m.data, from: m.from }); });
      mpOn(E.MULTIPLAYER_PLAYER_LEFT, p => { const q = NET.peers.get(p.id); if (q) removePeer(q); });
      mpOn(E.MULTIPLAYER_ROOM_LEFT, () => { NET.state = 'вне комнаты'; NET.room = null; for (const q of [...NET.peers.values()]) removePeer(q);
        if (T && T.bridge && T.id) T = null; });   // out of that room for good: the next search opens a new one (a transport still joining has no id yet)
    }
    const t = { bridge: true, id: null, gone: false,
      send(type, data, to) { if (!M.roomId || t.gone) return; try { M.send(type, data, to ? { to } : undefined); } catch (e) {} },
      leave() { t.gone = true; try { if (M.roomId) M.leaveRoom(); } catch (e) {} } };
    NET.state = 'ищу комнату…';
    t.ready = M.joinOrCreateRoom({ maxPlayers: 8, filter: { mode: 'fx-ffa', map: roomMap(), v: 1 } }).then(id => {
      if (t.gone) { try { M.leaveRoom(); } catch (e) {} return; }   // gave up before the room answered
      t.id = M.playerId; NET.room = id; NET.state = 'в комнате' + (M.isHost ? ' (хост)' : '');
    }).catch(e => { NET.state = 'ошибка: ' + ((e && (e.code || e.message)) || e); });
    return t;
  }
  function openRoom() { if (!T) { T = LOCAL ? localTransport() : bridgeTransport(); if (T) since = Date.now(); } return T; }
  function leaveRoom() { if (T) { try { T.leave(); } catch (e) {} T = null; } NET.room = null; }
  (typeof __on === 'function' ? __on : (t, y, f) => t.addEventListener(y, f))(window, 'pagehide', () => leaveRoom());   // retires with the arena

  // ----- peers -----
  function peerFor(id, name) {
    let p = NET.peers.get(id);
    if (!p) {
      p = { id, name: name || 'Игрок', buf: [], last: 0, b: null };
      if (p.name === myName) myName = nickOne();          // two equal nicknames would mix up the kill feed
      for (const q of NET.peers.values()) if (q.name === p.name) p.name += ' ' + (1 + Math.random() * 9 | 0);
      NET.peers.set(id, p);
      if (NET.host) fillRoom();                   // one opponent makes room for the player
      p.b = takePuppet(p);
    }
    return p;
  }
  function removePeer(p) { dropPuppet(p); NET.peers.delete(p.id); if (ON && NET.host) fillRoom(); }

  // ----- auto mode: look for players while the 3-2-1 countdown runs -----
  let searchT = 0, searchHi = 0;
  function search() {
    if (NET.searching) return;
    if (!openRoom()) return;                      // no multiplayer on this platform: a usual match
    NET.searching = true;
    const hi = () => { if (T) T.send('hi', { n: myName }); };
    Promise.resolve(T.ready).then(hi);
    searchHi = setInterval(hi, 500);
    searchT = setTimeout(() => endSearch(false), SEARCH_MS);
  }
  function endSearch(found) {
    if (!NET.searching) return;
    NET.searching = false; clearTimeout(searchT); clearInterval(searchHi);
    if (found) enable(); else if (!ON && !lobbyOK()) leaveRoom();   // a lone deathmatch keeps the room open
  }
  // core v66 Ladder: not supported online. Its segment hides in an online match, and a Ladder match never looks for players.
  try { const st = document.createElement('style'); st.textContent = 'body.fxNetOn [data-m="ladder"],body.fxNetOn [data-m="hide"],body.fxNetOn [data-m="elim"]{display:none!important}'; document.head.appendChild(st); } catch (e) {}
  // core Hide & Seek (patch_hide, «Прятки») and Knockout (patch_elim, «На вылет»): offline only for now as well, so they count as an offline pick here
  const ladderPicked = () => { try { return (typeof MD === 'object' && MD && (MD.mode === 'ladder' || MD.mode === 'hide' || MD.mode === 'elim')) || (window.fxLadder && window.fxLadder.on()); } catch (e) { return false; } };
  if (AUTO && typeof goPlay === 'function') {
    const _gp = goPlay;
    goPlay = function (fresh) {
      const r = _gp.apply(this, arguments);       // first, so full screen and the mouse keep the player's tap
      try {
        if (fresh && !(window.__fxTr && window.__fxTr.on)) {   // the controls training (patch_training) stays offline; the match after it searches
          lifeAt = performance.now();             // the first match starts from where the page put us: check it too
          if (ON && !NET.peers.size) disable();   // everybody left between matches
          if (ladderPicked()) { if (ON) disable(); leaveRoom(); }   // the Ladder is offline only, out of the room
          else if (!ON) search();
        }
      } catch (e) { console.warn('[fastrix mp] search', e); }
      return r;
    };
  }

  // two lone deathmatches in one room find each other: each says hello now and then (a few bytes every 4 s)
  if (AUTO) setInterval(() => { if (!ON && T && !NET.searching && lobbyOK() && myPl()) T.send('hi', { n: myName }); }, 4000);

  const W_SET = { rifle: 1, pistol: 1, shotgun: 1, sniper: 1 };
  // ----- untrusted peer data: names are cut to 16 safe characters, numbers checked, damage capped per hit and per second -----
  const safeName = n => (String(n == null ? '' : n).replace(/[^A-Za-z0-9 .\-_\u0400-\u04FF]/g, '').trim().slice(0, 16)) || 'Player';
  const fin = v => typeof v === 'number' && isFinite(v) && Math.abs(v) < 1e5;
  const HIT_MAX = 250, HIT_SEC = 400, dmgWin = new Map();   // one hit: sniper headshot with a legendary at most; one sender: 400 per second
  function dmgOk(from, d) {
    d = +d; if (!(d > 0)) return 0; d = Math.min(d, HIT_MAX);
    const now = performance.now(); let w = dmgWin.get(from);
    if (!w || now - w.t > 1000) { w = { t: now, s: 0 }; dmgWin.set(from, w); }
    if (w.s + d > HIT_SEC) d = Math.max(0, HIT_SEC - w.s);
    w.s += d; return d;
  }
  function onMsg(m) {
    if (!m || !m.data || typeof m.data !== 'object') return;
    NET.recv++;
    if (!ON) {                                    // not online yet: a sign of life from another player ends the search
      if (m.type !== 'hi' && m.type !== 'st') return;
      if (NET.searching) endSearch(true);
      else if (T && lobbyOK() && myPl()) enable();   // our lone deathmatch kept the room open: the newcomer joins it
      else return;
      if (m.type === 'hi') return;
    }
    if (m.type === 'hi') { sendState(); return; } // answer at once: the newcomer is still counting 3-2-1
    if (m.type === 'st') {
      const d = m.data;
      if (!Array.isArray(d.p) || d.p.length < 3 || !fin(d.p[0]) || !fin(d.p[1]) || !fin(d.p[2])) return;
      const p = peerFor(m.from, safeName(d.n));
      p.last = performance.now(); p.si = d.si || 0; p.pl = d.pl == null ? 1 : d.pl; p.sm = +d.sm || 0;
      if (p.b && d.kk != null) { p.b.sk = d.kk; p.b.sd = d.dk; }   // its own score
      p.buf.push({ t: p.last, x: d.p[0], y: d.p[1], z: d.p[2], yw: d.y, w: d.w, dd: d.d, hp: d.hp, g: d.g });
      if (p.buf.length > 30) p.buf.shift();
      if (Array.isArray(d.s) && d.s.length && p.b) for (const s of d.s.slice(0, 8)) remoteShot(p, s);
    } else if (m.type === 'hit') {
      const p = NET.peers.get(m.from); if (!p) return;
      const d = m.data, alive = deadT <= 0, q = d.by ? NET.npcs.get(d.by) : null;   // 'by': one of the host's opponents
      const dd = dmgOk(m.from, d.d); if (!dd) return;
      hurtPlayer(dd, d.by ? safeName(d.by) : p.name, d.w, q && q.b ? q.b.pos : p.b ? p.b.pos : null);
      if (d.h && deadT <= 0) sfx('head', 0.45, 0.8);
      if (alive && deadT > 0 && T) T.send('kd', d.by ? { w: d.w, by: d.by } : { w: d.w }, m.from);   // this hit killed me: the shooter gets the kill
    } else if (m.type === 'kd' && m.data.by) {    // one of our opponents killed that player
      const p = NET.peers.get(m.from), v = p && p.b, k = bots.find(b => !b.net && b.name === m.data.by);
      if (!NET.host || !k || !v || v.dead > 0) return;
      const w = m.data.w || k.wpn || 'rifle';
      v.dead = 999; v.localKillMs = performance.now();
      try { burstBot(v, w, k.pos); feed(k.name, v.name, false, w, nameCol(k), nameCol(v)); } catch (e) {}
      k.sk = (k.sk || 0) + 1; k.foe = null; k.cheerT = 1.1; try { drawBoard(k); } catch (e) {}
    } else if (m.type === 'bh') {                 // a player hit one of our opponents: the opponent turns on them
      const p = NET.peers.get(m.from), k = bots.find(b => !b.net && b.name === m.data.n);
      if (NET.host && k && p && p.b && _botHurtBot) try { { const dd = dmgOk(m.from, m.data.d); if (dd) _botHurtBot(p.b, k, dd, m.data.w); } } catch (e) {}
    } else if (m.type === 'bs') {                 // the host's opponents
      if (!NET.host && (!NET.hostId || NET.hostId === m.from)) onBots((Array.isArray(m.data.b) ? m.data.b : []).filter(e => Array.isArray(e) && fin(e[1]) && fin(e[2]) && fin(e[3])).slice(0, 16).map(e => { e = e.slice(); e[0] = safeName(e[0]); return e; }), m.from);
    } else if (m.type === 'kd') {                 // the victim says our hit killed it (our own copy may lag behind)
      const p = NET.peers.get(m.from), b = p && p.b;
      if (b && b.dead <= 0) { b.localKillMs = b.awaitDD = performance.now(); try { _damageBot(b, (b.hp || 100) + 999, false, b.pos.clone(), { kind: m.data.w }); } catch (e) {} }
    } else if (m.type === 'ping') T && T.send('pong', { id: m.data.id }, m.from);
    else if (m.type === 'pong' && pings[m.data.id]) { NET.rtt = Math.round(performance.now() - pings[m.data.id]); delete pings[m.data.id]; }
    else if (m.type === 'bye') { const p = NET.peers.get(m.from); if (p) removePeer(p); }
    else if (m.type === 'tq') { if (NET.host && T) T.send('ta', { id: m.data.id, c: m.data.c, h: window.netNow() }, m.from); }
    else if (m.type === 'ta') clockSample(m);
  }
  // ----- shared clock: window.netNow() is the host's clock in ms (Date.now() offline or before the first answer) -----
  // guests ask the host every 2 s; of the last 6 answers the one with the shortest round trip sets the offset
  let clkOff = 0, clkHost = null, clkS = [];
  window.netNow = function () { return Date.now() + (ON ? clkOff : 0); };
  function clockSample(m) {
    if (NET.host || m.from !== NET.hostId) return;
    const now = Date.now(), d = m.data, rtt = now - d.c;
    if (!(rtt >= 0 && rtt < 3000) || typeof d.h !== 'number') return;
    clkS.push({ rtt, off: d.h + rtt / 2 - now }); if (clkS.length > 6) clkS.shift();
    let best = clkS[0]; for (const q of clkS) if (q.rtt < best.rtt) best = q;
    clkOff = best.off; NET.clock = { off: Math.round(clkOff), rtt: best.rtt };
  }
  function clockAsk() {
    if (!ON || !T || NET.host || !NET.hostId || !NET.peers.has(NET.hostId)) return;
    if (clkHost !== NET.hostId) { clkHost = NET.hostId; clkS = []; }   // a new host: its clock, its samples (offset kept until the first answer)
    T.send('tq', { id: Math.random().toString(36).slice(2, 8), c: Date.now() }, NET.hostId);
  }
  setInterval(clockAsk, 2000);
  const pings = {};
  setInterval(() => { if (!ON || !T || !NET.peers.size) return; const id = Math.random().toString(36).slice(2, 8); pings[id] = performance.now(); const p = NET.peers.values().next().value; T.send('ping', { id }, p.id); }, 2000);

  // ----- what we send: our state 15 times a second, with the shots fired since the last packet -----
  let shots = [], sendT = 0;
  const _castShot = castShot;
  castShot = function (spread, out) {
    const r = _castShot(spread, out);
    if (ON) try { const o = ray.ray.origin, d = ray.ray.direction; if (shots.length < 12) shots.push([+o.x.toFixed(2), +o.y.toFixed(2), +o.z.toFixed(2), +d.x.toFixed(3), +d.y.toFixed(3), +d.z.toFixed(3), W.id]); } catch (e) {}
    return r;
  };
  function sendState() {
    if (!T) return;
    const P = player.pos;
    T.send('st', { n: myName, p: [+P.x.toFixed(2), +P.y.toFixed(2), +P.z.toFixed(2)], y: +yaw.toFixed(3), w: W.id, d: deadT > 0 ? 1 : 0, hp: Math.max(0, Math.round(hp)), g: player.onGround ? 1 : 0, s: shots,
      si: since, pl: myPl(), kk: meF ? meF.sk : 0, dk: meF ? meF.sd : 0, sm: mySlow() });
    shots = []; NET.sent++;
  }
  function sendBots() {                           // host: our opponents, with the shots they fired since the last packet
    if (!T) return;
    const r = v => +v.toFixed(2), arr = [];
    for (const b of bots) if (!b.net) {
      arr.push([b.name, r(b.pos.x), r(b.pos.y), r(b.pos.z), +b.g.rotation.y.toFixed(3), b.wpn || 'rifle', b.dead > 0 ? 1 : 0, Math.max(0, Math.round(b.hp)), b.maxHp || 100, b.sk | 0, b.sd | 0, b.wid || '', b.nsh || 0, b.onGround ? 1 : 0]);
      b.nsh = null;
    }
    T.send('bs', { b: arr }); NET.sent++;
  }
  function onBots(list, from) {                   // guest: mirror the host's opponents by name
    const now = performance.now(), names = new Set(list.map(e => e[0]));
    for (const p of [...NET.npcs.values()]) if (!names.has(p.name)) dropNpc(p);
    let added = false;
    for (const e of list) {
      const n = e[0]; let p = NET.npcs.get(n);
      if (!p) {
        if ([...NET.peers.values()].some(q => q.name === n)) continue;
        const b = free()[0]; if (!b) continue;
        p = { id: 'n:' + n, name: n, npc: true, buf: [], last: now, b };
        dress(b, p.id, n, true); b.pos.set(e[1], e[2], e[3]); b.g.position.copy(b.pos); if (e[6]) { b.dead = 999; b.g.visible = false; }
        NET.npcs.set(n, p); added = true;
      }
      p.last = now;
      p.buf.push({ t: now, x: e[1], y: e[2], z: e[3], yw: e[4], w: e[5], dd: e[6], hp: e[7], g: e[13] == null ? 1 : e[13] });
      if (p.buf.length > 30) p.buf.shift();
      const b = p.b; if (!b) continue;
      b.maxHp = e[8]; b.sk = e[9]; b.sd = e[10];
      if ((e[11] && b.wid !== e[11]) || (W_SET[e[5]] && b.wpn !== e[5])) { b.wid = e[11] || b.wid; b.wpn = e[5]; try { gobSetWeapon(b); } catch (er) {} }
      if (e[12] && e[12].length) for (const s of e[12]) npcShot(b, s);
    }
    if (added) rebuildBoard();
  }

  // ----- hits: the shooter decides, the victim applies -----
  const _damageBot = damageBot;
  damageBot = function (bot, dmg, head, point, opt = {}) {
    if (!bot || !bot.net) return _damageBot(bot, dmg, head, point, opt);
    if (bot.dead > 0) return false;
    const h0 = bot.hp, r = _damageBot(bot, dmg, head, point, opt), dealt = Math.max(0, h0 - bot.hp);
    if (dealt > 0 && T) {
      if (bot.npc) T.send('bh', { n: bot.name, d: Math.round(dealt), h: head ? 1 : 0, w: opt.kind || W.id }, NET.hostId && NET.hostId !== 'me' ? NET.hostId : undefined);
      else T.send('hit', { d: Math.round(dealt), h: head ? 1 : 0, w: opt.kind || W.id }, bot.net);
      bot.myHitMs = performance.now();
    }
    if (r) bot.localKillMs = bot.awaitDD = performance.now();
    return r;
  };
  if (typeof hzHurtBot === 'function') { const _hz = hzHurtBot; hzHurtBot = function (b) { if (b && b.net) return; return _hz.apply(this, arguments); }; }
  // the host's opponents fight players like they fight each other: their hit goes to that player
  let _botHurtBot = null;
  if (typeof botHurtBot === 'function') {
    const _bh = _botHurtBot = botHurtBot;
    botHurtBot = function (b, o, dmg, wpn) {
      if (o && o.net) {
        if (!o.npc && b && !b.net && ON && NET.host && T && o.dead <= 0 && matchOver <= 0) T.send('hit', { d: Math.max(1, Math.round(dmg)), w: wpn || b.wpn || 'rifle', by: b.name }, o.net);
        return;
      }
      if (b && b.net) return;                     // a player's hit on an opponent comes as 'bh'
      return _bh.apply(this, arguments);
    };
  }
  if (typeof findBotFoe === 'function') {         // the host's opponents also pick players as targets
    const _fbf = findBotFoe;
    findBotFoe = function (b, now, maxD) {
      const best = _fbf.apply(this, arguments);
      if (!ON || !NET.host || !NET.peers.size) return best;
      const R = Math.min(typeof rvRange === 'function' ? rvRange(b) : 36, maxD || 1e9), dist = o => Math.hypot(o.pos.x - b.pos.x, o.pos.z - b.pos.z);
      let pick = best, bd = best ? dist(best) : R;
      for (const p of NET.peers.values()) { const o = p.b; if (!o || o.dead > 0) continue; const d = dist(o); if (d < bd && botLos(b, o)) { bd = d; pick = o; } }
      if (pick && pick !== best) b.foeT = now;
      return pick;
    };
  }
  // the host records where its opponents' shots went, for the others to draw
  let shooter = null;
  for (const fn of ['botShoot', 'botShootBot']) {
    try {
      const f = eval(fn); if (typeof f !== 'function') continue;
      const w = function (b) { shooter = b; try { return f.apply(this, arguments); } finally { shooter = null; } };
      if (fn === 'botShoot') botShoot = w; else botShootBot = w;
    } catch (e) {}
  }
  if (typeof tracer === 'function') {
    const _tr = tracer;
    tracer = function (a, e) {
      if (shooter && ON && NET.host && e) { const s = shooter.nsh || (shooter.nsh = []); if (s.length < 6) s.push([+e.x.toFixed(2), +e.y.toFixed(2), +e.z.toFixed(2)]); }
      return _tr.apply(this, arguments);
    };
  }

  // ----- remote shots: tracer from the puppet's gun along the shooter's aim, stopped by walls -----
  const shotRay = new THREE.Raycaster(), sO = new THREE.Vector3(), sD = new THREE.Vector3(), sM = new THREE.Vector3(), sE = new THREE.Vector3();
  function remoteShot(p, s) {
    const b = p.b; if (!b || b.dead > 0) return;
    sO.set(s[0], s[1], s[2]); sD.set(s[3], s[4], s[5]).normalize();
    shotRay.set(sO, sD); shotRay.far = 90;
    const h = shotRay.intersectObjects(solidMeshes, false);
    sE.copy(h.length ? h[0].point : sD.clone().multiplyScalar(90).add(sO));
    if (b.gunG) b.gunG.localToWorld(sM.set(0, b.muzY != null ? b.muzY : 0.02, b.muzZ || -0.62)); else sM.set(b.pos.x, b.pos.y + 1.3, b.pos.z);
    const w = s[6];
    tracer(sM, sE, w === 'sniper' ? 0xff2a48 : w === 'shotgun' ? 0xff9a3a : 0xff5a4a, 0.06, w === 'sniper' ? 'enemySniper' : w === 'shotgun' ? 'enemyShotgun' : 'enemy');
    if (h.length && typeof sparksAt === 'function') sparksAt(h[0].point);
    b.recoilT = w === 'sniper' || w === 'shotgun' ? 0.2 : 0.1;
    const vol = Math.max(0.15, 1 - Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z) / 45), sp = { pos: b.pos };
    if (w === 'sniper') sfx('w_sniper', 0.55 * vol, 0.92, sp); else if (w === 'shotgun') sfx('w_shotgun', 0.5 * vol, 0.95, sp);
    else if (w === 'pistol') sfx('w_pistol', 0.4 * vol, 0.97, sp); else sfx('enemy', 0.6 * vol, 1, sp);
  }

  function npcShot(b, s) {                        // a shot of the host's opponent: from its gun to where it went
    if (b.dead > 0) return;
    sE.set(s[0], s[1], s[2]);
    if (b.gunG) b.gunG.localToWorld(sM.set(0, b.muzY != null ? b.muzY : 0.02, b.muzZ || -0.62)); else sM.set(b.pos.x, b.pos.y + 1.3, b.pos.z);
    const w = b.wpn || 'rifle';
    tracer(sM, sE, w === 'sniper' ? 0xff2a48 : w === 'shotgun' ? 0xff9a3a : 0xff5a4a, 0.06, w === 'sniper' ? 'enemySniper' : w === 'shotgun' ? 'enemyShotgun' : 'enemy');
    b.recoilT = w === 'sniper' || w === 'shotgun' ? 0.2 : 0.1;
    const vol = Math.max(0.12, 1 - Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z) / 45), sp = { pos: b.pos };
    if (w === 'sniper') sfx('w_sniper', 0.5 * vol, 0.92, sp); else if (w === 'shotgun') sfx('w_shotgun', 0.45 * vol, 0.95, sp);
    else if (w === 'pistol') sfx('w_pistol', 0.35 * vol, 0.97, sp); else sfx('enemy', 0.5 * vol, 1, sp);
  }

  // ----- puppets: interpolated 120 ms behind, animated like the characters they are -----
  function sample(buf, t) {
    if (!buf.length) return null;
    if (t <= buf[0].t) return buf[0];
    for (let i = buf.length - 1; i > 0; i--) {
      const a = buf[i - 1], c = buf[i];
      if (t >= a.t) {
        if (t >= c.t) return c;
        const k = (t - a.t) / Math.max(1, c.t - a.t);
        let dy = c.yw - a.yw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        return { x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k, z: a.z + (c.z - a.z) * k, yw: a.yw + dy * k, w: c.w, dd: c.dd, hp: c.hp, g: c.g };
      }
    }
    return buf[buf.length - 1];
  }
  let lastTick = 0, bsT = 0, boardT = 0;
  function netTick(dt) {
    const now = lastTick = performance.now();
    // auto mode, left alone (in a match or between matches): the usual opponents come back
    if (AUTO) { if (NET.peers.size) aloneMs = 0; else if (!aloneMs) aloneMs = now; else if (now - aloneMs > ALONE_MS) { aloneMs = 0; disable(); return; } }
    for (const p of [...NET.peers.values()]) if (now - p.last > PEER_TIMEOUT) removePeer(p);
    elect();
    if ((sendT -= dt * 1000) <= 0) { sendT = SEND_MS; sendState(); }
    if (NET.host && (bsT -= dt * 1000) <= 0) { bsT = BS_MS; sendBots(); }
    if ((boardT -= dt) <= 0) { boardT = 0.25; try { drawBoard(); } catch (e) {} }   // scores that came over the network
    try { unstack(now); } catch (e) {}
    for (const p of [...NET.peers.values(), ...NET.npcs.values()]) {
      if (p.npc && now - p.last > NPC_TIMEOUT) { dropNpc(p); continue; }
      if (!p.npc && !p.b) { p.b = takePuppet(p); if (!p.b) continue; }
      const b = p.b; if (!b) continue;
      const st = sample(p.buf, now - INTERP_MS); if (!st) continue;
      if (st.dd) {                                      // dead on its own screen (hazard, someone else): break apart here too
        if (b.dead <= 0) { b.dead = 999; try { burstBot(b, 'rifle', b.pos); } catch (e) {}
          if (!p.npc && now - (b.localKillMs || 0) > 900) { b.sd = (b.sd || 0) + 1; try { drawBoard(); } catch (e) {} } }   // own grenade, hazard: a death, no kill to anyone
        else b.awaitDD = 0;                            // its own death packet after our kill: from now on a live packet is a respawn
        continue;
      }
      if (b.dead > 0) {                                 // alive again over there
        if (now - (b.localKillMs || 0) < 900 || (b.awaitDD && now - b.awaitDD < 5000)) continue;   // older packets from before the kill
        b.dead = 0; b.hp = st.hp; try { restoreDebris(b); } catch (e) {} b.g.visible = true; b.mats.forEach(m => m.emissive && m.emissive.setHex(0));
        b.pos.set(st.x, st.y, st.z); try { pfx('respawn-beam', b.pos, 3.4); } catch (e) {}
      }
      if (now - (b.myHitMs || 0) > 400) b.hp = st.hp;
      if (W_SET[st.w] && b.wpn !== st.w) { b.wpn = st.w; try { gobSetWeapon(b); } catch (e) {} }
      b.flashT -= dt; if (b.flashT <= 0) b.mats.forEach(m => m.emissive && m.emissive.setHex(0));
      const ox = b.pos.x, oz = b.pos.z;
      b.pos.set(st.x, st.y, st.z); b.onGround = !!st.g;
      b.g.position.copy(b.pos); b.g.rotation.y = st.yw;
      const moved = Math.hypot(b.pos.x - ox, b.pos.z - oz) / Math.max(dt, 1e-4);
      try { if (b.gob) gobAnimate(b, dt, moved, Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z)); else animateBlocky(b, dt, moved > 0.5, Math.max(0.6, moved / 4)); } catch (e) {}
      b.losT = (b.losT || 0) - dt; if (b.losT <= 0) { b.losT = 0.2; b.losCache = canSee(b); }
      // core v71 patch71s: the same spotting cone as for computer opponents (narrower with distance), only while alive
      let spotted = b.losCache && deadT <= 0;
      if (spotted && typeof spotCos === 'function') {
        const dx = b.pos.x - yawObj.position.x, dy = b.pos.y + 1.2 - yawObj.position.y, dz = b.pos.z - yawObj.position.z, sd = Math.hypot(dx, dy, dz) || 1;
        camera.getWorldDirection(spotFwd);
        spotted = (dx * spotFwd.x + dy * spotFwd.y + dz * spotFwd.z) / sd > spotCos(sd);
      }
      if (spotted) b.spotT = (typeof spotDur === 'function' ? spotDur() : 3);   // online spotting lasts 3 s (Ivan 29.11 10:56)
      b.spotT = (b.spotT || 0) - dt;
    }
  }
  const spotFwd = new THREE.Vector3();
  // UI review of v75 (item 12): two players starting together picked the same spawn point and stood inside each other.
  // For 6 s after a spawn or a fresh start, the one of two players with the larger id moves to the spawn point farthest from everybody.
  if (typeof respawnPlayer === 'function') { const _rp = respawnPlayer; respawnPlayer = function () { const r = _rp.apply(this, arguments); lifeAt = performance.now(); return r; }; }
  function unstack(now) {
    if (deadT > 0 || !lifeAt || now - lifeAt > 6000 || typeof spawnPts === 'undefined') return;   // 3-2-1 plus a little
    for (const p of NET.peers.values()) {
      const o = p.b; if (!o || o.dead > 0 || Math.hypot(o.pos.x - player.pos.x, o.pos.z - player.pos.z) > 3 || !(myId() > p.id)) continue;
      let best = null, bd = -1;
      for (const [x, z] of spawnPts) { let d = 1e9; for (const b of bots) if (b.dead <= 0) d = Math.min(d, Math.hypot(b.pos.x - x, b.pos.z - z)); if (d > bd) { bd = d; best = [x, z]; } }
      if (best) { const drop = typeof DROP === 'object' && DROP && DROP.on; player.pos.set(best[0], 0, best[1]); player.vel.set(0, 0, 0);
        if (drop) try { dropBegin(); } catch (e) {} }   // the sky drop holds the player over its own spot: start it over the new one
      lifeAt = 0; return;
    }
  }
  // the AI loop runs for the host's own opponents only; the network moves the puppets
  const _updateBots = updateBots;
  updateBots = function (dt) {
    if (!ON) return _updateBots(dt);
    const keep = bots.splice(0);
    if (NET.host) for (const b of keep) if (!b.net) bots.push(b);
    try { _updateBots(dt); } finally { bots.length = 0; bots.push(...keep); }
    netTick(worldK > 0.01 ? dt / worldK : dt);    // the core passes world time; the network and the puppets run on real time
  };
  // slow motion online: whoever presses it slows the computer opponents, which the host runs, so the host
  // takes the slowest wish in the room; real players, their puppets and the network keep real time
  function mySlow() { try { return slowT > 0 ? SLOW_K : 0; } catch (e) { return 0; } }
  let netK = 1, ownK = 1;
  const _slowTick = slowTick;
  slowTick = function (dt) {
    if (netK < 1) worldK = ownK;                  // the core eases its own slow motion; the room's wish is laid on top
    _slowTick(dt); ownK = worldK;
    let want = 1;
    if (ON && NET.host) for (const p of NET.peers.values()) if (p.sm > 0 && p.pl) want = Math.min(want, p.sm);
    netK += (want - netK) * Math.min(1, dt * (want < netK ? 9 : 4)); if (Math.abs(netK - want) < 0.004) netK = want;
    if (netK < worldK) worldK = netK;             // own vignette and sound stay with the one who pressed
  };
  // the menu stays open until the player presses «Play»; keep sending state anyway
  // and while the world stands still (menu, 3-2-1 countdown, pause) nobody runs the AI loop
  setInterval(() => { if (ON && performance.now() - lastTick > 150) netTick(0.1); }, 100);
  if (!AUTO) { openRoom(); if (T) enable(); }
  drawChip();
  }
})();
/* ===== FASTRIX ONLINE (end) ===== */
