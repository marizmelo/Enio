// Idle life for a face: blinks, glances, a head that settles and shifts,
// breathing. Each is a pure function of the time in seconds.
//
// Ported from engine_ambient_face.py in ComfyUI-SYSTMS-Pose (MIT, Copyright
// (c) 2026 SYSTMS). Time is cut into slots; a slot holds at most one event,
// placed inside it by a hash, and fires when its quasi-random value is under
// the channel's chance. To know a moment, only the few slots around it are
// read, so nothing is carried from one frame to the next.
//
// Not ported yet: the brow, lip and twitch evaluators, and eight of the twelve
// presets. What is here is what the first look at a warped photo needs.

import { hashFloat } from "./hashing.js";
import { asymPulse, clamp, effectiveProb, fbm1d, quasiU, smoothNoise1d, smoothstep, smootherstep } from "./pulse.js";

const SALT = { blink: 101, gaze: 202, yaw: 606, pitch: 707, roll: 808, sigh: 909, noiseA: 1101 };

// Each preset: the chance of each channel when its slider is left at 0.5, a
// pace, the timing and size of each kind of event, and `bias`, the resting
// expression it leans to.
export const AMBIENT_PRESETS = {
  natural_calm: {
    probs: { blink: 0.52, gaze: 0.48, brow: 0.4, lip: 0.36, yaw: 0.52, pitch: 0.48, roll: 0.46, twitch: 0.04, breathing: 0.55 },
    pace: 0.92,
    blink_dur: 0.23, double_blink: 0.08, blink_cheek: 0.16,
    gaze_cam: 0.58, gaze_x_amp: 0.44, gaze_y_amp: 0.26, gaze_y_bias: 0.02, saccade_dur: 0.085,
    head_scale: [0.72, 0.62, 0.62], head_sharpness: 0.24, pitch_bias_deg: 0,
    breath_bpm: 14, sigh_prob: 0.22,
    nod_bias: false,
    bias: {},
  },
  attentive_listening: {
    probs: { blink: 0.54, gaze: 0.54, brow: 0.62, lip: 0.44, yaw: 0.46, pitch: 0.72, roll: 0.58, twitch: 0.05, breathing: 0.48 },
    pace: 1.05,
    blink_dur: 0.21, double_blink: 0.1, blink_cheek: 0.22,
    gaze_cam: 0.68, gaze_x_amp: 0.34, gaze_y_amp: 0.24, gaze_y_bias: -0.02, saccade_dur: 0.08,
    head_scale: [0.58, 0.86, 0.76], head_sharpness: 0.36, pitch_bias_deg: -1.2,
    breath_bpm: 15.5, sigh_prob: 0.14,
    nod_bias: true,
    bias: { brow_lift: 0.1, smile: 0.1 },
  },
  happy: {
    probs: { blink: 0.56, gaze: 0.56, brow: 0.64, lip: 0.68, yaw: 0.62, pitch: 0.6, roll: 0.66, twitch: 0.08, breathing: 0.56 },
    pace: 1.12,
    blink_dur: 0.2, double_blink: 0.12, blink_cheek: 0.48,
    gaze_cam: 0.56, gaze_x_amp: 0.48, gaze_y_amp: 0.28, gaze_y_bias: -0.06, saccade_dur: 0.075,
    head_scale: [0.82, 0.72, 0.88], head_sharpness: 0.34, pitch_bias_deg: 1.2,
    breath_bpm: 16.5, sigh_prob: 0.15,
    nod_bias: false,
    bias: { smile: 0.36, squint: 0.22, brow_lift: 0.16 },
  },
  sleepy_bored: {
    probs: { blink: 0.78, gaze: 0.34, brow: 0.28, lip: 0.5, yaw: 0.44, pitch: 0.7, roll: 0.56, twitch: 0.04, breathing: 0.76 },
    pace: 0.58,
    blink_dur: 0.44, double_blink: 0.04, blink_cheek: 0.05,
    gaze_cam: 0.34, gaze_x_amp: 0.52, gaze_y_amp: 0.42, gaze_y_bias: 0.18, saccade_dur: 0.18,
    head_scale: [0.58, 0.88, 0.78], head_sharpness: 0.12, pitch_bias_deg: -3.4,
    breath_bpm: 10, sigh_prob: 0.62,
    nod_bias: true,
    bias: { eye_open: -0.34, mouth_open: 0.06, brow_lift: -0.1 },
  },
};

