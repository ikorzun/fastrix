#!/usr/bin/env bash
# Publish the birds («Курицы») review build (no Bridge) to gh-pages/chicken/ -> https://ikorzun.github.io/fastrix/chicken/
# The review mode turns on by the /chicken/ path: all four kinds of birds come out one pair after another from 0:04,
# with their own life count (never the player's save). The main page is not touched.
# Usage: tools/publish_chicken.sh /mnt/project-files/shooter_chicken/shooter_arena_vNN_chicken.html vNN
set -euo pipefail
SRC=$1; VER=${2:-new}; ROOT=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d); W=$TMP/wt
python3 -I "$ROOT/tools/build.py" --no-bridge "$SRC" "$TMP/out"
rm -f "$TMP/out/playgama-bridge-config.json"
git -C "$ROOT" fetch -q origin +refs/heads/gh-pages:refs/remotes/origin/gh-pages
git -C "$ROOT" worktree add -q "$W" origin/gh-pages --detach
rm -rf "$W/chicken"; mkdir -p "$W/chicken"; cp -r "$TMP/out/." "$W/chicken/"
git -C "$W" add -A chicken
git -C "$W" commit -q -m "Birds build $VER for review (no Bridge)" || echo "nothing changed"
git -C "$W" push -q origin HEAD:gh-pages
git -C "$ROOT" worktree remove --force "$W"; rm -rf "$TMP"
echo "published $VER -> https://ikorzun.github.io/fastrix/chicken/"
