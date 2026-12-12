// Key images: more photographs of the same face, each doing one thing (the
// mouth saying "ah", the eyes shut), which the moving face borrows from.
//
// One photograph of closed lips holds no teeth, and one of open eyes holds no
// eyelid. A key image has them. Each is lined up with the first photograph by
// the parts of a face that do not move (eye corners, the bridge of the nose,
// the temples), and then gives three things:
//
//   where the face's points really go for that shape, which corrects the
//   rig's guess as the face nears the shape;
//   its own picture of the skin round the part, faded in over the first
//   photograph by how near the face is to the shape;
//   for a mouth, the inside: the teeth and the tongue, shown behind the lips
//   whenever they part.
//
// At rest every weight is zero, so the first photograph still comes back
// exactly. At a key's own shape the face is that key's photograph.

import * as R from "./regions.js";
import { smoothstep } from "./pulse.js";
import { VISEMES } from "./visemes.js";
import { shapeFace } from "./face.js";

const mouthShape = ([mouthOpen, smile, pucker, lipUp]) => ({ mouthOpen, smile, pucker, lipUp });

/**
 * What a key image may be, by the name its file is given. `at` is the
 * controls the face has in that picture; `inside` says the picture shows the
 * inside of the mouth; `reach` is how far from the part, in eye distances,
 * the picture is still used.
 *
 * The mouth shapes are the ones speech asks for, so a mouth that says "ah"
 * arrives at the photograph of "ah".
 */
export const KEY_ROLES = Object.freeze({
  "mouth-ah": { part: "mouth", label: "Mouth open, \"ah\"", at: mouthShape(VISEMES.aa), inside: true, reach: 0.34 },
  "mouth-ee": { part: "mouth", label: "Teeth together, \"ee\"", at: mouthShape(VISEMES.I), inside: true, reach: 0.34 },
  "mouth-oo": { part: "mouth", label: "Lips rounded, \"oo\"", at: mouthShape(VISEMES.U), inside: true, reach: 0.34 },
  "mouth-mm": { part: "mouth", label: "Lips pressed together", at: mouthShape(VISEMES.PP), inside: false, reach: 0.3 },
  "mouth-ff": { part: "mouth", label: "Lower lip under the teeth", at: mouthShape(VISEMES.FF), inside: true, reach: 0.3 },
  smile: { part: "mouth", label: "Smile, mouth closed", at: { mouthOpen: 0, smile: 0.8, pucker: 0, lipUp: 0 }, inside: false, reach: 0.6 },
  "smile-teeth": { part: "mouth", label: "Smile, teeth showing", at: { mouthOpen: 0.3, smile: 1, pucker: 0, lipUp: 0.8 }, inside: true, reach: 0.6 },
  "eyes-closed": { part: "eyes", label: "Eyes closed", at: { blinkL: 1, blinkR: 1 }, level: 1, reach: 0.22 },
  "eyes-half": { part: "eyes", label: "Eyes half closed", at: { blinkL: 0.5, blinkR: 0.5 }, level: 0.5, reach: 0.22 },
  "brows-up": { part: "brows", label: "Brows raised", at: { browL: 1, browR: 1 }, level: 1, reach: 0.28 },
  "brows-down": { part: "brows", label: "Brows drawn together", at: { browL: -1, browR: -1 }, level: -1, reach: 0.28 },
});

/** The role a file's name asks for: "mouth-ah.png", "Mouth_Ah (2).jpg". */
export function roleOfName(name) {
  const base = String(name ?? "").toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[\s_]+/g, "-").replace(/-?\(\d+\)$/, "");
  if (base === "neutral") return "neutral";
  return Object.hasOwn(KEY_ROLES, base) ? base : null;
}

// The points of a face that stay where they are whatever it is doing.
const STILL = [33, 133, 362, 263, 168, 6, 197, 195, 5, 10, 234, 454, 127, 356];
// How far a face's still points may be from where the first photograph has
// them, in eye distances, before the picture is refused. Measured on two
// faces: a head turned ten degrees or nodded fifteen is past this, one
// turned five is inside it. It is a check of the angle and no more: another
// person looking straight at the camera fits as well as the same person
// turned eight degrees, so it cannot tell whose face it is.
export const MISFIT = 0.075;
/** Past this a picture is used, and said to be a loose fit. */
export const LOOSE_FIT = 0.045;

