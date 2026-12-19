// Fastrix room relay: the same small room surface the game uses on Playgama Bridge (joinOrCreateRoom, joinRoom, send, leaveRoom,
// player left, host), for portals without Bridge (CrazyGames). The game itself runs the match on the host's device; this server only
// matches players into rooms and passes messages on. Shared by worker.mjs (Cloudflare Durable Objects) and node_server.mjs (local).
//
// Protocol, JSON over one WebSocket per room (/room/<id>?max=N&name=...):
//   server -> client  {t:'joined', room, id, host, players:[{id,name}]}   once, after the socket opens
//                     {t:'pj', id, name}  player joined      {t:'pl', id}  player left      {t:'host', id}  host changed
//                     {t:'msg', type, data, from}            {t:'err', code}  (code 'full': room has no seat)
//   client -> server  {t:'msg', type, data, to?}   (to = one player id; without it everyone else in the room)
// Matchmaking, HTTP POST /match {key, max} -> {room}: the oldest open public room with this key and a free seat, or a new one.

export const MAX_SEATS = 16, MAX_MSG = 16384, ROOM_IDLE_MS = 30000;

export function rid(n = 10) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789'; let s = '';
  const r = new Uint8Array(n); crypto.getRandomValues(r);
  for (const x of r) s += a[x % a.length];
  return s;
}
export const cleanId = (s) => typeof s === 'string' && /^[a-z0-9-]{4,40}$/.test(s) ? s : null;
export const cleanName = (s) => (typeof s === 'string' ? s : '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24) || 'Player';

// One room: seats, host = the earliest player still in, relay. `sock` objects only need send(string) and close().
export class Room {
  constructor(id, max, onCount) { this.id = id; this.max = Math.max(2, Math.min(MAX_SEATS, max | 0 || 8)); this.p = new Map(); this.order = []; this.host = null; this.onCount = onCount || (() => {}); }
  get count() { return this.p.size; }
  add(sock, name) {
    if (this.p.size >= this.max) { sock.send(JSON.stringify({ t: 'err', code: 'full' })); sock.close(4001, 'full'); return null; }
    const id = rid(8), me = { id, name: cleanName(name), sock };
    this.p.set(id, me); this.order.push(id);
    if (!this.host) this.host = id;
    sock.send(JSON.stringify({ t: 'joined', room: this.id, id, host: this.host, players: [...this.p.values()].filter((q) => q.id !== id).map((q) => ({ id: q.id, name: q.name })) }));
    this.cast({ t: 'pj', id, name: me.name }, id);
    this.onCount(this.count, this.max);
    return id;
  }
  drop(id) {
    if (!this.p.delete(id)) return;
    this.order = this.order.filter((x) => x !== id);
    this.cast({ t: 'pl', id });
    if (this.host === id) { this.host = this.order[0] || null; if (this.host) this.cast({ t: 'host', id: this.host }); }
    this.onCount(this.count, this.max);
  }
  recv(from, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || m.t !== 'msg' || typeof m.type !== 'string' || m.type.length > 24) return;
    const out = JSON.stringify({ t: 'msg', type: m.type, data: m.data === undefined ? null : m.data, from });
    if (m.to) { const q = this.p.get(m.to); if (q) try { q.sock.send(out); } catch (e) {} return; }
    for (const q of this.p.values()) if (q.id !== from) try { q.sock.send(out); } catch (e) {}
  }
  cast(obj, except) { const s = JSON.stringify(obj); for (const q of this.p.values()) if (q.id !== except) try { q.sock.send(s); } catch (e) {} }
}

// Matchmaker: which public rooms are open, by key. Rooms report their seat count; a room that reports 0 (or goes silent) is dropped.
export class Matchmaker {
  constructor() { this.rooms = new Map(); }
  match(key, max, now = Date.now()) {
    key = String(key || '').slice(0, 200); max = Math.max(2, Math.min(MAX_SEATS, max | 0 || 8));
    let best = null;
    for (const r of this.rooms.values()) {
      if (r.key !== key || r.max !== max || r.count >= r.max) continue;
      if (r.count === 0 && now - r.at > ROOM_IDLE_MS) { this.rooms.delete(r.id); continue; }
      if (!best || r.born < best.born) best = r;
    }
    if (best) { best.count++; best.at = now; return best.id; }   // hold the seat until the room reports back
    const id = rid(10); this.rooms.set(id, { id, key, max, count: 1, born: now, at: now }); return id;
  }
  report(id, count, now = Date.now()) {
    const r = this.rooms.get(id); if (!r) return;
    if (count <= 0) this.rooms.delete(id); else { r.count = count; r.at = now; }
  }
}
