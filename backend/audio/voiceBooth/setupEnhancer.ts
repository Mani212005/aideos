/**
 * File Description: Install the local neural voice enhancer into its permanent home (~/.aideos/voice-enhancer): pinned packages, checksummed model weights and a short self test. Safe to run again.
 * Inputs and outputs: Free disk space, uv, and model weights from an earlier install or the pinned public model -> a ready enhancer, or a clear error with nothing half-installed in use.
 * Used by: backend/audio/voiceBooth/cli.ts (aideos voice-setup).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { encodeWav } from "../../pcm";
import { spawnSyncBounded } from "../../proc";
import { ENHANCER_HOME, READY_FILE } from "./enhancerHome";

/** Packages plus weights take about 1.7 GB; the rest keeps the machine usable while installing. */
const NEEDED_BYTES = 3 * 1024 ** 3;
const MODEL_URL = "https://huggingface.co/ResembleAI/resemble-enhance/resolve/4e3510ce4a8391159f665903544c5150bee7b2cb/enhancer_stage2";
/** The settings file can run code when it is loaded, so both files are only accepted with these exact checksums. */
const WEIGHTS: Record<string, string> = {
  "hparams.yaml": "80c3f15bc5a5b2cacf2c698699a0f6599d62911c0d53e1d6dee895c0d7cbaeac",
  "ds/G/default/mp_rank_00_model_states.pt": "f9d035f318de3e6d919bc70cf7ad7d32b4fe92ec5cbe0b30029a27f5db07d9d6",
};

// SHA-256 of a file, read as a stream because the weights are 700 MB.
async function sha256(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

// Runs one install step and stops with its own error text when it fails.
function step(program: string, args: string[], label: string): void {
  const result = spawnSyncBounded(program, args, { encoding: "utf8", timeout: 1_800_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${label} failed: ${String(result.stderr).trim().slice(-1200)}`);
}

// Puts one weight file in place: kept when already right, copied from an earlier local install, otherwise downloaded.
async function placeWeights(name: string, expected: string, say: (line: string) => void): Promise<void> {
  const target = path.join(ENHANCER_HOME, "weights", "enhancer_stage2", name);
  if (fs.existsSync(target) && await sha256(target) === expected) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  const earlier = path.join(os.homedir(), ".aideos/voice-booth-venv/lib/python3.11/site-packages/resemble_enhance/model_repo/enhancer_stage2", name);
  try {
    if (fs.existsSync(earlier) && await sha256(earlier) === expected) {
      say(`Copying ${name} from the earlier local install`);
      // A clone shares disk blocks where the file system can, and still survives removal of the original.
      fs.copyFileSync(earlier, part, fs.constants.COPYFILE_FICLONE);
    } else {
      say(`Downloading ${name}`);
      const response = await fetch(`${MODEL_URL}/${name}`);
      if (!response.ok || !response.body) throw new Error(`Download of ${name} failed with status ${response.status}`);
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), fs.createWriteStream(part));
    }
    if (await sha256(part) !== expected) throw new Error(`${name} does not match its expected checksum`);
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
}

// Installs or repairs the enhancer. The ready marker goes away first and comes back only after the self test passed.
export async function setupEnhancer(say: (line: string) => void = console.log): Promise<string> {
  const ready = path.join(ENHANCER_HOME, READY_FILE);
  const python = path.join(ENHANCER_HOME, "bin", "python");
  if (!fs.existsSync(ready)) {
    fs.mkdirSync(path.dirname(ENHANCER_HOME), { recursive: true });
    const disk = fs.statfsSync(path.dirname(ENHANCER_HOME));
    const free = disk.bavail * disk.bsize;
    if (free < NEEDED_BYTES) {
      throw new Error(`The voice enhancer needs 3 GB of free disk space to install; ${(free / 1024 ** 3).toFixed(1)} GB is free.`);
    }
  }
  fs.rmSync(ready, { force: true });
  if (!fs.existsSync(python)) {
    say(`Creating ${ENHANCER_HOME}`);
    step("uv", ["venv", "--allow-existing", "--python", "3.11", ENHANCER_HOME], "Creating the Python environment (needs uv: https://docs.astral.sh/uv)");
  }
  say("Installing pinned packages");
  step("uv", ["pip", "install", "--python", python, "--no-deps", "-r", path.join(__dirname, "enhancer-requirements.txt")], "Installing packages");
  for (const [name, expected] of Object.entries(WEIGHTS)) await placeWeights(name, expected, say);
  say("Testing the enhancer on one second of sound");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "voice-enhancer-"));
  try {
    const input = path.join(work, "in.wav");
    fs.writeFileSync(input, encodeWav(Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin(i * 0.02) * Math.sin(i * 0.0004)), 48000));
    step(python, [path.join(__dirname, "neural_enhance.py"), input, path.join(work, "out.wav")], "The enhancer self test");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  fs.writeFileSync(ready, JSON.stringify({ installedAt: new Date().toISOString(), weights: WEIGHTS }, null, 2));
  return ENHANCER_HOME;
}
