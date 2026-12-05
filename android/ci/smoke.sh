#!/usr/bin/env bash
# Emulator smoke test for the FASTRIX APK: install, start, wait for the game menu (game ready in the log),
# background and foreground, back button, screenshots. Usage: smoke.sh <apk> <outdir>
set -uo pipefail
APK=$1; OUT=$2; PKG=io.github.ikorzun.fastrix
mkdir -p "$OUT"
adb wait-for-device
adb shell settings put global window_animation_scale 0 || true
adb install -r "$APK" || { echo "SMOKE FAIL install"; exit 1; }
adb logcat -c
T0=$(date +%s)
# the one-time "Viewing full screen" hint would cover the game in the screenshots
adb shell settings put secure immersive_mode_confirmations confirmed || true
adb shell am start -W -n $PKG/.MainActivity
READY=0
for i in $(seq 1 90); do
  if adb logcat -d | grep -q "fastrix-android\] game ready"; then READY=1; break; fi
  if adb logcat -d | grep -q "FATAL EXCEPTION"; then break; fi
  sleep 2
done
T1=$(date +%s)
echo "ready=$READY after $((T1 - T0)) s" | tee "$OUT/smoke.txt"
sleep 4
adb exec-out screencap -p > "$OUT/emu_menu.png"
# a tap on the first map card area (landscape 2400x1080 pixel_6) starts a match
adb shell input tap 1200 540; sleep 6
adb exec-out screencap -p > "$OUT/emu_tap.png"
adb shell input keyevent KEYCODE_BACK; sleep 2
adb exec-out screencap -p > "$OUT/emu_back.png"
adb shell input keyevent KEYCODE_HOME; sleep 3
adb shell am start -n $PKG/.MainActivity; sleep 4
adb exec-out screencap -p > "$OUT/emu_resume.png"
adb logcat -d > "$OUT/logcat_full.txt"
grep -E "fastrix|Capacitor/Console|FATAL|AndroidRuntime|chromium.*(ERROR|WebGL)" "$OUT/logcat_full.txt" | tail -400 > "$OUT/logcat_fastrix.txt"
ALIVE=$(adb shell pidof $PKG || true)
echo "alive_pid=${ALIVE:-none}" | tee -a "$OUT/smoke.txt"
grep -c "FATAL EXCEPTION" "$OUT/logcat_full.txt" | sed 's/^/fatal=/' | tee -a "$OUT/smoke.txt"
gzip -f "$OUT/logcat_full.txt"
if [ "$READY" = 1 ] && [ -n "$ALIVE" ]; then echo "SMOKE PASS" | tee -a "$OUT/smoke.txt"; exit 0; fi
echo "SMOKE FAIL" | tee -a "$OUT/smoke.txt"; exit 1