// A mouth shape as a point in the space the controls span. The upper lip
// counts for less: it goes with every vowel and tells few of them apart.
const MOUTH_AXES = [["mouthOpen", 1], ["smile", 1], ["pucker", 1], ["lipUp", 0.5]];
// How far off a shape's own line a mouth may be and still borrow from it.
const OFF_LINE = 0.6;
// Where in the open mouth the upper teeth's picture ends and the lower
// teeth's begins, as shares of the gap between the lips.
const INSIDE = { from: 0.3, upTo: 0.42, gone: 0.58, above: 0.16, below: 0.18, beside: 0.2 };

/**
 * The move that lays one set of points on another: turn, scale and shift,
 * and no more, so a face is never squeezed to fit.
 * @returns [a, b, tx, ty] for x' = a x - b y + tx, y' = b x + a y + ty
 */
function fit(from, to) {
  const n = from.length;
  let fx = 0;
  let fy = 0;
  let tx = 0;
  let ty = 0;
  for (let i = 0; i < n; i++) {
    fx += from[i][0] / n;
    fy += from[i][1] / n;
    tx += to[i][0] / n;
    ty += to[i][1] / n;
  }
  let re = 0;
  let im = 0;
  let size = 0;
  for (let i = 0; i < n; i++) {
    const px = from[i][0] - fx;
    const py = from[i][1] - fy;
    const qx = to[i][0] - tx;
    const qy = to[i][1] - ty;
    re += px * qx + py * qy;
    im += px * qy - py * qx;
    size += px * px + py * py;
  }
  const a = re / size;
  const b = im / size;
  return [a, b, tx - (a * fx - b * fy), ty - (b * fx + a * fy)];
}

const put = ([a, b, tx, ty], x, y) => [a * x - b * y + tx, b * x + a * y + ty];
const back = ([a, b, tx, ty], x, y) => {
  const d = a * a + b * b;
  const dx = x - tx;
  const dy = y - ty;
  return [(a * dx + b * dy) / d, (-b * dx + a * dy) / d];
};

/**
 * One key image made ready.
 * @param face the first photograph's face, from buildFace
 * @param landmarks the key image's 478 points, x and y in 0..1 of that picture
 */
