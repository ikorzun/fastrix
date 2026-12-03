#!/usr/bin/env bash
# Publish the Wanted («Розыск») review build (no Bridge) to gh-pages/wanted/ -> https://ikorzun.github.io/fastrix/wanted/
# The mode turns on by the /wanted/ path; the main page is not touched.
# Usage: tools/publish_wanted.sh /mnt/project-files/shooter_wanted/shooter_arena_vNN_wanted.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/wanted"; mkdir -p "$W/wanted"; cp -r "$TMP/out/." "$W/wanted/"
git -C "$W" add -A wanted
git -C "$W" commit -q -m "Wanted build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/wanted/"
