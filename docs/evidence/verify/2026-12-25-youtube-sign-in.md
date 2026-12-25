<!-- File Description: Verification evidence log for the YouTube sign-in. -->

# Verification Evidence: YouTube sign-in

- **Date**: 2026-12-25
- **Branch / PR**: fm/youtube-sign-in
- **Scope**: YouTube numbers and sign-in (`aideos youtube connect, status, disconnect, refresh`, Check lens panel)
- **Risk tier**: Medium (it keeps a read-only Google sign-in on the owner's machine)

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real Studio in headless Chrome and real `bin/aideos youtube` commands against a stand-in Google. Never run against the real Google with an account: only the owner can create the client. |
| Property test for new invariants | N/A | The refusals that matter are listed cases |
| Differential test on replacement | N/A | Nothing replaced |
| Expect / golden test for complex output | N/A | No complex output changed |
| No sleeps in tests | PASS | none |
| No mocks of thing under test | PASS | The sign-in, vault file, readers and store run for real; only Google is stood in for |
| Protected suites unloosened | PASS | none touched |
| Weak-test audit | N/A | none removed |
| Independent review | PENDING | A security reading found one fault: a real sign-in could be kept in a plain file on Linux or through `AIDEOS_SECRETS_DIR`. Fixed and tested; the re-read is still to come |
| Evidence log written | PASS | this file |

## Commands run and results

| Command | Result | Notes |
| --- | --- | --- |
| `node --import tsx --import ./backend/testSupport/fixtureVideosDir.ts --test backend/youtube/*.test.ts` | PASS | 23 tests, 14 of them new |
| `bun scripts/bunTest.ts backend/youtube/*.test.ts` | PASS | same 23 on Bun 1.2.20 (CI pins a newer one) |
| Studio in headless Chrome (scratch script, not committed) | PASS | no file, wrong file, ready, denied, connected, click rate, daily limit, revoked, popup blocked, cancel, disconnected; both themes; no browser errors; nothing secret in the server log; a POST from another origin gets 403 |
| `bin/aideos youtube` with a stand-in browser opener | PASS | connect, link, refresh, numbers, status, limit, revoked, denied, disconnect; a refused refresh exits 1 |
| macOS Keychain round trip with dummy text | PASS | kept, replaced, refused when too long, deleted |
| Google's real public answers to an invalid token, client and revoke | PASS | the shapes match what the stand-in sends |

## Fix attempts

- Attempts used: 1 / 3. The offline case depended on Node's error type and on kept-open test connections under Bun; both fixed at the cause.

## Weak-test removals

- None
