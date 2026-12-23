#!/bin/bash
# Pull-the-plug test. Waits until the crew is in the middle of checking a fix (replaying the hour
# against Tirion's change), kills it with SIGKILL, and starts it again three seconds later.
# Run from the repository root while the crew is running:  bash crew/plug-test.sh
set -u
LOG=runs/night-shift.log
NOTE=runs/state/plug-test.txt
seen=$(grep -c '  fix  ' "$LOG")
while [ "$(grep -c '  fix  ' "$LOG")" -le "$seen" ]; do sleep 2; done
sleep "${PLUG_AFTER_SECONDS:-35}"
pid=$(pgrep -f 'node crew/src/night.mjs' | head -1)
echo "$(date '+%Y-%m-%d %H:%M:%S') kill -9 $pid" >> "$NOTE"
kill -9 "$pid"
sleep 3
echo "$(date '+%Y-%m-%d %H:%M:%S') started again" >> "$NOTE"
PATH="$HOME/.local/bin:$PATH" nohup taskpolicy -b node crew/src/night.mjs --hours "${PLUG_HOURS:-0.6}" >> runs/state/trial.out 2>&1 &
