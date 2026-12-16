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
  // ----- friends' room («party», Ivan 8.12): a hidden Bridge room by code that lives across matches and arena switches.
  // PT survives an arena switch and a reload of the tab (sessionStorage); the page that is already in the room keeps it.
  // follow: a join under way (go where the friends play, at once); mlen/lastMT: this match's length as seen, for its elapsed time;
  // mine: 'new' (made by the sheet), 'adopt' (the room this player already played in), 'join' (came to a friend); alone: since when nobody is here
  const PT = window.__fxParty = { on: false, code: '', map: null, peers: new Map(), follow: 0, pend: null, startAt: 0, retried: false, joinedAt: 0, err: '',
    busy: false, mine: '', alone: 0, known: new Set(), mlen: null, lastMT: 0 };
  try { const s = JSON.parse(sessionStorage.getItem('fxParty') || 'null'); if (s && s.code) { PT.on = true; PT.code = s.code; PT.map = s.map || null; PT.mine = s.mine || ''; PT.alone = s.al || 0; (s.kn || []).forEach(n => PT.known.add(String(n).slice(0, 24))); if (s.pk && typeof s.pk.t === 'number' && Date.now() - s.pk.t < 30000) PT.pick = { m: typeof s.pk.m === 'string' ? s.pk.m.slice(0, 16) : null, t: s.pk.t }; } } catch (e) {}
  const ptSave = () => { try { if (PT.on && PT.code) sessionStorage.setItem('fxParty', JSON.stringify({ code: PT.code, map: PT.map, mine: PT.mine, al: PT.alone, kn: [...PT.known].slice(-8), pk: PT.pick && Date.now() - PT.pick.t < 30000 ? PT.pick : undefined })); else sessionStorage.removeItem('fxParty'); } catch (e) {} };
  // one nickname per tab: friends see the same name after every arena switch
  const stableNick = () => { try { let n = sessionStorage.getItem('fxNick'); if (!n) { n = nickOne(); sessionStorage.setItem('fxNick', n); } return n; } catch (e) { return nickOne(); } };
  let myName = (window.__fxNetName && String(window.__fxNetName).slice(0, 20)) || stableNick(), ON = false, T = null, aloneMs = 0, since = 0, lifeAt = 0;
  const myId = () => (T && T.id) || 'me';
  const myPl = () => { try { return playing && matchOver <= 0 && !pauseOpen ? 1 : 0; } catch (e) { return 1; } };
  const lobbyOK = () => { try { return !ladderPicked() && MD.mode === 'dm'; } catch (e) { return false; } };

  // ----- status chip (auto mode: only while a match is online) -----
  const chip = document.createElement('div');
  chip.id = 'netChip'; chip.setAttribute('translate', 'no'); chip.className = 'notranslate';
  chip.style.cssText = 'position:fixed;right:12px;top:calc(env(safe-area-inset-top,0px) + 64px);z-index:99999;pointer-events:none;' +
    'font:700 12px/1.2 Allo,Nunito,system-ui,sans-serif;color:#fff;background:rgba(22,19,31,.72);padding:4px 10px;border-radius:999px;white-space:nowrap';
  document.body.appendChild(chip);
  if (typeof __mine !== 'undefined') __mine.push(chip);   // retires with the arena (each arena switch makes its own)
  const EN = { 'подключение…': 'connecting…', 'в комнате (локально)': 'in a room (local)', 'онлайн недоступен на этой платформе': 'online is not available on this platform',
    'ищу комнату…': 'looking for a room…', 'в комнате': 'in a room', 'в комнате (хост)': 'in a room (host)', 'вне комнаты': 'out of the room' };
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  function drawChip() {
    const n = NET.peers.size + 1, en = /^en/.test(document.documentElement.lang || '');
    let txt;
    if (AUTO) {                                   // in a match only: with whom we play, or the friends' room waiting
      const inMatch = document.body.classList.contains('playing'), names = [...NET.peers.values()].map(p => p.name);
      let h = '';
      if (ON && names.length) h = '<i class="fxOn">●</i> ONLINE · with ' + esc(names.slice(0, 2).join(', ')) + (names.length > 2 ? ' +' + (names.length - 2) : '') + (NET.rtt != null ? ' · ' + NET.rtt + ' ms' : '');
      else if (PT.on && PT.code && T) h = '<i class="fxOn">●</i> ROOM ' + esc(PT.code) + ' · ' + ([...PT.peers.values()].some(q => q.pl && q.m && q.m !== MAP_SEL) ? 'friends on other arenas' : 'waiting for friends');
      chip.hidden = !inMatch || !h;
      if (chip.innerHTML !== h) chip.innerHTML = h;
      return;
    } else {
      const st = en ? (EN[NET.state] || NET.state.replace('связь: ', 'link: ').replace('ошибка: ', 'error: ')) : NET.state;
      txt = en ? 'Online: ' + st + ' · players ' + n + (NET.rtt != null ? ' · ping ' + NET.rtt + ' ms' : '')
               : 'Онлайн: ' + st + ' · игроков ' + n + (NET.rtt != null ? ' · пинг ' + NET.rtt + ' мс' : '');
      chip.hidden = false;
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
  if (typeof mdSetMode === 'function') { const _ms = mdSetMode; mdSetMode = function (m) { if ((!ON && !PT.on) || m === 'dm') return _ms.apply(this, arguments); }; }   // friends play deathmatch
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
  function bridgeTransport(party) {
    if (!M || !M.isSupported) { NET.state = 'онлайн недоступен на этой платформе'; return null; }
    const E = B.EVENT_NAME;
    if (!bridgeHooked) {
      bridgeHooked = true;
      // bridge.multiplayer lives for the whole page: each handler retires with this arena (__LS, emptied by __fxKill),
      // or every arena switch would keep the old arena alive and answering room messages (review v145: +25 MB a switch)
      const mpOn = (ev, f) => { M.on(ev, f); if (typeof __LS !== 'undefined') __LS.push([{ removeEventListener() { try { M.off(ev, f); } catch (e) {} } }]); };
      mpOn(E.MULTIPLAYER_STATE_CHANGED, s => { if (!M.roomId) NET.state = 'связь: ' + s; });
      mpOn(E.MULTIPLAYER_MESSAGE_RECEIVED, m => { if (T && T.bridge) onMsg({ type: m.type, data: m.data, from: m.from }); });
      mpOn(E.MULTIPLAYER_PLAYER_LEFT, p => { const id = p && (p.id || p); const q = NET.peers.get(id); if (q) removePeer(q); ptGone(id); });
      mpOn(E.MULTIPLAYER_PLAYER_JOINED, () => { if (T && T.party) ptHello(); });
      mpOn(E.MULTIPLAYER_ROOM_LEFT, r => {
        NET.state = 'вне комнаты'; NET.room = null; for (const q of [...NET.peers.values()]) removePeer(q);
        // lost by the server or the connection (our own leave marks the transport gone first; a room call still on its way has no id yet)
        if (T && T.bridge && T.id && !T.gone && !M.roomId) { const party = T.party; T = null; if (ON) disable(); if (party) ptLost(r); }
      });
    }
    const t = { bridge: true, id: null, gone: false, party: !!party,
      send(type, data, to) { if (!M.roomId || t.gone) return; try { M.send(type, data, to ? { to } : undefined); } catch (e) {} },
      leave() { t.gone = true; try { if (M.roomId) M.leaveRoom(); } catch (e) {} } };
    NET.state = 'ищу комнату…';
    let p;
    if (party && M.roomId === party.code) p = Promise.resolve(M.roomId);   // the room this page is already in (arena switch)
    else {
      // an arena switch keeps Bridge in the old arena's room: a room call from here would fail with MULTIPLAYER_ALREADY_IN_ROOM
      try { if (M.roomId) M.leaveRoom(); } catch (e) {}
      const go = () => !party ? M.joinOrCreateRoom({ maxPlayers: 8, filter: { mode: 'fx-ffa', map: roomMap(), v: 1 } })
        : party.code ? M.joinRoom(party.code).then(() => M.roomId)
        : M.createRoom({ maxPlayers: 8, isVisible: false, filter: { mode: 'fx-party', v: 1 }, properties: { map: MAP_SEL } });
      // Bridge may still be leaving the old room or entering one: one more try a moment later
      p = go().catch(e => e && e.code === 'MULTIPLAYER_ALREADY_IN_ROOM' && !t.gone
        ? new Promise(r => setTimeout(r, 700)).then(() => { try { if (M.roomId && M.roomId !== (party && party.code)) M.leaveRoom(); } catch (er) {} return M.roomId && party && M.roomId === party.code ? M.roomId : go(); })
        : Promise.reject(e));
    }
    t.ready = p.then(id => {
      if (t.gone) { try { M.leaveRoom(); } catch (e) {} return; }   // gave up before the room answered
      t.id = M.playerId; NET.room = id || M.roomId; NET.state = 'в комнате' + (M.isHost ? ' (хост)' : '');
      return NET.room;
    });
    t.ready.catch(e => { NET.state = 'ошибка: ' + ((e && (e.code || e.message)) || e); if (t.party && T === t) { T = null; ptFail(e); } });
    return t;
  }
  function openRoom() {
    if (!T) { T = LOCAL ? localTransport() : bridgeTransport(PT.on ? PT : null); if (T) { since = Date.now(); if (T.ready) T.ready.catch(() => {}); } }
    return T;
  }
  // a friends' room stays until the player leaves it; quick-match rooms come and go with the matches
  function leaveRoom(force) { if (T && T.party && !force) return; if (T) { try { T.leave(); } catch (e) {} T = null; } NET.room = null; }
  (typeof __on === 'function' ? __on : (t, y, f) => t.addEventListener(y, f))(window, 'pagehide', () => leaveRoom());   // retires with the arena
  // an arena switch (__fxKill) leaves a quick-match room at once (the next arena has its own); a friends' room stays for the next arena
  if (typeof __LS !== 'undefined') __LS.push([{ removeEventListener() { try { if (T && !T.party) leaveRoom(); } catch (e) {} } }]);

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
    const hi = () => { if (T) T.send('hi', { n: myName, m: MAP_SEL }); };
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
  if (AUTO) setInterval(() => { if (!ON && T && !NET.searching && lobbyOK() && myPl()) T.send('hi', { n: myName, m: MAP_SEL }); }, 4000);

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
    if (m.type === 'pz' || m.type === 'go' || m.type === 'pa') {   // friends' squad: who is where, who started, faces
      if (m.type === 'pz' && T && !T.party && T.id && PT_OK) ptAdopt('friend');   // a friend came to the room we play in (code or link): it is our squad now
      if (T && T.party) ptMsg(m);
      return;
    }
    // a friends' room holds every arena: a player on another one is not in this match
    if ((m.type === 'st' || m.type === 'hi' || m.type === 'bs') && m.data.m && m.data.m !== MAP_SEL) { const q = NET.peers.get(m.from); if (q) removePeer(q); return; }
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
      // friends who came in a few seconds apart end the match together: the later one takes the shorter clock
      if (PT.on && fin(d.mt) && p.pl && d.mt > 30 && matchOver <= 0 && performance.now() - PT.startAt < 8000 && d.mt < matchT - 2) matchT = d.mt;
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
      si: since, pl: myPl(), kk: meF ? meF.sk : 0, dk: meF ? meF.sd : 0, sm: mySlow(), m: MAP_SEL, mt: Math.round(matchT) });
    shots = []; NET.sent++;
  }
  function sendBots() {                           // host: our opponents, with the shots they fired since the last packet
    if (!T) return;
    const r = v => +v.toFixed(2), arr = [];
    for (const b of bots) if (!b.net) {
      arr.push([b.name, r(b.pos.x), r(b.pos.y), r(b.pos.z), +b.g.rotation.y.toFixed(3), b.wpn || 'rifle', b.dead > 0 ? 1 : 0, Math.max(0, Math.round(b.hp)), b.maxHp || 100, b.sk | 0, b.sd | 0, b.wid || '', b.nsh || 0, b.onGround ? 1 : 0]);
      b.nsh = null;
    }
    T.send('bs', { b: arr, m: MAP_SEL }); NET.sent++;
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
  // ===== friends' squad «Play with friends» (Ivan 8.12; reworked 16.12 «очень понятное создание комнаты и приглашение друзей») =====
  // You and your friends in one room that lives across matches and arena switches (PT, kept per tab in sessionStorage).
  // Ways in: the squad pill in the lobby top bar (your face + «+»), «Play with friends» in the pause, an invite link, a code.
  // No «create room» step: opening the sheet makes the room you already play in your squad (the match and everybody in it carry
  // on), or a new private room when you are in none. INVITE shares a link (the platform's share where it has one, else the code
  // goes to the clipboard). A friend who comes by link or code lands straight in the squad's arena, mid-match too, with no
  // training, and takes the squad's match clock, so the round ends together; the squad stays together for the next round.
  // Whoever starts a match on another arena takes the squad along (from the menu at once, from a match after it ends).
  // A squad left alone for 5 minutes with the sheet closed becomes a usual room again (strangers can meet the player again).
  // a squad needs private rooms: a bridge without createRoom/joinRoom (CrazyGames cg_bridge before its squad update) shows no squad button
  const PT_OK = AUTO && !LOCAL && !!(M && M.isSupported && typeof M.createRoom === 'function' && typeof M.joinRoom === 'function');
  const ALONE_END = 300000;
  const ptTel = (a, x) => { try { if (window.__fxT && typeof window.__fxT.send === 'function') window.__fxT.send('meta_action', Object.assign({ action: 'party_' + a }, x || {})); } catch (e) {} };
  const inLobby = () => { try { return !playing && pmMode === 'start' && !document.getElementById('fxSwitch') && !mapBusy; } catch (e) { return false; } };
  const inTraining = () => { try { return !!(window.__fxTr && window.__fxTr.on); } catch (e) { return false; } };
  const mapName = k => { try { const b = mapBox.querySelector('.map[data-m="' + k + '"] .mt b'); if (b && b.textContent.trim()) return b.textContent.trim(); } catch (e) {} return k ? k[0].toUpperCase() + k.slice(1) : ''; };
  const fmtCode = c => { c = String(c || '').toUpperCase(); return c.length >= 8 ? c.slice(0, c.length >> 1) + ' ' + c.slice(c.length >> 1) : c; };
  const PT_ERR = { MULTIPLAYER_ROOM_NOT_FOUND: 'No squad with this code', MULTIPLAYER_ROOM_FULL: 'This squad is full', MULTIPLAYER_ROOM_CLOSED: 'This squad is closed',
    MULTIPLAYER_CONNECTION_FAILED: 'No connection. Try again', MULTIPLAYER_NOT_SUPPORTED: 'Not available here', full: 'This squad is full' };
  function ptMode() { try { if (PT.on && typeof MD === 'object' && MD && MD.mode !== 'dm') mdSetMode('dm'); } catch (e) {} document.body.classList.toggle('fxParty', PT.on); }
  // na: friends whose face this player has not got yet (after an arena switch the new instance asks again)
  // in a match for the squad: playing, or its pause open (the match goes on); not the training
  const ptInMatch = () => { try { return (playing || (pauseOpen && pmMode === 'pause')) && matchOver <= 0 && matchT > 0 && !inTraining() ? 1 : 0; } catch (e) { return 0; } };
  function ptTrack() { if (!ptInMatch()) { PT.mlen = null; return; } if (PT.mlen == null || matchT > PT.lastMT + 3) PT.mlen = matchT; PT.lastMT = matchT; }
  const ptEl = () => PT.mlen == null ? 0 : Math.max(0, Math.round(PT.mlen - matchT));
  function ptHello() { ptTrack(); if (PT.on && T && T.id) T.send('pz', { n: myName, m: MAP_SEL, pl: ptInMatch(), mt: Math.round(matchT), el: ptEl(), na: [...PT.peers].filter(e => !e[1].av).map(e => e[0]).slice(0, 4) }); }
  // faces: each player sends a small picture of its own avatar once to every new friend
  let myAvS = '';
  function myFace() {
    if (myAvS) return myAvS;
    try {
      const u = typeof myAvatar === 'function' ? myAvatar() : '';
      if (!u) return '';
      if (u.length < 9000) return (myAvS = u);
      const im = new Image(); im.onload = () => { try { const c = document.createElement('canvas'); c.width = c.height = 48; c.getContext('2d').drawImage(im, 0, 0, 48, 48); myAvS = c.toDataURL('image/jpeg', 0.8); ptDraw(); } catch (e) {} }; im.src = u;
      return u;
    } catch (e) { return ''; }
  }
  const faceOk = a => typeof a === 'string' && a.length < 12000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(a);
  function ptFace(to) { const a = myFace(); if (T && T.id && a && a.length < 12000) T.send('pa', { a }, to); }
  function ptGone(id) { const q = PT.peers.get(id); if (!q) return; PT.peers.delete(id); ptToast(q.n + ' left the squad', q.av); ptDraw(); }
  function ptMsg(m) {
    const d = m.data, now = performance.now();
    if (m.type === 'pz') {
      let q = PT.peers.get(m.from);
      if (!q) {
        q = { n: '', m: null, pl: 0, last: now, av: '' }; PT.peers.set(m.from, q);
        const n = safeName(d.n), seen = PT.known.has(n);   // a friend met before this arena switch is no news
        if (PT.follow) ptToast('You are in ' + n + '’s squad!'); else if (!seen && now - PT.joinedAt > 2500) ptToast(n + ' joined your squad!');
        if (!seen) { PT.known.add(n); ptSave(); ptTel('peer'); }
        // with a friend in the squad nobody is sent to the dummies training: the friend waits in the arena
        try { if (typeof prog === 'object' && prog && !prog.trn) { prog.trn = 2; saveProg(); } } catch (e) {}
        ptHello(); ptFace(m.from);
      }
      q.n = safeName(d.n); q.m = typeof d.m === 'string' ? d.m.slice(0, 16) : null; q.pl = d.pl ? 1 : 0; q.last = now;
      if (Array.isArray(d.na) && d.na.indexOf(myId()) >= 0 && !(now - (q.fs || -1e9) < 8000)) { q.fs = now; ptFace(m.from); }
      if (PT.follow && q.pl && q.m) { PT.follow = 0; ptFollow(q.m, q.n, true); }   // just came in: go where the friend plays, now
      // one round for the squad: who started this arena's match later takes the clock of the friend who has played longer
      // (only ever shorter, so no match event comes twice; a newcomer's short first match keeps its own end)
      try {
        ptTrack();
        if (q.pl && q.m === MAP_SEL && ptInMatch() && fin(d.mt) && fin(d.el) && d.el > ptEl() + 3 && d.mt > 15 && d.mt < matchT - 1) {
          matchT = d.mt; PT.mlen = matchT + d.el; PT.lastMT = matchT; ptTel('clock');
        }
      } catch (e) {}
      ptDraw();
    } else if (m.type === 'pa') {
      const q = PT.peers.get(m.from); if (q && faceOk(d.a)) { q.av = d.a; ptDraw(); }
    } else if (m.type === 'go' && typeof d.m === 'string') {
      const n = safeName(d.n), q = PT.peers.get(m.from), k = d.m.slice(0, 16); if (q) { q.m = k; q.pl = 1; }
      // this player has just picked an arena by hand: that pick wins, the friend gets ours with our own 'go'
      if (ptPicked() && k !== PT.pick.m) { ptTel('follow', { skip: 'pick' }); return; }
      // the friend picked that arena by hand when this match was only seconds old (a newcomer's autostart, Play): join now;
      // pa = how long ago the friend picked (the arena it picked loads in between)
      const pa = Math.min(30000, Math.max(0, +d.pa || 0));
      ptFollow(k, n, !!d.u && performance.now() - (PT.startAt || -1e9) - pa < 20000);
    }
  }
  // take this player to the arena a friend plays: from the menu at once; mid-match at once when just joining (now),
  // otherwise when this match is over (the next start goes there)
  // an arena this player picked by hand in the last 30 s (m null = the Random card): friends' 'go' and an old «after this match» wait give way
  // (Date.now(): the pick is kept across the arena switch it starts, see ptSave)
  const ptPicked = () => !!(PT.pick && Date.now() - PT.pick.t < 30000);
  function ptFollow(k, who, now) {
    if (!k || !(k in MAPS || k === 'docks')) return;
    if (k === PT.fk && performance.now() - (PT.followAt || -1e9) < 3000) return;   // the same news twice in a row: one move
    PT.fk = k;
    if (inLobby()) {
      ptClose(); ptTel('follow');
      ptToast('Going to ' + mapName(k) + ' with ' + who + '!');
      const card = mapBox.querySelector('.map[data-m="' + k + '"]'), at = Date.now();
      PT.followAt = at;
      setTimeout(() => {
        if (!inLobby() || (PT.pick && PT.pick.t > at)) return;   // the player picked an arena meanwhile
        PT.auto = 1;
        try {
          if (card && card.getClientRects().length && !card.disabled && !card.classList.contains('lk') && !card.classList.contains('nbLk87')) card.click();
          else if (k === MAP_SEL) goPlay(true); else if (typeof fxSwitch === 'function') fxSwitch(k);
        } finally { PT.auto = 0; }
      }, 600);
      return;
    }
    if (k === MAP_SEL) return;
    if (now && !inTraining() && typeof fxSwitch === 'function') {
      ptClose(); ptTel('follow', { now: 1 });
      ptToast('Going to ' + mapName(k) + ' with ' + who + '!');
      PT.map = k; PT.followAt = performance.now(); ptSave();
      setTimeout(() => { try { if (pauseOpen && typeof resumeGame === 'function') resumeGame(); } catch (e) {} try { fxSwitch(k); } catch (e) {} }, 900);
      return;
    }
    PT.pend = { m: k, t: Date.now() }; ptToast(who + ' plays ' + mapName(k) + '. You go there after this match');
  }
  // a match starts (Play, Play again, after a switch): the friends come along
  if (typeof startCd === 'function') {
    const _sc = startCd;
    startCd = function () {
      const r = _sc.apply(this, arguments);
      try {
        if (PT.on && !inTraining()) {
          PT.startAt = performance.now();
          // «after this match» to a friend's arena: only if no own pick since and a friend still plays there
          if (PT.pend && PT.pend.m !== MAP_SEL && Date.now() - PT.pend.t < 600000 && !ptPicked() && [...PT.peers.values()].some(q => q.m === PT.pend.m)) { const k = PT.pend.m; PT.pend = null; setTimeout(() => { try { fxSwitch(k); } catch (e) {} }, 60); return r; }
          PT.pend = null;
          if (PT.map && PT.map !== MAP_SEL) { try { if (M && M.isHost && M.room && M.room.isVisible && typeof M.setRoomVisible === 'function') M.setRoomVisible(false); } catch (e) {} }   // a quick-match room taken by a squad leaves quick match once the squad moves on
          PT.map = MAP_SEL; ptSave();
          const again = PT.goM === MAP_SEL && performance.now() - PT.goAt < 5000;   // one start, one 'go'
          if (T && T.id && PT.peers.size && !again && performance.now() - (PT.followAt || -1e9) > 15000) { PT.goM = MAP_SEL; PT.goAt = performance.now(); T.send('go', ptPicked() ? { m: MAP_SEL, n: myName, u: 1, pa: Date.now() - PT.pick.t } : { m: MAP_SEL, n: myName, u: 0 }); }
          ptHello();
        }
      } catch (e) { console.warn('[fastrix mp] party start', e); }
      return r;
    };
  }
  // the room this player already plays in becomes the squad: nobody leaves, the match goes on
  function ptAdopt(why) {
    if (PT.on || !T || !T.id || !NET.room) return false;
    T.party = true; PT.on = true; PT.code = String(NET.room); PT.err = ''; PT.peers.clear(); PT.follow = 0; PT.busy = false; PT.mine = 'adopt'; PT.alone = 0;
    PT.joinedAt = performance.now(); PT.map = MAP_SEL; ptSave(); ptMode(); ptHello(); ptTel('adopt', { by: why || 'sheet' }); ptDraw();
    return true;
  }
  function ptStart(code, quiet, via) {               // '' makes a private room, a code joins one; quiet: the tab's own squad after an arena switch or a reload
    if (!PT_OK) return;
    if (ON) disable();
    leaveRoom(true);
    PT.on = true; PT.code = code || ''; PT.err = ''; PT.peers.clear(); PT.retried = false; PT.follow = code && !quiet ? Date.now() : 0; PT.busy = true;
    if (!quiet) { PT.mine = code ? 'join' : 'new'; PT.alone = 0; }
    if (code && !quiet) { try { if (typeof prog === 'object' && prog && !prog.trn) { prog.trn = 2; if (typeof saveProg === 'function') saveProg(); } } catch (e) {} }   // a friend's guest skips the controls training
    ptMode(); ptDraw();
    openRoom();
    const t = T; if (!t || !t.ready) { PT.busy = false; return; }
    t.ready.then(id => {
      if (T !== t || !id) return;
      PT.busy = false; PT.code = String(id); PT.joinedAt = performance.now(); ptSave(); ptHello(); ptDraw();
      if (quiet) return;
      ptTel(code ? 'join_' + (via || 'code') : 'create');
      if (code) ptToast('Joining the squad…');
    }, () => {});
  }
  function ptFail(e) {                             // a code that did not work: back to an own squad, the sheet says why
    const c = e && (e.code || e.message), err = PT_ERR[c] || 'Could not connect. Try again';
    ptEnd(); pop.hidden = false;
    if (!ptAdopt('retry')) ptStart('', false, 'retry');
    PT.err = err; ptDraw();
  }
  function ptLost(r) {
    PT.peers.clear();
    if (r === 'connection_lost' && !PT.retried && PT.code) {
      PT.retried = true; ptToast('Connection lost. Coming back…');
      setTimeout(() => { if (PT.on && !T) { openRoom(); if (T && T.ready) T.ready.then(() => { PT.retried = false; ptHello(); ptDraw(); }, () => {}); } }, 1500);
    } else { ptEnd(); ptToast('The squad is closed'); }
    ptDraw();
  }
  function ptEnd() { PT.on = false; PT.code = ''; PT.peers.clear(); PT.known.clear(); PT.follow = 0; PT.pend = null; PT.mine = ''; PT.alone = 0; PT.busy = false; ptSave(); ptMode(); ptDraw(); }
  function ptLeave() { if (ON) disable(); leaveRoom(true); ptEnd(); ptTel('leave'); ptToast('You left the squad'); }
  // nobody came for 5 minutes: a usual room again (a room made just for the squad is left, the next match finds players as usual)
  function ptDissolve() {
    const made = PT.mine === 'new' || PT.mine === 'join';
    if (T && T.party) { if (made) leaveRoom(true); else T.party = false; }
    ptEnd(); ptTel('dissolve');
  }
  setInterval(() => {                               // who is where, every 1.5 s; a friend silent for 6 s is gone
    if (!PT.on) return;
    const now = performance.now();
    for (const [id, q] of [...PT.peers]) if (now - q.last > 6000) { PT.peers.delete(id); ptDraw(); }
    if (PT.follow && Date.now() - PT.follow > 60000) PT.follow = 0;
    if (PT.peers.size || PT.busy || !pop.hidden) PT.alone = 0;
    else if (!PT.alone) { PT.alone = Date.now(); ptSave(); }
    else if (Date.now() - PT.alone > ALONE_END) { ptDissolve(); return; }
    ptHello();
  }, 1500);

  // ----- look: squad pill in the lobby top bar, «Play with friends» in the pause, one sheet, toasts -----
  // Plates are flat (no rims, Ivan 5.12), titles in Bangers, text in Allo; buttons stretch to the plate's width.
  // friends icon: high five in the plastic style of the game's flat icon set (Ivan's pick 16.12)
  const ICON_FR = 'data:image/webp;base64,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';
  const PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/></svg>';
  const ICON_SH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>';
  const Q = 'html:root body:is(#fxq#fxq#fxq#fxq#fxq#fxq#fxq#fxq, body)';
  const css = document.createElement('style'); css.id = 'fxPtCss';
  css.textContent = [
    '#netChip .fxOn{color:#46e07a;font-style:normal}',
    'body.fxParty #mMode [data-m="tdm"],body.fxParty #mMode [data-m="ladder"],body.fxParty #mMode [data-m="hide"],body.fxParty #mMode [data-m="elim"]{display:none!important}',
    // «Play with friends» sits at the right end of the mode row (Deathmatch / Teams / Ladder), the same height and plate;
    // alone it shows the friends icon, in a squad the faces; the label shortens, then goes, when the row is short
    '#fxSq{position:absolute;z-index:3;display:flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;padding:0 16px 0 8px;border-radius:999px;background:var(--ds-color-plate,rgba(27,16,54,.72));color:#fff;cursor:pointer;-webkit-tap-highlight-color:transparent;white-space:nowrap;user-select:none;-webkit-user-select:none;pointer-events:auto}',
    '#fxSq[hidden]{display:none}#fxSq.nl{padding:0 8px}',
    '#fxSq .ic{flex:0 0 auto;height:var(--sqd,38px);width:auto;display:block;pointer-events:none}',
    '#fxSq .fa{flex:0 0 auto;width:var(--sqd,38px);height:var(--sqd,38px);aspect-ratio:1;border-radius:50%;overflow:hidden;background:#ffd23f;display:grid;place-items:center}',
    '#fxSq .fa img{width:100%;height:100%;object-fit:cover;display:block}',
    '#fxSq .fa.fr{background:#7fb8ff;margin-left:calc(var(--sqd,38px) * -.28)}',
    '#fxSq .fa.pl{background:#2fbf63;color:#fff;margin-left:2px}#fxSq .fa.pl svg{width:62%;height:62%}',
    '#fxSq .fa.mo{background:rgba(255,255,255,.16);font:900 calc(var(--sqd,38px) * .36)/1 Allo,Nunito,sans-serif;margin-left:calc(var(--sqd,38px) * -.28)}',
    '#fxSq .lb{padding-left:2px;line-height:1}',
    '#fxSq:active{transform:scale(.97)}',
    // the sheet (popup template: title row + cross, content edge to edge, 16 px sides)
    '#fxPt{position:fixed;inset:0;z-index:100001;display:grid;place-items:center;background:rgba(12,7,28,.62);font-family:Allo,Nunito,system-ui,sans-serif;color:#fff}',
    '#fxPt[hidden]{display:none}',
    '#fxPt .pb{position:relative;width:min(560px,86vw);max-height:92vh;overflow:auto;box-sizing:border-box;padding:16px 16px 18px;border-radius:24px;background:rgba(27,16,54,.97);display:flex;flex-direction:column;gap:12px}',
    '#fxPt .hd{display:flex;align-items:center;gap:10px;min-height:40px}',
    '#fxPt h3{flex:1 1 auto;margin:0;font:400 32px/1 Bangers,Impact,sans-serif;letter-spacing:1px;text-transform:uppercase}',
    '#fxPt .px{flex:0 0 40px;width:40px;height:40px;aspect-ratio:1;border:0;border-radius:50%;background:rgba(255,255,255,.12);color:#fff;font:900 20px/40px Allo,Nunito,sans-serif;cursor:pointer;padding:0}',
    '#fxPt .seats{display:flex;justify-content:center;gap:14px;flex-wrap:wrap}',
    '#fxPt .st{flex:0 0 auto;width:78px;display:flex;flex-direction:column;align-items:center;gap:5px;border:0;padding:0;background:none;color:#fff;cursor:default}',
    '#fxPt .st i{width:64px;height:64px;aspect-ratio:1;border-radius:50%;overflow:hidden;background:#7fb8ff;display:grid;place-items:center;font-style:normal}',
    '#fxPt .st.me i{background:#ffd23f}#fxPt .st i img{width:100%;height:100%;object-fit:cover;display:block}',
    '#fxPt .st.add{cursor:pointer}#fxPt .st.add i{background:rgba(255,255,255,.12);color:#2fbf63}#fxPt .st.add i svg{width:46%;height:46%}',
    '#fxPt .st b{max-width:78px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:800 15px/1.15 Allo,Nunito,sans-serif}',
    '#fxPt .st small{font:700 12px/1 Allo,Nunito,sans-serif;color:rgba(255,255,255,.65)}',
    '#fxPt .st.go{cursor:pointer}#fxPt .st.go small{color:#ffd23f}',
    '#fxPt .bt{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;box-sizing:border-box;border:0;border-radius:16px;padding:0 14px;height:54px;font:400 26px/1 Bangers,Impact,sans-serif;letter-spacing:1px;text-transform:uppercase;color:#fff;background:#2fbf63;cursor:pointer}',
    '#fxPt .bt svg{width:24px;height:24px;flex:0 0 24px}',
    '#fxPt .bt.y{background:#ffd23f;color:#1b1036}#fxPt .bt.r{background:#e8484f}#fxPt .bt.g{background:rgba(255,255,255,.14)}#fxPt .bt:disabled{opacity:.5;cursor:default}',
    '#fxPt .cd{display:flex;align-items:center;gap:10px;min-height:44px}',
    '#fxPt .cd small{flex:0 0 auto;font:800 14px/1 Allo,Nunito,sans-serif;color:rgba(255,255,255,.65);text-transform:uppercase}',
    '#fxPt .cd b{flex:1 1 auto;min-width:0;font:400 36px/1 Bangers,Impact,sans-serif;letter-spacing:4px;color:#ffd23f;text-align:center;user-select:all;-webkit-user-select:all;white-space:nowrap}',
    '#fxPt .cd .bt{flex:0 0 auto;width:auto;height:44px;font-size:20px;padding:0 16px}',
    '#fxPt .row{display:flex;gap:10px;align-items:stretch}#fxPt .row>*{flex:1 1 0;min-width:0}',
    '#fxPt input{width:100%;height:54px;box-sizing:border-box;border:0;outline:0;border-radius:16px;padding:0 14px;background:rgba(255,255,255,.12);color:#fff;font:400 28px/1 Bangers,Impact,sans-serif;letter-spacing:3px;text-transform:uppercase;text-align:center}',
    '#fxPt input::placeholder{color:rgba(255,255,255,.42);letter-spacing:1px;font-size:22px}',
    '#fxPt .er{margin:0;color:#ff8a8a;font:800 15px/1.2 Allo,Nunito,sans-serif;text-align:center}',
    '#fxPt .lv{align-self:center;border:0;background:none;color:rgba(255,255,255,.7);font:800 15px/1 Allo,Nunito,sans-serif;text-decoration:underline;cursor:pointer;padding:6px 10px}',
    '#fxPtT{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 14px);transform:translateX(-50%);z-index:100002;max-width:86vw;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:6px 18px 6px 6px;border-radius:999px;background:rgba(27,16,54,.92);color:#fff;font:800 17px/1.2 Allo,Nunito,system-ui,sans-serif;pointer-events:none;transition:opacity .25s}',
    '#fxPtT img{width:34px;height:34px;aspect-ratio:1;border-radius:50%;flex:0 0 34px;background:#7fb8ff;object-fit:cover}',
    '#fxPtT.ni{padding:9px 18px}#fxPtT[hidden]{display:none}',
    // «Play with friends» in the pause: one of its full-width pills, yellow (the game's play colour), the friends icon at the left
    '#pV>button.fxPtB{background:var(--ds-color-yellow,#ffd23f)!important;color:var(--ds-color-ink,#1b1036)!important;display:flex;align-items:center;justify-content:center;gap:10px}',
    '#pV>button.fxPtB img{width:1.5em;height:1.5em;flex:0 0 auto;object-fit:contain;display:block}',
    // short screens: one more full row would thin every button, so there it is a round button in the card's top right corner
    // (the pause layout rules outrank by repeated ids; Q goes one higher)
    '@media (max-height:500px){' + Q + ' #pauseL #pV.vmain>button.fxPtB{position:absolute!important;top:8px!important;right:8px!important;width:52px!important;height:52px!important;min-height:0!important;padding:0!important;border-radius:50%!important;z-index:2}' +
      '#pV>button.fxPtB span{display:none}#pV>button.fxPtB img{width:34px;height:34px}}',
    '@media (max-height:500px){#fxPt .pb{width:min(600px,80vw);padding:12px 14px 12px;gap:8px}#fxPt h3{font-size:26px}#fxPt .hd{min-height:34px}#fxPt .px{width:34px;height:34px;flex-basis:34px;line-height:34px}' +
      '#fxPt .st{width:64px;gap:3px}#fxPt .st i{width:50px;height:50px}#fxPt .st b{font-size:13px;max-width:64px}' +
      '#fxPt .bt{height:44px;font-size:22px}#fxPt input{height:44px;font-size:24px}#fxPt .cd{min-height:38px}#fxPt .cd b{font-size:30px}#fxPt .cd .bt{height:38px;font-size:18px}' +
      '#fxPt .two{display:flex;gap:10px}#fxPt .two>*{flex:1 1 0;min-width:0}}'
  ].join('\n');
  const pop = document.createElement('div'); pop.id = 'fxPt'; pop.hidden = true; pop.setAttribute('translate', 'no'); pop.className = 'notranslate';
  const toastEl = document.createElement('div'); toastEl.id = 'fxPtT'; toastEl.hidden = true; toastEl.setAttribute('translate', 'no'); toastEl.className = 'notranslate';
  const sq = document.createElement('div'); sq.id = 'fxSq'; sq.hidden = true; sq.tabIndex = 0; sq.setAttribute('translate', 'no'); sq.className = 'notranslate'; sq.setAttribute('aria-label', 'Play with friends');
  if (PT_OK) {
    document.head.appendChild(css); document.body.appendChild(pop); document.body.appendChild(toastEl);
    const mm0 = document.getElementById('mMode'); if (mm0 && mm0.parentNode) mm0.parentNode.appendChild(sq);
    if (typeof __mine !== 'undefined') __mine.push(css, pop, toastEl, sq);
  }
  let toastT = 0;
  function ptToast(t, av) {
    if (!PT_OK) return;
    toastEl.innerHTML = (av ? '<img alt="" src="' + esc(av) + '">' : '') + '<span>' + esc(t) + '</span>'; toastEl.classList.toggle('ni', !av);
    toastEl.hidden = false; toastEl.style.opacity = 1; clearTimeout(toastT);
    toastT = setTimeout(() => { toastEl.style.opacity = 0; toastT = setTimeout(() => { toastEl.hidden = true; }, 260); }, 3400);
  }
  // opening the sheet is all it takes: the room you play in becomes your squad, or a new one is made
  function ptOpen(from) {
    if (!PT_OK) return;
    pop.hidden = false;
    if (from !== 'error') {
      ptTel('open', { from: from || 'pill' });
      if (!PT.on) {
        if (T && T.ready && !T.id) {               // the room for this match is still being found: wait for it
          PT.busy = true;
          T.ready.then(() => { PT.busy = false; if (!PT.on && !ptAdopt('sheet')) ptStart(''); ptDraw(); }, () => { PT.busy = false; if (!PT.on) ptStart(''); });
        } else if (!ptAdopt('sheet')) ptStart('');
      }
    }
    ptDraw();
    try { if (document.pointerLockElement) document.exitPointerLock(); } catch (e) {}
  }
  function ptClose() { pop.hidden = true; }
  const face = (a, cls, inner) => '<i class="' + (cls || '') + '">' + (a ? '<img alt="" src="' + esc(a) + '">' : (inner || '')) + '</i>';
  let lastPop = '';
  function ptDraw() {
    if (!PT_OK) return;
    drawPill();
    if (pop.hidden) return;
    const ready = PT.on && PT.code && !PT.busy && T && T.id, friends = [...PT.peers.entries()];
    let h = '<div class="pb" role="dialog" aria-label="Play with friends"><div class="hd"><h3>Play with friends</h3><button type="button" class="px" data-a="x" aria-label="Close">✕</button></div>';
    // seats: you, the friends here, then empty seats to invite into (four places on the row at least)
    h += '<div class="seats"><div class="st me">' + face(myFace()) + '<b>You</b></div>';
    for (const [id, q] of friends) {
      const other = q.pl && q.m && q.m !== MAP_SEL;
      h += other ? '<button type="button" class="st go" data-a="to" data-m="' + esc(q.m) + '" data-n="' + esc(q.n) + '">' + face(q.av) + '<b>' + esc(q.n) + '</b><small>' + esc(mapName(q.m)) + ' ›</small></button>'
                 : '<div class="st">' + face(q.av) + '<b>' + esc(q.n) + '</b></div>';
    }
    for (let i = friends.length + 1; i < Math.max(4, friends.length + 2) && i < 8; i++) h += '<button type="button" class="st add" data-a="inv"' + (ready ? '' : ' disabled') + '>' + face('', '', PLUS) + '<b>Invite</b></button>';
    h += '</div>';
    h += '<button type="button" class="bt" data-a="inv"' + (ready ? '' : ' disabled') + '>' + ICON_SH + (ready ? 'Invite friends' : 'Getting ready…') + '</button>';
    const codeRow = '<div class="cd"><small>Code</small><b>' + (ready ? esc(fmtCode(PT.code)) : '…') + '</b><button type="button" class="bt g" data-a="copy"' + (ready ? '' : ' disabled') + '>Copy</button></div>';
    const joinRow = '<div class="row"><input data-a="code" maxlength="12" placeholder="Friend’s code" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go"><button type="button" class="bt y" data-a="join">Join</button></div>';
    if (friends.length) h += codeRow + '<button type="button" class="lv" data-a="leave">Leave squad</button>';
    else h += '<div class="two">' + codeRow + joinRow + '</div>';
    if (PT.err) h += '<p class="er">' + esc(PT.err) + '</p>';
    h += '</div>';
    if (h === lastPop) return;                    // the same picture: keep the buttons under the finger
    lastPop = h;
    const keep = pop.querySelector('input'), val = keep ? keep.value : '', foc = keep && document.activeElement === keep;
    pop.innerHTML = h;
    const inp = pop.querySelector('input'); if (inp) { inp.value = val; if (foc) inp.focus(); }
  }
  // the pill takes the right end of the mode row: the row's plate (#mMode, placed by the lobby layout) is narrowed by the pill's
  // width, the mode tabs keep the room their words need; the label is «Play with friends», «Friends», then none
  let pillKey = '', pillMo = null, pillMx = '';
  function drawPill() {
    if (!PT_OK) return;
    const mm = document.getElementById('mMode');
    if (!mm || !mm.parentNode) { sq.hidden = true; return; }
    if (sq.parentNode !== mm.parentNode) mm.parentNode.appendChild(sq);
    if (!pillMo && typeof MutationObserver === 'function') {
      // the lobby layout writes the row's size into its style: follow it at once, not on the next tick
      pillMo = new MutationObserver(() => { try { drawPill(); } catch (e) {} });
      pillMo.observe(mm, { attributes: true, attributeFilter: ['style', 'class'] });
      if (typeof __LS !== 'undefined') __LS.push([{ removeEventListener() { try { pillMo.disconnect(); mm.style.removeProperty('max-width'); } catch (e) {} } }]);
    }
    const shown = !!(mm.offsetParent && mm.getClientRects().length) && !document.getElementById('lobby').hidden;
    const setMx = v => { if (v === pillMx) return; pillMx = v; if (v) mm.style.setProperty('max-width', v, 'important'); else mm.style.removeProperty('max-width'); };
    if (!shown) { sq.hidden = true; return; }
    const seg = mm.querySelector('.mdSeg'), tabs = seg ? [...seg.children].filter(b => getComputedStyle(b).display !== 'none') : [];
    const W = parseFloat(mm.style.getPropertyValue('width')) || mm.offsetWidth, H = mm.offsetHeight;
    // the tabs' words: their font is the row's font for the pill too
    const t0 = tabs[0], tf = t0 ? getComputedStyle(t0) : null, k = (mm.getBoundingClientRect().width / (mm.offsetWidth || 1)) || 1;
    let need = 0;
    for (const b of tabs) {   // only the words: a tab also holds decor stretched to its size
      let w = 0; for (const n of b.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) { const r = document.createRange(); r.selectNodeContents(n); w += r.getBoundingClientRect().width / k; }
      need += w + 30;
    }
    if (seg) need += mm.offsetWidth - seg.offsetWidth + 6;
    const friends = [...PT.peers.values()];
    const key = [friends.map(q => q.n + (q.av ? 1 : 0)).join(','), myFace().length, PT.on ? 1 : 0].join('|');
    if (key !== pillKey) {
      pillKey = key;
      let h = '';
      if (friends.length) {
        h += '<span class="fa">' + (myFace() ? '<img alt="" src="' + esc(myFace()) + '">' : '') + '</span>';
        friends.slice(0, 3).forEach(q => { h += '<span class="fa fr">' + (q.av ? '<img alt="" src="' + esc(q.av) + '">' : '') + '</span>'; });
        if (friends.length > 3) h += '<span class="fa mo">+' + (friends.length - 3) + '</span>';
        h += '<span class="fa pl">' + PLUS + '</span>';
      } else h += '<img class="ic" alt="" src="' + ICON_FR + '">';
      h += '<span class="lb"></span>';
      sq.innerHTML = h;
    }
    const lb = sq.querySelector('.lb');
    if (tf) { lb.style.font = tf.fontStyle + ' ' + tf.fontWeight + ' ' + tf.fontSize + ' ' + tf.fontFamily; lb.style.letterSpacing = tf.letterSpacing; lb.style.textTransform = tf.textTransform; }
    sq.style.background = getComputedStyle(mm).backgroundColor || '';
    sq.style.setProperty('--sqd', Math.round(H * (friends.length ? 0.7 : 0.86)) + 'px');
    sq.style.height = H + 'px'; sq.style.top = mm.offsetTop + 'px'; sq.style.width = '';
    sq.hidden = false;
    const gap = Math.round(Math.max(6, H * 0.16)), words = friends.length ? ['Squad', ''] : ['Play with friends', 'Friends', ''];
    let pw = 0;
    for (const w of words) {
      lb.textContent = w; lb.hidden = !w; sq.classList.toggle('nl', !w);
      pw = sq.offsetWidth;
      if (W - pw - gap >= need || !w) break;
    }
    setMx(Math.round(W - pw - gap) + 'px');
    sq.style.left = Math.round(mm.offsetLeft + W - pw) + 'px';
  }
  // «Play with friends» in the pause view of a match (the match goes on meanwhile)
  if (PT_OK && typeof setPView === 'function') {
    const _sp = setPView;
    setPView = function (v) {
      const r = _sp.apply(this, arguments);
      try {
        if (v === 'main' && !inTraining()) {
          const pv = document.getElementById('pV'), go = pv && pv.querySelector(':scope > button.pri');
          if (go && !pv.querySelector('.fxPtB')) {
            const b = document.createElement('button'); b.type = 'button'; b.className = 'pln fxPtB'; b.dataset.fx = 'pt';
            b.setAttribute('aria-label', 'Play with friends'); b.title = 'Play with friends';
            b.innerHTML = '<img alt="" src="' + ICON_FR + '"><span>Play with friends</span>';
            go.after(b);
          }
        }
      } catch (e) {}
      return r;
    };
    // on window, capture: the lobby's own card handlers (loadout picker) stop the click before it reaches the cards' box;
    // only a person's own tap or click counts (isTrusted): the game's newcomer flow and autostart click the card by script
    if (typeof mapBox !== 'undefined' && mapBox) __on(window, 'click', e => {
      const c = e.isTrusted && e.target && e.target.closest && e.target.closest('.map[data-m]'); if (!c || PT.auto || !mapBox.contains(c)) return;
      const k = c.dataset.m; PT.pick = { m: k in MAPS || k === 'docks' ? k : null, t: Date.now() }; PT.pend = null; ptSave();
    }, true);
    __on(document.getElementById('pV'), 'click', e => { const b = e.target.closest && e.target.closest('[data-fx="pt"]'); if (!b) return; e.stopPropagation(); try { sfx('ui_tap', 0.7); } catch (er) {} ptOpen('pause'); }, true);
  }
  function copyText(t, msg) {
    const done = () => ptToast(msg), fail = () => ptToast('Your code: ' + fmtCode(PT.code));
    try {
      if (B && B.clipboard && B.clipboard.isSupported) { Promise.resolve(B.clipboard.write(t)).then(done, fail); return; }
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(t).then(done, fail); return; }
    } catch (e) {}
    fail();
  }
  function ptInvite() {
    if (!PT.on || !PT.code) return;
    ptTel('invite');
    const text = 'Play FASTRIX with me! My squad code: ' + fmtCode(PT.code);
    if (M.isInviteSupported) {
      // the platform shares a link to this room; a portal that gives the link back gets it copied too
      Promise.resolve().then(() => M.inviteToRoom({ text })).then(r => { if (typeof r === 'string' && /^https?:\/\//.test(r)) copyText(r, 'Link copied! Send it to a friend'); }, () => copyText(PT.code, 'Code copied! Send it to a friend'));
    } else copyText(PT.code, 'Code copied! Send it to a friend');
  }
  if (PT_OK) {
    __on(sq, 'click', e => { e.stopPropagation(); try { sfx('ui_tab', 0.7); } catch (er) {} ptOpen('pill'); });
    __on(sq, 'keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); sq.click(); } });
    const onAct = e => {
      const a = e.target.closest && e.target.closest('[data-a]'); if (!a || !pop.contains(a)) { if (e.target === pop) ptClose(); return; }
      e.stopPropagation();
      const k = a.dataset.a; if (k === 'code' || a.disabled) return;
      try { sfx('ui_tap', 0.7); } catch (er) {}
      if (k === 'x') ptClose();
      else if (k === 'inv') ptInvite();
      else if (k === 'copy') { ptTel('copy'); copyText(PT.code, 'Code copied! Send it to a friend'); }
      else if (k === 'join') {
        const v = (pop.querySelector('input').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (v.length < 6) { PT.err = 'Type the code your friend sees'; ptDraw(); return; }
        if (v === String(PT.code).toUpperCase()) { PT.err = 'This is your own code'; ptDraw(); return; }
        ptStart(v, false, 'code');
      } else if (k === 'leave') { ptLeave(); ptClose(); }
      else if (k === 'to') { ptClose(); ptFollow(a.dataset.m, a.dataset.n || 'Friend', true); }
    };
    __on(pop, 'click', onAct);
    // the game's keys stay out of the code field; Enter joins, Esc closes
    const keys = e => { if (pop.hidden) return; if (e.key === 'Escape') { ptClose(); e.preventDefault(); } else if (e.key === 'Enter' && e.target.matches && e.target.matches('#fxPt input')) { const j = pop.querySelector('[data-a="join"]'); if (j) j.click(); } e.stopPropagation(); };
    __on(pop, 'keydown', keys); __on(pop, 'keyup', e => e.stopPropagation()); __on(pop, 'keypress', e => e.stopPropagation());
    __on(pop, 'input', e => { const i = e.target; if (i.tagName === 'INPUT') { PT.err = ''; const v = i.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); if (v !== i.value) i.value = v; } });
    __on(window, 'resize', () => { pillKey = ''; drawPill(); });
    setInterval(() => { drawPill(); if (!pop.hidden && !(document.activeElement && document.activeElement.tagName === 'INPUT')) ptDraw(); }, 1000);
    // a squad of this tab carries on after an arena switch or a reload; an invite link goes straight into that squad
    if (PT.on && PT.code) ptStart(PT.code, true);
    else if (M.launchRoomId) ptStart(String(M.launchRoomId).toUpperCase(), false, 'link');
    window.__fxParty.open = ptOpen; window.__fxParty.join = (c, via) => { if (c) ptStart(String(c).toUpperCase(), false, via || 'link'); };
    drawPill();
  }
  if (!AUTO) { openRoom(); if (T) enable(); }
  drawChip();
  }
})();
/* ===== FASTRIX ONLINE (end) ===== */
