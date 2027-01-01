/**
 * File Description: The instructions and minimum picture evidence for a channel's cinematic look.
 * Inputs and outputs: Saved brand facts or a film to a brief or a reason to stop.
 * Used by: Studio agents, the design check and delivery.
 */
import type { BrandFacts } from "../../../src/dl/brand";
import type { Film } from "../../../src/dl/schema";
import { readPictureByFingerprint } from "../cache";
import { resolvePackageDir } from "../../videoPackageLoader";

export function pictureDirection(brand?: BrandFacts): string {
  if (brand?.look !== "cinematic-3d") return "";
  return `Required channel look: Cinematic 3D. Use the Canvas picture stage in both formats. This overrides any generic suggestion to choose a style. Plan, draw and check each shot for a real place, tangible materials, depth, warm light against cool blue, shallow focus and film grain. Keep facts and physics right. Never substitute flat icons, an empty stage or a repeating diagram. Report a missing Metal Mac or failed render and stop.
Static SVG storyboard sketches are for planning. For the film, the pictures job calls aideos_trace_picture with filmId and example:true to read a working scene. Supply scene (a short name), source (Metal map, mat, sky, light), camera (eye, target, lights, params and aspect "9:16" or "16:9") and draft:true. Reuse visuals/<scene>.metal by omitting source. Use camera.only:[low,high] to isolate material IDs for transparent layers. Use braced literal loops like for (int i=0; i<4; i++) with up to 64 rounds and 256 nested iterations. In mat, picture(uv) reads linear RGBA from visuals/<atlas>.png when you give atlas. Inspect drafts, then draw at full size with draft:false. From a shell use aideos pictures trace <film> <scene> --camera '<json>' [--draft].
Merge the returned pictures.items into design/design.json with the returned style and tool. Give each view a unique id, set background.picture with scale 1 for a matching frame (check the edges during camera moves), place further views as assets with picture and shot, and run the design build. Move stills with the camera and layers, cut on the spoken word about every 2 to 3 seconds in a Short or 3 to 5 seconds in a long film. Explain with thin glowing SVG marks over the pictures. Keep captions readable. Check the actual frames and report any flat substitute as a fault.`;
}

// Require the actual full-size, pinned pixels. A label in a prompt or a draft in the cache is insufficient.
export function missingCinematicPicture(film: Film): string | null {
  if (film.production?.brand?.look !== "cinematic-3d" || film.videoClips?.length) return null;
  const raster = film.scene?.background?.raster;
  if (raster) {
    const fingerprint = /\/visuals\/generated\/([a-f0-9]{32})\.png$/.exec(raster.src)?.[1];
    const picture = fingerprint ? readPictureByFingerprint(resolvePackageDir(film.id), fingerprint) : null;
    if (picture && raster.src === `videos/${film.id}/${picture.file}` && picture.record.tool === "aideos-metal"
      && picture.record.model === "metal-full" && picture.record.cutout === "none" && picture.record.sha256 === raster.sha256) return null;
  }
  return "This film requires Cinematic 3D. Draw a full-size background with aideos_trace_picture on a Mac with Metal and pin it in the design. Flat drawings and drafts cannot replace it.";
}