export function buildKey(face, role, landmarks, width, height) {
  const spec = KEY_ROLES[role];
  if (!spec) throw new Error(`"${role}" is not a kind of key image.`);
  if (!Array.isArray(landmarks) || landmarks.length < R.LANDMARKS) {
    throw new Error(`A key image needs ${R.LANDMARKS} landmarks; this has ${landmarks?.length ?? 0}.`);
  }
  const n = face.count;
  const X = (i) => face.local[i * 3];
  const Y = (i) => face.local[i * 3 + 1];
  const toLocal = fit(
    STILL.map((i) => [landmarks[i].x * width, landmarks[i].y * height]),
    STILL.map((i) => [X(i), Y(i)]),
  );
  let off = 0;
  for (const i of STILL) {
    const [x, y] = put(toLocal, landmarks[i].x * width, landmarks[i].y * height);
    off += Math.hypot(x - X(i), y - Y(i)) / STILL.length;
  }
  if (!(off < MISFIT)) {
    throw new Error("This picture does not line up with the portrait: the head is turned or tilted differently in it.");
  }

  // Where the key has each of the face's points, in the portrait's own frame.
  const at = new Float32Array(R.LANDMARKS * 2);
  for (let i = 0; i < R.LANDMARKS; i++) {
    const [x, y] = put(toLocal, landmarks[i].x * width, landmarks[i].y * height);
    at[i * 2] = x;
    at[i * 2 + 1] = y;
  }
  const uvOf = (x, y) => {
    const [px, py] = back(toLocal, x, y);
    return [px / width, py / height];
  };
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [u, v] = i < R.LANDMARKS ? [landmarks[i].x, landmarks[i].y] : uvOf(X(i), Y(i));
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }

  // Where the rig alone puts the face for this shape: the key says where it
  // really goes, and the difference is what the key adds.
  const guess = shapeFace(face, spec.at, new Float32Array(n * 2));
  const near = (v, points) => {
    let d = Infinity;
    for (const p of points) d = Math.min(d, Math.hypot(X(v) - X(p), Y(v) - Y(p)));
    return d;
  };
  const layer = (side, points, inner) => {
    const mask = new Float32Array(n);
    const alpha = new Float32Array(n);
    const dx = new Float32Array(n);
    const dy = new Float32Array(n);
    for (let v = 0; v < R.MESH_LANDMARKS; v++) {
      const m = 1 - smoothstep((near(v, points) - inner) / spec.reach);
      if (m <= 0) continue;
      mask[v] = m;
      // The lips' inner edge stays soft in a key's picture as in the first.
      alpha[v] = m * (1 - 0.8 * face.soft[v]);
      dx[v] = m * (at[v * 2] - guess[v * 2]);
      dy[v] = m * (at[v * 2 + 1] - guess[v * 2 + 1]);
    }
    return { side, mask, alpha, dx, dy };
  };

  const key = { role, part: spec.part, spec, width, height, uv, off, layers: [], fill: null, inside: null, gain: [1, 1, 1] };
  if (spec.part === "mouth") {
    key.layers.push(layer("both", [...R.LIPS_OUTER, ...R.LIPS_INNER], 0.05));
    key.shape = MOUTH_AXES.map(([name, weight]) => (spec.at[name] ?? 0) * weight);
    if (spec.inside) key.inside = insideOf(face, at, uvOf);
  } else if (spec.part === "eyes") {
    key.layers.push(layer("R", R.EYE_R, 0.04), layer("L", R.EYE_L, 0.04));
    // A shut eye in a photograph still has a sliver between the two rows of
    // lid points, where the lashes are. These triangles carry the key's own
    // picture across it; with them left out the open eye showed through.
    key.fill = Uint16Array.from([R.LID_PAIRS_R, R.LID_PAIRS_L].flatMap((pairs) => {
      const corners = pairs === R.LID_PAIRS_R ? R.EYE_CORNERS_R : R.EYE_CORNERS_L;
      const out = [];
      for (let i = 0; i + 1 < pairs.length; i++) {
        const [u0, l0] = pairs[i];
        const [u1, l1] = pairs[i + 1];
        out.push(u0, u1, l1, u0, l1, l0);
      }
      const [first, last] = [pairs[0], pairs[pairs.length - 1]];
      const outer = corners.find((c) => near(c, [first[0]]) < near(c, [last[0]])) ?? corners[0];
      const inner = corners.find((c) => c !== outer) ?? corners[1];
      out.push(outer, first[0], first[1], last[0], inner, last[1]);
      return out;
    }));
  } else {
    key.layers.push(layer("R", R.BROW_R, 0.05), layer("L", R.BROW_L, 0.05));
  }
  return key;
}

/**
 * The inside of the mouth as a key's picture has it, in two pieces. The
 * upper teeth are fixed to the skull and the lower teeth to the jaw, so the
 * top of the picture stays with the head and the bottom goes with the lower
 * lip: a mouth half as open as the photograph's shows the same upper teeth
 * and brings the lower ones up behind them. One stretched picture would
 * squash the teeth as the mouth shut.
 */
