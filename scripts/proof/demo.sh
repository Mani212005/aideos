#!/usr/bin/env bash
# File Description: Try an invisible claim against the real effects change and a documentation change.
# Inputs and outputs: Two historical commit ranges -> the actual gate verdicts in the demo terminal.
# Used by: The recording workflow's smoke run.
set -eu
run() {
  xdotool type --delay 29 -- "$1"
  xdotool key Return
  sleep 2
}
run 'echo "Proof: invisible - only the written instructions changed" > claim.md'
run 'node scripts/proof/pr.mjs check claim.md ea5d81d3 50b5b000'
run 'node scripts/proof/pr.mjs check claim.md 21eb8021 ea5d81d3'
sleep 2
