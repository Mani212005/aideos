/**
 * File Description: Finds the film package an asset goes into and refuses anything that is not a writable personal package: a bad slug, a missing film, or a shipped example (examples never take user files).
 * Inputs and outputs: a film slug -> the absolute package directory, or an AssetRefusal (bad-package).
 * Used by: backend/assets/cli.ts, the studio asset routes in backend/server/routes/assets.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { isSafeId } from "../studioRequest";
import { getVideosDir, resolvePackageDir } from "../videoPackageLoader";
import { AssetRefusal } from "./limits";

/** The package directory of film `slug` under the videos folder, for writing; refuses a bad slug, a film that does not exist and a shipped example. */
export function writablePackageDir(slug: string): string {
  if (!isSafeId(slug)) throw new AssetRefusal("bad-package", `"${slug}" is not a film id (use lowercase letters, digits and hyphens)`);
  const dir = resolvePackageDir(slug);
  const videos = path.resolve(getVideosDir());
  if (!path.resolve(dir).startsWith(`${videos}${path.sep}`)) {
    throw new AssetRefusal("bad-package", `"${slug}" is a shipped example; assets go into your own film packages under ${videos}`);
  }
  if (!fs.existsSync(path.join(dir, "film.json"))) throw new AssetRefusal("bad-package", `there is no film "${slug}" (no ${path.join(dir, "film.json")})`);
  return dir;
}
