#!/usr/bin/env bash
# File Description: Capture a single-purpose Xvfb display with only the demo terminal and test browser.
# Inputs and outputs: Bash scenario in the clean checkout -> continuous H.264 proof stamped with HEAD.
# Used by: record-proof.yml, exclusively on a disposable runner.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${DISPLAY:-} == :[0-9]* ]] || exit 2
git ls-files --error-unmatch -- "$1" >/dev/null
sha=$(git rev-parse HEAD)
[[ $sha == "$GITHUB_SHA" ]]
export HOME="$RUNNER_TEMP/demo" AIDEOS_VIDEOS_DIR="$RUNNER_TEMP/demo/videos"
mkdir -p "$AIDEOS_VIDEOS_DIR"
cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/"
export PS1='$ ' PATH="$PWD/bin:$PATH"
xterm -title Aideos -geometry 120x40+0+0 -fa 'DejaVu Sans Mono' -fs 14 -bg '#111827' -fg white -e bash --noprofile --norc &
terminal=$(timeout 8 xdotool search --sync --onlyvisible --name '^Aideos$' | head -1)
xdotool windowsize "$terminal" 1280 720 windowfocus "$terminal"
ffmpeg -loglevel error -nostdin -f x11grab -video_size 1280x720 -framerate 20 -i "$DISPLAY" \
  -vf "drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf:text='aideos  $sha':fontcolor=white:fontsize=18:box=1:boxcolor=black@0.85:boxborderw=6:x=16:y=h-34" \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -movflags +faststart -metadata comment="$sha" proof.mp4 &
encoder=$!
sleep 1
timeout 55 bash -eu "$1"
sleep 1
kill -INT "$encoder"
wait "$encoder" || [[ $? == 255 ]]
node scripts/proof/pr.mjs inspect proof.mp4
