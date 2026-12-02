#!/usr/bin/env bash
# Publish the Knockout («На вылет») review build (no Bridge) to gh-pages/elim/ -> https://ikorzun.github.io/fastrix/elim/
# The mode turns on by the /elim/ path; the main page is not touched.
# Usage: tools/publish_elim.sh /mnt/project-files/shooter_elim/shooter_arena_vNN_elim.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/elim"; mkdir -p "$W/elim"; cp -r "$TMP/out/." "$W/elim/"
git -C "$W" add -A elim
git -C "$W" commit -q -m "Knockout build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/elim/"
