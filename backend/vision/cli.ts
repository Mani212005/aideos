/**
 * File Description: The `aideos vision` command. In the owner's terminal it asks the questions one by one; an agent gets the
 * whole list to ask in one message and saves the answers with one flag per question.
 * Inputs and outputs: film slug plus answers from flags or the keyboard -> the saved vision, printed.
 * Used by: backend/cli.ts (registerVisionCommand).
 */

import { createInterface } from "node:readline/promises";
import { Option, type Command } from "commander";
import { GROUND_WISH, GROUND_WISHES, NO_CHANNEL, VISION_QUESTIONS, VISION_QUESTION_IDS, VOICE_ANSWERS, YOU_DECIDE, questionList, visionText, type VisionQuestion, type VisionQuestionId } from "../../src/vision";
import { listChannelProfiles } from "../channels/store";
import { readVision, saveVision, visionPath } from "./store";

type Answers = Partial<Record<VisionQuestionId, string>>;

// Prints the saved answers and who wrote them down.
function printVision(slug: string): void {
  const vision = readVision(slug);
  if (!vision) return;
  console.log(`${visionText(vision.answers)}\nWritten down by ${vision.writtenBy} at ${vision.at}\n${visionPath(slug)}`);
}

// Asks every question at the keyboard. Enter keeps the saved answer, or leaves the choice to the agent.
async function askOwner(saved: Answers): Promise<Answers> {
  const choices: Answers = {
    channel: [...listChannelProfiles().map((profile) => profile.slug), NO_CHANNEL].join(", "),
    voice: Object.keys(VOICE_ANSWERS).join(", "),
  };
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answers: Answers = {};
  try {
    for (const id of VISION_QUESTION_IDS) {
      const question: VisionQuestion = VISION_QUESTIONS[id];
      const fallback = saved[id] ?? (question.ownerOnly ? undefined : YOU_DECIDE);
      const valid = question.ownerOnly ? choices[id]!.split(", ") : undefined;
      let given: string | undefined;
      do {
        given = (await terminal.question(`\n${question.ask}\n  ${choices[id] ?? question.hint}${fallback ? ` [Enter: ${fallback}]` : ""}\n> `)).trim() || fallback;
      } while (!given || (valid && !valid.includes(given)));
      answers[id] = given;
    }
  } finally {
    terminal.close();
  }
  return answers;
}

// Registers `aideos vision` on the backend CLI.
export function registerVisionCommand(program: Command): void {
  const command = program.command("vision")
    .description("What the owner wants from a film: asked before anything is planned, and saved with the film")
    .argument("<film>", "package slug under videos/");
  for (const id of VISION_QUESTION_IDS) command.option(`--${id} <answer>`, `${VISION_QUESTIONS[id].ask} ${VISION_QUESTIONS[id].hint}`);
  command.addOption(new Option("--ground <wish>", GROUND_WISH).choices(GROUND_WISHES));
  command.action(async (slug: string, flags: Answers) => {
    if (Object.keys(flags).length) saveVision(slug, flags, "an agent");
    else if (process.stdin.isTTY && process.stdout.isTTY) saveVision(slug, await askOwner(readVision(slug)?.answers ?? {}), "the owner in the terminal");
    else if (!readVision(slug)) {
      console.log(`Ask the owner in one message:\n${questionList()}\n\nThen save the answers in the owner's own words:\n  aideos vision ${slug} ${VISION_QUESTION_IDS.map((id) => `--${id} "..."`).join(" ")}\n${GROUND_WISH}: --ground plain`);
    }
    printVision(slug);
  });
}
