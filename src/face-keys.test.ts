import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Key images: more photographs of one face, which the moving face borrows
 * its teeth and its eyelids from.
 *
 * There is no second photograph in the repo, so a key is made here the way a
 * camera would make one: the face is posed, its points are read off, and
 * they are laid on a picture of another size, turned and shifted, as a
 * second shot of the same person is. What is held is what cannot be seen by
 * trying one picture: that nothing is borrowed at rest, that at a key's own
 * shape the face is where that key has it, that a shape the keys do not
 * cover borrows from none of them, and that a head at another angle is
 * refused.
 */
const ENGINE = "../desktop/renderer/src/lib/face/engine";

interface Layer { side: string; mask: Float32Array; alpha: Float32Array; dx: Float32Array; dy: Float32Array }
interface Key {
  role: string; part: string; uv: Float32Array; layers: Layer[]; fill: Uint16Array | null;
  inside: { local: Float32Array; uv: Float32Array; alpha: Float32Array; triangles: Uint16Array; gap: number } | null;
}
interface Face {
  width: number; height: number; count: number; local: Float32Array; rest: Float32Array;
  frame: { ox: number; oy: number; ax: number; ay: number; iod: number };
  triangles: Uint16Array; keys?: Key[];
}
interface Pose { skin: Float32Array; gap: number; keys: { weights: Float32Array; inside: Float32Array | null }[]; shares: Float32Array }
type Controls = Record<string, number>;
type Point = { x: number; y: number; z: number };

const { buildFace, poseFace } = (await import(`${ENGINE}/face.js`)) as {
  buildFace: (landmarks: Point[], width: number, height: number) => Face;
  poseFace: (face: Face, controls: Controls) => Pose;
};
const { KEY_ROLES, MISFIT, buildKey, attachKeys, keyWeights, roleOfName } = (await import(`${ENGINE}/keys.js`)) as {
  MISFIT: number;
  KEY_ROLES: Record<string, { part: string; at: Controls; inside?: boolean }>;
  buildKey: (face: Face, role: string, landmarks: Point[], width: number, height: number) => Key;
  attachKeys: (face: Face, keys: Key[]) => Face;
  keyWeights: (keys: Key[], p: Controls) => Float32Array[];
  roleOfName: (name: string) => string | null;
};
const R = (await import(`${ENGINE}/regions.js`)) as { LANDMARKS: number; MESH_LANDMARKS: number; LIP_TOP: number; LIP_BOTTOM: number };

const FIXTURE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "src", "fixtures", "face-landmarks.json"), "utf8")) as Record<
  "front" | "aside",
  { width: number; height: number; points: number[] }
>;

function landmarksOf(name: "front" | "aside"): Point[] {
  const f = FIXTURE[name];
  const out = [];
  for (let i = 0; i < f.points.length; i += 3) {
    out.push({ x: (f.points[i] ?? 0) / 1e5, y: (f.points[i + 1] ?? 0) / 1e5, z: (f.points[i + 2] ?? 0) / 1e5 });
  }
  return out;
}
const fresh = (name: "front" | "aside") => buildFace(landmarksOf(name), FIXTURE[name].width, FIXTURE[name].height);

// A second shot: another size of picture, the head a little turned in the
// frame and not in the same place.
const SHOT = { width: 900, height: 1100, scale: 1.31, turn: (4 * Math.PI) / 180, x: 140, y: 190 };

/** The points a photograph of this face doing `controls` would give. */
function shotOf(face: Face, controls: Controls): Point[] {
  const bare = { ...face, keys: [] } as Face;
  const pose = poseFace(bare, controls);
  const c = Math.cos(SHOT.turn) * SHOT.scale;
  const s = Math.sin(SHOT.turn) * SHOT.scale;
  const out = [];
  for (let i = 0; i < R.LANDMARKS; i++) {
    const x = pose.skin[i * 2] ?? 0;
    const y = pose.skin[i * 2 + 1] ?? 0;
    out.push({ x: (c * x - s * y + SHOT.x) / SHOT.width, y: (s * x + c * y + SHOT.y) / SHOT.height, z: 0 });
  }
  return out;
}

