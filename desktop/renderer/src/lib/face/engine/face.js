// A face made ready to move: its landmarks in the face's own coordinates, a
// mesh over the whole picture, and the fields that move the mesh.
//
// Everything is measured in the face's own frame, as SYSTMS-Pose does it: the
// origin is midway between the eyes, x runs along the line through them, and
// the unit is the distance between them. A face of any size, anywhere in the
// picture, tilted or not, then takes the same numbers.
//
// The mesh has three parts. The face itself is MediaPipe's tessellation,
// whose eyes and mouth are open. Round it, rings carry the hair and the
// background out to the picture's edge, which is pinned. Under it lie two
// patches for the eyeballs and one for the inside of the mouth, which show
// through the openings: a lid closes by sliding skin over the eye, where one
// stretched sheet would squash the eye flat.

import { FACE_TRIANGLES } from "./tessellation.js";
import * as R from "./regions.js";
import { smoothstep } from "./pulse.js";
import { insideShares, keyWeights } from "./keys.js";

// The head turn's camera and pivot, in eye distances. SYSTMS-Pose's numbers:
// a pivot at the top of the neck, a little ahead of the ears.
export const HEAD = { pivotX: 0, pivotY: 0.25, pivotZ: 0.28, zRef: 0.9, fCam: 7 };

// How far the lower lip drops, in eye distances, at mouthOpen = 1.
export const MOUTH_OPEN_REACH = 0.36;

const RING = R.FACE_OVAL.length;
// How far, in eye distances, a point beside the face travels at the end of a
// turn: what the surround has to have room for. A turn swings a point
// further the further out it is.
const travel = (r) => Math.max(0.6, 0.4 * r);
// The surround is a flat sheet just behind the edge of the face.
const RING_Z = 0.05;
const EYE_GRID = [17, 13];
// The painted mouth's rectangle: across in half mouth-widths, up and down
// from the upper lip in eye distances.
const MOUTH_SPAN = 1.6;
const MOUTH_ABOVE = 0.24;
const MOUTH_BELOW = 0.9;

/**
 * @param landmarks 478 points as MediaPipe gives them: x and y in 0..1 of the
 *   picture, z on the scale of x with smaller meaning nearer.
 */
