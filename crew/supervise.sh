#!/bin/bash
# Keeps the night going without a person. When the crew's process is gone before the night is
# over, this starts it again, and the crew carries on from its Omega checkpoint: night.json keeps
# the night's start, so the same night continues and ends at the same time.
# Run from the repository root, beside the crew:   nohup bash crew/supervise.sh 6 &
# It leaves when the night is finished or the file runs/state/STOP appears.
set -u
HOURS=${1:-6}
NOTE=runs/state/supervisor.log
export PATH="$HOME/.local/bin:$PATH"
finished() { grep -q '"finished": *true' runs/state/night.json 2>/dev/null; }
say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $1" >> "$NOTE"; }

say "watching the crew"
while :; do
  sleep 60
  if [ -f runs/state/STOP ]; then say "STOP file found: leaving"; exit 0; fi
  if finished; then say "the night is finished: leaving"; exit 0; fi
  if pgrep -f 'node crew/src/night.mjs' > /dev/null; then continue; fi
  say "the crew is not running: starting it again"
  nohup caffeinate -i taskpolicy -b node crew/src/night.mjs --hours "$HOURS" >> runs/state/night.out 2>&1 &
done
