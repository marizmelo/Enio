// A photo face, alive on a canvas: the one loop that the builder's preview
// and Enio's own window both run, so a face looks in Enio as it looked where
// it was made.
//
// Each frame it asks idle life where the face is, gives the eyes to the
// person while they are being spoken with (and for a while after), lets the
// eyes follow a pointer that is over the face, lays the mood and the mouth
// on top, and draws. It knows nothing of where speech comes from: whoever
// owns it says what the mouth is doing through `mouth`.

import { ambientAt } from "../engine/ambient.js";
import { ATTENTION, attend, attentionAt, mannerOptions } from "../engine/attention.js";
import { makePose, poseFace } from "../engine/face.js";
import { DEFAULT_LOOK, headSizeFor, lookOf, panelZoom } from "../engine/pack.js";
import { frameHead } from "../engine/stage.js";
import { sizedMouth } from "../engine/visemes.js";
import { createPhotoRenderer } from "./photo-renderer.js";

const AT_REST = Object.freeze({ mouthOpen: 0, smile: 0, pucker: 0, lipUp: 0 });
const NO_NOD = Object.freeze({ pitch: 0, brow: 0 });

/**
 * What each mood adds to the face. The names are the ones the 3D head takes,
 * so the window's director drives either. `preset` swaps idle life's own
 * mood while it lasts.
 */
export const FACE_MOODS = Object.freeze({
  neutral: {},
  happy: { smile: 0.45, squint: 0.12, brow: 0.12, preset: "happy" },
  sad: { smile: -0.32, brow: -0.45, pitch: -2.5 },
  sleep: { blink: 1, pitch: -7, brow: -0.15, still: true },
});

/** Where the eyes go when the window says so: thinking looks up, working down. */
export const FACE_GAZES = Object.freeze({
  camera: null,
  ahead: null,
  up: { x: 0.28, y: -0.55 },
  down: { x: -0.08, y: 0.5 },
});

// How far from between the eyes, in eye distances on the screen, a pointer
// has to be for the eyes to be turned all the way to it.
const POINTER_REACH = 2.4;

/** Where the eyes turn for a pointer at this offset from between them. */
export function gazeToward(dx, dy, iod) {
  const reach = Math.max(1, iod) * POINTER_REACH;
  return { x: Math.max(-1, Math.min(1, dx / reach)), y: Math.max(-0.9, Math.min(0.9, dy / reach)) };
}

/**
 * @param mouth called each frame with `performance.now()`; answers what
 *   speech is doing: `{ say, nod, talking }`, or nothing when silent
 * @param extra controls added last, for sliders in the builder
 * @param onFrame called after each drawing with the pose and where it sits
 * @param compact whether this is the avatar's compact size, where a face is
 *   drawn bigger by what it asks (`look.compactZoom`)
 * @param zoom how many times bigger the person has the head in the panel;
 *   theirs and the window's, not the face's, and nothing in the compact size
 */