function insideOf(face, at, uvOf) {
  const up = [at[R.LIP_TOP * 2], at[R.LIP_TOP * 2 + 1]];
  const low = [at[R.LIP_BOTTOM * 2], at[R.LIP_BOTTOM * 2 + 1]];
  const gap = Math.max(0.02, low[1] - up[1]);
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const i of R.LIPS_INNER) {
    x0 = Math.min(x0, at[i * 2]);
    x1 = Math.max(x1, at[i * 2]);
  }
  const beside = INSIDE.beside * (x1 - x0);
  x0 -= beside;
  x1 += beside;
  const rows = [
    // skull: opaque over the upper teeth, gone below their edge
    [up[1] - INSIDE.above, 1], [up[1] + INSIDE.upTo * gap, 1], [up[1] + INSIDE.gone * gap, 0],
    // jaw: nothing above the lower teeth's own part of the picture
    [up[1] + INSIDE.from * gap, 0], [up[1] + INSIDE.upTo * gap, 1], [low[1] + INSIDE.below, 1],
  ];
  const local = new Float32Array(12 * 2);
  const uv = new Float32Array(12 * 2);
  const alpha = new Float32Array(12);
  rows.forEach(([y, a], r) => {
    [x0, x1].forEach((x, c) => {
      const k = r * 2 + c;
      local.set([x, y], k * 2);
      uv.set(uvOf(x, y), k * 2);
      alpha[k] = a;
    });
  });
  const quad = (r) => [r * 2, r * 2 + 1, r * 2 + 3, r * 2, r * 2 + 3, r * 2 + 2];
  return {
    local,
    uv,
    alpha,
    // The jaw's piece first: the skull's is drawn over it.
    triangles: Uint16Array.from([...quad(3), ...quad(4), ...quad(0), ...quad(1)]),
    z: face.mouth.local[2],
    // Where the key has the lower lip, which the jaw's piece is hung from.
    jaw: low,
    gap,
  };
}

/** Give a face its key images. An empty list takes them away. */
export function attachKeys(face, keys) {
  face.keys = keys.filter(Boolean);
  return face;
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * How much of each key the face borrows for these controls.
 *
 * A mouth borrows from a shape by how far along the way to it the mouth is,
 * less the further off that way it is; where two shapes both claim it, the
 * nearer takes nearly all, so at a key's own shape the face is that key and
 * no blend of two.
 * @returns for each key, one weight for each of its layers
 */
export function keyWeights(keys, p, out = keys.map((k) => new Float32Array(k.layers.length))) {
  const m = MOUTH_AXES.map(([name, weight]) => (p[name] ?? 0) * weight);
  let total = 0;
  const raw = keys.map((key, i) => {
    out[i].fill(0);
    if (key.part !== "mouth") return 0;
    const r = key.shape;
    const size = r.reduce((s, x) => s + x * x, 0);
    if (!(size > 1e-6)) return 0;
    const t = clamp01(m.reduce((s, x, a) => s + x * r[a], 0) / size);
    const away = Math.hypot(...m.map((x, a) => x - t * r[a]));
    const w = t * Math.max(0, 1 - away / OFF_LINE);
    total += w ** 3;
    return w;
  });
  keys.forEach((key, i) => {
    if (key.part === "mouth") {
      out[i][0] = total > 0 ? raw[i] * (raw[i] ** 3 / total) : 0;
      return;
    }
    key.layers.forEach((layer, l) => {
      if (key.part === "eyes") {
        const b = clamp01(layer.side === "R" ? p.blinkR ?? 0 : p.blinkL ?? 0);
        const half = keys.some((k) => k.role === "eyes-half");
        if (key.spec.level === 1) out[i][l] = half ? clamp01((b - 0.5) / 0.5) : b;
        else out[i][l] = keys.some((k) => k.role === "eyes-closed") ? clamp01(1 - Math.abs(b - 0.5) / 0.5) : clamp01(b / 0.5);
      } else {
        const b = layer.side === "R" ? p.browR ?? 0 : p.browL ?? 0;
        out[i][l] = clamp01(b * key.spec.level);
      }
    });
  });
  return out;
}

/**
 * Whose picture of the inside of the mouth is shown, as shares that add up
 * to one: the mouth is never shown no inside for being between two shapes.
 */
export function insideShares(keys, p, out = new Float32Array(keys.length)) {
  const m = MOUTH_AXES.map(([name, weight]) => (p[name] ?? 0) * weight);
  let total = 0;
  keys.forEach((key, i) => {
    out[i] = 0;
    if (!key.inside) return;
    const d = Math.hypot(...m.map((x, a) => x - key.shape[a]));
    // Steeply: at a key's own shape the inside is that key's photograph.
    out[i] = 1 / (0.01 + d * d) ** 2;
    total += out[i];
  });
  if (total > 0) for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}
