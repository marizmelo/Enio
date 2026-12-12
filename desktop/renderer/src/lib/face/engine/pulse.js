// The shapes every event of the face is made from: eases, one pulse, value
// noise, and the mapping from a slider to a chance.
//
// Ported from engine_ambient_face.py in ComfyUI-SYSTMS-Pose (MIT, Copyright
// (c) 2026 SYSTMS). Kept apart from the evaluators because every one of them
// uses these and nothing else here has state.

import { hashFloat } from "./hashing.js";

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function smoothstep(u) {
  u = clamp(u, 0, 1);
  return u * u * (3 - 2 * u);
}

/** Zero velocity and acceleration at both ends: what a head settling looks like. */
export function smootherstep(u) {
  u = clamp(u, 0, 1);
  return u * u * u * (u * (u * 6 - 15) + 10);
}

/**
 * A slider in [0, 1] read through a preset's own chance: 0 is off, 0.5 is
 * what the preset asks for, 1 is always. So a slider left alone means "as the
 * preset has it" for every preset.
 */
export function effectiveProb(raw, preset, activity = 1) {
  const p = clamp(raw, 0, 1);
  if (p <= 1e-9 || activity <= 1e-9) return 0;
  const pp = clamp(preset, 0, 1);
  const base = p <= 0.5 ? p * 2 * pp : pp + (p - 0.5) * 2 * (1 - pp);
  return clamp(base * activity, 0, 1);
}

/**
 * A uniform value per slot that is spread by the golden ratio, so a run of
 * slots cannot all miss: plain chance leaves a short stretch with no blink at
 * all often enough to see.
 */
export function quasiU(seed, salt, k, jitter = 0.16) {
  const base = hashFloat(seed, salt, 0, 9991);
  const jit = (hashFloat(seed, salt, k, 1) - 0.5) * jitter;
  const v = (base + k * 0.6180339887498949 + jit) % 1;
  return v < 0 ? v + 1 : v;
}

/** Value noise in [-1, 1], smooth across the lattice. */
export function smoothNoise1d(x, seed, salt) {
  const i0 = Math.floor(x);
  const u = smootherstep(x - i0);
  const v0 = hashFloat(seed, salt, i0, 0) * 2 - 1;
  const v1 = hashFloat(seed, salt, i0 + 1, 0) * 2 - 1;
  return v0 * (1 - u) + v1 * u;
}

export function fbm1d(x, seed, salt) {
  return 0.72 * smoothNoise1d(x, seed, salt) + 0.28 * smoothNoise1d(x * 2.17 + 13.7, seed, salt + 37);
}

export function chooseWeighted(u, weights) {
  let total = 0;
  for (const w of weights) total += Math.max(0, w);
  if (total <= 1e-9) return 0;
  const target = clamp(u, 0, 0.999999) * total;
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += Math.max(0, weights[i]);
    if (target < acc) return i;
  }
  return weights.length - 1;
}

/** Rise, hold, fall: the shape of a blink and of every other event. */
export function asymPulse(dt, attack, hold, release) {
  if (dt < 0) return 0;
  const a = Math.max(1e-4, attack);
  const h = Math.max(0, hold);
  const r = Math.max(1e-4, release);
  if (dt < a) return smoothstep(dt / a);
  if (dt < a + h) return 1;
  if (dt < a + h + r) return 1 - smootherstep((dt - a - h) / r);
  return 0;
}
