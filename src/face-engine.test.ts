import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * The photo face's engine: chance, the shapes events are made of, and idle
 * life. All of it is a pure function of the time, which is the property
 * these hold: the window and the builder must draw the same face at the
 * same moment, and neither may need the frames before it.
 */
const ENGINE = "../desktop/renderer/src/lib/face/engine";
const { hash32, hashFloat } = (await import(`${ENGINE}/hashing.js`)) as {
  hash32: (seed: number, salt: number, frame: number, item?: number) => number;
  hashFloat: (seed: number, salt: number, frame: number, item?: number) => number;
};
const { asymPulse, effectiveProb, quasiU, smoothNoise1d } = (await import(`${ENGINE}/pulse.js`)) as {
  asymPulse: (dt: number, attack: number, hold: number, release: number) => number;
  effectiveProb: (raw: number, preset: number, activity?: number) => number;
  quasiU: (seed: number, salt: number, k: number, jitter?: number) => number;
  smoothNoise1d: (x: number, seed: number, salt: number) => number;
};
interface Ambient {
  blinkL: number; blinkR: number; squint: number; gazeX: number; gazeY: number;
  yaw: number; pitch: number; roll: number; dx: number; dy: number;
  lipPart: number; smile: number; brow: number; nostril: number;
}
const { ambientAt, AMBIENT_PRESETS } = (await import(`${ENGINE}/ambient.js`)) as {
  ambientAt: (t: number, options?: Record<string, unknown>) => Ambient;
  AMBIENT_PRESETS: Record<string, { probs: Record<string, number> }>;
};
interface Step { at: number; viseme: string }
interface Word { visemes: string[]; times: number[]; durations: number[]; pause?: number }
const { mouthAt, timelineOf, VISEMES, layWords, relayFrom, unitsOf, speechLife, sizedMouth } = (await import(`${ENGINE}/visemes.js`)) as {
  sizedMouth: (say: { mouthOpen: number; smile: number; pucker: number; lipUp: number }, reach?: number) => { mouthOpen: number; smile: number; pucker: number; lipUp: number };
  speechLife: (timeline: Step[], ms: number) => { pitch: number; brow: number };
  mouthAt: (timeline: Step[], ms: number, windowMs?: number, leadMs?: number) => { mouthOpen: number; smile: number; pucker: number; lipUp: number };
  timelineOf: (pairs: [string, number][]) => Step[];
  layWords: (words: Word[], startMs?: number, msPerUnit?: number) => { steps: Step[]; starts: number[]; endMs: number };
  relayFrom: (steps: Step[], words: Word[], index: number, nowMs: number, msPerUnit?: number) => { steps: Step[]; endMs: number };
  unitsOf: (word: Word) => number;
  VISEMES: Record<string, number[]>;
};
const OPEN_AA = VISEMES.aa?.[0] ?? 0;

describe("the face's hashing", () => {
  test("agrees with SYSTMS-Pose's Python, value for value", () => {
    // From core/hashing.py run on these arguments. A port that drifts by one
    // bit still looks random, which is why it is held to the numbers.
    assert.equal(hash32(42, 101, 0, 0), 1666763855);
    assert.equal(hash32(42, 202, 7, 5), 1325502598);
    assert.equal(hash32(0, 0, 0, 0), 2865234536);
    assert.equal(hash32(42, 606, -1, 2), 738583853);
    assert.equal(hash32(123456789, 909, 1000, 9991), 454586952);
  });

  test("a float is in [0, 1)", () => {
    for (let k = -50; k < 500; k++) {
      const v = hashFloat(7, 303, k, k % 5);
      assert.ok(v >= 0 && v < 1, `${v}`);
    }
  });
});

