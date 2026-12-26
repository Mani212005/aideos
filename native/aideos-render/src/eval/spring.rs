//! File Description: The damped spring the kinetic captions use for the active word's settle (Remotion's `spring` with mass 1 from 0 to 1, no overshoot clamping), solved in closed form so any frame can be evaluated on its own.
//! Inputs and outputs: frames since the spring started, fps, damping and stiffness -> spring position (0 at rest start, settling to 1).
//! Used by: crate::eval::captions.

/// Position of a unit spring released from 0 at rest, `frames` frames after release. The spring must be underdamped
/// (`damping` below `2 * sqrt(stiffness)`, as the caption settle's fixed damping 14 and stiffness 260 are); any other spring gives NaN.
pub fn spring(frames: f64, fps: f64, damping: f64, stiffness: f64) -> f64 {
    let t = frames.max(0.0) / fps;
    let omega0 = stiffness.sqrt();
    let zeta = damping / (2.0 * stiffness.sqrt());
    // Underdamped: decaying oscillation round the target.
    let omega1 = omega0 * (1.0 - zeta * zeta).sqrt();
    let envelope = (-zeta * omega0 * t).exp();
    1.0 - envelope * ((zeta * omega0 / omega1) * (omega1 * t).sin() + (omega1 * t).cos())
}
