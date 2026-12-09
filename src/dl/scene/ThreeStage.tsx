/**
 * File Description: One persistent orthographic cel stage drawn by plain three.js on the Remotion render path: a WebGLRenderer the stage creates on its own canvas (no React Three Fiber, no @remotion/three), driven imperatively once per frame.
 * Inputs and outputs: resolved scene, absolute frame and viewport -> fully drawn deterministic stage pixels.
 * Used by: SceneStage within FilmView (the Remotion fallback and kill switch, and the Remotion-oracle journeys). Captures wait for shader preparation and exact frame draw. Any character spec renders here. The native renderer draws the same stage from backend/renderIr/emitStage3d.ts.
 */
import React from "react";
import { AbsoluteFill, useCurrentFrame, useDelayRender, useBufferState, useRemotionEnvironment } from "remotion";
import { Group, NoToneMapping, OrthographicCamera, Scene as World, SRGBColorSpace, WebGLRenderer } from "three";
import { createPerformanceEvaluator } from "../performance/evaluate";
import { rigFromCharacter } from "../characters/rig";
import { addCelLights, buildCharacter } from "./characters/build";
import { applyCharacter } from "./characters/apply";
import { applyProp, buildProp } from "./props/paperGlider";
import { resolveStageCharacter } from "../characters/resolve";
import { compileCameraTrack } from "./cameraTrack";
import { applyStageCamera } from "./projection";
import { adjustStageCameraForFormat } from "../fullScreenHeroLayout";
import { validateStage } from "./validateStage";
import { CEL_TREATMENT } from "./rigs/registry";
import { reportThreeStageInitializationFailure } from "./threeStageError";
import { buildDots } from "./materials/dots";
import { stageTreatmentAt } from "./materials/treatment";
import type { Scene } from "./types";
export interface TestStageVisibility { character?: string; prop?: string }

interface Props { scene: Scene; width: number; height: number; testVisibility?: TestStageVisibility }

// Commits complete absolute state, prepares shaders and draws before releasing each frame's capture barrier.
function FrameCommit({ scene: manifest, frame, width, height, ready, testVisibility, gl, world }: Props & { frame: number; ready: (error?: string) => void; gl: WebGLRenderer; world: World }) {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const { delayPlayback } = useBufferState();
  const generation = React.useRef(0);
  const resources = React.useRef<ReturnType<typeof createResources> | null>(null);

  // Owns all mutable resources within this WebGL context and verifies the manifest before allocating geometry.
  const createResources = React.useCallback(() => {
    const errors = validateStage(manifest);
    if (errors.length) throw new Error(errors.join("\n"));
    const camera = new OrthographicCamera(-960, 960, 960, -960, 0.1, 10000);
    const root = new Group();
    addCelLights(root);
    const entries = manifest.performances!.map((p) => {
      const actor = manifest.cast!.find((c) => c.id === p.actor);
      const propCast = manifest.cast!.find((c) => c.id === p.prop);
      const resolved = actor?.kind === "character" ? resolveStageCharacter(actor) : undefined;
      if (!resolved) throw new Error(`Missing character ${p.actor}`);
      const { cast: resolvedActor, spec: character } = resolved;
      if (!propCast || propCast.kind !== "prop") throw new Error(`Missing prop ${p.prop}`);
      // Each performer owns private geometry and face texture built from its verified spec.
      const art = buildCharacter(character, document.createElement("canvas"));
      const prop = buildProp(propCast.asset);
      const usesDots = [resolvedActor.treatment, propCast.treatment, manifest.treatment, ...(manifest.treatments ?? []).map((span) => span.treatment)].includes("dots-v1");
      const faceMeshes = new Set(art.parts.resolved.filter((part) => part.geometry.kind === "head").map((part) => art.parts.meshes[part.id]));
      const dots = usesDots ? { actor: buildDots(art.rig.root, faceMeshes), prop: buildDots(prop.root, undefined, true) } : undefined;
      const placement = new Group();
      placement.position.set(resolvedActor.position[0] - manifest.sceneSize.w / 2, manifest.sceneSize.h / 2 - resolvedActor.position[1], resolvedActor.depth);
      placement.scale.setScalar(resolvedActor.unitsToStage);
      placement.add(art.rig.root, prop.root);
      root.add(placement);
      return { actorId: p.actor, propId: p.prop, actorTreatment: resolvedActor.treatment, propTreatment: propCast.treatment, dots, art, prop, evaluate: createPerformanceEvaluator(rigFromCharacter(character), p.data) };
    });
    world.add(root);
    gl.setPixelRatio(CEL_TREATMENT.dpr);
    gl.setSize(width, height, false);
    gl.outputColorSpace = SRGBColorSpace;
    gl.toneMapping = NoToneMapping;
    gl.toneMappingExposure = CEL_TREATMENT.exposure;
    gl.setClearColor(0, 0);
    return { camera, root, entries, cameraFrames: compileCameraTrack(manifest.camera, manifest.durationFrames, manifest.sceneSize, manifest.fps), compiled: false };
  }, [manifest, world, gl, width, height]);

  React.useLayoutEffect(() => {
    const currentGeneration = generation;
    // A context-loss failure cannot silently capture a blank stage.
    const lost = () => { ready("Scene graphics context was lost. Reload the film."); cancelRender(new Error("Three stage WebGL context lost")); };
    gl.domElement.addEventListener("webglcontextlost", lost);
    return () => {
      currentGeneration.current++;
      gl.domElement.removeEventListener("webglcontextlost", lost);
      if (resources.current) {
        world.remove(resources.current.root);
        resources.current.entries.forEach(({ art, prop, dots }) => { dots?.actor.dispose(); dots?.prop.dispose(); art.dispose(); prop.dispose(); });
        resources.current = null;
      }
    };
  }, [manifest, gl, world, cancelRender, ready]);

  React.useLayoutEffect(() => {
    const token = ++generation.current;
    const handle = delayRender(`Three stage ${manifest.sceneId}: frame ${frame} committed and drawn`);
    const playback = delayPlayback();
    let released = false;
    // Releases each frame barrier and Player buffer once, including cancellation and StrictMode teardown.
    const release = () => { if (!released) { released = true; continueRender(handle); playback.unblock(); } };
    // Uses the requested frame after readiness, rejecting obsolete shader completions.
    const draw = async () => {
      try {
        const res = resources.current ?? (resources.current = createResources());
        const pose = adjustStageCameraForFormat(res.cameraFrames[frame], width, height, manifest.sceneSize);
        const cam = res.camera;
        applyStageCamera(cam, pose, width, height, manifest.sceneSize);
        for (const entry of res.entries) {
          const state = entry.evaluate(frame);
          entry.art.rig.root.visible = true;
          applyCharacter(entry.art, state);
          applyProp(entry.prop, state);
          entry.dots?.actor.setEnabled(stageTreatmentAt(manifest, frame, entry.actorTreatment) === "dots-v1", height);
          entry.dots?.prop.setEnabled(stageTreatmentAt(manifest, frame, entry.propTreatment) === "dots-v1", height);
          if (testVisibility?.character === entry.actorId) entry.art.rig.root.visible = false;
          if (testVisibility?.prop === entry.propId) entry.prop.root.visible = false;
        }
        world.updateMatrixWorld(true);
        if (!res.compiled) { await gl.compileAsync(world, cam); res.compiled = true; }
        if (generation.current !== token) return;
        gl.render(world, cam);
        gl.getContext().finish();
        gl.domElement.dataset.stageFrame = String(frame);
        ready();
        release();
      } catch (error) {
        if (generation.current !== token) return;
        const err = error instanceof Error ? error : new Error(String(error));
        ready(err.message); cancelRender(err); release();
      }
    };
    void draw();
    return release;
  }, [frame, manifest, width, height, gl, world, delayRender, continueRender, cancelRender, delayPlayback, ready, createResources, testVisibility]);
  return null;
}

