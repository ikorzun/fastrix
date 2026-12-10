# Fastrix room relay (online for the CrazyGames build)

The Playgama build plays online through Playgama Bridge rooms. CrazyGames has no game servers and the CrazyGames build has no
Bridge, so it uses this small relay instead. The game itself runs the match on the host player's device, as on Playgama.
The server only puts players into rooms and passes their messages on.

- `relay_core.mjs`: rooms (seats, host = the earliest player still in, relay) and matchmaking (open public rooms by key).
- `worker.mjs` + `wrangler.toml`: Cloudflare Workers with Durable Objects (one matchmaker, one object per room).
  SQLite-backed classes run on the free Workers plan. To deploy, run `npx wrangler@4 deploy` in this folder.
  It needs the owner's Cloudflare account; nothing deploys from the repo by itself.
- `node_server.mjs`: the same routes on one Node process, for local tests (`npm i --no-save ws`).

Build with online: `python3 -I tools/build_mp.py <arena.html> <out> --crazygames --mp-url=https://<worker host>`.
Without `--mp-url` the CrazyGames build stays offline, as before.

What the CrazyGames build does with it (tools/cg_bridge.js, `bridge.multiplayer`):
- quick match: the same rooms as on Playgama (per arena, deathmatch, up to 8 players, computer opponents fill the rest);
- every room goes to CrazyGames through `updateRoom({roomId, isJoinable, inviteParams:{room, map}})` and `leftRoom()`.
  That gives Play with Friends: invites, joining a friend, showing who is where;
- a friend's join (`inviteParams` at start, or the join listener while playing) opens that arena and lands in the friend's room;
- Instant Multiplayer: the player starts at once on the Arena in a new private room that friends can join;
- the player's CrazyGames username is their name in the room.
