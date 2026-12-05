#!/usr/bin/env bash
# Android web bundle release: build the game for the app from an arena file and put the bundle on GitHub Releases
# (tag android-web-<version>, prerelease). The same zip is what the app downloads as a live update.
#   tools/android_release.sh <arena.html> [--lock]
#     --lock   also write android/web.lock, so the next CI run packs this bundle into the AAB
# Going live for players is a separate step: tools/android_channel.sh <version> (writes android/stable.json on Pages).
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=$1; LOCK=${2:-}
OUT=$(mktemp -d)/www
python3 -I tools/build_android.py "$SRC" "$OUT" | tee /tmp/android_build.log
VER=$(python3 -c "import json,sys;print(json.load(open('$OUT/version.json'))['version'])")
TAG="android-web-${VER%%+*}-${VER##*+}"
SHA=$(sha256sum "$OUT.zip" | cut -d' ' -f1)
REPO=ikorzun/fastrix
ID=$(gh api "repos/$REPO/releases/tags/$TAG" --jq .id 2>/dev/null || true)
if [ -z "$ID" ]; then
  ID=$(gh api -X POST "repos/$REPO/releases" -f tag_name="$TAG" -f target_commitish="$(git rev-parse HEAD)" \
    -f name="Android web bundle $VER" -F prerelease=true \
    -f body="Game files for the Android app (tools/build_android.py), version $VER, sha256 $SHA. Used by CI (android/web.lock) and by live updates." --jq .id)
else
  for A in $(gh api "repos/$REPO/releases/$ID/assets" --jq '.[] | select(.name=="www.zip") | .id'); do gh api -X DELETE "repos/$REPO/releases/assets/$A"; done
fi
gh api -X POST "https://uploads.github.com/repos/$REPO/releases/$ID/assets?name=www.zip" -H "Content-Type: application/zip" --input "$OUT.zip" --jq '.browser_download_url'
echo "tag $TAG sha256 $SHA"
if [ "$LOCK" = "--lock" ]; then
  printf '{\n  "tag": "%s",\n  "version": "%s",\n  "sha256": "%s",\n  "url": "https://github.com/%s/releases/download/%s/www.zip"\n}\n' "$TAG" "$VER" "$SHA" "$REPO" "$TAG" > android/web.lock
  echo "android/web.lock updated"
fi