describe("the shapes an event is made of", () => {
  test("a pulse rises, holds, falls and is over", () => {
    assert.equal(asymPulse(-0.1, 0.1, 0.1, 0.2), 0);
    assert.equal(asymPulse(0, 0.1, 0.1, 0.2), 0);
    assert.ok(asymPulse(0.05, 0.1, 0.1, 0.2) > 0.4);
    assert.equal(asymPulse(0.15, 0.1, 0.1, 0.2), 1);
    assert.ok(asymPulse(0.3, 0.1, 0.1, 0.2) < 0.6);
    assert.equal(asymPulse(0.41, 0.1, 0.1, 0.2), 0);
  });

  test("a slider at 0 is off, at 0.5 is the preset's own chance, at 1 is always", () => {
    assert.equal(effectiveProb(0, 0.3), 0);
    assert.ok(Math.abs(effectiveProb(0.5, 0.3) - 0.3) < 1e-9);
    assert.equal(effectiveProb(1, 0.3), 1);
    assert.equal(effectiveProb(0.5, 0.3, 0), 0);
  });

  test("the spread value never leaves a long run of slots that all miss", () => {
    // At a chance of one in two, plain chance misses eight slots in a row
    // about once in 256 tries; the golden-ratio spread must not in 2000.
    for (const seed of [1, 42, 9001]) {
      let run = 0;
      for (let k = 0; k < 2000; k++) {
        run = quasiU(seed, 101, k) < 0.5 ? 0 : run + 1;
        assert.ok(run < 6, `seed ${seed}: ${run} misses in a row at slot ${k}`);
      }
    }
  });

  test("noise is continuous across a lattice point", () => {
    for (const x of [1, 2, 17]) {
      assert.ok(Math.abs(smoothNoise1d(x - 1e-6, 3, 50) - smoothNoise1d(x + 1e-6, 3, 50)) < 1e-4);
    }
  });
});

describe("idle life", () => {
  test("a moment is the same whenever and however often it is asked for", () => {
    const late = ambientAt(4321.5);
    for (let t = 0; t < 30; t += 0.37) ambientAt(t);
    assert.deepEqual(ambientAt(4321.5), late);
  });

  test("the eyes blink, shut fully, and are open most of the time", () => {
    for (const preset of Object.keys(AMBIENT_PRESETS)) {
      let blinks = 0;
      let shut = 0;
      let peak = 0;
      let was = 0;
      const step = 1 / 60;
      for (let t = 0; t < 120; t += step) {
        const b = ambientAt(t, { preset }).blinkL;
        if (b > 0.5 && was <= 0.5) blinks++;
        if (b > 0.5) shut += step;
        peak = Math.max(peak, b);
        was = b;
      }
      // People blink roughly 10 to 25 times a minute; a face that does it
      // 3 times or 60 is wrong whatever the code says.
      assert.ok(blinks >= 12 && blinks <= 80, `${preset}: ${blinks} blinks in two minutes`);
      assert.ok(peak > 0.9, `${preset}: a blink only reached ${peak}`);
      // A drowsy face blinks slowly and its lids rest part of the way down,
      // so it is past half shut for longer; it must still be awake.
      const most = preset === "sleepy_bored" ? 0.2 : 0.12;
      assert.ok(shut / 120 < most, `${preset}: eyes shut ${Math.round((shut / 120) * 100)}% of the time`);
    }
  });

  test("the head stays inside the limit it was given, with room for the eyes leading it", () => {
    for (const headMaxDeg of [4, 8, 14]) {
      let far = 0;
      for (let t = 0; t < 180; t += 1 / 20) {
        const a = ambientAt(t, { headMaxDeg, preset: "happy" });
        far = Math.max(far, Math.abs(a.yaw), Math.abs(a.pitch), Math.abs(a.roll));
      }
      assert.ok(far > headMaxDeg * 0.2, `limit ${headMaxDeg}: the head never moved (${far})`);
      assert.ok(far < headMaxDeg * 1.6, `limit ${headMaxDeg}: the head reached ${far}`);
    }
  });

  test("intensity zero is the photograph, and a channel at zero is silent", () => {
    for (const t of [0.4, 3.3, 77]) {
      const still = ambientAt(t, { intensity: 0 });
      for (const [k, v] of Object.entries(still)) assert.equal(v, 0, k);
    }
    for (let t = 0; t < 60; t += 1 / 30) {
      const a = ambientAt(t, { blink: 0, gaze: 0, yaw: 0 });
      assert.equal(a.blinkL, 0);
      assert.equal(a.blinkR, 0);
      assert.equal(a.gazeX, 0);
      assert.equal(a.yaw, 0);
    }
  });

  test("a mood leans the resting face its own way", () => {
    assert.equal(ambientAt(2).smile, 0);
    assert.ok(ambientAt(2, { preset: "happy" }).smile > 0.05);
  });
});

