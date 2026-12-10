/**
 * File Description: The rights classes a supplied picture exhibit may declare, kept free of imports so the CLI can name them without loading the exhibit store.
 * Inputs and outputs: none -> the ordered list of exhibit rights classes.
 * Used by: backend/pictures/exhibits.ts and backend/pictures/commands.ts.
 */

export const exhibitRights = ["own", "public-release-chart", "open-license", "owner-approved-amber"] as const;
