import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The photo face's mesh, on the landmarks of two real pictures.
 *
 * What goes wrong with a warped photo goes wrong quietly: a triangle that
 * folds over draws a smear of skin where an eye was, and a patch that stops
 * short of an opening shows the background through a face. Neither throws.
 * So the mesh is held here to what a picture cannot be checked for by
 * running it once: no triangle turns over anywhere in what idle life and the
 * sliders can ask for, the photograph comes back untouched at rest, and
 * what lies under an opening covers it.
 */
const ENGINE = "../desktop/renderer/src/lib/face/engine";

interface Patch { count: number; local: Float32Array; iris: { center: number; rim: number[] } }
interface Face {
  width: number; height: number; count: number;
  local: Float32Array; rest: Float32Array; uv: Float32Array; follow: Float32Array;
  triangles: Uint16Array;
  eyes: { R: Patch; L: Patch };
  mouth: { local: Float32Array };
}
interface Pose { skin: Float32Array; depth: Float32Array; eyeR: Float32Array; eyeL: Float32Array; mouth: Float32Array; gap: number }
type Controls = Record<string, number>;

const { buildFace, makePose, poseFace } = (await import(`${ENGINE}/face.js`)) as {
  buildFace: (landmarks: { x: number; y: number; z: number }[], width: number, height: number) => Face;
  makePose: (face: Face) => Pose;
  poseFace: (face: Face, controls: Controls, pose?: Pose) => Pose;
};
const { ambientAt, AMBIENT_PRESETS } = (await import(`${ENGINE}/ambient.js`)) as {
  ambientAt: (t: number, options?: Record<string, unknown>) => Controls;
  AMBIENT_PRESETS: Record<string, unknown>;
};
const { frameHead } = (await import(`${ENGINE}/stage.js`)) as {
  frameHead: (face: Face, stage: { width: number; height: number }, options?: { headSize?: number; centreY?: number }) => { scale: number; x: number; y: number };
};
const R = (await import(`${ENGINE}/regions.js`)) as {
  EYE_R: number[]; EYE_L: number[]; FACE_OVAL: number[]; LIPS_INNER: number[]; LIP_TOP: number; LIP_BOTTOM: number;
};

// npm test runs the copy in dist/, and a fixture is not compiled: it is read
// from src/, where it is.
const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "src", "fixtures", "face-landmarks.json"), "utf8")) as Record<
  "front" | "aside",
  { width: number; height: number; points: number[] }
>;

function faceOf(name: "front" | "aside"): Face {
  const f = FIXTURE[name];
  const landmarks = [];
  for (let i = 0; i < f.points.length; i += 3) {
    landmarks.push({ x: (f.points[i] ?? 0) / 1e5, y: (f.points[i + 1] ?? 0) / 1e5, z: (f.points[i + 2] ?? 0) / 1e5 });
  }
  return buildFace(landmarks, f.width, f.height);
}

const FACES = { front: faceOf("front"), aside: faceOf("aside") };

function areas(face: Face, positions: Float32Array): Float64Array {
  const t = face.triangles;
  const out = new Float64Array(t.length / 3);
  for (let k = 0; k < out.length; k++) {
    const a = (t[k * 3] ?? 0) * 2;
    const b = (t[k * 3 + 1] ?? 0) * 2;
    const c = (t[k * 3 + 2] ?? 0) * 2;
    const ax = positions[a] ?? 0;
    const ay = positions[a + 1] ?? 0;
    out[k] = ((positions[b] ?? 0) - ax) * ((positions[c + 1] ?? 0) - ay) - ((positions[c] ?? 0) - ax) * ((positions[b + 1] ?? 0) - ay);
  }
  return out;
}