export const AMBIENT_DEFAULTS = {
  preset: "natural_calm",
  seed: 42,
  fps: 30,
  // One slider per channel; 0.5 means "as the preset has it".
  blink: 0.5, gaze: 0.5, yaw: 0.5, pitch: 0.5, roll: 0.5, breathing: 0.5,
  intensity: 1,
  pace: 1,
  moodBias: 0.35,
  headMaxDeg: 8,
  eyeHeadCoupling: 0.45,
  asymmetry: 0.3,
  activity: 1,
};

/** Where the eyes are at `t`: a held fixation, with a fast jump between two. */
export function gazeAt(t, o, cfg, pace) {
  const { seed, fps } = o;
  const slotSec = Math.max(0.3, 0.9 / Math.max(0.4, pace ** 0.65));
  const baseK = Math.floor(t / slotSec);

  const slot = (k) => {
    const on = (k + 0.15 + 0.7 * hashFloat(seed, SALT.gaze, k, 0)) * slotSec;
    const p = effectiveProb(o.gaze, cfg.probs.gaze, o.activity);
    if (p <= 1e-6 || k < 0) return [on, 0, 0];
    if (quasiU(seed, SALT.gaze, k, 0.18) >= p) return [on, 0, 0];
    const camChance = cfg.gaze_cam * (1 - 0.55 * Math.max(0, p - 0.5));
    if (hashFloat(seed, SALT.gaze, k, 2) < camChance * 0.45) {
      // A small check of the viewer's eyes, not a look away.
      return [
        on,
        (hashFloat(seed, SALT.gaze, k, 3) * 2 - 1) * 0.16 * cfg.gaze_x_amp,
        (hashFloat(seed, SALT.gaze, k, 4) * 2 - 1) * 0.12 * cfg.gaze_y_amp,
      ];
    }
    const ux = hashFloat(seed, SALT.gaze, k, 5) * 2 - 1;
    const shaped = Math.sign(ux || 1) * (0.25 + 0.75 * Math.abs(ux));
    const uy = hashFloat(seed, SALT.gaze, k, 6) * 2 - 1;
    return [
      on,
      clamp(shaped * cfg.gaze_x_amp * (0.65 + 0.55 * p), -1.05, 1.05),
      clamp(uy * cfg.gaze_y_amp + cfg.gaze_y_bias * (0.5 + 0.5 * p), -0.85, 0.85),
    ];
  };

  const pts = [];
  for (let k = baseK - 2; k < baseK + 3; k++) pts.push(slot(k));
  let cur = Math.max(0, pts.length - 2);
  for (let i = 0; i < pts.length - 1; i++) {
    if (pts[i][0] <= t && t < pts[i + 1][0]) {
      cur = i;
      break;
    }
  }
  const [tCur, gxCur, gyCur] = pts[cur];
  const [, gxPrev, gyPrev] = pts[Math.max(0, cur - 1)];

  const sacDur = Math.max(1 / Math.max(1, fps), cfg.saccade_dur / Math.max(0.35, Math.sqrt(pace)));
  const dt = t - tCur;
  let gx = gxCur;
  let gy = gyCur;
  if (dt < sacDur) {
    const w = smoothstep(dt / sacDur);
    gx = gxPrev * (1 - w) + gxCur * w;
    gy = gyPrev * (1 - w) + gyCur * w;
  }
  // Eyes held perfectly still read as a photograph.
  const pNow = effectiveProb(o.gaze, cfg.probs.gaze, o.activity);
  if (pNow > 1e-5) {
    gx += smoothNoise1d(t * 1.4, seed, SALT.gaze + 17) * 0.035 * pNow;
    gy += smoothNoise1d(t * 1.1, seed, SALT.gaze + 31) * 0.025 * pNow;
  }
  return [clamp(gx, -1.1, 1.1), clamp(gy, -0.9, 0.9)];
}

