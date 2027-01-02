#!/usr/bin/env bash
# File Description: Capture a single-purpose Xvfb display with only the demo terminal and test browser, burning the commit SHA (recorder) and Stand-in declaration into the whole film (with marked speed-up when a wait runs past 58s).
# Inputs and outputs: Bash scenario in the clean checkout -> continuous H.264 proof stamped with HEAD and truthful recorder JSON metadata.
# Used by: record-proof.yml, exclusively on a disposable runner.
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${DISPLAY:-} == :[0-9]* ]] || exit 2
git ls-files --error-unmatch -- "$1" >/dev/null
sha=$(git rev-parse HEAD)
[[ $sha == "$GITHUB_SHA" ]]

# Validate the scenario's `# Stand-in:` declaration before recording anything.
stand_in=$(node scripts/proof/scenario.mjs "$1")
printf 'aideos  %s  (recorder)\n' "$sha" > "$RUNNER_TEMP/stamp-sha.txt"
printf 'Stand-in: %s\n' "$stand_in" > "$RUNNER_TEMP/stamp-standin.txt"

export HOME="$RUNNER_TEMP/demo" AIDEOS_VIDEOS_DIR="$RUNNER_TEMP/demo/videos"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
mkdir -p "$AIDEOS_VIDEOS_DIR" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
cp -R examples/hello-scene "$AIDEOS_VIDEOS_DIR/"
export PS1='$ ' PATH="$PWD/bin:$PATH"

xterm -title Aideos -geometry 120x40+0+0 -fa 'DejaVu Sans Mono' -fs 14 -bg '#111827' -fg white -e bash --noprofile --norc &
terminal=$(timeout 8 xdotool search --sync --onlyvisible --name '^Aideos$' | head -1)
xdotool windowsize "$terminal" 1280 720 windowfocus "$terminal"

raw="$RUNNER_TEMP/raw-proof.mp4"
font="/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
stamp_filter="drawtext=fontfile=${font}:textfile=$RUNNER_TEMP/stamp-standin.txt:expansion=none:reload=0:fontcolor=white:fontsize=16:box=1:boxcolor=black@0.85:boxborderw=6:x=16:y=h-64,drawtext=fontfile=${font}:textfile=$RUNNER_TEMP/stamp-sha.txt:expansion=none:reload=0:fontcolor=white:fontsize=18:box=1:boxcolor=black@0.85:boxborderw=6:x=16:y=h-34"

ffmpeg -loglevel error -nostdin -f x11grab -video_size 1280x720 -framerate 20 -i "$DISPLAY" \
  -vf "$stamp_filter" \
  -c:v libx264 -preset veryfast -pix_fmt yuv420p -movflags +faststart \
  "$raw" &
encoder=$!
sleep 1
timeout "${PROOF_TIMEOUT_SEC:-180}" bash -eu "$1"
sleep 1
kill -INT "$encoder"
wait "$encoder" || [[ $? == 255 ]]

# Ensure the demo never modified tracked repository files during recording.
git diff --exit-code HEAD

duration=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$raw")

# Keep real speed when under 58s; compress longer waits into ~48s with an explicit speed label burned onto the video.
if node -e "process.exit(Number(process.argv[1]) > 58 ? 0 : 1)" "$duration"; then
  factor=$(node -e "console.log((Number(process.argv[1]) / 48).toFixed(2))" "$duration")
  meta_desc=$(node -e 'console.log(JSON.stringify({ source: "recorder", demo: process.argv[1], standIn: process.argv[2], speed: process.argv[3] + "x" }))' "$1" "$stand_in" "$factor")
  printf 'Speed: %sx (real wait compressed from %ss)\n' "$factor" "$(node -e "console.log(Math.round(Number(process.argv[1])))" "$duration")" > "$RUNNER_TEMP/stamp-speed.txt"
  ffmpeg -loglevel error -nostdin -y -i "$raw" \
    -vf "setpts=PTS/${factor},drawtext=fontfile=${font}:textfile=$RUNNER_TEMP/stamp-speed.txt:expansion=none:reload=0:fontcolor=yellow:fontsize=16:box=1:boxcolor=black@0.85:boxborderw=6:x=w-tw-16:y=16" \
    -r 20 -c:v libx264 -preset veryfast -pix_fmt yuv420p -movflags +faststart \
    -metadata comment="$sha" -metadata description="$meta_desc" \
    proof.mp4
else
  meta_desc=$(node -e 'console.log(JSON.stringify({ source: "recorder", demo: process.argv[1], standIn: process.argv[2] }))' "$1" "$stand_in")
  ffmpeg -loglevel error -nostdin -y -i "$raw" -c copy -movflags +faststart \
    -metadata comment="$sha" -metadata description="$meta_desc" \
    proof.mp4
fi

node scripts/proof/pr.mjs inspect proof.mp4
