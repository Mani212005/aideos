/**
 * File Description: Explains how to reach a local Studio page from a read-only (non-local) Studio page.
 * Inputs and outputs: The action the visitor wants and the page port -> the loopback URL and the documented launch command.
 * Used by: editor/src/App.tsx (read-only banner) and editor/src/components/shell/AgentSheet.tsx.
 */

import { LOCAL_STUDIO_COMMAND, localStudioUrl } from "../../state/studioAccess";

const CODE = "break-all rounded border border-line bg-paper-2 px-1 py-px font-mono";

// Renders the same-machine loopback URL (when the page has a port) and the command that starts Studio on the visitor's own computer.
export function LocalStudioGuide({ purpose }: { purpose: string }) {
  const url = localStudioUrl();
  return (
    <span>
      To {purpose},{" "}
      {url ? (
        <>
          open <code className={CODE}>{url}</code> in a browser on the computer running this Studio, or{" "}
        </>
      ) : null}
      run <code className={CODE}>{LOCAL_STUDIO_COMMAND}</code> on your own computer and open the local URL it prints.
    </span>
  );
}
