/**
 * File Description: The name, as on the front page.
 * Inputs and outputs: none -> the name in the letters of the front page.
 * Used by: editor/src/components/shell/StudioHeader.tsx.
 */

// The name that leads to the front page.
export function Brand() {
  return (
    <strong className="wordmark font-brand text-[23px] font-bold tracking-[-0.045em]">aideos<span>.</span></strong>
  );
}
