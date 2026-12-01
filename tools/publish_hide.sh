#!/usr/bin/env bash
# Publish the Hide & Seek («Прятки») review build (no Bridge) to gh-pages/hide/ -> https://ikorzun.github.io/fastrix/hide/
# The mode turns on by the /hide/ path; the main page is not touched.
# Usage: tools/publish_hide.sh /mnt/project-files/shooter_hide/shooter_arena_vNN_hide.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/hide"; mkdir -p "$W/hide"; cp -r "$TMP/out/." "$W/hide/"
git -C "$W" add -A hide
git -C "$W" commit -q -m "Hide & Seek build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/hide/"
