// Landmarks put right by hand.
//
// The model that finds a face places 478 points and is sometimes wrong
// about a few of them: a lip corner inside a shadow, an eyelid under a
// fringe, a jaw line under a beard. Everything the face does is built on
// those points, so a person can move them. A point is never moved alone
// unless asked: its neighbours come with it, less the further they are, the
// way pulling on skin moves the skin round it. That keeps the mesh from
// folding and makes one drag do the work of twenty.
//
// Positions in and out are the model's own form: `{ x, y, z }` with x and y
// as shares of the picture.

import * as R from "./regions.js";

/** How far a pull is felt, in eye distances, unless the person says otherwise. */
export const DEFAULT_REACH = 0.18;
export const MAX_REACH = 1;

/**
 * The parts of a face a person looks at one at a time. `points: null` is
 * every landmark.
 */
export const ADJUST_PARTS = Object.freeze({
  all: { label: "Whole face", points: null },
  eyes: { label: "Eyes", points: [...R.EYE_R, ...R.EYE_L, R.IRIS_R.center, ...R.IRIS_R.rim, R.IRIS_L.center, ...R.IRIS_L.rim] },
  brows: { label: "Brows", points: [...R.BROW_R, ...R.BROW_L] },
  mouth: { label: "Mouth", points: [...R.LIPS_OUTER, ...R.LIPS_INNER] },
  nose: { label: "Nose", points: [...R.NOSE_BRIDGE, ...R.NOSE_BASE, R.NOSE_TIP] },
  outline: { label: "Outline", points: [...R.FACE_OVAL] },
});

/** The distance between the eyes in this picture, in its own pixels. */
export function eyeDistance(landmarks, width, height) {
  const mid = (pair) => [((landmarks[pair[0]].x + landmarks[pair[1]].x) / 2) * width, ((landmarks[pair[0]].y + landmarks[pair[1]].y) / 2) * height];
  const r = mid(R.EYE_CORNERS_R);
  const l = mid(R.EYE_CORNERS_L);
  return Math.max(1, Math.hypot(l[0] - r[0], l[1] - r[1]));
}

/**
 * The landmarks with point `index` moved by (dx, dy) pixels of the picture
 * and its neighbours carried along. A new list: what was given is untouched,
 * so a drag can be worked out from where it began on every move, and a
 * point dragged out and back ends exactly where it started.
 *
 * @param reach how far the pull is felt, in eye distances; 0 moves the one point
 */
export function moveLandmark(landmarks, width, height, index, dx, dy, reach = DEFAULT_REACH) {
  if (!(index >= 0 && index < landmarks.length)) return landmarks;
  const radius = Math.min(MAX_REACH, Math.max(0, reach)) * eyeDistance(landmarks, width, height);
  const at = landmarks[index];
  const inside = (v) => Math.min(1, Math.max(0, v));
  return landmarks.map((p, i) => {
    let pull = i === index ? 1 : 0;
    if (i !== index && radius > 0) {
      const d = Math.hypot((p.x - at.x) * width, (p.y - at.y) * height) / radius;
      // Full at the point, nothing at the edge, and no crease at either.
      if (d < 1) pull = (1 - d * d) ** 2;
    }
    if (pull === 0) return p;
    // Held inside the picture: a point off its edge has no skin to draw.
    return { x: inside(p.x + (dx * pull) / width), y: inside(p.y + (dy * pull) / height), z: p.z };
  });
}

/**
 * The landmark nearest a place in the picture, or -1 when none is within
 * `within` pixels.
 * @param among the points that may be picked; null is all of them
 */
export function nearestLandmark(landmarks, width, height, x, y, within, among = null) {
  let best = -1;
  let bestD = within;
  const look = (i) => {
    const d = Math.hypot(landmarks[i].x * width - x, landmarks[i].y * height - y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  };
  if (among) for (const i of among) look(i);
  else for (let i = 0; i < landmarks.length; i++) look(i);
  return best;
}

/** The box round some landmarks, in the picture's pixels. */
export function boundsOf(landmarks, width, height, points = null) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const take = (i) => {
    minX = Math.min(minX, landmarks[i].x * width);
    maxX = Math.max(maxX, landmarks[i].x * width);
    minY = Math.min(minY, landmarks[i].y * height);
    maxY = Math.max(maxY, landmarks[i].y * height);
  };
  if (points) for (const i of points) take(i);
  else for (let i = 0; i < landmarks.length; i++) take(i);
  return { minX, minY, maxX, maxY };
}

/**
 * How many landmarks are not where `found` has them.
 * @param within the difference that still counts as the same place, as a
 *   share of the picture. A saved face keeps its points to five places, so
 *   the default is wider than that rounding and far narrower than a pixel.
 */
export function movedCount(landmarks, found, within = 2e-5) {
  let n = 0;
  for (let i = 0; i < landmarks.length; i++) {
    if (Math.abs(landmarks[i].x - found[i].x) > within || Math.abs(landmarks[i].y - found[i].y) > within) n++;
  }
  return n;
}

/**
 * How many triangles of a face's skin have turned over between two builds
 * of it (`buildFace` of the points before and after). A point dragged past
 * its neighbour does this, and a turned-over triangle is drawn as a tear.
 * Slivers are passed over: which way a triangle of no area faces is noise.
 */
export function foldedTriangles(before, after) {
  const t = before.triangles;
  if (after.rest.length !== before.rest.length) return 0;
  const least = (before.width * before.height) / 40000;
  const area = (p, k) => {
    const a = t[k * 3] * 2;
    const b = t[k * 3 + 1] * 2;
    const c = t[k * 3 + 2] * 2;
    return (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1]);
  };
  let n = 0;
  for (let k = 0; k < t.length / 3; k++) {
    const was = area(before.rest, k);
    if (Math.abs(was) < least) continue;
    if (Math.sign(area(after.rest, k)) !== Math.sign(was)) n++;
  }
  return n;
}