/** A person's "ah" is not the rig's: wider open, and the lip higher. */
const REAL: Record<string, Controls> = {
  "mouth-ah": { mouthOpen: 0.74, smile: 0.02, lipUp: 0.6 },
  "mouth-ee": { mouthOpen: 0.14, smile: 0.62, lipUp: 0.8 },
  "mouth-oo": { mouthOpen: 0.22, pucker: 0.95 },
  "eyes-closed": { blinkL: 0.93, blinkR: 0.93, browL: -0.2, browR: -0.2 },
  "brows-up": { browL: 1.3, browR: 1.3 },
};

function keyed(name: "front" | "aside", roles: string[]): Face {
  const face = fresh(name);
  return attachKeys(face, roles.map((role) => buildKey(face, role, shotOf(face, REAL[role] ?? {}), SHOT.width, SHOT.height)));
}

function folded(face: Face, pose: Pose): number {
  const t = face.triangles;
  const unit = (face.width * face.height) / 40000;
  let n = 0;
  const area = (p: Float32Array, k: number) => {
    const a = (t[k * 3] ?? 0) * 2;
    const b = (t[k * 3 + 1] ?? 0) * 2;
    const c = (t[k * 3 + 2] ?? 0) * 2;
    return ((p[b] ?? 0) - (p[a] ?? 0)) * ((p[c + 1] ?? 0) - (p[a + 1] ?? 0)) - ((p[c] ?? 0) - (p[a] ?? 0)) * ((p[b + 1] ?? 0) - (p[a + 1] ?? 0));
  };
  for (let k = 0; k < t.length / 3; k++) {
    const r = area(face.rest, k);
    if (Math.abs(r) < unit) continue;
    if (Math.sign(area(pose.skin, k)) !== Math.sign(r)) n++;
  }
  return n;
}

describe("which key image a file is", () => {
  test("a file's name says what it is, however it is cased or spaced", () => {
    assert.equal(roleOfName("mouth-ah.png"), "mouth-ah");
    assert.equal(roleOfName("Mouth_Ah.JPG"), "mouth-ah");
    assert.equal(roleOfName("eyes closed.webp"), "eyes-closed");
    assert.equal(roleOfName("smile-teeth (2).png"), "smile-teeth");
    assert.equal(roleOfName("neutral.png"), "neutral");
    assert.equal(roleOfName("holiday.png"), null);
    // A name every object answers to is not a role.
    assert.equal(roleOfName("constructor.png"), null);
  });

  test("every mouth key that shows the inside of a mouth says so", () => {
    for (const [role, spec] of Object.entries(KEY_ROLES)) {
      assert.ok(["mouth", "eyes", "brows"].includes(spec.part), role);
      if (spec.inside) assert.equal(spec.part, "mouth", role);
    }
  });
});

