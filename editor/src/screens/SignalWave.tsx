/**
 * File Description: Decorative phase-shifted curves and time ruler on the Signal entrance.
 * Inputs and outputs: viewport, pointer, theme and motion preference -> canvas and playhead.
 * Used by: screens/Signal.tsx.
 */

import { useLayoutEffect, useRef } from "react";

// Paint the waveform in CSS pixels. The gradient is shared by all 84 strands.
function drawWave(ctx: CanvasRenderingContext2D, width: number, height: number, time: number, offset: number) {
  ctx.clearRect(0, 0, width, height);
  const { sin, cos } = Math;
  for (let strand = 0; strand < 84; strand++) {
    const phase = strand / 83;
    ctx.lineWidth = strand % 14 === 0 ? 1.75 : 0.95;
    ctx.globalAlpha = 0.32 + phase * 0.36;
    ctx.beginPath();
    for (let sample = 0; sample <= 380; sample++) {
      const x = sample / 380;
      const angle = x * 12 + offset * 0.6;
      const displacement = 0.073 * sin(angle + time * 0.55 + phase * 3.5)
        + 0.052 * cos(angle * 1.63 - time * 0.6 + phase * 1.8)
        + 0.044 * sin(angle * 0.59 - time + phase * 5) + 0.045 * (phase - 0.5);
      ctx.lineTo(x * width, height * (0.5 + displacement / 0.4));
    }
    ctx.stroke();
  }
}

// Animate only while visible. Preference, theme and size changes also repaint a still frame.
export function SignalWave() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const markerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const marker = markerRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !marker) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let previous = 0;
    let time = 0;
    let pointer = 0;
    let offset = 0;
    let width = 0;
    let height = 0;

    // Ease towards the pointer without changing the position of any interactive element.
    const track = (event: PointerEvent) => {
      pointer = event.clientX / window.innerWidth - 0.5;
    };

    // Limit rendering to 30 fps and avoid jumps when a background tab becomes visible.
    const paint = (now: number) => {
      if (!previous || now - previous >= 33) {
        if (previous) time += Math.min(now - previous, 100) * 0.00038;
        previous = now;
        offset += (pointer - offset) * 0.036;
        drawWave(ctx, width, height, time, offset);
        marker.style.left = (50 + 46 * Math.sin(time * 0.59)) + "%";
      }
      if (!reduced.matches) frame = requestAnimationFrame(paint);
    };

    // Rebuild the canvas backing store and colour ramp only when the environment changes.
    const refresh = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", track);
      if (document.hidden) return;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      const scale = Math.min(window.devicePixelRatio, 1.6);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const colors = getComputedStyle(canvas).getPropertyValue("--signal-wave").trim().split(/\s+/);
      const gradient = ctx.createLinearGradient(0, 0, width, 0);
      colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
      ctx.strokeStyle = gradient;
      ctx.globalCompositeOperation = document.documentElement.dataset.theme === "dark" ? "lighter" : "source-over";
      previous = 0;
      if (reduced.matches) {
        time = pointer = offset = 0;
      } else {
        window.addEventListener("pointermove", track);
      }
      paint(performance.now());
    };

    const resize = new ResizeObserver(refresh);
    const theme = new MutationObserver(refresh);
    resize.observe(canvas);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    document.addEventListener("visibilitychange", refresh);
    reduced.addEventListener("change", refresh);
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      theme.disconnect();
      window.removeEventListener("pointermove", track);
      document.removeEventListener("visibilitychange", refresh);
      reduced.removeEventListener("change", refresh);
    };
  }, []);

  return (
    <div className="signal-art" aria-hidden="true">
      <canvas ref={canvasRef} />
      <div className="signal-ruler">
        <div className="signal-marker" ref={markerRef} />
        <div className="flex justify-between font-mono text-xs font-semibold">
          {["00", "05", "10", "15", "20", "25", "30"].map((seconds) => <span key={seconds}>00:{seconds}</span>)}
        </div>
      </div>
    </div>
  );
}