export function buildFace(landmarks, width, height) {
  if (!Array.isArray(landmarks) || landmarks.length < R.LANDMARKS) {
    throw new Error(`A face needs ${R.LANDMARKS} landmarks; this has ${landmarks?.length ?? 0}.`);
  }
  const px = (i) => [landmarks[i].x * width, landmarks[i].y * height];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const right = mid(px(R.EYE_CORNERS_R[0]), px(R.EYE_CORNERS_R[1]));
  const left = mid(px(R.EYE_CORNERS_L[0]), px(R.EYE_CORNERS_L[1]));
  const iod = Math.hypot(left[0] - right[0], left[1] - right[1]);
  if (!(iod > 4)) throw new Error("The eyes are too close together to measure this face.");
  const frame = {
    ox: (left[0] + right[0]) / 2,
    oy: (left[1] + right[1]) / 2,
    ax: (left[0] - right[0]) / iod,
    ay: (left[1] - right[1]) / iod,
    iod,
  };
  const toLocal = (p) => {
    const dx = p[0] - frame.ox;
    const dy = p[1] - frame.oy;
    return [(dx * frame.ax + dy * frame.ay) / iod, (-dx * frame.ay + dy * frame.ax) / iod];
  };
  const toPixel = (x, y) => [
    frame.ox + iod * (x * frame.ax - y * frame.ay),
    frame.oy + iod * (x * frame.ay + y * frame.ax),
  ];

  // --- the vertices: landmarks, then three rings, then the picture's corners
  const local = [];
  const follow = [];
  const skin = [];
  const zTemple = (landmarks[R.TEMPLES[0]].z + landmarks[R.TEMPLES[1]].z) / 2;
  for (let i = 0; i < R.LANDMARKS; i++) {
    const [x, y] = toLocal(px(i));
    local.push(x, y, (-(landmarks[i].z - zTemple) * width) / iod);
    follow.push(1);
    skin.push(1);
  }

  const cx = 0;
  const cy = 0.3;
  const [cpx, cpy] = toPixel(cx, cy);
  const rings = [[], [], []];
  const ringFollow = [];
  const sides = [];
  for (const index of R.FACE_OVAL) {
    const dx = local[index * 3] - cx;
    const dy = local[index * 3 + 1] - cy;
    const len = Math.hypot(dx, dy) || 1e-6;
    const ux = dx / len;
    const uy = dy / len;
    // How far along this ray the picture ends, and on which side.
    const [ex, ey] = toPixel(cx + ux, cy + uy);
    const vx = ex - cpx;
    const vy = ey - cpy;
    let edge = Infinity;
    let side = -1;
    const hits = [vy < 0 ? -cpy / vy : Infinity, vx > 0 ? (width - cpx) / vx : Infinity, vy > 0 ? (height - cpy) / vy : Infinity, vx < 0 ? -cpx / vx : Infinity];
    hits.forEach((t, s) => {
      if (t > 0 && t < edge) {
        edge = t;
        side = s;
      }
    });
    if (!Number.isFinite(edge)) edge = len * 3;
    // Hair stands above a face more than a neck hangs below it.
    const up = Math.max(0, -uy);
    const room = Math.max(0.06, edge - len);
    const r1 = Math.min(len * (1.28 + 0.5 * up), len + room * 0.4);
    const r2 = Math.max(r1 + 0.02, Math.min(len * (1.75 + 0.9 * up), len + room * 0.75));
    const r3 = Math.max(r2 + 0.02, edge);
    rings[0].push([cx + ux * r1, cy + uy * r1]);
    rings[1].push([cx + ux * r2, cy + uy * r2]);
    rings[2].push([cx + ux * r3, cy + uy * r3]);
    sides.push(r3 === edge ? side : -1);
    // What is round the face goes with the head as far as there is room for
    // it to go. In a picture cropped close the rings are a few pixels apart,
    // and hair that followed the head all the way was pushed through the
    // ring outside it and out of the picture.
    const f2 = Math.min(0.5, (r3 - r2) / (1.2 * travel(r2)));
    const f1 = Math.min(1, f2 + (r2 - r1) / (1.2 * travel(r1)));
    ringFollow.push([f1, f2, 0]);
  }
  const ringStart = [];
  const ringSkin = [0.5, 0, 0];
  rings.forEach((ring, r) => {
    ringStart.push(local.length / 3);
    ring.forEach(([x, y], k) => {
      local.push(x, y, RING_Z);
      follow.push(ringFollow[k][r]);
      skin.push(ringSkin[r]);
    });
  });

  const triangles = Array.from(FACE_TRIANGLES);
  const band = (inner, outer) => {
    for (let i = 0; i < RING; i++) {
      const j = (i + 1) % RING;
      triangles.push(inner(i), inner(j), outer(j), inner(i), outer(j), outer(i));
    }
  };
  band((i) => R.FACE_OVAL[i], (i) => ringStart[0] + i);
  band((i) => ringStart[0] + i, (i) => ringStart[1] + i);
  band((i) => ringStart[1] + i, (i) => ringStart[2] + i);

  // Two neighbours on the edge that sit on different sides leave the corner
  // between them uncovered; one more triangle each closes the picture.
  const cornerOf = { "0,1": [width, 0], "1,2": [width, height], "2,3": [0, height], "0,3": [0, 0] };
  for (let i = 0; i < RING; i++) {
    const j = (i + 1) % RING;
    const a = sides[i];
    const b = sides[j];
    if (a < 0 || b < 0 || a === b) continue;
    const corner = cornerOf[`${Math.min(a, b)},${Math.max(a, b)}`];
    if (!corner) continue;
    const [x, y] = toLocal(corner);
    const at = local.length / 3;
    local.push(x, y, RING_Z);
    follow.push(0);
    skin.push(0);
    triangles.push(ringStart[2] + i, at, ringStart[2] + j);
  }

  // The surround's triangles are wound like the face's own, which is what
  // lets whatever draws the mesh drop a triangle that has turned its back.
  for (let t = FACE_TRIANGLES.length; t < triangles.length; t += 3) {
    const [a, b, c] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    const area = (local[b * 3] - local[a * 3]) * (local[c * 3 + 1] - local[a * 3 + 1]) - (local[c * 3] - local[a * 3]) * (local[b * 3 + 1] - local[a * 3 + 1]);
    if (area > 0) {
      triangles[t + 1] = c;
      triangles[t + 2] = b;
    }
  }

  const count = local.length / 3;
  const face = {
    width,
    height,
    frame,
    count,
    local: Float32Array.from(local),
    follow: Float32Array.from(follow),
    skin: Float32Array.from(skin),
    triangles: Uint16Array.from(triangles),
    uv: new Float32Array(count * 2),
    rest: new Float32Array(count * 2),
  };
  for (let i = 0; i < count; i++) {
    const [x, y] = toPixel(face.local[i * 3], face.local[i * 3 + 1]);
    face.rest[i * 2] = x;
    face.rest[i * 2 + 1] = y;
    face.uv[i * 2] = x / width;
    face.uv[i * 2 + 1] = y / height;
  }
  // The lips' inner edge, which is drawn soft once the mouth opens: a mesh
  // ends in a clean line, and lips against the dark of a mouth do not.
  face.soft = new Float32Array(count);
  for (const i of R.LIPS_INNER) face.soft[i] = 1;
  face.eyes = { R: eyePatch(face, R.EYE_R, R.IRIS_R), L: eyePatch(face, R.EYE_L, R.IRIS_L) };
  face.mouth = mouthPatch(face);
  face.rig = buildRig(face);
  return face;
}

