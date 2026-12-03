#!/usr/bin/env bash
# Publish the roller skates («Ролики», was the skateboard) review build (no Bridge) to gh-pages/skate/ -> https://ikorzun.github.io/fastrix/skate/
# The boards turn on by the /skate/ path (patch_skate, Arena only); the main page is not touched.
# Usage: tools/publish_skate.sh /mnt/project-files/shooter_skate/shooter_arena_vNN_skate.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/skate"; mkdir -p "$W/skate"; cp -r "$TMP/out/." "$W/skate/"
git -C "$W" add -A skate
git -C "$W" commit -q -m "Roller skates build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/skate/"
