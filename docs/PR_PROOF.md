# Show the change in the PR

Use a feature video whenever a person can use something new, a public control changes, or model execution changes. If unsure, record it. Whoever made the change records the video themselves, watches the whole film, and attaches it. The lead also watches every film before merging: a check alone cannot judge meaning.

1. Commit the steps on your branch as a Bash demo like `scripts/proof/demo.sh`. Declare `# Stand-in: ...` in the script header listing every stand-in or prepared data (model, maker, sounds, finished work, files), or `# Stand-in: none`. Both recorders place that line and the commit SHA (`mac` or `recorder`) in a 48 px strip below the 1280x720 page so nothing on the Studio page is covered. The check refuses a script that says `none` while using stand-in helpers, generated audio, fake makers, or hand-written `work.json` / `take.json`.
2. Record in one of two ways (never film the desktop, the owner's Studio, personal films, accounts or names):
   - **On a Mac (test Studio page):** `node scripts/proof/record-mac.mjs [--keep-home] scripts/proof/YOUR_DEMO.sh out/proof.mp4`.
     - Your demo starts a test Studio on a dedicated port and launches Chrome through `$PROOF_CHROME_BIN` with `--remote-debugging-port=${PROOF_CDP_PORT:-9222} --headless=new --mute-audio --use-mock-keychain --password-store=basic` and `--user-data-dir` inside `$RUNNER_TEMP`. `$PROOF_CHROME_BIN` keeps Chrome's real `HOME` so macOS Keychain never pops up, and `record-mac.mjs` refuses any visible Chrome, missing flag, or empty-`HOME` Chrome and closes both Chrome and the test Studio on exit or failure.
     - Pass `--keep-home` when running a real signed-in model (`claude`, `codex`, `gemini`, `opencode`, `agy`): it keeps the real `HOME` for those model CLIs only, while Studio's `HOME`, films, settings, channels, delivery, and farm stay in isolated temp folders (never touching `~/.aideos` or reading/copying sign-in files).
     - Set `PROOF_TIMEOUT_SEC=<sec>` for long real-model runs (default `180`, e.g. `PROOF_TIMEOUT_SEC=1200`).
     - Mark waiting stretches inside the scenario with `proof-wait start [factor]` (default `8`) and `proof-wait end`: only those stretches speed up, with `Speed: Nx (waiting)` shown in the bottom strip only while waiting; everything else stays at 1x real speed with no fixed total length.
   - **On the GitHub recorder:** push and run `gh workflow run record-proof.yml --ref YOUR_BRANCH -f demo=scripts/proof/YOUR_DEMO.sh`, then `gh run download RUN_ID -n proof-$(git rev-parse HEAD) -D out`. Recorder films are attested with `actions/attest-build-provenance`; a film made on a Mac must never be stamped as made by the recorder, and the check refuses any unattested `recorder` film.
3. Changes to how models work (`backend/team`, `backend/agentRun`, `backend/agentBridge`, `backend/storyboard`, `backend/studioChat`) must show a real model working - never a stand-in model, fake maker, or hand-written `work.json`. Use a free OpenCode model (`opencode/crux-alpha-free`) or your own existing sign-in on an invented script. If the model is stuck, the PR waits.
4. Put these four parts in the PR text beside the video:
```
How this film shows the change:
- 0:04 ...
- 0:18 ...

Shown for real: ...
Stand-in: ...
Not shown: ...
```
   - `How this film shows the change:` has 1 to 3 lines, each with a `m:ss` time inside the film's length.
5. Run `node scripts/proof/pr.mjs open 'feat: title' body.md out/proof.mp4`. The opener checks the recording, uploads it as a GitHub attachment and verifies the embedded video before opening the PR. Keep the bare URL and `SHA256` line in the body. Commit no videos.
6. CI always runs the proof check from the base branch (`main`), never the PR's own copy. Changes to the proof check or recorder must come in a pull request of their own, without product code changes.

For changes outside the public definitions and outside the model directories above, omit the MP4 argument and include one of the following in the body:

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

For a removal alone, use `Proof: removal - Play` with the removed names printed by the check. Documentation-only, CI-only and dependency-bot dependency updates need no claim. Check locally with `node scripts/proof/pr.mjs check body.md` against `origin/main`.
