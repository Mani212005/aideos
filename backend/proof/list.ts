/**
 * File Description: Print the complete settings inventory without starting a renderer.
 * Inputs and outputs: Public document schemas -> sorted input, engine and retired paths.
 * Used by: bun run proof:inventory.
 */
import { inventory } from "./inventory";

for (const [name, paths] of Object.entries(inventory())) {
  console.log(name, paths instanceof Set ? paths.size : paths.length);
  for (const key of [...paths].sort()) console.log(key);
}