/** How closed each eye is at `t`, and the cheek lift that goes with it. */
export function blinkAt(t, o, cfg, pace) {
  const { seed, fps } = o;
  const slotSec = Math.max(0.45, 0.95 / Math.max(0.45, pace ** 0.55));
  const baseK = Math.floor(t / slotSec);
  const frameDt = 1 / Math.max(1, fps);
  const coupling = clamp(o.eyeHeadCoupling, 0, 1);

  const fires = (k) => {
    if (k < 0) return [false, 0, 0];
    const on = (k + 0.18 + 0.64 * hashFloat(seed, SALT.blink, k, 0)) * slotSec;
    const p = effectiveProb(o.blink, cfg.probs.blink, o.activity);
    if (p <= 1e-6) return [false, on, 0];
    // People blink as they move their eyes, so a glance raises the chance.
    let boost = 0;
    if (coupling > 1e-4) {
      const a = gazeAt(Math.max(0, on - 0.12), o, cfg, pace);
      const b = gazeAt(on + 0.12, o, cfg, pace);
      boost = Math.min(1, Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.1) * coupling;
    }
    const chance = Math.min(0.95, p * 0.68 + boost * 0.22 * p);
    return [quasiU(seed, SALT.blink, k, 0.14) < chance, on, p];
  };

  let left = 0;
  let right = 0;
  let cheek = 0;
  for (let k = baseK - 2; k < baseK + 2; k++) {
    const [ok, on, p] = fires(k);
    if (!ok) continue;
    if (p < 0.72 && fires(k - 1)[0] && hashFloat(seed, SALT.blink, k, 7) >= p * 0.45) continue;

    const kind = hashFloat(seed, SALT.blink, k, 2);
    const dur = (cfg.blink_dur * (0.82 + 0.36 * hashFloat(seed, SALT.blink, k, 3))) / Math.max(0.45, pace ** 0.45);
    let amp = 0.94 + 0.06 * hashFloat(seed, SALT.blink, k, 4);
    const close = Math.max(frameDt * 0.95, dur * 0.26);
    let hold = Math.max(frameDt * 1.05, dur * 0.16);
    const open = Math.max(frameDt * 1.75, dur * 0.58);
    if (kind > 0.88 && cfg.pace > 1.25) {
      amp *= 0.62;
      hold *= 0.45;
    }
    const lag = (hashFloat(seed, SALT.blink, k, 5) * 2 - 1) * 0.014 * o.asymmetry;
    let l = asymPulse(t - on, close, hold, open) * amp;
    let r = asymPulse(t - (on + lag), close, hold, open) * amp;
    if (hashFloat(seed, SALT.blink, k, 6) < cfg.double_blink * (0.6 + 0.8 * p)) {
      const gap = close + hold + open * 0.78 + 0.05;
      l = Math.max(l, asymPulse(t - (on + gap), close * 0.85, hold * 0.85, open * 0.9) * amp * 0.95);
      r = Math.max(r, asymPulse(t - (on + gap + lag), close * 0.85, hold * 0.85, open * 0.9) * amp * 0.95);
    }
    left = Math.max(left, l);
    right = Math.max(right, r);
    cheek = Math.max(cheek, Math.max(l, r) * cfg.blink_cheek);
  }
  return [Math.min(1, left), Math.min(1, right), cheek];
}