for (const name of ["front", "aside"] as const) {
  describe(`${name}: a face with key images`, () => {
    const face = keyed(name, ["mouth-ah", "mouth-ee", "mouth-oo", "eyes-closed", "brows-up"]);
    const keys = face.keys ?? [];

    test("at rest nothing is borrowed and the photograph comes back exactly", () => {
      const pose = poseFace(face, {});
      for (const k of pose.keys) for (const w of k.weights) assert.equal(w, 0);
      for (let i = 0; i < face.count * 2; i++) assert.ok(Math.abs((pose.skin[i] ?? 0) - (face.rest[i] ?? 0)) < 0.02);
    });

    test("a key's picture is laid on the face by its own landmarks", () => {
      const shot = shotOf(face, REAL["mouth-ah"] ?? {});
      const key = keys[0] as Key;
      for (let i = 0; i < R.LANDMARKS; i++) {
        assert.ok(Math.abs((key.uv[i * 2] ?? 0) - (shot[i]?.x ?? 0)) < 1e-6);
        assert.ok(Math.abs((key.uv[i * 2 + 1] ?? 0) - (shot[i]?.y ?? 0)) < 1e-6);
      }
      // Past the landmarks, where the key shows nothing, the picture is
      // still inside itself or near it: never a wild coordinate.
      for (let i = R.LANDMARKS; i < face.count; i++) assert.ok(Number.isFinite(key.uv[i * 2] ?? NaN));
    });

    test("at a key's own shape the face is where that key has it", () => {
      for (const [k, role] of (["mouth-ah", "mouth-ee", "mouth-oo"] as const).entries()) {
        const pose = poseFace(face, KEY_ROLES[role]?.at ?? {});
        assert.ok((pose.keys[k]?.weights[0] ?? 0) > 0.985, `${role} weighs ${pose.keys[k]?.weights[0]}`);
        // Where the person's own shape put each point, in this photograph.
        const real = poseFace({ ...face, keys: [] } as Face, REAL[role] ?? {});
        const mask = keys[k]?.layers[0]?.mask ?? new Float32Array(0);
        let checked = 0;
        for (let i = 0; i < R.MESH_LANDMARKS; i++) {
          if ((mask[i] ?? 0) < 0.999) continue;
          checked++;
          const d = Math.hypot((pose.skin[i * 2] ?? 0) - (real.skin[i * 2] ?? 0), (pose.skin[i * 2 + 1] ?? 0) - (real.skin[i * 2 + 1] ?? 0));
          assert.ok(d < 0.03 * face.frame.iod, `${role}: point ${i} is ${d.toFixed(2)} px from the key`);
        }
        assert.ok(checked >= 40, `${role}: only ${checked} points are the key's own`);
      }
    });

    test("shut eyes are the key's, one eye at a time", () => {
      const k = keys.findIndex((key) => key.role === "eyes-closed");
      const wink = poseFace(face, { blinkR: 1 });
      const sides = (keys[k]?.layers ?? []).map((l) => l.side);
      assert.deepEqual(sides, ["R", "L"]);
      assert.equal(wink.keys[k]?.weights[0], 1);
      assert.equal(wink.keys[k]?.weights[1], 0);
      // The sliver between the lids is covered for each eye, half the
      // triangles each.
      const fill = keys[k]?.fill ?? new Uint16Array(0);
      assert.ok(fill.length > 0 && fill.length % 6 === 0 && (fill.length / 2) % 3 === 0);
      for (const v of fill) assert.ok(v < R.MESH_LANDMARKS);
    });

    test("a shape no key covers borrows from none", () => {
      const pucker = poseFace(face, { pucker: 0.9 });
      const ah = pucker.keys[0]?.weights[0] ?? 1;
      assert.ok(ah < 0.02, `a pucker borrowed ${ah} of "ah"`);
      // Brows down have only a brows-up key to hand: nothing.
      const down = poseFace(face, { browL: -1, browR: -1 });
      const b = keys.findIndex((key) => key.role === "brows-up");
      assert.equal(down.keys[b]?.weights[0], 0);
    });

    test("mouth shapes share the mouth and never take more than all of it", () => {
      for (let open = -1; open <= 1; open += 0.1) {
        for (let smile = -0.5; smile <= 1.2; smile += 0.17) {
          for (const pucker of [0, 0.5, 1]) {
            const w = keyWeights(keys, { mouthOpen: open, smile, pucker, lipUp: 0.4 });
            let sum = 0;
            keys.forEach((key, k) => {
              if (key.part === "mouth") sum += w[k]?.[0] ?? 0;
            });
            assert.ok(sum <= 1 + 1e-6, `${open} ${smile} ${pucker}: ${sum}`);
          }
        }
      }
    });

    test("the inside of the mouth is always somebody's, in shares that add up", () => {
      const tried: Controls[] = [{}, { mouthOpen: 0.3 }, { mouthOpen: 1 }, { smile: 1 }, { pucker: 1, mouthOpen: 0.2 }];
      for (const controls of tried) {
        const pose = poseFace(face, controls);
        let sum = 0;
        for (const s of pose.shares) sum += s;
        assert.ok(Math.abs(sum - 1) < 1e-5, `${JSON.stringify(controls)}: ${sum}`);
      }
      // At "ah" it is the photograph of "ah".
      assert.ok((poseFace(face, KEY_ROLES["mouth-ah"]?.at ?? {}).shares[0] ?? 0) > 0.95);
    });

    test("the upper teeth stay with the head and the lower teeth go with the jaw", () => {
      const only = keyed(name, ["mouth-ah"]);
      const rest = poseFace(only, {});
      const half = poseFace(only, { mouthOpen: 0.3 });
      const wide = poseFace(only, { mouthOpen: 0.9 });
      const at = (p: Pose, v: number) => p.keys[0]?.inside?.[v * 2 + 1] ?? NaN;
      // The skull's piece is the first six corners, the jaw's the last six.
      for (let v = 0; v < 6; v++) {
        assert.ok(Math.abs(at(half, v) - at(rest, v)) < 1e-3);
        assert.ok(Math.abs(at(wide, v) - at(rest, v)) < 1e-3);
      }
      for (let v = 6; v < 12; v++) {
        assert.ok(at(half, v) > at(rest, v) + 1, "the jaw's piece did not come down with the lip");
        assert.ok(at(wide, v) > at(half, v) + 1);
      }
    });

    test("a face's teeth moved apart take the upper piece up and the lower piece down by the same amount, and move nothing else", () => {
      const only = keyed(name, ["mouth-ah"]);
      const plain = poseFace(only, { mouthOpen: 0.5 });
      const lifted = poseFace(only, { mouthOpen: 0.5, teethApart: 0.1 });
      const at = (p: Pose, v: number) => p.keys[0]?.inside?.[v * 2 + 1] ?? NaN;
      // The skull's piece is the first six corners, the jaw's the last six.
      for (let v = 0; v < 6; v++) assert.ok(at(lifted, v) < at(plain, v) - 1, `corner ${v} did not go up`);
      for (let v = 6; v < 12; v++) assert.ok(at(lifted, v) > at(plain, v) + 1, `corner ${v} did not go down`);
      const up = at(plain, 0) - at(lifted, 0);
      const down = at(lifted, 11) - at(plain, 11);
      assert.ok(Math.abs(up - down) < up * 0.05, `up ${up}, down ${down}`);
      // The lips are where they were: it is the inside that moved.
      assert.deepEqual(Array.from(lifted.skin), Array.from(plain.skin));
      assert.equal(lifted.gap, plain.gap);
    });

    test("nothing folds over on the way to a key's shape, or past it", () => {
      for (const role of ["mouth-ah", "mouth-ee", "mouth-oo", "eyes-closed", "brows-up"]) {
        const to = KEY_ROLES[role]?.at ?? {};
        for (let t = 0; t <= 1.5001; t += 0.125) {
          const controls: Controls = {};
          for (const [key, value] of Object.entries(to)) controls[key] = value * t;
          const bad = folded(face, poseFace(face, controls));
          assert.equal(bad, 0, `${role} at ${t}: ${bad} triangles`);
        }
      }
      // Two things at once, as a talking face does them.
      for (const controls of [
        { ...KEY_ROLES["mouth-ah"]?.at, blinkL: 1, blinkR: 1 },
        { ...KEY_ROLES["mouth-ee"]?.at, browL: 1, browR: 1, blinkL: 0.5, blinkR: 0.5 },
        { mouthOpen: 0.4, smile: 0.5, pucker: 0.3, lipUp: 0.5 },
      ]) {
        assert.equal(folded(face, poseFace(face, controls as Controls)), 0, JSON.stringify(controls));
      }
    });
  });
}

