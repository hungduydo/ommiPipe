// Easing curves and the deterministic spring (nuoikenh#95). Pure: no canvas, no state.
export const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

export const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

export const easeIn = (t: number) => clamp01(t) ** 3;

export const EASE: Record<string, (t: number) => number> = {
  linear: (t) => clamp01(t),
  in: (t) => clamp01(t) ** 2,
  out: (t) => 1 - (1 - clamp01(t)) ** 2,
  inOut: smooth,
};

// Deterministic spring: re-simulates from (f - window) to f, so any frame renders the same result.
// Used for lag, momentum and settle (follow-through, overlapping action).
export const follow = (target: (t: number) => number, f: number, k = 0.3, damp = 0.6, window = 30) => {
  let x = target(f - window);
  let vel = 0;
  for (let t = f - window + 1; t <= f; t++) {
    vel = vel * damp + (target(t) - x) * k;
    x += vel;
  }
  return x;
};
