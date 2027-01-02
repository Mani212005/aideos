# Show the change in the PR

Use a feature video whenever a person can use something new, a public control changes, or model execution changes. If unsure, record it. Start with the request, use the actual control or command, and show the result. For film features play the exported film. Reviewers check readability, continuity and whether the recording demonstrates the requested result.

1. Commit the steps on your branch as a Bash demo like `scripts/proof/demo.sh`. Declare `# Stand-in: ...` in the script header listing every stand-in or prepared data (model, maker, sounds, finished work, files), or `# Stand-in: none`. `record.sh` burns that line onto the whole video, and the check refuses a script that says `none` while using stand-in helpers, generated audio, fake makers, or hand-written `work.json` / `take.json`.
2. The recording runs on a clean Linux runner with an empty home, a private Xvfb display, xterm, xdotool, Chrome, native binaries, OpenCode and a copy of `hello-scene`. Never use personal media, accounts, credentials, port 3003 or the host desktop. Keep regular runs at real speed for 10-60 seconds; real-model waits may run longer and `record.sh` automatically compresses waits over 58 seconds with an on-screen speed label.
3. Changes to how models work (`backend/team`, `backend/agentRun`, `backend/agentBridge`, `backend/storyboard`, `backend/studioChat`) must record a real model working - never a stand-in model, fake maker, or hand-written `work.json`. Free OpenCode models run on the recorder with an empty home and no account; a stall or rate limit is an honest red, never replaced by a stand-in.
4. Push, then run `gh workflow run record-proof.yml --ref YOUR_BRANCH -f demo=scripts/proof/YOUR_DEMO.sh`. The workflow attests `proof.mp4` with `actions/attest-build-provenance`. Download with `gh run download RUN_ID -n proof-$(git rev-parse HEAD) -D out` and watch the entire video before publishing.
5. In the PR description, include three short lines beside the video:
```
Shown for real: ...
Stand-in: ...
Not shown: ...
```
6. Run `node scripts/proof/pr.mjs open 'feat: title' body.md out/proof.mp4`. Only recordings attested by `record-proof.yml` of this repository for the stamped commit are accepted (`gh attestation verify`). A local ffmpeg comment is never enough. Keep the bare URL and `SHA256` line in the body. CI repeats verification on edits. Commit no videos.

The uploader retries interrupted transfers three times at most and keeps the local file. Reuse an existing attested MP4 from the same commit with the same command. To upload separately, run `node scripts/proof/pr.mjs attach out/proof.mp4`, copy the printed video block into the body and run `open` without a video argument.

For changes outside the public definitions and outside the model directories above, omit the MP4 argument and include one of the following in the body. Give real measurements or reproducible evidence.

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

For a removal alone, use `Proof: removal - Play` with the removed names printed by the check. Additions and changed definitions still need a video.

Documentation-only, CI-only and dependency-bot dependency updates need no claim. Check locally with `node scripts/proof/pr.mjs check body.md` against origin/main.