describe("mouth shapes over time", () => {
  const line = timelineOf([["aa", 300], ["PP", 300]]);

  test("before the first shape and after the last the mouth is at rest", () => {
    assert.deepEqual(mouthAt(line, -500), { mouthOpen: 0, smile: 0, pucker: 0, lipUp: 0 });
    assert.equal(mouthAt(line, 2000).mouthOpen, 0);
    assert.deepEqual(mouthAt([], 10), { mouthOpen: 0, smile: 0, pucker: 0, lipUp: 0 });
  });

  test("a shape held long enough is reached, and the next is never jumped to", () => {
    assert.ok(OPEN_AA > 0.4);
    assert.ok(Math.abs(mouthAt(line, 150).mouthOpen - OPEN_AA) < 1e-9);
    // b, m and p close the lips: below zero is shut, not merely not open.
    assert.ok(mouthAt(line, 450).mouthOpen < 0);
    let prev = mouthAt(line, -200).mouthOpen;
    for (let ms = -199; ms < 900; ms++) {
      const now = mouthAt(line, ms).mouthOpen;
      assert.ok(Math.abs(now - prev) < 0.03, `a jump of ${Math.abs(now - prev)} at ${ms} ms`);
      prev = now;
    }
  });

  test("the mouth starts toward a sound before the sound", () => {
    assert.ok(mouthAt(line, -20).mouthOpen > 0);
  });

  test("a sound too short to finish only pulls the mouth part of the way", () => {
    const quick = timelineOf([["aa", 40]]);
    let most = 0;
    for (let ms = -100; ms < 200; ms++) most = Math.max(most, mouthAt(quick, ms).mouthOpen);
    assert.ok(most > 0.1 && most < OPEN_AA * 0.6, `${most}`);
  });

  test("a shape nobody knows is a closed mouth, not a crash", () => {
    assert.equal(mouthAt([{ at: 0, viseme: "??" }], 500).mouthOpen, 0);
  });

  test("a face that asks for a smaller mouth gets smaller shapes, and still shuts its lips", () => {
    const ah = { mouthOpen: 0.56, smile: 0.08, pucker: 0, lipUp: 0.4 };
    assert.equal(sizedMouth(ah, 1), ah);
    assert.equal(sizedMouth(ah), ah);
    const less = sizedMouth(ah, 0.5);
    assert.deepEqual(less, { mouthOpen: 0.28, smile: 0.04, pucker: 0, lipUp: 0.2 });
    // Lips pressed together for a b, an m or a p are not half pressed.
    const shut = sizedMouth({ mouthOpen: -1, smile: 0, pucker: 0.06, lipUp: 0 }, 0.5);
    assert.equal(shut.mouthOpen, -1);
    assert.equal(shut.pucker, 0.03);
  });
});

describe("the rest of the face while the mouth talks", () => {
  test("a still mouth moves nothing, and a talking one dips the head a little", () => {
    assert.deepEqual(speechLife([], 100), { pitch: 0, brow: 0 });
    const talk = timelineOf([["aa", 200], ["PP", 120], ["aa", 200], ["nn", 100], ["O", 220]]);
    let most = 0;
    for (let ms = -200; ms < 1400; ms += 10) {
      const life = speechLife(talk, ms);
      assert.ok(Math.abs(life.pitch) < 4, `a nod of ${life.pitch} degrees`);
      assert.ok(life.brow >= 0 && life.brow < 0.6);
      most = Math.max(most, Math.abs(life.pitch));
    }
    assert.ok(most > 0.3, `${most}`);
    // Long after the last word it is still again.
    assert.deepEqual(speechLife(talk, 9000), { pitch: 0, brow: 0 });
  });
});

