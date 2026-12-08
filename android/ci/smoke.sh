#!/usr/bin/env bash
# Emulator smoke test for the FASTRIX APK: install, start, wait for the game menu (game ready in the log),
# background and foreground, back button, screenshots. Usage: smoke.sh <apk> <outdir>
# Every adb call has a time limit: when the emulator goes away, a bare adb call waits for the device forever
# ("- waiting for device -") and the job only ends at its 45-minute limit (run 9, 5.12). Now the step fails
# within a minute and says after which step the device was lost; the logcat taken before that step is kept.
set -uo pipefail
APK=$1; OUT=$2; PKG=io.github.ikorzun.fastrix
mkdir -p "$OUT"
A() { timeout "${ADB_T:-60}" adb "$@"; }
STEP=start
# The log is also streamed to a file from the launch on: when the emulator itself goes away (run 11, 8.12: lost 86 s after
# the launch, no log kept), the stream still shows how far the game got and what the system said last.
LOGPID=
stream_end() { [ -n "$LOGPID" ] && kill "$LOGPID" 2>/dev/null; LOGPID=; }
lost() { echo "SMOKE FAIL device lost after: $STEP" | tee -a "$OUT/smoke.txt"; stream_end
  if [ -s "$OUT/logcat_stream.txt" ]; then
    { echo "--- last game / system lines before the loss:"; grep -E "fastrix|Capacitor/Console|FATAL|AndroidRuntime|lowmemorykiller|am_kill|am_proc_died|chromium.*(ERROR|FATAL)|GLConsumer|EGL" "$OUT/logcat_stream.txt" | tail -25; } >> "$OUT/smoke.txt"
    gzip -f "$OUT/logcat_stream.txt"; fi
  [ -f "$OUT/logcat_full.txt" ] && gzip -f "$OUT/logcat_full.txt"; exit 1; }
alive() { [ "$(timeout 10 adb get-state 2>/dev/null)" = device ] || lost; }
snap() { STEP=$1; A exec-out screencap -p > "$OUT/$1.png" || alive; }
keep_log() { A logcat -d > "$OUT/logcat_full.txt" 2>/dev/null || alive; }
timeout 300 adb wait-for-device || lost
A shell settings put global window_animation_scale 0 || true
A install -r "$APK" || { echo "SMOKE FAIL install"; exit 1; }
A logcat -c
T0=$(date +%s)
# the one-time "Viewing full screen" hint would cover the game in the screenshots
A shell settings put secure immersive_mode_confirmations confirmed || true
adb logcat -v threadtime > "$OUT/logcat_stream.txt" 2>/dev/null & LOGPID=$!
STEP=launch; A shell am start -W -n $PKG/.MainActivity || alive
READY=0
for i in $(seq 1 90); do
  LOG=$(A logcat -d 2>/dev/null) || alive
  if grep -q "fastrix-android\] game ready" <<<"$LOG"; then READY=1; break; fi
  if grep -q "FATAL EXCEPTION" <<<"$LOG"; then break; fi
  # memory of the game process now and then (the emulator has little RAM; a heavy WebView can starve it)
  if [ $((i % 15)) = 0 ]; then STEP=meminfo; { echo "--- meminfo at $((i * 2)) s"; A shell dumpsys meminfo $PKG | grep -E "TOTAL PSS|TOTAL RSS|Graphics|GL mtrack|Native Heap" | head -6; } >> "$OUT/meminfo.txt" 2>/dev/null || alive; STEP=launch; fi
  sleep 2
done
T1=$(date +%s)
echo "ready=$READY after $((T1 - T0)) s" | tee "$OUT/smoke.txt"
sleep 4
snap emu_menu
# a tap on the first map card area (landscape 2400x1080 pixel_6) starts a match
STEP=tap; A shell input tap 1200 540 || alive; sleep 6
snap emu_tap
STEP=back; A shell input keyevent KEYCODE_BACK || alive; sleep 2
snap emu_back
keep_log   # the log so far survives if the device goes away during background/resume
STEP=home; A shell input keyevent KEYCODE_HOME || alive; sleep 3
STEP=resume; A shell am start -n $PKG/.MainActivity || alive; sleep 4
snap emu_resume
keep_log
stream_end; rm -f "$OUT/logcat_stream.txt"
grep -E "fastrix|Capacitor/Console|FATAL|AndroidRuntime|chromium.*(ERROR|WebGL)" "$OUT/logcat_full.txt" | tail -400 > "$OUT/logcat_fastrix.txt"
ALIVE=$(A shell pidof $PKG || true)
echo "alive_pid=${ALIVE:-none}" | tee -a "$OUT/smoke.txt"
grep -c "FATAL EXCEPTION" "$OUT/logcat_full.txt" | sed 's/^/fatal=/' | tee -a "$OUT/smoke.txt"
gzip -f "$OUT/logcat_full.txt"
if [ "$READY" = 1 ] && [ -n "$ALIVE" ]; then echo "SMOKE PASS" | tee -a "$OUT/smoke.txt"; exit 0; fi
echo "SMOKE FAIL" | tee -a "$OUT/smoke.txt"; exit 1