/** One axis of the head, in degrees: move to a small target, settle, move again. */
export function headAxisAt(t, o, salt, slider, presetProb, sharpness, maxDeg, pace, nodBias) {
  const { seed, fps } = o;
  const slotSec = Math.max(0.55, (1.45 - 0.5 * sharpness) / Math.max(0.45, pace ** 0.55));
  const baseK = Math.floor(t / slotSec);
  const p = effectiveProb(slider, presetProb, o.activity);

  const target = (k) => {
    const on = (k + 0.14 + 0.68 * hashFloat(seed, salt, k, 0)) * slotSec;
    if (p <= 1e-6 || k < 0) return [on, 0];
    // A slot that does not fire goes back to rest, which keeps the head centred.
    if (quasiU(seed, salt, k, 0.2) >= p) return [on, 0];
    let u = hashFloat(seed, salt, k, 2) * 2 - 1;
    if (nodBias && hashFloat(seed, salt, k, 3) < 0.65) u = -Math.abs(u) * 0.85;
    return [on, u * maxDeg * (0.45 + 0.65 * p)];
  };

  const pts = [];
  for (let k = baseK - 2; k < baseK + 3; k++) pts.push(target(k));
  let cur = Math.max(0, pts.length - 2);
  for (let i = 0; i < pts.length - 1; i++) {
    if (pts[i][0] <= t && t < pts[i + 1][0]) {
      cur = i;
      break;
    }
  }
  const [t0, vTarget] = pts[cur];
  const vPrev = pts[Math.max(0, cur - 1)][1];
  const t1 = pts[Math.min(pts.length - 1, cur + 1)][0];
  const span = Math.max(0.15, t1 - t0);
  const moveFrac = clamp(0.78 - 0.5 * sharpness, 0.22, 0.88);
  const moveDur = Math.max(2 / Math.max(1, fps), span * moveFrac);
  const w = smootherstep((t - t0) / moveDur);
  let val = vPrev * (1 - w) + vTarget * w;
  if (p > 1e-5) val += fbm1d(t * (0.42 * pace), seed, salt + 51) * maxDeg * 0.3 * p;
  return val;
}

/** Breathing: a bob, a slight nod, and parted lips on a sigh. */
export function breathingAt(t, o, cfg, pace) {
  const { seed } = o;
  const p = effectiveProb(o.breathing, cfg.probs.breathing, o.activity);
  if (p <= 1e-6) return { bobY: 0, pitch: 0, nostril: 0, lipPart: 0 };

  const hz = Math.max(0.08, (cfg.breath_bpm * (0.75 + 0.35 * pace)) / 60);
  const jitter = smoothNoise1d(t * 0.18, seed, SALT.noiseA) * 0.14;
  let cy = (t * hz + jitter) % 1;
  if (cy < 0) cy += 1;
  // In for 38% of the cycle, out for 44%, then a rest: breath is not a sine.
  let b = 0;
  if (cy < 0.38) b = smoothstep(cy / 0.38);
  else if (cy < 0.82) b = 1 - smootherstep((cy - 0.38) / 0.44);
  const signed = b - 0.32;

  const sighSlot = Math.max(3.5, 6.5 / Math.max(0.3, pace ** 0.5));
  const k0 = Math.floor(t / sighSlot);
  let sighIn = 0;
  let sighDrop = 0;
  for (let k = k0 - 1; k < k0 + 2; k++) {
    if (k < 0) continue;
    const on = (k + 0.2 + 0.55 * hashFloat(seed, SALT.sigh, k, 0)) * sighSlot;
    if (hashFloat(seed, SALT.sigh, k, 1) >= cfg.sigh_prob * p) continue;
    const dt = t - on;
    if (dt >= 0 && dt < 2.2) {
      sighIn = Math.max(sighIn, asymPulse(dt, 0.55, 0.12, 0.85));
      sighDrop = Math.max(sighDrop, asymPulse(dt - 0.55, 0.35, 0.25, 0.9));
    }
  }
  return {
    bobY: (-signed * 0.022 - sighIn * 0.018 + sighDrop * 0.022) * p,
    pitch: (signed * 0.95 + sighIn * 1.1 - sighDrop * 1.8) * p,
    nostril: (Math.max(0, b) * 0.09 + sighIn * 0.12) * p,
    lipPart: (Math.max(0, b - 0.55) * 0.04 + sighDrop * 0.14) * p,
  };
}

