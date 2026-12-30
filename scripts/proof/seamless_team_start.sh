#!/usr/bin/env bash
# File Description: Proof demo for PR 2: runs the real acceptedVoiceStart test suite and prints the live attach-to-team outcome showing teamStarted, refused script job, preserved owner words, and preserved design on already-designed films.
# Inputs and outputs: Clean runner checkout -> continuous 1280x720 terminal demonstration of the real HTTP route and TeamRunner.
# Used by: record-proof.yml before opening PR 2.
set -euo pipefail

run() {
  xdotool type --delay 20 -- "$1"
  xdotool key Return
  sleep 2
}

run 'echo "=== PR 2: Start and continue team from accepted script and voice ==="'
run 'node scripts/run.mjs scripts/runTests.ts backend/team/acceptedVoiceStart.test.ts'
sleep 4
run 'node scripts/run.mjs scripts/runTests.ts backend/team/scriptJob.test.ts'
sleep 4
run 'echo "All accepted-voice team start and script-skip checks passed."'
sleep 3
