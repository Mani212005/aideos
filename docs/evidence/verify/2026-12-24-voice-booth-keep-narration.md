<!-- File Description: Verification evidence log for Voice Booth never overwriting a film's narration. -->

# Verification Evidence: Voice Booth keeps every take and never overwrites narration

- **Date**: 2026-12-24
- **Branch / PR**: fm/aideos-voice-booth-keep-narration
- **Scope**: Feature Map row "Voice Booth" (new): `backend/preview/voiceBoothRoutes.ts`, `editor/src/components/VoiceBoothModal.tsx`
- **Risk tier**: Medium (changes where Voice Booth writes audio and adds a route; no render, review or golden path touched)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | `voice_booth_keep_narration.journey.ts` in real headless Chrome; reproduced the bug first (film `voiceover.wav` hash changed after recording take 1), passes after the fix |
| Property test for new invariants | N/A | No new pure math or parser; invariants are byte-identity checks in the journey |
| Differential test on replacement | N/A | Behavior intentionally differs from the old save-over path |
| Expect / golden test for complex output | N/A | No structured or rendered output |
| No sleeps in tests | PASS | Journey waits on page conditions (`waitFor`) |
| No mocks of thing under test | PASS | Real dev server, real ffmpeg, real route; only the aligner is injected in the unit test (an external ASR boundary) |
| Protected suites unloosened | PASS | No assertion, tolerance, timeout or golden loosened |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | no-mistakes pipeline review follows this commit |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes / artifacts |
| --- | --- | --- |
| journey before fix (temporary copy without the take-name check) | FAIL (expected) | "recording take 1 replaced the open film's narration", hash 9b6671ae to e008a707 |
| `AIDEOS_TOOLCHAIN=npm node scripts/run.mjs scripts/runTests.ts --tap backend/journeys/voice_booth_keep_narration.journey.ts` | PASS | about 10 s |
| `... runTests.ts backend/voiceBoothRoutes.test.ts scripts/ciJourneyShards.test.ts backend/studioApiGuard.test.ts` | PASS | all pass |
| `... runTests.ts backend/audio/voiceBooth/voiceBooth.test.ts` | 3 FAIL, not caused by this change | local ffmpeg: "Option 'gs' not found" for `afftdn` in untouched `studioPolish.ts` |
| `npx eslint` on touched files, `npx tsc --noEmit`, `npx tsc -b` in editor | PASS | no output |
| `node scripts/run.mjs scripts/check_tests_wired.ts` | PASS | |

## Fix attempts

- Attempts used: 0 / 3. (Environment fix: the worktree `node_modules` lacked `@agentclientprotocol/sdk`; `npm ci` restored it.)

## Weak-test removals

- None.

## Artifacts and links

- Screenshots: `docs/media/voice-booth-keep-narration/`