/**
 * Everything the idle face is doing at `t`, as the values a rig and a head
 * turn take. Angles are degrees; `dx` and `dy` are in eye distances.
 */
export function ambientAt(t, options = {}) {
  const o = { ...AMBIENT_DEFAULTS, ...options };
  const cfg = AMBIENT_PRESETS[o.preset] ?? AMBIENT_PRESETS.natural_calm;
  const pace = clamp(o.pace, 0.25, 3) * cfg.pace;
  const w = clamp(o.intensity, 0, 2.5);
  const coupling = clamp(o.eyeHeadCoupling, 0, 1);
  const maxDeg = Math.max(0, o.headMaxDeg);
  const rest = { blinkL: 0, blinkR: 0, squint: 0, gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0, lipPart: 0, smile: 0, brow: 0, nostril: 0 };
  if (w <= 1e-6) return rest;

  const [gx, gy] = gazeAt(t, o, cfg, pace);
  // The eyes arrive first and the head follows, 140 ms behind.
  const [gxLag, gyLag] = coupling > 1e-4 && t > 0.14 ? gazeAt(t - 0.14, o, cfg, pace) : [0, 0];
  const [bl, br, cheek] = blinkAt(t, o, cfg, pace);
  const breath = breathingAt(t, o, cfg, pace);

  const [hx, hp, hr] = cfg.head_scale;
  const sharp = cfg.head_sharpness;
  const yawW = headAxisAt(t, o, SALT.yaw, o.yaw, cfg.probs.yaw, sharp, maxDeg * hx, pace, false);
  const pitchW = headAxisAt(t, o, SALT.pitch, o.pitch, cfg.probs.pitch, sharp, maxDeg * 0.75 * hp, pace, cfg.nod_bias);
  const rollW = headAxisAt(t, o, SALT.roll, o.roll, cfg.probs.roll, sharp, maxDeg * 0.85 * hr, pace, false);

  // A channel at zero is muted outright, and one near zero fades in, so a
  // slider dragged to nothing cannot leave a twitch behind.
  const gate = (slider, preset) => Math.min(1, effectiveProb(slider, preset, o.activity) / 0.12);
  const yawGate = gate(o.yaw, cfg.probs.yaw);
  const pitchGate = gate(o.pitch, cfg.probs.pitch);
  const eyeGate = Math.min(1, Math.max(effectiveProb(o.blink, cfg.probs.blink, o.activity), effectiveProb(o.gaze, cfg.probs.gaze, o.activity)) / 0.12);

  const mood = clamp(o.moodBias, 0, 1.5) * w;
  const bias = cfg.bias;
  const yaw = (yawW + gxLag * maxDeg * 0.55 * coupling * yawGate) * w;
  const pitch = (pitchW + (-gyLag * maxDeg * 0.35 * coupling + breath.pitch + cfg.pitch_bias_deg * clamp(o.moodBias, 0, 1.5)) * pitchGate) * w;
  const roll = rollW * w;
  const blinkScale = Math.min(1, Math.max(0, w * 1.25));
  const peak = Math.max(bl, br);
  // Heavy lids: the eyes rest part of the way shut, and a blink closes the rest.
  const lid = clamp(-(bias.eye_open ?? 0) * mood, 0, 0.6) * eyeGate;

  return {
    blinkL: Math.min(1, lid + (1 - lid) * bl * blinkScale),
    blinkR: Math.min(1, lid + (1 - lid) * br * blinkScale),
    squint: cheek * w + (bias.squint ?? 0) * mood * eyeGate,
    gazeX: gx * w,
    gazeY: gy * w,
    yaw,
    pitch,
    roll,
    dx: roll * 0.0028,
    dy: breath.bobY * w,
    lipPart: breath.lipPart * w + (bias.mouth_open ?? 0) * mood,
    smile: (bias.smile ?? 0) * mood,
    brow: -peak * 0.075 * w + (bias.brow_lift ?? 0) * mood,
    nostril: breath.nostril * w,
  };
}
