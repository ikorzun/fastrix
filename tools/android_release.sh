#!/usr/bin/env bash
# Android web bundle: build the game for the app from an arena file and keep it in android/web/ (www.zip + web.lock),
# which CI packs into the AAB. The same zip is what installed apps download as a live update once it is put on the
# update channel (android/README.md, "Live updates").
#   tools/android_release.sh <arena.html>
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=$1
OUT=$(mktemp -d)/www
python3 -I tools/build_android.py "$SRC" "$OUT"
VER=$(python3 -c "import json;print(json.load(open('$OUT/version.json'))['version'])")
SHA=$(sha256sum "$OUT.zip" | cut -d' ' -f1)
mkdir -p android/web
cp "$OUT.zip" android/web/www.zip
printf '{\n  "version": "%s",\n  "sha256": "%s",\n  "source": "%s"\n}\n' "$VER" "$SHA" "$(basename "$SRC")" > android/web/web.lock
echo "android/web: $VER sha256 $SHA"
