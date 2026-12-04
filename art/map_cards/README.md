# Map-select card pictures

- `src/f_<map>.png`: staged frames from the game (tools/mapart/stage.js + stage_hook.js: same camera and geometry, opponents running, jumping and shooting; fov 62, 1280x720).
- `src/*_ai.png`: the frame polished by an image model (gpt-image via ElevenLabs), layout kept.
- `src/*_post.png`: our own pass without generation (tools/mapart/post.py: grade, zoom blur at the edges, tracers and muzzle flashes, bloom, vignette).
- `make_cards.py` builds `cards/<map>.webp` (800x400, q74); `patch_mapcards.py` puts them into the build (MAP_PREV and the Docks DIMG).
