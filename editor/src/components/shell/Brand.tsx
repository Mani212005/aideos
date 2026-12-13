/**
 * File Description: Shared Studio mark and wordmark.
 * Inputs and outputs: entrance or workspace placement -> sized AIDeos brand.
 * Used by: screens/Signal.tsx and App.tsx.
 */

// Keep the same mark on the entrance and the way back to it.
export function Brand({ large = false }: { large?: boolean }) {
  return (
    <strong className={`flex items-center gap-2 font-title tracking-[-0.05em] ${large ? "text-[26px]" : "text-lg"}`}>
      <svg aria-hidden="true" className={large ? "h-8 w-9 text-primary" : "h-7 w-8 text-primary"} viewBox="0 0 36 30" fill="currentColor">
        <path d="M0 28 14 2h8L8 28zm13 0 11-20 11 20h-9l-2-5-3 5Z" />
      </svg>
      <span className={large ? undefined : "hidden sm:inline"}>AIDeos</span>
    </strong>
  );
}
