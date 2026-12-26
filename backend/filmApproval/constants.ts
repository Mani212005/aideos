/**
 * File Description: Shared constants for film approval labels so CLI command registration does not eagerly load the approval record store.
 * Inputs and outputs: none -> exported LEGACY_CHANNEL_DEFAULT label constant.
 * Used by: backend/filmApproval/record.ts, backend/filmApproval/cli.ts.
 */

/** How a style is named when a channel allows none of the tested recipes. */
export const LEGACY_CHANNEL_DEFAULT = "legacy channel default";