describe("a picture that does not line up", () => {
  test("a head turned or nodded away from the portrait's angle is refused, a small turn is not", () => {
    for (const name of ["front", "aside"] as const) {
      const face = fresh(name);
      for (const controls of [{ yaw: 15 }, { yaw: -15 }, { pitch: 15 }] as Controls[]) {
        assert.throws(
          () => buildKey(face, "mouth-ah", shotOf(face, controls), SHOT.width, SHOT.height),
          /does not line up with the portrait/,
          JSON.stringify(controls),
        );
      }
      // Tilted in the frame is no trouble at all: the picture is turned to fit.
      assert.ok(buildKey(face, "mouth-ah", shotOf(face, { roll: 12, mouthOpen: 0.7 }), SHOT.width, SHOT.height));
      assert.ok(buildKey(face, "mouth-ah", shotOf(face, { yaw: 4, mouthOpen: 0.7 }), SHOT.width, SHOT.height));
    }
  });

  // Written down so nobody claims otherwise: the still points of two people
  // looking at a camera are as alike as one person turned a few degrees.
  test("it is the angle that is checked, and another face is not told apart", () => {
    const face = fresh("front");
    const other = buildKey(face, "mouth-ah", landmarksOf("aside"), FIXTURE.aside.width, FIXTURE.aside.height);
    assert.ok((other as unknown as { off: number }).off < MISFIT);
  });

  test("a role nobody defined and a picture with no face are refused", () => {
    const face = fresh("front");
    assert.throws(() => buildKey(face, "ears-wiggle", landmarksOf("front"), 10, 10), /not a kind of key image/);
    assert.throws(() => buildKey(face, "mouth-ah", [], 10, 10), /needs 478 landmarks/);
  });
});

