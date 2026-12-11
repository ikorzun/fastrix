// Local copy of the room relay for tests: same routes as worker.mjs on one Node process.
// Usage: node tools/cg_mp/node_server.mjs [port]     (needs the 'ws' package: npm i --no-save ws)
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { Room, Matchmaker, cleanId } from './relay_core.mjs';

const port = +(process.argv[2] || 8790), mm = new Matchmaker(), rooms = new Map();
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'content-type' };
const srv = http.createServer((q, r) => {
  if (q.method === 'OPTIONS') { r.writeHead(204, CORS); return r.end(); }
  if (q.url === '/health') { r.writeHead(200, CORS); return r.end('ok'); }
  if (q.url === '/match' && q.method === 'POST') {
    let b = ''; q.on('data', (c) => { b += c; }); q.on('end', () => {
      let o = {}; try { o = JSON.parse(b); } catch (e) {}
      r.writeHead(200, { 'content-type': 'application/json', ...CORS }); r.end(JSON.stringify({ room: mm.match(o.key, o.max) }));
    }); return;
  }
  r.writeHead(404, CORS); r.end();
});
const wss = new WebSocketServer({ noServer: true });
srv.on('upgrade', (q, s, head) => {
  const u = new URL(q.url, 'http://x'), m = u.pathname.match(/^\/room\/([a-z0-9-]+)$/);
  if (!m || !cleanId(m[1])) return s.destroy();
  wss.handleUpgrade(q, s, head, (ws) => {
    const id = m[1];
    let room = rooms.get(id);
    if (!room) { room = new Room(id, +u.searchParams.get('max') || 8, (c) => { mm.report(id, c); if (!c) rooms.delete(id); }); rooms.set(id, room); }
    const pid = room.add(ws, u.searchParams.get('name'));
    if (!pid) return;
    ws.on('message', (d) => room.recv(pid, d.toString()));
    ws.on('close', () => room.drop(pid));
  });
});
srv.listen(port, '127.0.0.1', () => console.log('fastrix rooms on http://127.0.0.1:' + port));