/** The renderer and world one mounted stage canvas owns. */
interface StageGraphics { gl: WebGLRenderer; world: World }

// Reads film time once and keeps the host outside shot sequences with canonical DPR and viewport.
export const ThreeStage: React.FC<Props> = ({ scene, width, height, testVisibility }) => {
  const current = useCurrentFrame();
  const frame = Math.max(0, Math.min(scene.durationFrames - 1, current));
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = React.useState(() => delayRender(`Three stage ${scene.sceneId} initial readiness`));
  const [status, setStatus] = React.useState<string | null>("Loading scene...");
  const [graphics, setGraphics] = React.useState<StageGraphics | null>(null);
  const [failed, setFailed] = React.useState(false);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const { isPlayer } = useRemotionEnvironment();
  // Signals first complete draw and leaves explicit errors visible in the preview.
  const ready = React.useCallback((error?: string) => { setStatus(error ?? null); continueRender(handle); }, [handle, continueRender]);
  // Converts a renderer creation failure into a visible preview status or a named export error, and removes the canvas.
  const canvasFailed = React.useCallback((error: Error) => {
    setGraphics(null);
    setFailed(true);
    reportThreeStageInitializationFailure(error, scene.sceneId, isPlayer, (message) => ready(message), cancelRender);
  }, [cancelRender, isPlayer, ready, scene.sceneId]);
  const onFailure = React.useRef(canvasFailed);
  // Keeps the creation effect's failure route current without recreating the renderer.
  React.useLayoutEffect(() => { onFailure.current = canvasFailed; }, [canvasFailed]);
  // Refuses unavailable WebGL2 with a named reason, then creates the stage's one renderer on its own canvas, once per
  // mount, with the context attributes the stage has always drawn with. The cleanup frees the renderer's GPU resources;
  // the context goes with the canvas, so a StrictMode re-run reuses a live context rather than a forcibly lost one.
  React.useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let gl: WebGLRenderer;
    try {
      const probe = document.createElement("canvas");
      const context = probe.getContext("webgl2");
      if (!context) throw new Error("WebGL2 context is unavailable; enable graphics support or use a render host with software GL");
      context.getExtension("WEBGL_lose_context")?.loseContext();
      gl = new WebGLRenderer({ canvas: element, powerPreference: "high-performance", antialias: CEL_TREATMENT.antialias, alpha: true, preserveDrawingBuffer: true });
    } catch (error) {
      onFailure.current(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    setGraphics({ gl, world: new World() });
    return () => {
      setGraphics(null);
      gl.dispose();
    };
  }, []);
  React.useEffect(() => () => continueRender(handle), [handle, continueRender]);
  return <AbsoluteFill>
    {failed ? null : <div style={{ position: "relative", width, height, overflow: "hidden" }}>
      <canvas ref={canvas} style={{ display: "block", width, height }} />
      {graphics ? <FrameCommit scene={scene} frame={frame} width={width} height={height} ready={ready} testVisibility={testVisibility} gl={graphics.gl} world={graphics.world} /> : null}
    </div>}
    {isPlayer && status ? <AbsoluteFill role="status" style={{ alignItems: "center", justifyContent: "center", color: "white" }}>{status}</AbsoluteFill> : null}
  </AbsoluteFill>;
};