const PACK = (await import(`${ENGINE}/pack.js`)) as {
  packPoints: (landmarks: Point[]) => number[];
  unpackPoints: (points: number[]) => Point[];
  lookOf: (look: unknown) => { idle: string; holdSeconds: number; headSize: number; followPointer: boolean; teethApart: number; mouthReach: number; compactZoom: number };
  headSizeFor: (look: { headSize: number; compactZoom: number }, compact: boolean) => number;
  faceFromPack: (pack: unknown) => { face: Face; files: string[]; skipped: { role: string; reason: string }[]; look: { idle: string; holdSeconds: number } };
};

describe("a face as it is kept", () => {
  const AH = REAL["mouth-ah"] as Controls;
  const SHUT = REAL["eyes-closed"] as Controls;
  const stored = (role: string, file: string, landmarks: Point[], width: number, height: number) => ({ role, file, width, height, points: PACK.packPoints(landmarks) });

  test("landmarks kept as whole numbers come back within a fiftieth of a pixel", () => {
    const landmarks = landmarksOf("front");
    const points = PACK.packPoints(landmarks);
    assert.equal(points.length, R.LANDMARKS * 3);
    assert.ok(points.every(Number.isInteger));
    const back = PACK.unpackPoints(points);
    for (let i = 0; i < landmarks.length; i++) {
      const [was, is] = [landmarks[i] as Point, back[i] as Point];
      assert.ok(Math.abs(is.x - was.x) * 2048 < 0.02);
      assert.ok(Math.abs(is.y - was.y) * 2048 < 0.02);
    }
  });

  test("the face built from what was kept moves as the one it was kept from", () => {
    const made = keyed("front", ["mouth-ah", "eyes-closed"]);
    const f = FIXTURE.front;
    const base = fresh("front");
    const pack = {
      name: "Me",
      images: [
        stored("mouth-ah", "b.jpg", shotOf(base, AH), SHOT.width, SHOT.height),
        stored("neutral", "a.jpg", landmarksOf("front"), f.width, f.height),
        stored("eyes-closed", "c.jpg", shotOf(base, SHUT), SHOT.width, SHOT.height),
      ],
      look: { headSize: 0.5, idle: "bored", holdSeconds: 4 },
    };
    const kept = PACK.faceFromPack(pack);
    // The portrait first, then each key in the order the face holds them.
    assert.deepEqual(kept.files, ["a.jpg", "b.jpg", "c.jpg"]);
    assert.deepEqual(kept.skipped, []);
    assert.equal(kept.look.idle, "bored");
    assert.equal(kept.look.holdSeconds, 4);
    const a = poseFace(made, AH);
    const b = poseFace(kept.face, AH);
    let worst = 0;
    for (let i = 0; i < R.MESH_LANDMARKS * 2; i++) worst = Math.max(worst, Math.abs((a.skin[i] as number) - (b.skin[i] as number)));
    assert.ok(worst / made.frame.iod < 0.002, `moved ${worst / made.frame.iod} of an eye distance`);
  });

  test("a key that no longer lines up is left out and named, and the face still loads", () => {
    const f = FIXTURE.front;
    const turned = shotOf(fresh("front"), { yaw: 15 });
    const kept = PACK.faceFromPack({
      images: [stored("neutral", "a.jpg", landmarksOf("front"), f.width, f.height), stored("mouth-ah", "b.jpg", turned, SHOT.width, SHOT.height), stored("wings", "d.jpg", turned, SHOT.width, SHOT.height)],
    });
    assert.deepEqual(kept.files, ["a.jpg"]);
    assert.deepEqual(kept.skipped.map((s) => s.role), ["mouth-ah", "wings"]);
    assert.throws(() => PACK.faceFromPack({ images: [] }), /no portrait/);
  });

  test("a look with something missing or unknown is put right", () => {
    assert.equal(PACK.lookOf(undefined).idle, "wandering");
    assert.equal(PACK.lookOf({ idle: "constructor" }).idle, "wandering");
    assert.equal(PACK.lookOf({ holdSeconds: -3 }).holdSeconds, 10);
    assert.equal(PACK.lookOf({ holdSeconds: 0 }).holdSeconds, 0);
    // A face saved before there was a choice follows the pointer, and only a plain no turns it off.
    assert.equal(PACK.lookOf({}).followPointer, true);
    assert.equal(PACK.lookOf({ followPointer: false }).followPointer, false);
    assert.equal(PACK.lookOf({ followPointer: "no" }).followPointer, true);
    // The teeth stay where the rule puts them unless a face says otherwise, within what keeps them in the mouth.
    assert.equal(PACK.lookOf({}).teethApart, 0);
    assert.equal(PACK.lookOf({ teethApart: 0.08 }).teethApart, 0.08);
    assert.equal(PACK.lookOf({ teethApart: -0.1 }).teethApart, -0.1);
    assert.equal(PACK.lookOf({ teethApart: 4 }).teethApart, 0);
    assert.equal(PACK.lookOf({ teethApart: "up" }).teethApart, 0);
    // The mouth talks at the table's own size unless a face asks for less or a little more.
    assert.equal(PACK.lookOf({}).mouthReach, 1);
    assert.equal(PACK.lookOf({ mouthReach: 0.6 }).mouthReach, 0.6);
    assert.equal(PACK.lookOf({ mouthReach: 0 }).mouthReach, 1);
    assert.equal(PACK.lookOf({ mouthReach: 9 }).mouthReach, 1);
    // A face saved before the compact avatar had a zoom gets half as big again.
    assert.equal(PACK.lookOf({}).compactZoom, 1.5);
    assert.equal(PACK.lookOf({ compactZoom: 2.2 }).compactZoom, 2.2);
    assert.equal(PACK.lookOf({ compactZoom: 0.5 }).compactZoom, 1.5);
    assert.equal(PACK.lookOf({ compactZoom: 12 }).compactZoom, 1.5);
    // Only the compact avatar is zoomed: the panel draws the head at its own size.
    const framed = PACK.lookOf({ headSize: 0.4, compactZoom: 2 });
    assert.equal(PACK.headSizeFor(framed, false), 0.4);
    assert.equal(PACK.headSizeFor(framed, true), 0.8);
  });
});

