/**
 * File Description: The assets a scene draws: its background first, then its props.
 * Inputs and outputs: a scene (or one that is not complete yet) -> its environment assets in that order.
 * Used by: backend/review/source.ts, backend/designCheck/designCheck.ts, backend/stageTimeline.ts.
 */

import type { EnvironmentAsset, Scene } from "./types";

/** The background (when there is one) followed by the props (when there are any). */
export function sceneAssets(scene: Pick<Partial<Scene>, "background" | "props">): EnvironmentAsset[] {
  return [...(scene.background ? [scene.background] : []), ...(scene.props ?? [])];
}
