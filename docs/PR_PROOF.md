# Show the change in the PR

Use a feature video whenever a person can use something new or the public controls change. If unsure, record it. Start with the request, use the actual control or command, and show the result. For film features play the exported film. Reviewers check readability, continuity and whether the recording demonstrates the requested result.

1. Commit the steps on your branch as a Bash demo like `scripts/proof/demo.sh`. Use only repository fixtures. The recording runs on a clean Linux runner with an empty home, a private Xvfb display, xterm, xdotool, Chrome, native binaries and a copy of hello-scene. For Studio start the editor in the demo on a dedicated port, open a fresh test browser and click through it. Never use personal media, accounts, credentials, port 3003 or the host desktop. Keep it continuous and real speed for 10-60 seconds.
2. Push, then run `gh workflow run record-proof.yml --ref YOUR_BRANCH -f demo=scripts/proof/YOUR_DEMO.sh`. Download the run with `gh run download RUN_ID -n proof-$(git rev-parse HEAD) -D out`. Watch the entire video before publishing. Record again if the feature changes. Merging main can keep the original recording when the files changed by the feature stay identical.
3. Run `node scripts/proof/pr.mjs open 'feat: title' body.md out/proof.mp4`. The opener checks the recording, uploads it as a GitHub attachment and verifies that GitHub embeds the matching video before opening the PR. Keep the bare URL and SHA256 line in the body. CI repeats verification on edits. Commit no videos.

The uploader retries interrupted transfers three times at most and keeps the local file. Reuse an existing MP4 from the same commit with the same command. To upload separately, run `node scripts/proof/pr.mjs attach out/proof.mp4`. If the upload succeeded, copy the printed video block into the body and run `open` without a video argument to reuse that attachment.

For changes outside the public definitions, omit the MP4 argument and include one of the following in the body. Give real measurements or reproducible evidence. CI checks the category against the diff and the evidence format. Reviewers verify the evidence itself.

```
Proof: speed - preview latency 140 ms to 80 ms
```
```
Proof: bug - before the second save lost the title, after reload keeps both edits
```
```
Proof: invisible - moved a private helper
Evidence: exported frame hashes match on the code-cards fixture
```

For a removal alone, use `Proof: removal - Play` with the removed names printed by the check. Additions and changed definitions still need a video. The check compares declarations across the whole diff, so moving an unchanged control between files can use an invisible claim.

If a video predates the check, run `node scripts/proof/pr.mjs inspect out/proof.mp4` on its original file. Paste the printed `SHA256` line below the bare attachment URL. If the recording is unavailable or fails inspection, record again and replace the video block using `attach`.

Documentation-only, CI-only and dependency-bot dependency updates need no claim. Check locally with `node scripts/proof/pr.mjs check body.md` against origin/main.
