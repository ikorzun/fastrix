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
LOGPID=; MONPID=
stream_end() { [ -n "$LOGPID" ] && kill "$LOGPID" 2>/dev/null; LOGPID=; [ -n "$MONPID" ] && kill "$MONPID" 2>/dev/null; MONPID=; }
# The emulator runs on this machine: its memory and the kernel's last words show whether it was killed for memory
# or crashed in its renderer (run 12: the emulator process was gone 25 s after the launch, nothing in the guest log).
host_report() {
  { echo "--- host memory now:"; free -m; echo "--- host kernel, last lines:"; sudo -n dmesg -T 2>/dev/null | tail -30
    echo "--- emulator crash reports:"; find /tmp/android-runner -newer /tmp/fx_smoke_t0 -type f 2>/dev/null | head -20; } > "$OUT/host_report.txt" 2>&1
  find /tmp/android-runner -newer /tmp/fx_smoke_t0 -type f -name '*.dmp' -print0 2>/dev/null | tar czf "$OUT/emu_crash.tgz" --null -T - 2>/dev/null
  [ -s "$OUT/emu_crash.tgz" ] && [ "$(tar tzf "$OUT/emu_crash.tgz" | wc -l)" -gt 0 ] || rm -f "$OUT/emu_crash.tgz"; }
lost() { echo "SMOKE FAIL device lost after: $STEP" | tee -a "$OUT/smoke.txt"; stream_end; host_report
  if [ -s "$OUT/logcat_stream.txt" ]; then
    { echo "--- last game / system lines before the loss:"; grep -E "Capacitor/Console|fastrix-android|FATAL|AndroidRuntime|lowmemorykiller|am_kill|am_proc_died|chromium.*(ERROR|FATAL)" "$OUT/logcat_stream.txt" | tail -25; } >> "$OUT/smoke.txt"
    gzip -f "$OUT/logcat_stream.txt"; fi
  [ -f "$OUT/logcat_full.txt" ] && gzip -f "$OUT/logcat_full.txt"; exit 1; }
alive() { [ "$(timeout 10 adb get-state 2>/dev/null)" = device ] || lost; }
snap() { STEP=$1; A exec-out screencap -p > "$OUT/$1.png" || alive; }
keep_log() { A logcat -d > "$OUT/logcat_full.txt" 2>/dev/null || alive; }
# An "isn't responding" dialog over the game: answer Wait and note it. In run 10 (v145, 6.12) such a dialog covered the
# menu and the test's own tap hit "Close app"; the resume step then started a new process and the test passed.
ANRD=0
anr_wait() {
  A shell uiautomator dump /sdcard/fx_ui.xml >/dev/null 2>&1 || return 0
  local b; b=$(A shell cat /sdcard/fx_ui.xml 2>/dev/null | tr '>' '\n' | grep 'text="Wait"' | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)
  [ -n "$b" ] || return 0
  set -- $(tr -c '0-9' ' ' <<<"$b")
  ANRD=$((ANRD + 1)); echo "anr_dialog at $STEP: answered Wait" | tee -a "$OUT/smoke.txt"
  A shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 )) || alive; sleep 2; }
# Back key with a delivery check (runs 13 and 17: the system saw KEYCODE_BACK, the app's back handler never ran, so the
# screenshot showed no pause menu). Counts the App plugin's 'backButton' notices and the bridge's own 'back:' lines in the
# streamed log; a press that does not arrive is noted and pressed once more. Result lines go to smoke.txt.
BACKLOST=0
back_cnt() { grep -c "Notifying listeners for event backButton" "$OUT/logcat_stream.txt" 2>/dev/null || true; }
bline_cnt() { grep -c "fastrix-android\] back: " "$OUT/logcat_stream.txt" 2>/dev/null || true; }
back_press() {
  local n0 n1 b0 b1 try js
  n0=$(back_cnt); b0=$(bline_cnt)
  for try in 1 2; do
    A shell input keyevent KEYCODE_BACK || alive
    for _ in 1 2 3 4; do sleep 1; n1=$(back_cnt); [ "${n1:-0}" -gt "${n0:-0}" ] && break; done
    [ "${n1:-0}" -gt "${n0:-0}" ] && break
    BACKLOST=$((BACKLOST + 1)); echo "back $1: press $try did not reach the app" | tee -a "$OUT/smoke.txt"
  done
  # the bridge logs its own 'back:' line after the plugin notice; on this emulator that can take a few seconds (run 23 read
  # the previous line for the match press), so wait for a new one before reading it
  for _ in 1 2 3 4 5 6 7 8; do b1=$(bline_cnt); [ "${b1:-0}" -gt "${b0:-0}" ] && break; sleep 1; done
  js=$(grep -o "fastrix-android\] back: [A-Za-z0-9 ,._-]*" "$OUT/logcat_stream.txt" 2>/dev/null | tail -1 | sed 's/.*back: //')
  [ "${b1:-0}" -gt "${b0:-0}" ] || js="none (no new back: line)"
  echo "back $1: delivered=$(( ${n1:-0} - ${n0:-0} )) game=${js:-none}" | tee -a "$OUT/smoke.txt"; sleep 1; }