/** How squarely each triangle faces the camera at rest: 1 head on, 0 edge on. */
function facing(face: Face): Float64Array {
  const t = face.triangles;
  const L = face.local;
  const out = new Float64Array(t.length / 3);
  for (let k = 0; k < out.length; k++) {
    const a = (t[k * 3] ?? 0) * 3;
    const b = (t[k * 3 + 1] ?? 0) * 3;
    const c = (t[k * 3 + 2] ?? 0) * 3;
    const u = [(L[b] ?? 0) - (L[a] ?? 0), (L[b + 1] ?? 0) - (L[a + 1] ?? 0), (L[b + 2] ?? 0) - (L[a + 2] ?? 0)] as const;
    const w = [(L[c] ?? 0) - (L[a] ?? 0), (L[c + 1] ?? 0) - (L[a + 1] ?? 0), (L[c + 2] ?? 0) - (L[a + 2] ?? 0)] as const;
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as const;
    out[k] = Math.abs(n[2]) / (Math.hypot(n[0], n[1], n[2]) || 1);
  }
  return out;
}

/**
 * Triangles that have turned over since rest. One seen nearly edge-on at
 * rest has almost no area to begin with and shows almost none of the photo,
 * so it is left out: its sign is noise.
 *
 * `turned` is for a pose with the head turned. The side of the nose and the
 * rim of the far cheek do go behind nearer skin then, as they would on a
 * head, and the mesh is drawn with depth so that they may. What must still
 * never turn over is skin that faced the camera to begin with.
 */
function folded(face: Face, pose: Pose, turned = false): number[] {
  const rest = areas(face, face.rest);
  const now = areas(face, pose.skin);
  const square = turned ? facing(face) : null;
  const unit = (face.width * face.height) / 40000;
  const out = [];
  for (let k = 0; k < rest.length; k++) {
    const r = rest[k] ?? 0;
    if (Math.abs(r) < unit) continue;
    // Within 45 degrees of head on.
    if (square && (square[k] ?? 0) < 0.7) continue;
    if (Math.sign(now[k] ?? 0) !== Math.sign(r)) out.push(k);
  }
  return out;
}

