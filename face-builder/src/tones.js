// The colours a face is finished with, read off its own photograph: the
// background the head floats on, and what the inside of the mouth is painted
// in. Read once per picture, here, because it needs the pixels; the player
// is handed three colours and never looks at the photo this way.

import { FACE_OVAL, LIPS_INNER, LIPS_OUTER } from "@face/engine/regions.js";

const SIDE = 256;

const median = (values) => {
  const sorted = Float32Array.from(values).sort();
  return sorted.length ? sorted[sorted.length >> 1] : 0;
};

export function readTones(image, face) {
  const canvas = document.createElement("canvas");
  canvas.width = SIDE;
  canvas.height = SIDE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, SIDE, SIDE);
  const { data } = ctx.getImageData(0, 0, SIDE, SIDE);
  const at = (x, y) => {
    const i = (Math.min(SIDE - 1, Math.max(0, Math.round(y))) * SIDE + Math.min(SIDE - 1, Math.max(0, Math.round(x)))) * 4;
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
  };
  const sx = SIDE / face.width;
  const sy = SIDE / face.height;

  // The background is the middle value along the picture's edge, a little way
  // in: a median, so hair that leaves the frame, a rounded corner or a caption
  // in one corner does not tint it.
  const ring = [[], [], []];
  const inset = Math.round(SIDE * 0.04);
  for (let k = inset; k < SIDE - inset; k += 2) {
    for (const [x, y] of [[k, inset], [k, SIDE - 1 - inset], [inset, k], [SIDE - 1 - inset, k]]) {
      const c = at(x, y);
      for (let ch = 0; ch < 3; ch++) ring[ch].push(c[ch]);
    }
  }
  const background = ring.map(median);

  // The lips' colour is what the mouth's inside is mixed from: flesh in this
  // photo's light, whatever that light is.
  const lips = [0, 0, 0];
  for (let k = 0; k < LIPS_OUTER.length; k++) {
    const o = LIPS_OUTER[k];
    const i = LIPS_INNER[k % LIPS_INNER.length];
    // A third of the way in from the outer edge, where the lip is surely lip.
    const x = (face.rest[o * 2] * 2 + face.rest[i * 2]) / 3;
    const y = (face.rest[o * 2 + 1] * 2 + face.rest[i * 2 + 1]) / 3;
    const c = at(x * sx, y * sy);
    for (let ch = 0; ch < 3; ch++) lips[ch] += c[ch] / LIPS_OUTER.length;
  }

  // How brightly the face is lit, from its brightest tenth: teeth are as
  // bright as a highlight on the skin, not as bright as the skin, which is
  // any colour.
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of FACE_OVAL) {
    minX = Math.min(minX, face.rest[p * 2] * sx);
    maxX = Math.max(maxX, face.rest[p * 2] * sx);
    minY = Math.min(minY, face.rest[p * 2 + 1] * sy);
    maxY = Math.max(maxY, face.rest[p * 2 + 1] * sy);
  }
  const lumas = [];
  const cast = [0, 0, 0];
  for (let y = Math.ceil(minY); y < maxY; y += 2) {
    for (let x = Math.ceil(minX); x < maxX; x += 2) {
      const c = at(x, y);
      lumas.push(0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
      for (let ch = 0; ch < 3; ch++) cast[ch] += c[ch];
    }
  }
  lumas.sort((a, b) => a - b);
  const bright = lumas.length ? lumas[Math.floor(lumas.length * 0.9)] : 0.7;
  const light = Math.min(1.04, Math.max(0.62, 0.5 + 0.62 * bright));
  // Enamel, leaning a little toward the colour of the light on the face.
  const mean = Math.max(1e-3, (cast[0] + cast[1] + cast[2]) / 3);
  const teeth = [0.95, 0.93, 0.88].map((v, ch) => v * light * (0.92 + 0.08 * (cast[ch] / mean)));

  return { background, flesh: lips, teeth };
}

function pixelsOf(image, side) {
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, side, side);
  const { data } = ctx.getImageData(0, 0, side, side);
  return (u, v) => {
    const x = Math.min(side - 1, Math.max(0, Math.round(u * side)));
    const y = Math.min(side - 1, Math.max(0, Math.round(v * side)));
    const i = (y * side + x) * 4;
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
  };
}

/**
 * What brings a key image's light to the portrait's. Two photographs of one
 * face are never lit quite alike, and where one is faded into the other the
 * difference shows as a patch. The skin is compared where the key fades out,
 * which is the same skin in both, and the key is scaled to match, a channel
 * at a time. A large difference is not corrected all the way: past a third,
 * the pictures were not taken together and no one number mends that.
 */
export function toneGain(portrait, face, keyImage, key) {
  const a = pixelsOf(portrait, 512);
  const b = pixelsOf(keyImage, 512);
  const ours = [0, 0, 0];
  const theirs = [0, 0, 0];
  let n = 0;
  for (const layer of key.layers) {
    for (let v = 0; v < layer.mask.length; v++) {
      const m = layer.mask[v];
      if (!(m > 0.08 && m < 0.7)) continue;
      const p = a(face.uv[v * 2], face.uv[v * 2 + 1]);
      const q = b(key.uv[v * 2], key.uv[v * 2 + 1]);
      for (let ch = 0; ch < 3; ch++) {
        ours[ch] += p[ch];
        theirs[ch] += q[ch];
      }
      n++;
    }
  }
  if (n < 6) return [1, 1, 1];
  return ours.map((sum, ch) => Math.min(1.33, Math.max(0.75, sum / Math.max(1e-3, theirs[ch]))));
}
