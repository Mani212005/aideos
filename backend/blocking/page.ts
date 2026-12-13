/**
 * File Description: Browser entry that builds a blocking scene (ground, set blocks, proxy mannequins, one sun, fog) with three.js and draws it from a list of camera poses with software WebGL, one PNG data URL per pose.
 * Inputs and outputs: window.__blockingRequest (the validated scene and the poses to draw) -> window.__blocking, an array of { key, dataUrl }.
 * Used by: backend/blocking/render.ts, which bundles this file with esbuild into a static page for headless Chrome.
 */
import {
  BoxGeometry, CapsuleGeometry, Color, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight, Mesh,
  MeshStandardMaterial, NoToneMapping, PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, SRGBColorSpace, Vector3, WebGLRenderer,
} from "three";
import type { BlockingScene } from "./schema";
import type { PageImage, PageRequest } from "./pageTypes";

declare global {
  interface Window { __blockingRequest: PageRequest; __blocking: PageImage[] }
}

/** The height one unit-scale mannequin stands, in metres. */
const MANNEQUIN_UNIT_HEIGHT = 1.75;
/** Colour of a mannequin's head, the same for every figure so only the body carries the colour code. */
const HEAD_COLOR = "#d9d2c8";

// A rough, matte material in one colour.
function matte(color: string): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: new Color(color), roughness: 0.9, metalness: 0 });
}

// Marks a mesh as a shadow caster and receiver as asked.
function shadowed(mesh: Mesh, casts: boolean): Mesh {
  mesh.castShadow = casts;
  mesh.receiveShadow = true;
  return mesh;
}

// Builds a mannequin: a capsule body, a round head and a small nose block that shows which way it faces.
function buildMannequin(spec: BlockingScene["mannequins"][number]): Group {
  const unit = spec.height / MANNEQUIN_UNIT_HEIGHT;
  const figure = new Group();
  const body = shadowed(new Mesh(new CapsuleGeometry(0.22 * unit, 1.06 * unit, 6, 14), matte(spec.color)), true);
  body.position.y = 0.75 * unit;
  const head = shadowed(new Mesh(new SphereGeometry(0.13 * unit, 18, 14), matte(HEAD_COLOR)), true);
  head.position.y = 1.625 * unit;
  const nose = shadowed(new Mesh(new BoxGeometry(0.05 * unit, 0.05 * unit, 0.09 * unit), matte("#3a3a3a")), false);
  nose.position.set(0, 1.625 * unit, 0.14 * unit);
  figure.add(body, head, nose);
  figure.position.set(...spec.position);
  figure.rotation.y = (spec.facingDeg * Math.PI) / 180;
  return figure;
}

// Builds the whole set from the scene: ground, blocks, mannequins, the sun and its fill.
function buildScene(spec: BlockingScene): Scene {
  const scene = new Scene();
  scene.background = new Color(spec.background);
  if (spec.fog) scene.fog = new Fog(new Color(spec.fog.color), spec.fog.near, spec.fog.far);

  const ground = new Mesh(new PlaneGeometry(spec.ground.size, spec.ground.size), matte(spec.ground.color));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  for (const block of spec.blocks) {
    const mesh = block.kind === "box"
      ? new Mesh(new BoxGeometry(...block.size), matte(block.color))
      : new Mesh(new CylinderGeometry(block.radius, block.radius, block.height, 40), matte(block.color));
    shadowed(mesh, block.castShadow);
    mesh.position.set(...block.position);
    if (block.kind === "box") mesh.rotation.y = (block.rotationYDeg * Math.PI) / 180;
    scene.add(mesh);
  }
  for (const mannequin of spec.mannequins) scene.add(buildMannequin(mannequin));

  // The sun sits along the light direction far enough out to see the whole ground, and its shadow box covers the ground.
  const reach = Math.max(30, spec.ground.size);
  const direction = new Vector3(...spec.light.direction).normalize();
  const sun = new DirectionalLight(new Color(spec.light.color), spec.light.intensity);
  sun.position.copy(direction.multiplyScalar(reach));
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const half = spec.ground.size / 2;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: reach * 3 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0005;
  scene.add(sun);
  scene.add(new HemisphereLight(new Color(spec.light.ambient.sky), new Color(spec.light.ambient.ground), spec.light.ambient.intensity));
  return scene;
}

// Draws every requested pose and returns the PNGs.
function renderAll(request: PageRequest): PageImage[] {
  const { scene: spec, shots } = request;
  const canvas = document.createElement("canvas");
  const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(spec.size.width, spec.size.height, false);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.shadowMap.enabled = true;
  const scene = buildScene(spec);
  const camera = new PerspectiveCamera(50, spec.size.width / spec.size.height, 0.1, 2000);
  const images: PageImage[] = [];
  for (const shot of shots) {
    camera.fov = shot.fov;
    camera.updateProjectionMatrix();
    camera.position.set(...shot.position);
    camera.lookAt(new Vector3(...shot.lookAt));
    camera.updateMatrixWorld(true);
    renderer.render(scene, camera);
    images.push({ key: shot.key, dataUrl: canvas.toDataURL("image/png") });
  }
  renderer.dispose();
  return images;
}

window.__blocking = renderAll(window.__blockingRequest);