describe("words laid out in time", () => {
  // What lipsync-en gives for a word: shapes, when each starts, how long each is.
  const hello = { visemes: ["kk", "E", "nn", "O"], times: [0, 1.21, 2.11, 2.99], durations: [1.21, 0.9, 0.88, 0.96] };
  const there = { visemes: ["TH", "E", "RR"], times: [0, 1, 1.9], durations: [1, 0.9, 0.88], pause: 3 };

  test("a word takes the time its units take, and a comma is a breath", () => {
    assert.ok(Math.abs(unitsOf(hello) - 3.95) < 1e-9);
    assert.equal(unitsOf({ visemes: [], times: [], durations: [] }), 0);
    const laid = layWords([hello, there, hello], 1000, 100);
    assert.deepEqual(laid.starts.map(Math.round), [1000, 1395, 1973]);
    assert.equal(laid.steps[0]?.at, 1000);
    assert.equal(laid.steps.at(-1)?.viseme, "sil");
    for (let i = 1; i < laid.steps.length; i++) assert.ok((laid.steps[i]?.at ?? 0) >= (laid.steps[i - 1]?.at ?? 0));
    // The silence after "there," starts where the word ends and lasts three units.
    const breath = laid.steps.find((s) => s.viseme === "sil");
    assert.equal(Math.round(breath?.at ?? 0), 1673);
  });

  test("a voice that says when a word begins moves that word and the ones after it, and nothing before", () => {
    const words = [hello, there, hello];
    const plan = layWords(words, 0, 100);
    // The second word is heard at 600 ms, where the plan had it at 395.
    const fixed = relayFrom(plan.steps, words, 1, 600, 80);
    const past = plan.steps.filter((s) => s.at < 600);
    assert.deepEqual(fixed.steps.slice(0, past.length), past);
    assert.equal(fixed.steps[past.length]?.at, 600);
    assert.equal(fixed.steps[past.length]?.viseme, "TH");
    assert.ok(Math.abs(fixed.endMs - (600 + (unitsOf(there) + 3 + unitsOf(hello)) * 80)) < 1e-6);
  });
});

interface Talk { from: number | null; to: number | null }
const { ATTENTION, IDLE_MANNERS, attentionAt, attend, mannerOptions } = (await import(`${ENGINE}/attention.js`)) as {
  ATTENTION: { holdMs: number; arriveMs: number; leaveMs: number; head: number };
  IDLE_MANNERS: Record<string, { label: string; preset: string }>;
  attentionAt: (now: number, talk: Talk | null, holdMs?: number) => number;
  attend: (life: Ambient, a: number) => Ambient;
  mannerOptions: (name: string) => Record<string, unknown>;
};
const { layTimedWords, layTimedVisemes } = (await import(`${ENGINE}/visemes.js`)) as {
  layTimedWords: (words: string[], wtimes: number[], wdurations: number[], shapes: (w: string) => Word) => Step[];
  layTimedVisemes: (visemes: string[], vtimes: number[], vdurations: number[]) => Step[];
};

describe("whose the eyes are", () => {
  test("nobody's until somebody is spoken with", () => {
    assert.equal(attentionAt(5000, null), 0);
    assert.equal(attentionAt(5000, { from: null, to: null }), 0);
    assert.equal(attentionAt(900, { from: 1000, to: null }), 0);
  });

  test("the person's while talking goes on, however long", () => {
    const talk = { from: 1000, to: null };
    assert.ok(attentionAt(1000 + ATTENTION.arriveMs / 2, talk) > 0.3);
    assert.equal(attentionAt(1000 + ATTENTION.arriveMs, talk), 1);
    assert.equal(attentionAt(1000 + 3_600_000, talk), 1);
  });

  test("and for ten seconds after the last word, then let go slowly", () => {
    const talk = { from: 0, to: 4000 };
    assert.equal(ATTENTION.holdMs, 10_000);
    assert.equal(attentionAt(4000 + 9_999, talk), 1);
    const leaving = attentionAt(4000 + 10_000 + ATTENTION.leaveMs / 2, talk);
    assert.ok(leaving > 0.3 && leaving < 0.7, String(leaving));
    assert.equal(attentionAt(4000 + 10_000 + ATTENTION.leaveMs, talk), 0);
    // Never a jump back toward the person on the way out.
    let before = 1;
    for (let ms = 14_000; ms <= 16_000; ms += 50) {
      const a = attentionAt(ms, talk);
      assert.ok(a <= before + 1e-9);
      before = a;
    }
  });

  test("the hold is the face's own setting", () => {
    const talk = { from: 0, to: 1000 };
    assert.equal(attentionAt(1000 + 2_500, talk, 2000) < 1, true);
    assert.equal(attentionAt(1000 + 25_000, talk, 30_000), 1);
    assert.ok(attentionAt(1000 + 100, talk, 0) < 1);
  });

  test("attending takes the wandering out of the eyes and leaves the blink alone", () => {
    const life = ambientAt(7.3, { gaze: 1 });
    const held = attend({ ...life, gazeX: 0.4, gazeY: -0.2, yaw: 5, roll: 2 }, 1);
    assert.equal(Math.abs(held.gazeX), 0);
    assert.equal(Math.abs(held.gazeY), 0);
    assert.ok(Math.abs(held.yaw) < 5 && Math.abs(held.yaw) > 0, "the head keeps some of its own movement");
    assert.equal(held.blinkL, life.blinkL);
    assert.equal(held.pitch, life.pitch);
    assert.equal(attend(life, 0), life);
  });
});