touch /tmp/fx_smoke_t0
# host memory and the heaviest processes every 3 s (the emulator's qemu process among them)
( while :; do echo "--- $(date +%T)"; free -m | sed -n 2p; ps -eo pid,rss,pcpu,comm --sort=-rss | sed -n 2,4p; sleep 3; done ) > "$OUT/host_mon.txt" 2>&1 & MONPID=$!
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
PID0=$(A shell pidof $PKG 2>/dev/null | tr -d '\r' || true)
sleep 4
STEP=menu; anr_wait
snap emu_menu
# a tap on the first map card area (landscape 2400x1080 pixel_6) starts a match. A fresh install is a newcomer: up to v190
# that is the dummies training; v192 put a phone newcomer straight into the first fight; from v193 the training starts
# by itself at launch again and leads into the first fight (from v194 on phones its 3 steps move on by themselves after
# 6, 6 and 10 s of game time, about 25 s in all; at the emulator's ~1 fps it is still on when the Skip tap below comes).
# This tap lands on the game view in each case, which opens nothing (checked on the v192, v193 and v194 bundles).
STEP=tap; anr_wait; A shell input tap 1200 540 || alive; sleep 6
snap emu_tap
STEP=back; anr_wait; back_press first; sleep 3
snap emu_back
keep_log   # the log so far survives if the device goes away during background/resume
STEP=home; A shell input keyevent KEYCODE_HOME || alive; sleep 3
STEP=resume; A shell am start -n $PKG/.MainActivity || alive; sleep 4
anr_wait
snap emu_resume
# Back inside the first match. Our first Back paused the training (v192: the first fight) and that pause stays
# over Home and back (run 18), so Back closes it, the training's Skip button (top centre) starts the first match, then
# Back opens the pause menu
# there and a second Back closes it. The emulator draws about one frame a second (OpenGLRenderer "Davey" 1-1.5 s),
# so screenshots wait a few seconds after a press; what each press did is read from the log, not the picture.
last_back() { grep -o "fastrix-android\] back: [A-Za-z0-9 ,._-]*" "$OUT/logcat_stream.txt" 2>/dev/null | tail -1 | sed 's/.*back: //'; }
STEP=unpause; [ "$(last_back)" = "pause menu" ] && back_press unpause
STEP=skip; anr_wait; A shell input tap 1450 88 || alive
STEP=match; for _ in $(seq 1 30); do grep -q "match1_started" "$OUT/logcat_stream.txt" 2>/dev/null && break; sleep 2; done
grep -q "match1_started" "$OUT/logcat_stream.txt" 2>/dev/null && INM=1 || INM=0
echo "first match started=$INM" | tee -a "$OUT/smoke.txt"; sleep 6
STEP=back_match; anr_wait; back_press match; sleep 3
snap emu_back_match
STEP=back_close; back_press close; sleep 1
keep_log
stream_end; rm -f "$OUT/logcat_stream.txt"
grep -E "fastrix|Capacitor/Console|FATAL|AndroidRuntime|chromium.*(ERROR|WebGL)" "$OUT/logcat_full.txt" | tail -400 > "$OUT/logcat_fastrix.txt"
ALIVE=$(A shell pidof $PKG 2>/dev/null | tr -d '\r' || true)
echo "alive_pid=${ALIVE:-none} ready_pid=${PID0:-none}" | tee -a "$OUT/smoke.txt"
grep -c "FATAL EXCEPTION" "$OUT/logcat_full.txt" | sed 's/^/fatal=/' | tee -a "$OUT/smoke.txt"
# ANRs on this emulator mostly mean its software GPU is slow; they are reported, the test still needs the same process
grep -c "ANR in $PKG" "$OUT/logcat_full.txt" | sed "s/^/anr=/; s/\$/ dialogs_answered=$ANRD/" | tee -a "$OUT/smoke.txt"
echo "back_presses_lost=$BACKLOST" | tee -a "$OUT/smoke.txt"
gzip -f "$OUT/logcat_full.txt"
if [ -n "$ALIVE" ] && [ -n "$PID0" ] && [ "$ALIVE" != "$PID0" ]; then echo "SMOKE FAIL the game process was restarted after ready" | tee -a "$OUT/smoke.txt"; exit 1; fi
if [ "$READY" = 1 ] && [ -n "$ALIVE" ]; then echo "SMOKE PASS" | tee -a "$OUT/smoke.txt"; exit 0; fi
echo "SMOKE FAIL" | tee -a "$OUT/smoke.txt"; exit 1