describe("a face built from a picture's landmarks", () => {
  for (const [name, face] of Object.entries(FACES)) {
    test(`${name}: every triangle names a vertex the mesh has`, () => {
      assert.equal(face.triangles.length % 3, 0);
      for (const i of face.triangles) assert.ok(i < face.count, `${i} of ${face.count}`);
      assert.equal(face.rest.length, face.count * 2);
      assert.equal(face.uv.length, face.count * 2);
    });

    test(`${name}: the mesh covers the whole picture`, () => {
      // Signed areas add up to the picture's own, less the three openings.
      const total = areas(face, face.rest).reduce((sum, a) => sum + Math.abs(a) / 2, 0);
      const picture = face.width * face.height;
      assert.ok(total > picture * 0.97 && total <= picture * 1.002, `${total} of ${picture}`);
    });

    test(`${name}: at rest the photograph comes back exactly`, () => {
      const pose = poseFace(face, {});
      for (let i = 0; i < face.count * 2; i++) {
        assert.ok(Math.abs((pose.skin[i] ?? 0) - (face.rest[i] ?? 0)) < 0.02, `vertex ${i >> 1} moved`);
      }
    });

    test(`${name}: the picture's edge never moves`, () => {
      const pose = poseFace(face, { yaw: 20, pitch: -15, roll: 12, mouthOpen: 1, smile: 1, dx: 0.1, dy: 0.1 });
      let pinned = 0;
      for (let i = 0; i < face.count; i++) {
        if ((face.follow[i] ?? 1) !== 0) continue;
        pinned++;
        assert.ok(Math.abs((pose.skin[i * 2] ?? 0) - (face.rest[i * 2] ?? 0)) < 1e-3);
        assert.ok(Math.abs((pose.skin[i * 2 + 1] ?? 0) - (face.rest[i * 2 + 1] ?? 0)) < 1e-3);
      }
      assert.ok(pinned >= R.FACE_OVAL.length);
    });

    test(`${name}: the eyeball under each lid covers the whole opening`, () => {
      // Found on a picture of somebody looking aside: the patch was laid
      // round the iris, and the far end of the eye showed the background.
      for (const [patch, ring] of [[face.eyes.R, R.EYE_R], [face.eyes.L, R.EYE_L]] as const) {
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let k = 0; k < patch.count; k++) {
          minX = Math.min(minX, patch.local[k * 3] ?? 0);
          maxX = Math.max(maxX, patch.local[k * 3] ?? 0);
          minY = Math.min(minY, patch.local[k * 3 + 1] ?? 0);
          maxY = Math.max(maxY, patch.local[k * 3 + 1] ?? 0);
        }
        for (const i of ring) {
          const x = face.local[i * 3] ?? 0;
          const y = face.local[i * 3 + 1] ?? 0;
          assert.ok(x > minX + 0.01 && x < maxX - 0.01 && y > minY + 0.01 && y < maxY - 0.01, `landmark ${i} is at the patch's edge or past it`);
        }
      }
    });

    test(`${name}: the painted mouth lies under the lips, however they are pulled`, () => {
      // Found by lifting the upper lip: the painting stopped just above the
      // teeth, and the background showed between lip and teeth.
      const pulled = poseFace(face, { lipUp: 1, smile: 1.2, mouthOpen: 1 });
      const q = pulled.mouth;
      const qx0 = Math.min(q[0] ?? 0, q[6] ?? 0);
      const qx1 = Math.max(q[2] ?? 0, q[4] ?? 0);
      const qy0 = Math.max(q[1] ?? 0, q[3] ?? 0);
      const qy1 = Math.min(q[5] ?? 0, q[7] ?? 0);
      for (const i of R.LIPS_INNER) {
        const x = pulled.skin[i * 2] ?? 0;
        const y = pulled.skin[i * 2 + 1] ?? 0;
        assert.ok(x > qx0 && x < qx1 && y > qy0 && y < qy1, `inner lip ${i} is past the painting's edge`);
      }
    });

    test(`${name}: the painted mouth lies under the lips' opening`, () => {
      const m = face.mouth.local;
      const x0 = Math.min(m[0] ?? 0, m[3] ?? 0, m[6] ?? 0, m[9] ?? 0);
      const x1 = Math.max(m[0] ?? 0, m[3] ?? 0, m[6] ?? 0, m[9] ?? 0);
      const y0 = Math.min(m[1] ?? 0, m[4] ?? 0, m[7] ?? 0, m[10] ?? 0);
      for (const i of R.LIPS_INNER) {
        const x = face.local[i * 3] ?? 0;
        assert.ok(x > x0 && x < x1, `inner lip ${i} is outside the painting`);
        assert.ok((face.local[i * 3 + 1] ?? 0) > y0 - 0.05);
      }
    });

    test(`${name}: the surround is wound like the face, and nothing is nearer than the nose`, () => {
      // What draws the mesh drops a triangle that has turned its back, so a
      // band wound the other way would be a hole in the picture at rest.
      const rest = areas(face, face.rest);
      const faceTriangles = 852;
      for (let k = faceTriangles; k < rest.length; k++) assert.ok((rest[k] ?? 0) < 0, `surround triangle ${k} is wound backwards`);
      const pose = poseFace(face, {});
      let nearest = 0;
      for (let i = 0; i < face.count; i++) {
        assert.ok(Math.abs((pose.depth[i] ?? 0) - (face.local[i * 3 + 2] ?? 0)) < 1e-4);
        if ((pose.depth[i] ?? 0) > (pose.depth[nearest] ?? 0)) nearest = i;
      }
      // The tip of the nose and the points round it.
      assert.ok([1, 4, 5, 19, 44, 45, 94, 195, 274, 275].includes(nearest), `nearest is ${nearest}`);
    });

    test(`${name}: nothing folds over in idle life, whatever the mood and the seed`, () => {
      const pose = makePose(face);
      for (const preset of Object.keys(AMBIENT_PRESETS)) {
        for (const seed of [1, 42, 977]) {
          for (let t = 0; t < 40; t += 0.11) {
            const a = ambientAt(t, { preset, seed, intensity: 1.5, headMaxDeg: 14 });
            poseFace(face, { ...a, mouthOpen: a.lipPart ?? 0, browL: a.brow ?? 0, browR: a.brow ?? 0 }, pose);
            const bad = folded(face, pose, true);
            assert.equal(bad.length, 0, `${preset}, seed ${seed}, at ${t.toFixed(2)}s: triangles ${bad.slice(0, 5).join(", ")}`);
          }
        }
      }
    });

    test(`${name}: nothing folds over at the end of any slider, alone or together`, () => {
      const ends: Controls[] = [
        { blinkL: 1, blinkR: 1 },
        { blinkL: 1, blinkR: 1, squint: 1 },
        { mouthOpen: 1 },
        { mouthOpen: 1, smile: 1.2 },
        { mouthOpen: 1, pucker: 1 },
        { mouthOpen: -1 },
        { mouthOpen: -1, pucker: 1 },
        { lipUp: 1 },
        { lipUp: 1, mouthOpen: 1, smile: 1.2 },
        { lipUp: 1, mouthOpen: -1, smile: 0.4 },
        { smile: 1.2 },
        { smile: -0.5 },
        { pucker: 1 },
        { browL: 1.5, browR: 1.5 },
        { browL: -1, browR: -1, blinkL: 1, blinkR: 1 },
        { yaw: 20 },
        { yaw: -20 },
        { pitch: 15 },
        { pitch: -15 },
        { roll: 15 },
        { roll: -15 },
        { yaw: 20, pitch: 15, roll: -15, mouthOpen: 1, blinkL: 1, blinkR: 1, browL: 1.5, browR: 1.5 },
        { yaw: -20, pitch: -15, roll: 15, smile: 1.2, pucker: 0.5 },
      ];
      for (const controls of ends) {
        const turned = "yaw" in controls || "pitch" in controls || "roll" in controls;
        const bad = folded(face, poseFace(face, controls), turned);
        assert.equal(bad.length, 0, `${JSON.stringify(controls)}: triangles ${bad.slice(0, 5).join(", ")}`);
      }
    });

    test(`${name}: opening the mouth parts the lips and closing the eyes meets the lids`, () => {
      const rest = poseFace(face, {});
      const open = poseFace(face, { mouthOpen: 1 });
      assert.ok(open.gap > rest.gap + 0.25, `${rest.gap} -> ${open.gap}`);
      // Below zero the lips press together, as for b, m and p: they meet
      // and go no further, however far below zero is asked for.
      const pressed = poseFace(face, { mouthOpen: -1 });
      assert.ok(pressed.gap < 0.012 && pressed.gap > -0.012, `${rest.gap} -> ${pressed.gap}`);
      assert.ok(Math.abs(poseFace(face, { mouthOpen: -5 }).gap - pressed.gap) < 1e-6);
      // The upper lip lifts off the teeth and the lower lip stays where it is.
      const lifted = poseFace(face, { lipUp: 1 });
      assert.ok((lifted.skin[R.LIP_TOP * 2 + 1] ?? 0) < (rest.skin[R.LIP_TOP * 2 + 1] ?? 0) - 1);
      assert.ok(Math.abs((lifted.skin[R.LIP_BOTTOM * 2 + 1] ?? 0) - (rest.skin[R.LIP_BOTTOM * 2 + 1] ?? 0)) < 0.01);
      const shut = poseFace(face, { blinkL: 1, blinkR: 1 });
      // 159 over 145: the middle of the right eye's upper and lower lids.
      const apart = (p: Pose) => Math.abs((p.skin[145 * 2 + 1] ?? 0) - (p.skin[159 * 2 + 1] ?? 0));
      assert.ok(apart(shut) < apart(rest) * 0.25 + 0.5, `${apart(rest)} -> ${apart(shut)}`);
    });
  }
});

describe("where the head is put on the stage", () => {
  const stage = { width: 1024, height: 1024 };
  for (const [name, face] of Object.entries(FACES)) {
    test(`${name}: the face is the size asked for, in the middle`, () => {
      for (const headSize of [0.2, 0.36, 0.8]) {
        const view = frameHead(face, stage, { headSize, centreY: 0.5 });
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const i of R.FACE_OVAL) {
          const x = (face.rest[i * 2] ?? 0) * view.scale + view.x;
          const y = (face.rest[i * 2 + 1] ?? 0) * view.scale + view.y;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
        assert.ok(Math.abs(maxY - minY - headSize * stage.height) < 0.5);
        assert.ok(Math.abs((minX + maxX) / 2 - stage.width / 2) < 0.5);
        assert.ok(Math.abs((minY + maxY) / 2 - stage.height / 2) < 0.5);
      }
    });
  }
});
