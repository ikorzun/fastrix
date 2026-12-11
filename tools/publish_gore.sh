#!/usr/bin/env bash
# Publish the Blood mode 18+ review build (no Bridge) to gh-pages/gore/ -> https://ikorzun.github.io/fastrix/gore/
# On the /gore/ path the Blood & gore switch starts on (until the tester flips it); the main page is not touched.
# Usage: tools/publish_gore.sh /mnt/project-files/shooter_gore/shooter_arena_vNN_gore.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/gore"; mkdir -p "$W/gore"; cp -r "$TMP/out/." "$W/gore/"
git -C "$W" add -A gore
git -C "$W" commit -q -m "Blood mode build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/gore/"
