/**
 * File Description: Pure cubic-bezier easing (x1, y1, x2, y2) -> progress function, with no React and no Remotion, so the
 * design language's one curve evaluates the same in plain Node, the native emitter and the Remotion components. The
 * algorithm (an 11-sample table, then Newton-Raphson or binary subdivision) follows the MIT-licensed bezier-easing by
 * Gaetan Renaudeau as carried in React Native's Animated/bezier.js, and returns bit-identical values to the
 * `Easing.bezier` the film used before, so every eased frame, IR value and golden stays exactly where it was.
 * Inputs and outputs: four control-point coordinates -> a function mapping progress 0..1 to eased progress.
 * Used by: src/dl/motion.ts (EXPO).
 */

const NEWTON_ITERATIONS = 4;
const NEWTON_MIN_SLOPE = 0.001;
const SUBDIVISION_PRECISION = 0.0000001;
const SUBDIVISION_MAX_ITERATIONS = 10;
const SPLINE_TABLE_SIZE = 11;
const SAMPLE_STEP_SIZE = 1.0 / (SPLINE_TABLE_SIZE - 1.0);

// The cubic coefficient of one axis.
const coefficientA = (a1: number, a2: number): number => 1.0 - 3.0 * a2 + 3.0 * a1;
// The quadratic coefficient of one axis.
const coefficientB = (a1: number, a2: number): number => 3.0 * a2 - 6.0 * a1;
// The linear coefficient of one axis.
const coefficientC = (a1: number): number => 3.0 * a1;

// x(t) given t, x1 and x2, or y(t) given t, y1 and y2.
function calcBezier(t: number, a1: number, a2: number): number {
  return ((coefficientA(a1, a2) * t + coefficientB(a1, a2)) * t + coefficientC(a1)) * t;
}

// dx/dt given t, x1 and x2, or dy/dt given t, y1 and y2.
function getSlope(t: number, a1: number, a2: number): number {
  return 3.0 * coefficientA(a1, a2) * t * t + 2.0 * coefficientB(a1, a2) * t + coefficientC(a1);
}

// Finds t for x by bisection inside one sample interval, where the slope is too flat for Newton-Raphson.
function binarySubdivide(x: number, lower: number, upper: number, x1: number, x2: number): number {
  let a = lower;
  let b = upper;
  let currentX: number;
  let currentT: number;
  let i = 0;
  do {
    currentT = a + (b - a) / 2.0;
    currentX = calcBezier(currentT, x1, x2) - x;
    if (currentX > 0.0) b = currentT;
    else a = currentT;
  } while (Math.abs(currentX) > SUBDIVISION_PRECISION && ++i < SUBDIVISION_MAX_ITERATIONS);
  return currentT;
}

// Refines a guess for t at x with a fixed number of Newton-Raphson steps.
function newtonRaphsonIterate(x: number, guess: number, x1: number, x2: number): number {
  let t = guess;
  for (let i = 0; i < NEWTON_ITERATIONS; ++i) {
    const slope = getSlope(t, x1, x2);
    if (slope === 0.0) return t;
    t -= (calcBezier(t, x1, x2) - x) / slope;
  }
  return t;
}

/** A cubic-bezier easing through (0,0), (x1,y1), (x2,y2), (1,1); input is clamped to 0..1 and both ends are exact. */
export function bezier(x1: number, y1: number, x2: number, y2: number): (progress: number) => number {
  if (!(x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1)) throw new Error("bezier x values must be in [0, 1] range");
  const linear = x1 === y1 && x2 === y2;
  // Float32 storage on purpose: the sample table's precision shapes the initial guess, and so the exact output.
  const samples = new Float32Array(SPLINE_TABLE_SIZE);
  if (!linear) for (let i = 0; i < SPLINE_TABLE_SIZE; ++i) samples[i] = calcBezier(i * SAMPLE_STEP_SIZE, x1, x2);

  // Solves x(t) = x for t, starting from the sample table.
  function tForX(x: number): number {
    let intervalStart = 0.0;
    let current = 1;
    const last = SPLINE_TABLE_SIZE - 1;
    for (; current !== last && samples[current] <= x; ++current) intervalStart += SAMPLE_STEP_SIZE;
    --current;
    const dist = (x - samples[current]) / (samples[current + 1] - samples[current]);
    const guess = intervalStart + dist * SAMPLE_STEP_SIZE;
    const slope = getSlope(guess, x1, x2);
    if (slope >= NEWTON_MIN_SLOPE) return newtonRaphsonIterate(x, guess, x1, x2);
    if (slope === 0.0) return guess;
    return binarySubdivide(x, intervalStart, intervalStart + SAMPLE_STEP_SIZE, x1, x2);
  }

  return (progress: number): number => {
    const x = Math.min(1, Math.max(0, progress));
    if (linear) return x;
    // Floating point cannot be trusted at the ends, so they are pinned.
    if (x === 0) return 0;
    if (x === 1) return 1;
    return calcBezier(tForX(x), y1, y2);
  };
}
