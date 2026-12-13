/**
 * File Description: Class-name helper for the editor UI primitives.
 * Merges conditional class lists and resolves conflicting Tailwind utilities so a primitive's
 * base classes can always be overridden by a caller's className prop.
 * Inputs and outputs: class name values and conditionals -> concatenated CSS class string.
 * Used by: editor/src/components/ui primitives and editor components.
 */

import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Let explicit dense or bare insets replace the responsive defaults in either order.
const twMerge = extendTailwindMerge({ extend: { theme: { spacing: ["panel", "workspace"] } } });

/** Join conditional class values and let later Tailwind utilities win over earlier ones. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