const ADJUST = (await import(`${ENGINE}/adjust.js`)) as {
  ADJUST_PARTS: Record<string, { label: string; points: number[] | null }>;
  DEFAULT_REACH: number;
  eyeDistance: (landmarks: Point[], width: number, height: number) => number;
  moveLandmark: (landmarks: Point[], width: number, height: number, index: number, dx: number, dy: number, reach?: number) => Point[];
  nearestLandmark: (landmarks: Point[], width: number, height: number, x: number, y: number, within: number, among?: number[] | null) => number;
  boundsOf: (landmarks: Point[], width: number, height: number, points?: number[] | null) => { minX: number; minY: number; maxX: number; maxY: number };
  movedCount: (landmarks: Point[], found: Point[], within?: number) => number;
  foldedTriangles: (before: Face, after: Face) => number;
};

describe("a landmark moved by hand", () => {
  const { width, height } = FIXTURE.front;
  const found = landmarksOf("front");
  const at = (list: Point[], i: number) => list[i] as Point;
  const CORNER = 61; // the right corner of the mouth
  const iod = ADJUST.eyeDistance(found, width, height);

  test("goes exactly where it was dragged, and what was given is untouched", () => {
    const before = JSON.stringify(found);
    const moved = ADJUST.moveLandmark(found, width, height, CORNER, 12, -7);
    assert.ok(Math.abs((at(moved, CORNER).x - at(found, CORNER).x) * width - 12) < 1e-6);
    assert.ok(Math.abs((at(moved, CORNER).y - at(found, CORNER).y) * height + 7) < 1e-6);
    assert.equal(at(moved, CORNER).z, at(found, CORNER).z);
    assert.equal(JSON.stringify(found), before);
    assert.equal(moved.length, found.length);
  });

  test("its neighbours come with it, less the further they are, and the far side of the face stays", () => {
    const moved = ADJUST.moveLandmark(found, width, height, CORNER, 10, 0);
    const shift = (i: number) => (at(moved, i).x - at(found, i).x) * width;
    const far = (i: number) => Math.hypot((at(found, i).x - at(found, CORNER).x) * width, (at(found, i).y - at(found, CORNER).y) * height) / iod;
    let carried = 0;
    for (let i = 0; i < found.length; i++) {
      const d = far(i);
      assert.ok(shift(i) >= 0 && shift(i) <= 10 + 1e-9);
      if (d >= ADJUST.DEFAULT_REACH) assert.equal(shift(i), 0, `point ${i}, ${d} eye distances away, moved`);
      else if (i !== CORNER) carried++;
    }
    assert.ok(carried >= 3, `only ${carried} neighbours were carried`);
    // The inner corner beside it moves most of the way; the other corner not at all.
    assert.ok(shift(78) > 5 && shift(78) < 10, String(shift(78)));
    assert.equal(shift(291), 0);
    assert.equal(ADJUST.movedCount(moved, found, 0), carried + 1);
  });

  test("with no reach it moves alone", () => {
    const moved = ADJUST.moveLandmark(found, width, height, CORNER, 10, 4, 0);
    assert.equal(ADJUST.movedCount(moved, found), 1);
  });

  test("dragged out and back from where it began, nothing has moved", () => {
    const out = ADJUST.moveLandmark(found, width, height, CORNER, 30, 18);
    assert.ok(ADJUST.movedCount(out, found) > 1);
    // A drag is worked out from where it began on every move, never from the last one.
    assert.equal(ADJUST.movedCount(ADJUST.moveLandmark(found, width, height, CORNER, 0, 0), found), 0);
  });

  test("a point is held inside the picture, and a point that is not there moves nothing", () => {
    const moved = ADJUST.moveLandmark(found, width, height, CORNER, -100000, 100000);
    assert.equal(at(moved, CORNER).x, 0);
    assert.equal(at(moved, CORNER).y, 1);
    assert.equal(ADJUST.moveLandmark(found, width, height, 9999, 5, 5), found);
    assert.equal(ADJUST.moveLandmark(found, width, height, -1, 5, 5), found);
  });

  test("a correction the size a person makes does not fold the face, at rest or moving", () => {
    const original = fresh("front");
    for (const index of [CORNER, 291, 13, 14, 159, 145, 386, 152, 234, 105]) {
      for (const [dx, dy] of [[0.07, 0], [-0.07, 0], [0, 0.07], [0, -0.07]] as const) {
        const moved = ADJUST.moveLandmark(found, width, height, index, dx * iod, dy * iod);
        const face = buildFace(moved, width, height);
        assert.equal(ADJUST.foldedTriangles(original, face), 0, `point ${index} by ${dx},${dy} folds the face at rest`);
        // A turned head is left out: its far edge turns away by design.
        for (const controls of [REAL["mouth-ah"], REAL["eyes-closed"], { smile: 1 }, { mouthOpen: -1 }] as Controls[]) {
          const was = folded(original, poseFace(original, controls));
          assert.ok(folded(face, poseFace(face, controls)) <= was, `point ${index} by ${dx},${dy} folds under ${JSON.stringify(controls)}`);
        }
      }
    }
  });

  test("a point dragged across the face is counted as a fold, and a saved face's rounding is not a move", () => {
    const original = fresh("front");
    // The corner of the mouth taken alone to the far cheek: its triangles turn over.
    const torn = ADJUST.moveLandmark(found, width, height, CORNER, 1.2 * iod, 0, 0);
    assert.ok(ADJUST.foldedTriangles(original, buildFace(torn, width, height)) > 0);
    assert.equal(ADJUST.foldedTriangles(original, original), 0);
    // What a save keeps: five places of each share.
    const kept = found.map((p) => ({ x: Math.round(p.x * 1e5) / 1e5, y: Math.round(p.y * 1e5) / 1e5, z: p.z }));
    assert.equal(ADJUST.movedCount(kept, found), 0);
    assert.ok(ADJUST.movedCount(ADJUST.moveLandmark(found, width, height, CORNER, 1, 0, 0), found) === 1);
  });

  test("the point under the pointer is the nearest one of the part being looked at", () => {
    const x = at(found, CORNER).x * width;
    const y = at(found, CORNER).y * height;
    assert.equal(ADJUST.nearestLandmark(found, width, height, x, y, 12), CORNER);
    assert.equal(ADJUST.nearestLandmark(found, width, height, x + 1, y, 12, ADJUST.ADJUST_PARTS.mouth?.points), CORNER);
    assert.equal(ADJUST.nearestLandmark(found, width, height, x, y, 12, ADJUST.ADJUST_PARTS.brows?.points), -1);
    // Nothing is picked from far off: an empty place is for moving the picture.
    assert.equal(ADJUST.nearestLandmark(found, width, height, 2, 2, 12), -1);
  });

  test("every part names landmarks there are, and its box holds them", () => {
    for (const [name, part] of Object.entries(ADJUST.ADJUST_PARTS)) {
      assert.ok(part.label.length > 0);
      for (const i of part.points ?? []) assert.ok(Number.isInteger(i) && i >= 0 && i < R.LANDMARKS, `${name}: ${i}`);
      const box = ADJUST.boundsOf(found, width, height, part.points);
      assert.ok(box.maxX > box.minX && box.maxY > box.minY && box.minX >= 0 && box.maxX <= width, name);
    }
    assert.equal(ADJUST.ADJUST_PARTS.all?.points, null);
  });
});