/** A grid under one eye: the eyeball, which the iris slides across. */
function eyePatch(face, ring, iris) {
  const X = (i) => face.local[i * 3];
  const Y = (i) => face.local[i * 3 + 1];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const i of ring) {
    minX = Math.min(minX, X(i));
    maxX = Math.max(maxX, X(i));
    minY = Math.min(minY, Y(i));
    maxY = Math.max(maxY, Y(i));
  }
  const w = maxX - minX;
  const h = Math.max(0.04, maxY - minY);
  const cx = X(iris.center);
  const cy = Y(iris.center);
  let radius = 0;
  for (const i of iris.rim) radius += Math.hypot(X(i) - cx, Y(i) - cy) / iris.rim.length;
  radius = Math.max(0.04, radius);
  // The patch covers the whole opening with room to spare, wherever in it
  // the iris is: in a photo of somebody looking aside the iris is at one
  // end, and a patch laid round the iris left the other end of the eye bare.
  const x0 = Math.min(minX - 0.25 * w, cx - 2.6 * radius);
  const x1 = Math.max(maxX + 0.25 * w, cx + 2.6 * radius);
  const y0 = Math.min(minY - 0.5 * h, cy - 2.2 * radius) - 0.02;
  const y1 = Math.max(maxY + 0.5 * h, cy + 2.2 * radius) + 0.02;
  // The iris moves whole; the white round it stretches, and the patch's own
  // edge does not move at all, so nothing can slide out from under the lid.
  const reach = Math.min(cx - x0, x1 - cx, cy - y0, y1 - cy) * 0.98;
  const [nx, ny] = EYE_GRID;
  const n = nx * ny;
  const patch = {
    count: n,
    local: new Float32Array(n * 3),
    uv: new Float32Array(n * 2),
    fall: new Float32Array(n),
    triangles: new Uint16Array((nx - 1) * (ny - 1) * 6),
    width: w,
    height: h,
    centre: [cx, cy],
    radius,
    iris,
  };
  const z = face.local[iris.center * 3 + 2];
  const f = face.frame;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = x0 + ((x1 - x0) * i) / (nx - 1);
      const y = y0 + ((y1 - y0) * j) / (ny - 1);
      patch.local.set([x, y, z], k * 3);
      patch.uv[k * 2] = (f.ox + f.iod * (x * f.ax - y * f.ay)) / face.width;
      patch.uv[k * 2 + 1] = (f.oy + f.iod * (x * f.ay + y * f.ax)) / face.height;
      const d = Math.hypot(x - cx, y - cy);
      patch.fall[k] = 1 - smoothstep((d - 1.1 * radius) / Math.max(1e-4, reach - 1.1 * radius));
    }
  }
  let t = 0;
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      patch.triangles.set([k, k + 1, k + nx + 1, k, k + nx + 1, k + nx], t);
      t += 6;
    }
  }
  return patch;
}

