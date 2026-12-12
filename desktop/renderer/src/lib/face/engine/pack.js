// A face as it is kept: the pictures' landmarks as whole numbers and how the
// head is framed, which is everything needed to build the moving face again
// without finding it in the pictures a second time.
//
// The window that plays a face never runs the model that finds one. It reads
// this, and the pictures.

import { buildFace } from "./face.js";
import { attachKeys, buildKey } from "./keys.js";
import { STAGE_DEFAULTS } from "./stage.js";
import { ATTENTION, DEFAULT_MANNER, IDLE_MANNERS } from "./attention.js";
import { MOUTH_REACH } from "./visemes.js";

export const PACK_FORMAT = 1;
// A landmark is kept as hundred-thousandths of the picture: a fiftieth of a
// pixel in a picture two thousand across, in a third of the bytes.
const UNIT = 1e5;

export function packPoints(landmarks) {
  const out = [];
  for (const p of landmarks) out.push(Math.round(p.x * UNIT), Math.round(p.y * UNIT), Math.round((p.z ?? 0) * UNIT));
  return out;
}

export function unpackPoints(points) {
  const out = [];
  for (let i = 0; i + 2 < points.length; i += 3) out.push({ x: points[i] / UNIT, y: points[i + 1] / UNIT, z: points[i + 2] / UNIT });
  return out;
}

export const DEFAULT_LOOK = Object.freeze({
  headSize: STAGE_DEFAULTS.headSize,
  feather: 0.14,
  background: [0, 0, 0],
  teeth: [0.8, 0.78, 0.73],
  flesh: [0.6, 0.3, 0.3],
  idle: DEFAULT_MANNER,
  holdSeconds: ATTENTION.holdMs / 1000,
  // Whether its eyes go to a pointer that is over it.
  followPointer: true,
  // How far the upper teeth are moved up and the lower teeth down, in eye
  // distances: both by the same amount, and toward each other below zero.
  teethApart: 0,
  // How big its mouth shapes are while it talks, as a share of the table's own.
  mouthReach: 1,
  // How many times bigger the head is drawn in the avatar's compact size.
  // The framing that suits a panel leaves a head with air round it, and in a
  // thumbnail that air is most of the picture: half as big again by default.
  compactZoom: 1.5,
});

/** The least and the most a head is enlarged in the compact avatar. */
export const COMPACT_ZOOM = [1, 3];

/** The head's share of the stage, forehead to chin, for the size the avatar is shown at. */
export function headSizeFor(look, compact) {
  return look.headSize * (compact ? look.compactZoom : 1);
}

/** As far as the teeth may be moved either way: past it they leave the mouth. */
export const TEETH_APART_MOST = 0.15;

/**
 * Two names a person would read as one: capitals and spacing aside. Enio
 * refuses a save by the same rule (`sameFaceName` in avatar-faces.ts); this
 * one is so the builder can say it before the press.
 */
export const sameFaceName = (a, b) => plainName(a) === plainName(b);
const plainName = (name) => String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Whose name a new save would take: every save is a new face, and a name is
 * one face. `reserved` is the names Enio keeps for the faces that come with
 * it, sent with the list, so they are refused here even where such a face
 * is missing from this machine.
 * @returns the name as it is already written and whether it is Enio's own, or null
 */
export function takenName(faces, reserved, name) {
  if (!plainName(name)) return null;
  const kept = (reserved ?? []).find((r) => sameFaceName(r, name));
  if (kept) return { name: kept, reserved: true };
  const face = faces.find((f) => sameFaceName(f.name, name));
  return face ? { name: face.name, reserved: Boolean(face.shipped) } : null;
}

/**
 * The faces of a list whose name another face in it also has. A save can no
 * longer make one, but faces saved before that rule are kept, and for those
 * the hour each was saved is still the only thing that tells them apart.
 * @returns a set of ids
 */
export function sharedNames(faces) {
  const shared = new Set();
  for (const a of faces) {
    if (faces.some((b) => b !== a && sameFaceName(a.name, b.name))) shared.add(a.id);
  }
  return shared;
}

/** A kept look with anything missing or unknown put right. */
export function lookOf(look) {
  const l = { ...DEFAULT_LOOK, ...(look ?? {}) };
  if (!Object.hasOwn(IDLE_MANNERS, l.idle)) l.idle = DEFAULT_MANNER;
  if (!(l.holdSeconds >= 0 && l.holdSeconds <= 60)) l.holdSeconds = DEFAULT_LOOK.holdSeconds;
  // On unless it was turned off: a face saved before there was a choice follows.
  l.followPointer = l.followPointer !== false;
  if (!(Math.abs(l.teethApart) <= TEETH_APART_MOST)) l.teethApart = 0;
  if (!(l.mouthReach >= MOUTH_REACH[0] && l.mouthReach <= MOUTH_REACH[1])) l.mouthReach = 1;
  if (!(l.compactZoom >= COMPACT_ZOOM[0] && l.compactZoom <= COMPACT_ZOOM[1])) l.compactZoom = DEFAULT_LOOK.compactZoom;
  return l;
}

/**
 * The moving face a kept face describes.
 * @returns `face` with its keys attached, `files` naming the portrait's
 *   picture and then each key's in the order of `face.keys`, and `skipped`:
 *   a key that no longer lines up is left out and named, never a failure of
 *   the whole face
 */
export function faceFromPack(pack) {
  const images = Array.isArray(pack?.images) ? pack.images : [];
  const neutral = images.find((i) => i.role === "neutral");
  if (!neutral) throw new Error("This face has no portrait.");
  const face = buildFace(unpackPoints(neutral.points), neutral.width, neutral.height);
  const keys = [];
  const files = [neutral.file];
  const skipped = [];
  for (const image of images) {
    if (image.role === "neutral") continue;
    try {
      const key = buildKey(face, image.role, unpackPoints(image.points), image.width, image.height);
      if (image.gain) key.gain = image.gain;
      keys.push(key);
      files.push(image.file);
    } catch (err) {
      skipped.push({ role: image.role, reason: err?.message ?? String(err) });
    }
  }
  attachKeys(face, keys);
  return { face, files, skipped, look: lookOf(pack.look), name: pack.name ?? "" };
}
