/**
 * File Description: Prints the derived checkout channel for the shell dispatcher.
 * Inputs and outputs: checkout path and optional field -> channel banner on stderr and port or requested field on stdout.
 * Used by: bin/aideos and bin/aideos-stable.
 */

import { environment } from "../backend/env";

import { channelBanner, releaseChannel } from "../backend/releaseChannel";

const info = releaseChannel(process.argv[2]);
const field = process.argv[3];
if (field === "port") process.stdout.write(String(info.port));
else if (field === "version") console.log(info.description);
else if (field === "which") console.log(`${info.label}: ${info.root}`);
else {
  console.error(channelBanner(info, environment.NO_COLOR !== undefined));
  process.stdout.write(String(info.port));
}