/** One rectangle behind the lips, which the inside of the mouth is painted on. */
function mouthPatch(face) {
  const X = (i) => face.local[i * 3];
  const Y = (i) => face.local[i * 3 + 1];
  const Z = (i) => face.local[i * 3 + 2];
  const rc = R.MOUTH_CORNERS.right[1];
  const lc = R.MOUTH_CORNERS.left[1];
  const xc = (X(rc) + X(lc)) / 2;
  const half = Math.max(0.05, Math.abs(X(lc) - X(rc)) / 2);
  const top = Y(R.LIP_TOP);
  const z = (Z(R.LIP_TOP) + Z(R.LIP_BOTTOM)) / 2 - 0.12;
  // Wider and taller than any mouth this rig can make: a smile carries the
  // corners out and a lifted lip uncovers what is above the teeth, and where
  // the painting stopped short the background showed through the face.
  const x0 = xc - half * MOUTH_SPAN;
  const x1 = xc + half * MOUTH_SPAN;
  const y0 = top - MOUTH_ABOVE;
  const y1 = top + MOUTH_BELOW;
  return {
    local: Float32Array.from([x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z]),
    // What the painting is given: across the mouth in -1..1, and down from
    // the upper lip in eye distances.
    q: Float32Array.from([-MOUTH_SPAN, -MOUTH_ABOVE, MOUTH_SPAN, -MOUTH_ABOVE, MOUTH_SPAN, MOUTH_BELOW, -MOUTH_SPAN, MOUTH_BELOW]),
    triangles: Uint16Array.from([0, 1, 2, 0, 2, 3]),
    half,
    // How far apart the lips are in the photograph itself.
    restGap: Math.max(0, Y(R.LIP_BOTTOM) - Y(R.LIP_TOP)),
  };
}

/**
 * The fields that move the mesh: for each control, how far every vertex goes
 * when the control is 1. They are worked out from this face's own landmarks,
 * so a wide mouth opens wide and a narrow eye closes a short way.
 */
