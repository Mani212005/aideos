/**
 * File Description: Makes the pictures a chat message carries: the film as it is on screen, with a ring where the owner pointed or the numbered pin of a comment, and the pictures they add, made small enough to send.
 * Inputs and outputs: the preview's canvas or a picture file -> a JPEG or PNG data URL.
 * Used by: editor/src/components/chat/Composer.tsx, editor/src/state/useFilmComments.ts.
 */

/** The longest side of a picture that is sent (px): what an agent can use, and no more. */
const LONGEST_SIDE = 1600;

/** Draws a source at most LONGEST_SIDE large and lets `paint` add to it. */
function toDataUrl(source: CanvasImageSource, width: number, height: number, type: "image/jpeg" | "image/png", paint?: (context: CanvasRenderingContext2D, width: number, height: number) => void): string {
  const scale = Math.min(1, LONGEST_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot prepare pictures.");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  paint?.(context, canvas.width, canvas.height);
  return canvas.toDataURL(type, 0.88);
}

/** The film picture on screen now, with a ring around the spot the owner pointed at, or a comment's pin when it has a number; null when none is drawn yet. */
export function filmPicture(container: HTMLElement | null, point?: { x: number; y: number }, number?: number): string | null {
  const canvas = container?.querySelector("canvas");
  if (!canvas || container?.closest<HTMLElement>("[data-film-preview]")?.dataset.previewState === "staging") return null;
  return toDataUrl(canvas, canvas.width, canvas.height, "image/jpeg", (context, width, height) => {
    if (!point) return;
    const radius = Math.max(width, height) * 0.035;
    // Two rings, dark and light, so it shows on any picture.
    for (const [color, line] of [["black", 0.3], ["white", 0.14]] as const) {
      context.beginPath();
      context.arc(point.x * width, point.y * height, radius, 0, Math.PI * 2);
      context.lineWidth = radius * line;
      context.strokeStyle = color;
      context.stroke();
    }
    if (number === undefined) return;
    // The number hangs above or below the ring, so what lies at the spot stays visible.
    const [x, y] = [point.x * width, point.y * height + (point.y < 0.15 ? 1.6 : -1.6) * radius];
    context.beginPath();
    context.arc(x, y, radius * 0.6, 0, Math.PI * 2);
    context.fillStyle = "black";
    context.fill();
    context.fillStyle = "white";
    context.font = `600 ${Math.round(radius * 0.75)}px sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(String(number), x, y);
  });
}

/** Reads a picture file the owner added. */
export async function referencePicture(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`"${file.name}" is not a picture this browser can open.`);
  }
  try {
    return toDataUrl(bitmap, bitmap.width, bitmap.height, file.type === "image/png" ? "image/png" : "image/jpeg");
  } finally {
    bitmap.close();
  }
}
