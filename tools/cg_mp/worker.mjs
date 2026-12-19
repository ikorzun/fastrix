// Cloudflare Worker for the Fastrix room relay (see relay_core.mjs for the protocol).
//   POST /match {key, max}   -> {room}          one Matchmaker Durable Object for the whole game
//   GET  /room/<id>?max=&name= (WebSocket)       one Room Durable Object per room id
//   GET  /health                                 "ok"
// ORIGINS (optional, comma separated suffixes, e.g. ".crazygames.com,localhost") limits which pages may connect.
import { Room, Matchmaker, cleanId } from './relay_core.mjs';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', ...CORS } });

function originOk(req, env) {
  if (!env.ORIGINS) return true;
  const o = req.headers.get('Origin'); if (!o) return true;
  let h; try { h = new URL(o).hostname; } catch (e) { return false; }
  return env.ORIGINS.split(',').map((s) => s.trim()).filter(Boolean).some((s) => h === s.replace(/^\./, '') || h.endsWith(s.startsWith('.') ? s : '.' + s));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (url.pathname === '/health') return new Response('ok', { headers: CORS });
    if (!originOk(req, env)) return json({ error: 'origin' }, 403);
    if (url.pathname === '/match' && req.method === 'POST') {
      return env.MM.get(env.MM.idFromName('mm')).fetch('https://mm/match', { method: 'POST', body: await req.text() });
    }
    const m = url.pathname.match(/^\/room\/([a-z0-9-]+)$/);
    if (m && cleanId(m[1])) {
      if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'websocket only' }, 426);
      return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
    }
    return json({ error: 'not found' }, 404);
  },
};

export class MatchmakerDO {
  constructor(state) { this.mm = new Matchmaker(); }
  async fetch(req) {
    const url = new URL(req.url);
    let b = {}; try { b = await req.json(); } catch (e) {}
    if (url.pathname === '/match') return json({ room: this.mm.match(b.key, b.max) });
    if (url.pathname === '/report') { this.mm.report(b.room, b.count | 0); return json({ ok: true }); }
    return json({ error: 'not found' }, 404);
  }
}

export class RoomDO {
  constructor(state, env) { this.state = state; this.env = env; this.room = null; }
  report(count) {
    const mm = this.env.MM.get(this.env.MM.idFromName('mm'));
    this.state.waitUntil(mm.fetch('https://mm/report', { method: 'POST', body: JSON.stringify({ room: this.room.id, count }) }).catch(() => {}));
  }
  async fetch(req) {
    const url = new URL(req.url), id = url.pathname.split('/').pop();
    if (!this.room) this.room = new Room(id, +url.searchParams.get('max') || 8, (c) => this.report(c));
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    server.accept();
    const pid = this.room.add(server, url.searchParams.get('name'));
    if (pid) {
      server.addEventListener('message', (e) => this.room.recv(pid, typeof e.data === 'string' ? e.data : ''));
      const bye = () => { this.room.drop(pid); };
      server.addEventListener('close', bye); server.addEventListener('error', bye);
    }
    return new Response(null, { status: 101, webSocket: client });
  }
}