function buildRig(face) {
  const n = face.count;
  const X = (i) => face.local[i * 3];
  const Y = (i) => face.local[i * 3 + 1];
  const field = () => ({ dx: new Float32Array(n), dy: new Float32Array(n) });
  const dist = (a, b) => Math.hypot(X(a) - X(b), Y(a) - Y(b));
  const inEye = new Set([...R.EYE_R, ...R.EYE_L, R.IRIS_R.center, ...R.IRIS_R.rim, R.IRIS_L.center, ...R.IRIS_L.rim]);
  const brows = new Set([...R.BROW_R, ...R.BROW_L]);
  const eyeRings = [...R.EYE_R, ...R.EYE_L];
  const nearest = (v, points) => {
    let best = points[0];
    let d = Infinity;
    for (const p of points) {
      const dp = dist(v, p);
      if (dp < d) {
        d = dp;
        best = p;
      }
    }
    return [best, d];
  };

  // A lid shuts by its upper edge coming most of the way down to the lower.
  const blink = (pairs) => {
    const f = field();
    const uppers = pairs.map(([u]) => u);
    for (const [u, l] of pairs) {
      f.dx[u] = (X(l) - X(u)) * 0.82;
      f.dy[u] = (Y(l) - Y(u)) * 0.82;
      f.dx[l] = (X(u) - X(l)) * 0.18;
      f.dy[l] = (Y(u) - Y(l)) * 0.18;
    }
    // The skin above the lid goes with it, less the further it is, so the
    // stretch is shared out and not taken by one row of triangles.
    for (let v = 0; v < R.MESH_LANDMARKS; v++) {
      if (inEye.has(v)) continue;
      const [u, d] = nearest(v, uppers);
      if (Y(v) > Y(u) + 0.02) continue;
      const w = 0.7 * Math.exp(-((d / 0.15) ** 2)) * (brows.has(v) ? 0.2 : 1);
      f.dx[v] = w * f.dx[u];
      f.dy[v] = w * f.dy[u];
    }
    return f;
  };

  const squint = field();
  for (const pairs of [R.LID_PAIRS_R, R.LID_PAIRS_L]) {
    const lowers = pairs.map(([, l]) => l);
    for (const [u, l] of pairs) {
      squint.dy[l] = (Y(u) - Y(l)) * 0.3;
      squint.dy[u] = (Y(l) - Y(u)) * 0.1;
    }
    for (let v = 0; v < R.MESH_LANDMARKS; v++) {
      if (inEye.has(v)) continue;
      const [l, d] = nearest(v, lowers);
      if (Y(v) < Y(l) - 0.02) continue;
      squint.dy[v] += 0.5 * Math.exp(-((d / 0.22) ** 2)) * squint.dy[l];
    }
  }

  const cornerR = R.MOUTH_CORNERS.right[0];
  const cornerL = R.MOUTH_CORNERS.left[0];
  const innerR = R.MOUTH_CORNERS.right[1];
  const innerL = R.MOUTH_CORNERS.left[1];
  const yMouth = (Y(innerR) + Y(innerL)) / 2;
  const xMouth = (X(innerR) + X(innerL)) / 2;
  const half = Math.max(0.05, Math.abs(X(innerL) - X(innerR)) / 2);
  const yChin = Math.max(yMouth + 0.2, Y(R.CHIN));
  const upper = new Set(R.UPPER_LIP);
  const lower = new Set(R.LOWER_LIP);
  // How much of the upper lip's own movement a point above the mouth takes:
  // all of it on the lip's inner edge, less with distance, so the rows of
  // the lip and the skin under the nose share the stretch.
  const withUpperLip = (v) => {
    if (lower.has(v) || (!upper.has(v) && Y(v) > yMouth)) return 0;
    const [, d] = nearest(v, R.UPPER_LIP_INNER);
    return arch(Math.abs(X(v) - xMouth) / half) * Math.exp(-((d / 0.11) ** 2));
  };
  const withLowerLip = (v) => {
    if (upper.has(v) || (!lower.has(v) && Y(v) < yMouth)) return 0;
    const [, d] = nearest(v, R.LOWER_LIP_INNER);
    return arch(Math.abs(X(v) - xMouth) / half) * Math.exp(-((d / 0.14) ** 2));
  };
  const arch = (s) => (s < 1 ? Math.cos((Math.PI * s) / 2) ** 2 : 0);
  // A jaw swings the whole lower lip down and the corners hold, so an open
  // mouth is round at the bottom. The arch above, which is right for a lip
  // lifting in its middle, opens a mouth into a point.
  // It comes level into the corners: a profile that arrives steeply there
  // moves one end of a small triangle and not the other, and turns it over.
  const bowl = (s) => (s < 1 ? (1 - s ** 3) ** 2 : 0);

  // The jaw: everything below the line of the mouth drops, most in the
  // middle, over a width that grows from the mouth's to the chin's.
  const mouthOpen = field();
  for (let v = 0; v < n; v++) {
    if (inEye.has(v)) continue;
    const s = Math.abs(X(v) - xMouth);
    if (upper.has(v) || (!lower.has(v) && Y(v) <= yMouth + 0.01)) {
      mouthOpen.dy[v] = -0.07 * withUpperLip(v) * face.skin[v];
    } else {
      const depth = Math.max(0, (Math.max(Y(v), yMouth) - yMouth) / (yChin - yMouth));
      let w = bowl(s / (half * (1 + 0.75 * Math.min(depth, 1))));
      // Below the chin the pull dies away, so the neck is not dragged down.
      if (depth > 1) w *= 1 - smoothstep((depth - 1) / 0.6);
      mouthOpen.dy[v] = w * face.skin[v];
    }
  }

  // The upper lip lifting off the teeth, as it does on most vowels: the
  // whole lip, corner to corner, and less of the skin above it the nearer
  // the nose.
  const lipUp = field();
  for (let v = 0; v < R.MESH_LANDMARKS; v++) {
    if (inEye.has(v) || lower.has(v) || (!upper.has(v) && Y(v) > yMouth)) continue;
    const [, d] = nearest(v, R.UPPER_LIP_INNER);
    lipUp.dy[v] = -0.11 * bowl(Math.abs(X(v) - xMouth) / (half * 1.05)) * Math.exp(-((d / 0.16) ** 2));
  }

  const smile = field();
  const pucker = field();
  for (const [corner, out] of [[cornerR, Math.sign(X(cornerR) - xMouth) || -1], [cornerL, Math.sign(X(cornerL) - xMouth) || 1]]) {
    for (let v = 0; v < n; v++) {
      if (inEye.has(v) || face.skin[v] === 0) continue;
      const d = dist(v, corner);
      const k = face.skin[v];
      const down = Math.exp(-((d / 0.22) ** 2)) * k;
      mouthOpen.dy[v] += 0.14 * down;
      mouthOpen.dx[v] += -out * 0.05 * down;
      // Nothing above the cheekbones takes part in a smile here.
      const below = smoothstep((Y(v) - 0.15) / 0.25);
      const wide = Math.exp(-((d / 0.36) ** 2)) * k * below;
      smile.dx[v] += out * 0.13 * wide;
      smile.dy[v] += -0.09 * wide;
      pucker.dx[v] += -out * 0.15 * Math.exp(-((d / 0.3) ** 2)) * k;
    }
  }
  for (let v = 0; v < R.MESH_LANDMARKS; v++) {
    if (inEye.has(v)) continue;
    pucker.dy[v] += -0.03 * withUpperLip(v) + 0.05 * withLowerLip(v);
  }

  const brow = (points) => {
    const f = field();
    let lowest = -Infinity;
    for (const p of points) lowest = Math.max(lowest, Y(p));
    for (let v = 0; v < n; v++) {
      if (inEye.has(v) || face.skin[v] === 0 || Y(v) > lowest + 0.12) continue;
      const [, d] = nearest(v, points);
      // The skin right on the lid stays with the lid: a brow pulled down
      // must not push it into the eye.
      const [, toEye] = nearest(v, eyeRings);
      f.dy[v] = -0.13 * Math.exp(-((d / 0.2) ** 2)) * face.skin[v] * smoothstep((toEye - 0.07) / 0.2);
    }
    return f;
  };

  return {
    // How far below zero mouthOpen has to go for the lips to meet: a photo's
    // lips are often a little apart, and b, m and p press them together.
    shut: Math.max(0, Y(R.LIP_BOTTOM) - Y(R.LIP_TOP)) / (MOUTH_OPEN_REACH * 1.07),
    blinkR: blink(R.LID_PAIRS_R),
    blinkL: blink(R.LID_PAIRS_L),
    squint,
    mouthOpen,
    lipUp,
    smile,
    pucker,
    browR: brow(R.BROW_R),
    browL: brow(R.BROW_L),
  };
}

