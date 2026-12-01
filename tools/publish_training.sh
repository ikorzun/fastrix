#!/usr/bin/env bash
# Publish the controls-training review build (no Bridge) to gh-pages/training/ -> https://ikorzun.github.io/fastrix/training/?train=1
# The main page is not touched. Usage: tools/publish_training.sh /mnt/project-files/shooter_training/shooter_arena_vNN_training.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/training"; mkdir -p "$W/training"; cp -r "$TMP/out/." "$W/training/"
git -C "$W" add -A training
git -C "$W" commit -q -m "Controls training build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/training/?train=1"
