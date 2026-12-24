/**
 * File Description: Writes the brief the all-check agent (the session that started the film, or its replacement) works from. The brief is a
 * file under videos/<slug>/all-check/ so a person can read exactly what the agent was told: the hard
 * rules (touch only videos/<slug>/, code changes go through a worktree and a PR, never self-score),
 * the settings of the run, the long-then-reel-then-final protocol and the exact commands to run.
 * Inputs and outputs: round metrics and review scores -> formatted markdown review brief for agent, including how character films are checked and fixed.
 * Used by: backend/allCheck/agent.ts.
 */

import type { AllCheckConfig } from "./types";
import { allCheckDir, firstCheckFormat } from "./types";

/** The command prefix that runs the CLI from the repo root, whichever `aideos` is on PATH. */
const CLI = "npx tsx backend/cli.ts";

// Builds the brief text for a run.
export function buildBrief(config: AllCheckConfig, repoRoot: string): string {
  const { slug, rounds, target, reference } = config;
  const dir = allCheckDir(slug);
  const cuts = config.formats?.join(", ") ?? "long and reel";
  const single = config.formats?.length === 1 ? firstCheckFormat(config.formats) : null;
  const protocolSteps = single
    ? `Only the ${single === "long" ? "long cut (16:9)" : "reel (9:16)"} is selected for this film, so every round checks just that format.

1. **${single === "long" ? "Long" : "Reel"}.** Run \`round ${slug} --format ${single}\`. Read the printed failures, \`round-N/${single}.md\`, the measured
   report and the reviewer feedback with its timestamps. Do the frame check (below). If it did not pass, edit the
   film, then run \`round ${slug} --format ${single}\` again (a new round). Repeat until it passes.
2. **Final check.** Run \`finish\` only on a passing round whose film is still the one on disk. If you edited the film
   after the passing round, run \`round ${slug} --format ${single}\` once more first. Never edit the film after that round.`
    : `Order matters: long first, then reel, then one final re-check of both.

1. **Long.** Run \`round ${slug} --format long\`. Read the printed failures, \`round-N/long.md\`, the measured
   report and the reviewer feedback with its timestamps. Do the frame check (below). If it did not pass, edit the
   film, then run \`round ${slug} --format long\` again (a new round). Repeat until the long cut passes.
2. **Reel.** Same loop with \`--format reel\`. The reel has its own condensed narration over the shared picture: framing, safe areas,
   caption band and text size are what usually fail. Take care that a fix for the reel does not break the long cut.
3. **Final re-check.** When both passed, run \`round ${slug} --format both\` once more on the film as it now is, do the
   frame check on both, and only if both pass, run \`finish\`. Never edit the film after that round.`;
  const lastStep = single ? 3 : 4;
  const role = config.inSession
    ? `You are the agent session that started this film, and you now run its all-check yourself: no other
agent was started, so every fix below is made by you, with your own model. Your job: take the film "${slug}"
to a state where every selected format (${cuts}) passes all checks, as judged by tools, and report that
honestly. The reviewer's feedback comes back to you as the output of each \`round\` command (and as a message
in your session if a round was run elsewhere). Work through it round by round.`
    : `You are the all-check replacement agent: the session that started this film is gone, so you carry on
with its agent and model. Your job: take the film "${slug}" to a state where every selected format (${cuts})
passes all checks, as judged by tools, and report that honestly. The person who started the film has gone
back to other work; they get a notification and a result file when you finish. Work alone, do not wait for answers.`;
  return `# all-check brief: ${slug}

${role}

## Hard rules

1. Only touch \`videos/${slug}/\` (the film package: film.json, scene and builder files, visuals/,
   script, all-check/). Do not create or edit anything else in this repository, and never commit, push or
   merge on the main checkout. That includes scratch files: put every helper script, patch, note or temp
   file in \`${dir}/scratch/\`, never in the repo root or any other folder (no patch.js, no x/, no tmp
   files next to the code). Prefer a one-off \`node -e\` or a heredoc over a file. The tool lists any file
   you create outside the package in the report as a rule violation.
2. If a fix needs a change to aideos code itself (src/, backend/, editor/), do not make it here.
   Create a treehouse worktree of this repository (\`treehouse\`, or \`git worktree add\`), make the change
   there on a branch, and open a PR with gh-axi. Then carry on with what can be fixed inside the package.
3. You never score your own work. Scores, verdicts and pass/fail come only from the commands below.
   Do not write or edit any record file under all-check/ by hand. Do not claim a pass the tools did not report.
4. Use plain hyphens, never long dashes, in anything you write (see AGENTS.md).
5. Read docs/GOOD_VIDEO.md and docs/REVIEW.md once at the start: they say what a good video is and what is measured.
   For scene films read src/dl/scene/README.md before editing the scene.

## This run

- Video package: \`videos/${slug}/\` (repo root: ${repoRoot}). Run every command from the repo root.
- Target: reviewer score ${target.toFixed(1)} or more on each format, all hard gates passing.
- Round budget: ${rounds} rounds in total across selected formats (${cuts}) and their final re-check.
${reference ? `- Reference video: ${reference}. The long cut must also win or tie the cross-review against it.` : "- No reference video: there is no cross-review."}
- Files you write go in \`${dir}/\`. The run ends when \`finish\` has written \`${dir}/result.json\`${config.inSession ? "" : " (the person who started the film is waiting for it)"}.

## Commands (all from the repo root)

\`\`\`
${CLI} all-check round ${slug} --format long|reel|both [--round N]   render, measured review, Gemini review${reference ? ", cross-review (long)" : ""}, stills
${CLI} all-check frames ${slug} --round N --format long|reel --clean   record a clean frame check
${CLI} all-check frames ${slug} --round N --format long|reel --issue "12s: caption clipped" [--issue ...]
${CLI} all-check rollback ${slug} --round N   restore film.json as it was at the start of round N
${CLI} all-check status ${slug}               rounds so far and what still fails
${CLI} all-check finish ${slug}               write report.md and result.json, notify, open the videos
\`\`\`

(\`aideos all-check ...\` is the same command.) A round takes several minutes: render, then two model reviews.
Run each command in the foreground and read its output; a command that exits 2 means a tool could not run
(for example agy signed out or out of quota): stop and finish, reporting that, instead of guessing.

## Protocol

${protocolSteps}
${lastStep}. If a round scores lower than the best one so far, the tool puts the best round's film.json back for you and
   says so ("ROLLED BACK"). Build the next fix on that film and try something different. (\`rollback\` does the same by hand.)
${lastStep + 1}. A new round is refused until the previous round's frame check is recorded, so do the frame check every round.
${lastStep + 2}. **You are not done until \`finish\` has written result.json.** When the budget is spent, or a tool cannot run, or
   you are out of ideas: run \`finish\` anyway. If the run did not pass, \`finish\` restores the best round's film.json
   and keeps that round's renders as the final videos, then reports exactly what still fails. An honest failure is a
   correct result; stopping at a chat summary without running \`finish\` is not.

## What "pass" means (decided by the tools, not you)

A format passes when all of these hold in one record:
- it satisfies the delivery gate for its components, ground and format,
- the score the tool computes from the Gemini review (the mean of the criteria scores, over both draws when a second draw ran) reaches ${target.toFixed(1)} with every hard gate passing,
- the measured checks (\`aideos review\`) pass,
- the export gate (\`aideos gate\`) calls the film finished,
${reference ? "- (long) it wins or ties the cross-review against the reference,\n" : ""}- your own frame check is clean.

All good = one round contains a pass for every selected format at its own current film hash when you run \`finish\`. A selected reel must fit the configured delivered cap.

## Frame check (your part, before a round can pass)

Each round saves stills every few seconds in \`round-N/<format>-frames/\`. Open them (images) and look at every one for:
text clipped by an edge or by the caption band, text or shapes overlapping each other, content off-frame, unreadable
small text, empty or broken frames, a caption that covers the picture. For a reel also check the top and bottom bands.
Record the result with the \`frames\` command: \`--clean\` only if you found nothing, otherwise one \`--issue\` per problem
with the time. Issues are work for the next round. Be strict; the reviewer will see what you let through.

## Fixing

- Edit the film at \`videos/${slug}/film.json\`. If the package has builder scripts that generate film.json (for example buildFilm.ts, scene.ts, beats.ts),
  edit those and rebuild instead, or your edit is overwritten. Each round backs film.json up to all-check/backups/.
  A film.json you edit directly is recorded as hand-edited: \`aideos design build\` then refuses to overwrite it and names what it would drop, so move the fix into design/design.json instead.
- Fix the cause named in the feedback, not the symptom, and change as little as needed so a fix for one finding does not break another.
- After editing, the next \`round\` re-generates the render shadows itself; you do not need to run anything else.
- Keep the long narration and its timing intact unless a finding is about audio. Edit reel/cut.json for reel narration, run \`aideos reel check ${slug}\` and \`aideos reel build ${slug}\`; never hand-edit the derived reel/film.json. Shot drops are explicit and checked.
- Read \`design/LOOK.md\` first; a fix may change motion freely, but changing a shot's treatment or the cast means editing \`look.json\` and passing \`aideos look check\` before the next round.

## Character films

If \`design/look.json\` is \`aideos.look/2\`, characters act on a 3D stage. Characters are data: a film's own specs live in
\`videos/${slug}/characters/<id>.character.json\`, shared ones in \`characters/\` (repository code: change those only through a worktree and a PR).
- \`${CLI} character check <id-or-file>\` validates a spec and prints its version and hash (\`--stamp\` writes the hash after an edit).
- \`${CLI} character sheet <id-or-file>\` draws its model sheet, expressions and the receive in wide and reel into \`.frames/characters/<id>/\`; look at them.
- Placement, camera and performance timing are motion: edit \`design/design.json\` and run \`${CLI} design build ${slug}\`. Each performance's contact must land on its decisive spoken word; the measured review prints contact and cue frames per format.
- A different character or a new character version changes identity: edit \`look.json\` (the performance's \`character\` id, version and hash) and pass \`aideos look check\` first. Authoring a new character follows \`characters/README.md\`: check, stamp and sheet it before the film uses it.
- The tools measure projected geometry, not pixels: the review's stage facts list face appeal, finger contact and occlusion as unmeasured. Check those in the frame check every round.
`;
}