export const REST_POSE = Object.freeze({
  blinkL: 0, blinkR: 0, squint: 0, mouthOpen: 0, lipUp: 0, smile: 0, pucker: 0, browL: 0, browR: 0,
  gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0, dx: 0, dy: 0,
  // Not a movement: where this face's teeth sit behind its lips, a setting
  // of the face that rides with the controls because the pose is where the
  // inside of the mouth is placed.
  teethApart: 0,
});

export function makePose(face) {
  return {
    skin: new Float32Array(face.count * 2),
    // How near each of those is, in eye distances: what lets nearer skin
    // cover skin that a turn of the head has carried behind it.
    depth: new Float32Array(face.count),
    eyeR: new Float32Array(face.eyes.R.count * 2),
    eyeL: new Float32Array(face.eyes.L.count * 2),
    mouth: new Float32Array(8),
    // How far the lips are apart in the middle, in eye distances.
    gap: 0,
    blinkL: 0,
    blinkR: 0,
    work: new Float32Array(face.count * 2),
    // What is borrowed from each key image this frame; see engine/keys.js.
    keys: [],
    shares: new Float32Array(0),
  };
}

/**
 * Where the rig alone puts every vertex for these controls, in the face's
 * own frame: before any key image has its say and before the head turns.
 * @returns `work`, x and y for each vertex
 */
