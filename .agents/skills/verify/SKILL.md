---
name: verify
description: Prove that a change works before it is committed or handed over. Finds what the change touches, runs the right tests and the real program, and puts the proof in the pull request. Use before opening or merging a pull request, or when asked to verify a change.
---

<!-- File Description: How to prove that a change works, and where the proof goes. -->

# verify

## 1. Find what the change touches

List the changed files. For each one, find who uses it (`git grep`) and which tests cover it: a `*.test.ts` beside it, a journey in `backend/journeys/`, a Rust test in `native/*/tests/`. A behaviour a user can see and no test covers is worth saying in the pull request.

## 2. Use it the way a person does

Run the command, open the Studio or draw the frame. For a bug, first show it on the old code, then show it gone. Look at the output itself, not only at the exit code.

## 3. Run the tests that can fail

- New arithmetic, a parser, a planner or a state table: many generated inputs and one property that always holds (`backend/testSupport/propertyTest.ts`).
- A replacement for something that works: the old and the new on the same input.
- A large structured output or a picture: an expected file or a golden frame that a person has looked at.
- Then `bun run ci static`, and the unit and journey files you found in step 1. CI runs the rest.

Never loosen, skip or re-point a check, widen a tolerance, raise a timeout or remake a golden to turn a run green. Journeys, goldens, preview-against-export checks and the export gate are the ones users depend on. No sleeps in tests, and no mock of the thing under test.

Three failed fixes for one problem: stop, and say what you tried and what you need.

## 4. Have somebody else read it

The author does not approve their own change. Ask another model or a person, and give them the diff and the proof, not your conclusion.

## 5. Put the proof in the pull request

Write it in the pull request text, never in a file in the repository. Attach pictures there too.

- **What changed** for a user.
- **Proof**: each command you ran and its result, with failures and what was not checked.
- **Test changes**: every test you removed or changed, with the reason.
- **Read by**: who, and what they said.
