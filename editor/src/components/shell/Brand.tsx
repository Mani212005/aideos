/**
 * File Description: Shared Studio mark and wordmark.
 * Inputs and outputs: none -> AIDeos brand.
 * Used by: App.tsx.
 */

// The mark that leads to the front page.
export function Brand() {
  return (
    <strong className="flex items-center gap-2 font-title text-lg tracking-[-0.05em]">
      <svg aria-hidden="true" className="h-7 w-8 text-primary" viewBox="0 0 36 30" fill="currentColor">
        <path d="M0 28 14 2h8L8 28zm13 0 11-20 11 20h-9l-2-5-3 5Z" />
      </svg>
      <span className="hidden sm:inline">AIDeos</span>
    </strong>
  );
}