export function shapeFace(face, controls, work = new Float32Array(face.count * 2)) {
  const p = { ...REST_POSE, ...controls };
  const { local, rig, count } = face;
  for (let i = 0; i < count; i++) {
    work[i * 2] = local[i * 3];
    work[i * 2 + 1] = local[i * 3 + 1];
  }
  const add = (f, amount) => {
    if (!amount) return;
    for (let i = 0; i < count; i++) {
      work[i * 2] += f.dx[i] * amount;
      work[i * 2 + 1] += f.dy[i] * amount;
    }
  };
  add(rig.blinkR, Math.min(1, Math.max(0, p.blinkR)));
  add(rig.blinkL, Math.min(1, Math.max(0, p.blinkL)));
  add(rig.squint, Math.min(0.6, Math.max(0, p.squint)));
  // Above zero the jaw drops; from zero down to -1 the lips close what gap
  // the photograph left between them, and no further.
  const open = p.mouthOpen >= 0 ? p.mouthOpen : Math.max(-1, p.mouthOpen) * rig.shut;
  add(rig.mouthOpen, open * MOUTH_OPEN_REACH);
  add(rig.lipUp, Math.min(1, Math.max(0, p.lipUp)));
  add(rig.smile, p.smile);
  add(rig.pucker, p.pucker);
  add(rig.browR, p.browR);
  add(rig.browL, p.browL);
  return work;
}

/**
 * Where everything is for one set of control values, in the picture's pixels.
 * At rest it gives the photograph back exactly: the head turn is undone and
 * redone through the same camera, so zero degrees moves nothing.
 */
