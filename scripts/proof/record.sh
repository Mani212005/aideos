#!/usr/bin/env bash
# File Description: Capture a single-purpose Xvfb display with only the demo terminal and test browser, placing the commit SHA (recorder) and Stand-in declaration in a 48 px strip below the 1280x720 page so nothing on the page is covered.
# Inputs and outputs: Bash scenario in the clean checkout -> continuous 1280x768 H.264 proof stamped with HEAD and truthful recorder JSON metadata.
# Used by: record-proof.yml, exclusively on a disposable runner.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${DISPLAY:-} == :[0-9]* ]] || exit 2
git ls-files --error-unmatch -- "$1" >/dev/null
sha=$(git rev-parse HEAD)
[[ $sha == "$GITHUB_SHA" ]]

# Validate the scenario's `# Stand-in:` declaration before recording anything.
stand_in=$(node scripts/proof/scenario.mjs "$1")
printf 'Stand-in: %s\n' "$stand_in" > "$RUNNER_TEMP/stamp-standin.txt"
printf 'aideos  %s  (recorder)\n' "$sha" > "$RUNNER_TEMP/stamp-sha.txt"

export HOME="$RUNNER_TEMP/demo" AIDEOS_VIDEOS_DIR="$RUNNER_TEMP/demo/videos"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
mkdir -p "$AIDEOS_VIDEOS_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/"
export PS1='$ ' PATH="$PWD/bin:$PATH"

xterm -title Aideos -geometry 120x40+0+0 -fa 'DejaVu Sans Mono' -fs 14 -bg '#111827' -fg white -e bash --noprofile --norc &
terminal=$(timeout 8 xdotool search --sync --onlyvisible --name '^Aideos$' | head -1)
xdotool windowsize "$terminal" 1280 720 windowfocus "$terminal"

font="/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
strip_filter="pad=1280:768:0:0:color=0x111318,drawbox=x=0:y=720:w=1280:h=1:color=0x2b303c:t=fill,drawtext=fontfile=${font}:textfile=$RUNNER_TEMP/stamp-standin.txt:expansion=none:reload=0:fontcolor=0xd1d5db:fontsize=13:x=16:y=726,drawtext=fontfile=${font}:textfile=$RUNNER_TEMP/stamp-sha.txt:expansion=none:reload=0:fontcolor=white:fontsize=14:x=16:y=746"
meta_desc=$(node -e 'console.log(JSON.stringify({ source: "recorder", demo: process.argv[1], standIn: process.argv[2] }))' "$1" "$stand_in")

ffmpeg -loglevel error -nostdin -y -f x11grab -video_size 1280x720 -framerate 20 -i "$DISPLAY" \
  -vf "$strip_filter" \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -movflags +faststart \
  -metadata comment="$sha" -metadata description="$meta_desc" \
  proof.mp4 &
encoder=$!
sleep 1
timeout "${PROOF_TIMEOUT_SEC:-180}" bash -eu "$1"
sleep 1
kill -INT "$encoder"
wait "$encoder" || [[ $? == 255 ]]

# Ensure the demo never modified tracked repository files during recording.
git diff --exit-code HEAD

node scripts/proof/pr.mjs inspect proof.mp4
