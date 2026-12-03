#!/usr/bin/env bash
# Publish the Lucky block + bat («Лаки-блок», «Бита») review build (no Bridge) to gh-pages/lucky/ -> https://ikorzun.github.io/fastrix/lucky/
# The mode turns on by the /lucky/ path; the main page is not touched.
# Usage: tools/publish_lucky.sh /mnt/project-files/shooter_lucky/shooter_arena_vNN_lucky.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/lucky"; mkdir -p "$W/lucky"; cp -r "$TMP/out/." "$W/lucky/"
git -C "$W" add -A lucky
git -C "$W" commit -q -m "Lucky build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/lucky/"
