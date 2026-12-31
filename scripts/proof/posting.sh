#!/usr/bin/env bash
# File Description: Show the posting store and hand-off package in the fixture test.
# Inputs and outputs: A temporary title library -> calendar states and verified package contents.
# Used by: the proof recording workflow.
set -eu
xdotool type --delay 30 -- 'echo "Prepare a YouTube post, check missed reminders and refuse stale exports"'
xdotool key Return
sleep 2
xdotool type --delay 35 -- 'NO_COLOR=1 node --import tsx --test backend/posting/store.test.ts && touch .posting-done'
xdotool key Return
until test -f .posting-done; do sleep 1; done
sleep 7