describe("what a face does left alone", () => {
  test("every manner is a mood idle life has", () => {
    for (const [name, manner] of Object.entries(IDLE_MANNERS)) {
      assert.ok(Object.hasOwn(AMBIENT_PRESETS, manner.preset), name);
      assert.ok(manner.label.length > 0);
      assert.ok(!("label" in mannerOptions(name)));
    }
    assert.deepEqual(mannerOptions("constructor"), mannerOptions("wandering"));
  });

  test("still means the eyes and the head do not wander, and it still blinks and breathes", () => {
    const still = mannerOptions("still");
    let moved = 0;
    let blinked = 0;
    for (let t = 0; t < 60; t += 0.05) {
      const a = ambientAt(t, still);
      moved = Math.max(moved, Math.abs(a.gazeX), Math.abs(a.gazeY), Math.abs(a.yaw), Math.abs(a.roll));
      blinked = Math.max(blinked, a.blinkL);
    }
    assert.ok(moved < 1e-6, String(moved));
    assert.ok(blinked > 0.9);
  });

  test("bored rests with the lids part of the way down, and a blink still closes them", () => {
    const bored = mannerOptions("bored");
    let lowest = 1;
    let highest = 0;
    for (let t = 0; t < 60; t += 0.02) {
      const a = ambientAt(t, bored);
      lowest = Math.min(lowest, a.blinkL);
      highest = Math.max(highest, a.blinkL);
      assert.ok(a.blinkL >= 0 && a.blinkL <= 1);
    }
    assert.ok(lowest > 0.05 && lowest < 0.3, `resting lid ${lowest}`);
    assert.ok(highest > 0.95, `a blink reaches ${highest}`);
    // The others rest with the eyes open.
    assert.equal(Math.min(...Array.from({ length: 200 }, (_, i) => ambientAt(i * 0.07, mannerOptions("wandering")).blinkL)), 0);
  });
});

describe("a mouth timed by a voice that says when its words fall", () => {
  const shapes = (w: string): Word => (w === "…" ? { visemes: [], times: [], durations: [] } : { visemes: ["PP", "aa"], times: [0, 1], durations: [1, 1] });

  test("each word's shapes are spread over the time that word takes", () => {
    const steps = layTimedWords(["ba", "ba"], [100, 600], [200, 400], shapes);
    assert.deepEqual(steps, [
      { at: 0, viseme: "sil" },
      { at: 100, viseme: "PP" },
      { at: 200, viseme: "aa" },
      { at: 300, viseme: "sil" },
      { at: 600, viseme: "PP" },
      { at: 800, viseme: "aa" },
      { at: 1000, viseme: "sil" },
    ]);
    // Shut in the gap between the two words, open inside each.
    assert.ok(mouthAt(steps, 450).mouthOpen <= 0.05);
    assert.ok(mouthAt(steps, 900).mouthOpen > 0.3);
  });

  test("a word with nothing to say, or no time to say it in, is passed over", () => {
    const steps = layTimedWords(["…", "ba", "ba"], [0, 50, 400], [40, 0, 100], shapes);
    assert.deepEqual(steps.map((s) => s.viseme), ["sil", "PP", "aa", "sil"]);
    assert.deepEqual(layTimedWords([], [], [], shapes), [{ at: 0, viseme: "sil" }]);
  });

  test("shapes a voice names itself are taken as given, and a name nobody knows is silence", () => {
    const steps = layTimedVisemes(["aa", "wobble", "PP"], [0, 100, 200], [100, 100, 100]);
    assert.deepEqual(steps.map((s) => s.viseme), ["aa", "sil", "PP", "sil"]);
    assert.equal(steps.at(-1)?.at, 300);
  });
});
