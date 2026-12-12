// Deterministic hashing for the face's idle motion.
//
// A port of core/hashing.py from ComfyUI-SYSTMS-Pose (MIT, Copyright (c) 2026
// SYSTMS): SplitMix64 mixed over seed, salt, frame and item, low 32 bits kept.
// It is the only source of chance in the engine, which is what makes any
// moment of the face a pure function of the time: the window and the builder
// draw the same blink at the same instant, and a test can ask for second 40
// without playing the 40 seconds before it.
//
// BigInt because the mix is 64-bit multiplication. A frame costs a few hundred
// of these, which is well under a millisecond.

const MASK64 = (1n << 64n) - 1n;

function mix64(x) {
  x = (x + 0x9e3779b97f4a7c15n) & MASK64;
  x = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  x = ((x ^ (x >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return x ^ (x >> 31n);
}

const u64 = (n) => BigInt.asUintN(64, BigInt(Math.trunc(n)));

export function hash32(seed, salt, frame, item = 0) {
  let h = mix64(u64(seed));
  h = mix64(h ^ u64(salt));
  h = mix64(h ^ u64(frame));
  h = mix64(h ^ u64(item));
  return Number(h & 0xffffffffn);
}

export function hashFloat(seed, salt, frame, item = 0) {
  return hash32(seed, salt, frame, item) / 4294967296;
}
