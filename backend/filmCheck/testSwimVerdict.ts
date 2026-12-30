/**
 * File Description: Single source of truth turning a TestSwimSnapshot into honest UI labels, tones, headings, and counts for the Studio header, result screens, and export panel. Pure and browser-safe (no Node imports).
 * Inputs and outputs: TestSwimSnapshot (or null) -> TestSwimVerdict plus formatAboutTime helper.
 * Used by: editor/src/components/shell/StudioHeader.tsx, editor/src/components/testSwim/TestSwimOverlay.tsx, backend/filmCheck/testSwim.test.ts.
 */

import type { TestSwimSnapshot, TestSwimStepItem } from "./testSwimTypes";

type VerdictTone = "default" | "active" | "ok" | "warn" | "danger";

export interface TestSwimVerdict {
  /** True only when every measured check and the stills agent look finished cleanly with zero problems. */
  fullyClean: boolean;
  headerLabel: string;
  headerTone: VerdictTone;
  pill: string;
  heading: string;
  exportHeading: string;
  blockingCount: number;
  adviceCount: number;
  skippedMeasured: TestSwimStepItem[];
  failedSteps: TestSwimStepItem[];
  noAgent: boolean;
  agentFailed: boolean;
}

/** Formats an honest duration estimate with "about" before every time, or null when no real estimate exists yet. */
export function formatAboutTime(seconds: number | null, suffix = ""): string | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  const clamped = Math.max(1, Math.round(seconds));
  if (clamped < 60) return `about ${clamped} ${clamped === 1 ? "second" : "seconds"}${suffix}`;
  const mins = Math.floor(clamped / 60);
  const rem = clamped % 60;
  if (rem < 8) return `about ${mins} ${mins === 1 ? "minute" : "minutes"}${suffix}`;
  return `about ${mins} min ${rem} sec${suffix}`;
}

/** Derives one consistent, honest verdict from a TestSwimSnapshot so the header, result screen, and export panel never disagree. */
export function describeTestSwim(snapshot: TestSwimSnapshot | null): TestSwimVerdict {
  const steps = snapshot?.steps ?? [];
  const problems = snapshot?.problems ?? [];
  const blockingCount = problems.filter((p) => p.blocks).length;
  const adviceCount = problems.length - blockingCount;
  const skippedMeasured = steps.filter((s) => s.key !== "agent" && s.state === "skipped");
  const failedSteps = steps.filter((s) => s.state === "failed");
  const noAgent = snapshot?.agent.status === "no-agent";
  const agentFailed = snapshot?.agent.status === "failed";

  const base = {
    blockingCount,
    adviceCount,
    skippedMeasured,
    failedSteps,
    noAgent,
    agentFailed,
  };

  if (snapshot?.phase === "failed") {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Check failed",
      headerTone: "danger",
      pill: "Could not check",
      heading: "Could not run test swim",
      exportHeading: "Export without checking",
    };
  }

  if (!snapshot || snapshot.phase === "idle" || snapshot.phase === "stopped" || snapshot.phase === "slept") {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Test swim",
      headerTone: "default",
      pill: "Not checked yet",
      heading: "Ready for a test swim?",
      exportHeading: "Export without checking",
    };
  }

  if (snapshot.phase === "waiting") {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Waiting...",
      headerTone: "active",
      pill: "Waiting",
      heading: snapshot.waitReason || "Waiting to start",
      exportHeading: "Export without checking",
    };
  }

  if (snapshot.phase === "agent") {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Looking at the pictures",
      headerTone: "active",
      pill: "Looking at the pictures",
      heading: "Looking at the pictures",
      exportHeading: "Export without checking",
    };
  }

  if (snapshot.phase === "running") {
    const about = formatAboutTime(snapshot.estimate.seconds);
    return {
      ...base,
      fullyClean: false,
      headerLabel: about ? `Swimming \u00b7 ${about}` : "Swimming",
      headerTone: "active",
      pill: "Checking",
      heading: about ? `About ${about.replace(/^about\s+/i, "")} left` : "Working out the time",
      exportHeading: "Export without checking",
    };
  }

  if (snapshot.phase === "stale") {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Changed",
      headerTone: "warn",
      pill: "Changed since the check",
      heading: "Take a fresh test swim?",
      exportHeading: "Export without checking",
    };
  }

  if (snapshot.phase === "problems") {
    if (blockingCount > 0) {
      return {
        ...base,
        fullyClean: false,
        headerLabel: `${blockingCount} to fix`,
        headerTone: "danger",
        pill: "Fix before export",
        heading: `${blockingCount} ${blockingCount === 1 ? "problem" : "problems"} to fix`,
        exportHeading: "Export without checking",
      };
    }
    return {
      ...base,
      fullyClean: false,
      headerLabel: `${adviceCount} advice`,
      headerTone: "warn",
      pill: "Advice \u00b7 won't stop export",
      heading: `${adviceCount} ${adviceCount === 1 ? "note" : "notes"} to look at`,
      exportHeading: "Export",
    };
  }

  // phase === "passed": never claim "All clear" / "Ready to go out" when any step failed, was skipped, or the agent failed/was absent.
  if (failedSteps.length > 0 || agentFailed) {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Incomplete",
      headerTone: "warn",
      pill: "Incomplete check",
      heading: "Some checks did not finish",
      exportHeading: "Export",
    };
  }

  if (skippedMeasured.length > 0) {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Passed \u00b7 skipped",
      headerTone: "warn",
      pill: "Passed with skipped checks",
      heading: "Measured checks passed, some skipped",
      exportHeading: "Export",
    };
  }

  if (noAgent) {
    return {
      ...base,
      fullyClean: false,
      headerLabel: "Checks clear",
      headerTone: "ok",
      pill: "Measured checks clear",
      heading: "Measured checks passed",
      exportHeading: "Export",
    };
  }

  return {
    ...base,
    fullyClean: true,
    headerLabel: "All clear",
    headerTone: "ok",
    pill: "All clear",
    heading: "Ready to go out",
    exportHeading: "Ready to go out",
  };
}