export function createLiveFace(canvas, { mouth = null, extra = null, onFrame = null, headMaxDeg = 8, compact = false, zoom = 1 } = {}) {
  const renderer = createPhotoRenderer(canvas);
  let scene = null;
  let look = { ...DEFAULT_LOOK };
  let frame = 0;
  let running = false;
  let visible = true;
  let idle = true;
  const started = performance.now();
  let last = started;
  // What the window asked for, and where the face has got to on the way.
  const want = { mood: "neutral", gaze: "camera", listening: false };
  const now_ = { smile: 0, squint: 0, brow: 0, blink: 0, pitch: 0, still: 0, gazeX: 0, gazeY: 0, gazeHold: 0, pointerX: 0, pointerY: 0, pointer: 0 };
  let pointer = null;
  // The person's zoom as asked for, and where the head has got to on the
  // way: a wheel reports in steps, and a head that jumped by steps would
  // look dropped. What is asked is held to the face's own range where it is
  // read, since the range is the face's and a face arrives after the zoom.
  let zoomAsked = zoom;
  let zoomNow = panelZoom(zoomAsked, look);
  const talk = { from: null, to: null };
  let view = { scale: 1, x: 0, y: 0 };

  const toward = (key, target, dt, tau) => {
    now_[key] += (target - now_[key]) * (1 - Math.exp(-dt / tau));
  };

  const draw = () => {
    frame = running ? requestAnimationFrame(draw) : 0;
    if (!scene || !visible) return;
    const now = performance.now();
    const dt = Math.min(100, now - last);
    last = now;
    const s = mouth?.(now) ?? null;
    // Talking, or being talked to, is what the eyes attend to.
    const engaged = Boolean(s?.talking) || want.listening;
    if (engaged) {
      if (talk.from === null || talk.to !== null) talk.from = now;
      talk.to = null;
    } else if (talk.from !== null && talk.to === null) {
      talk.to = now;
    }

    const mood = FACE_MOODS[want.mood] ?? FACE_MOODS.neutral;
    toward("smile", mood.smile ?? 0, dt, 380);
    toward("squint", mood.squint ?? 0, dt, 380);
    toward("brow", (mood.brow ?? 0) + (want.listening ? 0.22 : 0), dt, 320);
    toward("blink", mood.blink ?? 0, dt, 700);
    toward("pitch", mood.pitch ?? 0, dt, 900);
    toward("still", mood.still ? 1 : 0, dt, 700);
    const told = FACE_GAZES[want.gaze] ?? null;
    toward("gazeHold", told ? 1 : 0, dt, 160);
    if (told) {
      toward("gazeX", told.x, dt, 140);
      toward("gazeY", told.y, dt, 140);
    }
    // A face set not to follow is told of no pointer at all, here and not
    // where the pointer is reported: the builder and Enio's pane both report
    // it, and one of them forgetting to ask would be a face that follows.
    const seen = look.followPointer ? pointer : null;
    toward("pointer", seen ? 1 : 0, dt, seen ? 90 : 420);
    if (seen) {
      const f = scene.face.frame;
      const g = gazeToward(pointer.x - (f.ox * view.scale + view.x), pointer.y - (f.oy * view.scale + view.y), f.iod * view.scale);
      toward("pointerX", g.x, dt, 70);
      toward("pointerY", g.y, dt, 70);
    }

    const seconds = (now - started) / 1000;
    const manner = mood.preset ? { preset: mood.preset } : mannerOptions(look.idle);
    let life = ambientAt(seconds, { ...manner, headMaxDeg, intensity: idle ? 1 - 0.85 * now_.still : 0 });
    const attention = Math.max(attentionAt(now, talk, look.holdSeconds * 1000), now_.gazeHold);
    // A pointer over the face has the eyes unless somebody is being spoken with.
    const follow = now_.pointer * (1 - attentionAt(now, talk, look.holdSeconds * 1000)) * (1 - now_.gazeHold) * (1 - now_.still);
    life = attend(life, Math.max(attention, follow));
    const say = sizedMouth(s?.say ?? AT_REST, look.mouthReach);
    const nod = s?.nod ?? NO_NOD;
    const x = extra?.() ?? null;
    const lids = Math.max(now_.blink, x?.blink ?? 0);
    const controls = {
      blinkL: Math.max(life.blinkL, lids),
      blinkR: Math.max(life.blinkR, lids),
      squint: life.squint + now_.squint,
      // A mouth pressing shut for a b or an m takes the breath's parting with it.
      mouthOpen: (x?.mouthOpen ?? 0) + say.mouthOpen + (say.mouthOpen < 0 ? 0 : life.lipPart),
      lipUp: (x?.lipUp ?? 0) + say.lipUp,
      smile: (x?.smile ?? 0) + life.smile + say.smile + now_.smile,
      pucker: (x?.pucker ?? 0) + say.pucker,
      browL: (x?.brow ?? 0) + life.brow + nod.brow + now_.brow,
      browR: (x?.brow ?? 0) + life.brow + nod.brow + now_.brow,
      gazeX: life.gazeX + now_.gazeX * now_.gazeHold + now_.pointerX * follow + (x?.gazeX ?? 0),
      gazeY: life.gazeY + now_.gazeY * now_.gazeHold + now_.pointerY * follow + (x?.gazeY ?? 0),
      // The head goes a little way with eyes that follow a pointer.
      yaw: life.yaw + now_.pointerX * follow * 3.5 + (x?.yaw ?? 0),
      pitch: life.pitch + nod.pitch + now_.pitch - now_.pointerY * follow * 2.5 + (x?.pitch ?? 0),
      roll: life.roll + (x?.roll ?? 0),
      dx: life.dx,
      dy: life.dy,
      teethApart: look.teethApart,
    };
    const began = performance.now();
    poseFace(scene.face, controls, scene.pose);
    // The head is sized against the shorter side, in the middle of the
    // longer: a tall narrow pane must not push it off both edges.
    const side = Math.min(canvas.width, canvas.height);
    // Bigger in the compact avatar, about the same middle: the face stays
    // where it was and what is lost is the air round it.
    zoomNow += (panelZoom(zoomAsked, look) - zoomNow) * (1 - Math.exp(-dt / 70));
    view = frameHead(scene.face, { width: side, height: side }, { headSize: headSizeFor(look, compact, zoomNow) });
    view = { scale: view.scale, x: view.x + (canvas.width - side) / 2, y: view.y + (canvas.height - side) / 2 };
    const shown = scene.photo !== false;
    renderer.draw(scene.pose, {
      view,
      // With the photo hidden the dots stand on black, which is the picture
      // a video model is driven with.
      background: shown ? look.background : [0, 0, 0],
      feather: look.feather,
      teeth: look.teeth,
      flesh: look.flesh,
      photo: shown,
    });
    onFrame?.(scene.pose, view, { controls, attention, ms: performance.now() - began });
  };

  return {
    /** @param keyImages one picture for each of `face.keys`, in their order */
    setFace(face, image, keyImages = [], nextLook = look) {
      scene = { face, pose: makePose(face), photo: true };
      look = lookOf(nextLook);
      // The size a face opens at is not a move: no growing in from 1.
      zoomNow = panelZoom(zoomAsked, look);
      renderer.setFace(face, image, keyImages);
    },
    setLook(next) {
      look = lookOf({ ...look, ...next });
    },
    showPhoto(on) {
      if (scene) scene.photo = Boolean(on);
    },
    /** Drawn as the compact avatar draws it, or as the panel does. */
    setCompact(on) {
      compact = Boolean(on);
    },
    /**
     * The person's zoom of the panel's face, held to what this face may be
     * zoomed to.
     * @returns the zoom the head is now going to
     */
    setZoom(next) {
      zoomAsked = panelZoom(next, look);
      return zoomAsked;
    },
    /** The zoom the head is at or going to, as this face allows it. */
    get zoom() {
      return panelZoom(zoomAsked, look);
    },
    /** The look as it is drawn: what a zoom's caps are worked out from. */
    get look() {
      return look;
    },
    /** Idle life on or off: off, the face moves only as it is told. */
    setIdle(on) {
      idle = Boolean(on);
    },
    setMood(mood) {
      want.mood = Object.hasOwn(FACE_MOODS, mood) ? mood : "neutral";
    },
    setGaze(target) {
      want.gaze = Object.hasOwn(FACE_GAZES, target) ? target : "camera";
    },
    setListening(on) {
      want.listening = Boolean(on);
    },
    /** A pointer over the face, in the canvas's own pixels; null when it leaves. */
    setPointer(at) {
      pointer = at ? { x: at.x, y: at.y } : null;
    },
    /** How long the eyes stay on the person after talking, as the face has it. */
    get holdMs() {
      return (look.holdSeconds ?? ATTENTION.holdMs / 1000) * 1000;
    },
    start() {
      if (running) return;
      running = true;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    },
    stop() {
      running = false;
      cancelAnimationFrame(frame);
    },
    setVisible(on) {
      visible = Boolean(on);
    },
    dispose() {
      running = false;
      cancelAnimationFrame(frame);
      renderer.dispose();
    },
  };
}