export function poseFace(face, controls, pose = makePose(face)) {
  const p = { ...REST_POSE, ...controls };
  const { local, follow, rest, frame, count } = face;
  const work = shapeFace(face, p, pose.work);

  // Each key image says where the face really goes for its shape; the face
  // takes that by as much as it is near the shape.
  const keys = face.keys ?? [];
  if (pose.keys.length !== keys.length) {
    pose.keys = keys.map((key) => ({ weights: new Float32Array(key.layers.length), inside: key.inside ? new Float32Array(24) : null }));
    pose.shares = new Float32Array(keys.length);
  }
  if (keys.length) {
    keyWeights(keys, p, pose.keys.map((k) => k.weights));
    insideShares(keys, p, pose.shares);
    keys.forEach((key, k) => {
      key.layers.forEach((layer, l) => {
        const w = pose.keys[k].weights[l];
        if (!w) return;
        for (let i = 0; i < R.MESH_LANDMARKS; i++) {
          work[i * 2] += layer.dx[i] * w;
          work[i * 2 + 1] += layer.dy[i] * w;
        }
      });
    });
  }

  const rad = Math.PI / 180;
  const cyw = Math.cos(p.yaw * rad);
  const syw = Math.sin(p.yaw * rad);
  const cpt = Math.cos(p.pitch * rad);
  const spt = Math.sin(p.pitch * rad);
  const crl = Math.cos(p.roll * rad);
  const srl = Math.sin(p.roll * rad);
  const { pivotX, pivotY, pivotZ, zRef, fCam } = HEAD;
  const depth = (z) => Math.max(2.5, Math.min(12, fCam - z));
  // Back out of the camera at the point's own depth, turn about the neck,
  // and go back in at the depth it has turned to.
  const turn = (x, y, z, out, at) => {
    const un = depth(z) / (fCam - zRef);
    const x0 = (x - pivotX) * un;
    const y0 = (y - pivotY) * un;
    const z0 = z - pivotZ;
    const x1 = x0 * cyw + z0 * syw;
    const z1 = -x0 * syw + z0 * cyw;
    const y2 = y0 * cpt - z1 * spt;
    const z2 = y0 * spt + z1 * cpt;
    const x3 = x1 * crl - y2 * srl;
    const y3 = x1 * srl + y2 * crl;
    const persp = (fCam - zRef) / depth(z2 + pivotZ);
    const lx = pivotX + x3 * persp + p.dx;
    const ly = pivotY + y3 * persp + p.dy;
    out[at] = frame.ox + frame.iod * (lx * frame.ax - ly * frame.ay);
    out[at + 1] = frame.oy + frame.iod * (lx * frame.ay + ly * frame.ax);
    return z2 + pivotZ;
  };

  const gx = Math.max(-1.1, Math.min(1.1, p.gazeX));
  const gy = Math.max(-0.9, Math.min(0.9, p.gazeY));
  for (const [key, patch] of [["eyeR", face.eyes.R], ["eyeL", face.eyes.L]]) {
    const sx = gx * patch.width * 0.22;
    const sy = gy * patch.height * 0.36;
    const out = pose[key];
    for (let k = 0; k < patch.count; k++) {
      const f = patch.fall[k];
      turn(patch.local[k * 3] + sx * f, patch.local[k * 3 + 1] + sy * f, patch.local[k * 3 + 2], out, k * 2);
    }
    // The iris landmarks are in no triangle; they move so the dots show the gaze.
    for (const i of [patch.iris.center, ...patch.iris.rim]) {
      work[i * 2] += sx;
      work[i * 2 + 1] += sy;
    }
  }

  for (let i = 0; i < count; i++) {
    const z = turn(work[i * 2], work[i * 2 + 1], local[i * 3 + 2], pose.skin, i * 2);
    const w = follow[i];
    pose.depth[i] = local[i * 3 + 2] + w * (z - local[i * 3 + 2]);
    if (w < 1) {
      pose.skin[i * 2] = rest[i * 2] + w * (pose.skin[i * 2] - rest[i * 2]);
      pose.skin[i * 2 + 1] = rest[i * 2 + 1] + w * (pose.skin[i * 2 + 1] - rest[i * 2 + 1]);
    }
  }
  const m = face.mouth.local;
  for (let k = 0; k < 4; k++) turn(m[k * 3], m[k * 3 + 1], m[k * 3 + 2], pose.mouth, k * 2);
  // The inside of the mouth from each key that has one: the top of it stays
  // with the head, the bottom hangs from the lower lip.
  keys.forEach((key, k) => {
    const inside = key.inside;
    if (!inside) return;
    const jx = work[R.LIP_BOTTOM * 2] - inside.jaw[0];
    const jy = work[R.LIP_BOTTOM * 2 + 1] - inside.jaw[1];
    for (let v = 0; v < 12; v++) {
      const hung = v >= 6 ? 1 : 0;
      turn(inside.local[v * 2] + hung * jx, inside.local[v * 2 + 1] + hung * jy + (hung ? p.teethApart : -p.teethApart), inside.z, pose.keys[k].inside, v * 2);
    }
  });
  pose.gap = work[R.LIP_BOTTOM * 2 + 1] - work[R.LIP_TOP * 2 + 1];
  pose.teethApart = p.teethApart;
  pose.blinkL = p.blinkL;
  pose.blinkR = p.blinkR;
  return pose;
}
