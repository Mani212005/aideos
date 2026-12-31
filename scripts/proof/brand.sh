#!/usr/bin/env bash
# File Description: Show the Studio HTTP brand workflow and saved film comparison.
# Inputs and outputs: Isolated test channels and projects to terminal diagnostics.
# Used by: record-proof.yml.
set -eu
xdotool type --delay 32 -- '# Change the Ink brand and check that only new films pick up the edit.'
xdotool key Return
sleep 1
xdotool type --delay 32 -- 'NO_COLOR=1 node --no-warnings --import tsx --test --test-reporter=spec backend/channels/brands.test.ts'
xdotool key Return
sleep 17
