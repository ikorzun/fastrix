#!/usr/bin/env bash
# Publish a play build (no Bridge) to the gh-pages branch -> https://ikorzun.github.io/fastrix/
# Usage: tools/publish_pages.sh /mnt/project-files/shooter_builds/shooter_arena_vNN.html vNN [--ext-assets]
set -euo pipefail
SRC=$1; VER=${2:-new}; EXT=${3:-}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out" $EXT
rm -f "$TMP/out/playgama-bridge-config.json"; touch "$TMP/out/.nojekyll"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
# replace only what the main build owns; every other folder (training/, hide/, elim/, lucky/, wanted/, future review pages) survives
for n in $(ls -A "$TMP/out") mp mptest; do rm -rf "${W:?}/$n"; done
cp -r "$TMP/out/." "$W/"
[ -d "$ROOT/mptest" ] && cp -r "$ROOT/mptest" "$W/mptest"   # two-device online test page
# online prototype of the same version: /mp/?mp=bridge (Playgama rooms) or /mp/?mp=local (two tabs)
python3 -I "$ROOT/tools/build_mp.py" "$SRC" "$TMP/mp" $EXT && cp -r "$TMP/mp" "$W/mp"
git -C "$W" add -A
git -C "$W" commit -q -m "Play build $VER for testers (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/"
