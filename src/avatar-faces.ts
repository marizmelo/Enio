import { createHash, randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { config, projectRoot } from "./config.js";
import { avatarDir, avatarInstalled, readAvatarMeta, writeAvatarMeta } from "./avatar.js";

/**
 * Photo faces: a face made from a person's own photographs, kept beside the
 * 3D head and picked instead of it.
 *
 * A face is a folder, `<dataDir>/avatar/faces/<id>/`: the pictures, each
 * named by the hash of its bytes, and `face.json`, which names them and
 * holds where the landmarks are in each. The folder is the truth and
 * `face.json` is written last, so a folder without one is a face still being
 * put together and is listed nowhere. Nothing here finds a face in a
 * picture: the builder does that, once, and the window that plays a face
 * reads the points from this file.
 *
 * Everything that reaches a path is held to a pattern first. An id is made
 * here and never taken from a name; a picture's file name is made here from
 * its bytes; and a picture is handed out only when `face.json` names it.
 *
 * A picture is refused when it carries more than a picture: a camera writes
 * where and when a photograph was taken into the file, and a face is exactly
 * the file a person might pass on. The builder draws each picture afresh
 * before sending it, which leaves all of that behind; this is the check that
 * it did.
 *
 * One face is not a person's: it comes with Enio, from `examples/faces/`,
 * and is listed with the others. It is read and never written, so it cannot
 * be saved over or deleted, and its name is kept from every other face.
 *
 * A save in the builder is a new face, so a face's pictures and points are
 * never written over. The one thing written in place is how a face is shown
 * (`setFaceLook`): the settings of the builder's In Enio tab, which hold no
 * picture, point or name. For the face that comes with Enio those are a
 * person's and are kept in the data folder, beside the checkout's file and
 * never in it.
 */

export const FACE_FORMAT = 1;

/** What a key image may be. Held to the engine's own table by a test. */
export const FACE_KEY_ROLES = [
  "mouth-ah",
  "mouth-ee",
  "mouth-oo",
  "mouth-mm",
  "mouth-ff",
  "smile",
  "smile-teeth",
  "eyes-closed",
  "eyes-half",
  "brows-up",
  "brows-down",
] as const;
export type FaceRole = "neutral" | (typeof FACE_KEY_ROLES)[number];

/** How a face behaves left alone. Held to the engine's own table by a test. */
export const FACE_IDLE = ["wandering", "attentive", "bored", "still"] as const;
/** How far a face's upper teeth may be moved up and its lower teeth down, in eye distances: the engine's TEETH_APART_MOST. */
export const FACE_TEETH_APART_MOST = 0.15;
/** How small and how big a face's talking mouth may be made: the engine's MOUTH_REACH. */
export const FACE_MOUTH_REACH = [0.3, 1.3] as const;
/** The least and the most a head is enlarged in the compact avatar: the engine's COMPACT_ZOOM. */
export const FACE_COMPACT_ZOOM = [1, 3] as const;

/**
 * How a face is shown, and nothing of what it is: the settings a person may
 * change on a saved face without making a new one. The colours of a look are
 * left out: they are read off the pictures.
 */
export const FACE_SETTINGS = ["headSize", "feather", "idle", "holdSeconds", "followPointer", "teethApart", "mouthReach", "compactZoom"] as const;

/** MediaPipe's count: 478 points, three numbers each. */
export const FACE_POINTS = 478 * 3;
export const FACE_LIMITS = {
  // Every save in the builder is a face of its own, kept until a person
  // deletes it, so this is how many saves there may be and not how many people.
  faces: 100,
  /** One picture, after the builder has drawn it afresh. */
  imageBytes: 12 * 1024 * 1024,
  /** Pictures in one folder: every role once, with room for ones replaced before a save. */
  files: 40,
  name: 60,
  side: 8192,
} as const;

export interface FaceImage {
  role: FaceRole;
  file: string;
  width: number;
  height: number;
  /** x, y, z of each landmark, as hundred-thousandths of the picture's width. */
  points: number[];
  /** What brings this picture's light to the portrait's, per channel. */
  gain?: [number, number, number];
}

export interface FaceLook {
  headSize: number;
  feather: number;
  background: [number, number, number];
  teeth: [number, number, number];
  flesh: [number, number, number];
  /** What it does left alone; absent on a face saved before there was a choice. */
  idle?: (typeof FACE_IDLE)[number];
  /** How long its eyes stay on the person after the last word. */
  holdSeconds?: number;
  /** Whether its eyes go to a pointer over it; absent means they do. */
  followPointer?: boolean;
  /** How far the upper teeth are moved up and the lower teeth down, in eye distances; absent means not at all. */
  teethApart?: number;
  /** How big its mouth shapes are while it talks, as a share of the usual; absent means the usual. */
  mouthReach?: number;
  /** How many times bigger the head is drawn in the avatar's compact size; absent means the engine's default. */
  compactZoom?: number;
}

export interface FaceFile {
  format: typeof FACE_FORMAT;
  name: string;
  rev: number;
  images: FaceImage[];
  look: FaceLook;
}

export interface FaceSummary {
  id: string;
  name: string;
  rev: number;
  roles: FaceRole[];
  /** When it was saved, in milliseconds; 0 for one that comes with Enio, which nobody saved. */
  saved: number;
  /** It comes with Enio: it is not saved over or deleted, and nothing else takes its name. */
  shipped: boolean;
}

/**
 * The faces that come with Enio: the folder each is in under
 * `examples/faces/`, and the name it goes by. The name is the table's and
 * not the file's, so what is reserved and what is listed cannot differ.
 */
export const SHIPPED_FACES: Readonly<Record<string, string>> = { enio: "Enio" };
/** Names no face of a person's may take, whether or not the shipped face is on this machine. */
export const RESERVED_FACE_NAMES: readonly string[] = Object.values(SHIPPED_FACES);
export const shippedFacesDir = (): string => process.env.ENIO_BUILTIN_FACES ?? join(projectRoot, "examples", "faces");
const isShipped = (id: string): boolean => Object.hasOwn(SHIPPED_FACES, id);

/** When a face's file was last written; 0 for one that cannot be asked, or that nobody saved. */
function savedAt(id: string): number {
  if (isShipped(id)) return 0;
  try {
    return Math.round(statSync(join(folder(id), JSON_NAME)).mtimeMs);
  } catch {
    return 0;
  }
}

const summaryOf = (id: string, face: FaceFile): FaceSummary => ({
  id,
  name: face.name,
  rev: face.rev,
  roles: face.images.map((i) => i.role),
  saved: savedAt(id),
  shipped: isShipped(id),
});

/**
 * Two names a person would read as one: capitals and spacing aside. The
 * builder asks the same before the press (`sameFaceName` in the engine's
 * pack.js), and a test holds the two to each other.
 */
export const sameFaceName = (a: string, b: string): boolean => plainName(a) === plainName(b);
const plainName = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

export class FaceRefused extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 413 = 400,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

const ID = /^[a-f0-9]{12}$/;
const FILE = /^[a-f0-9]{24}\.(png|jpg)$/;
const JSON_NAME = "face.json";

export function facesDir(): string {
  return join(avatarDir(), "faces");
}

/** An id a face can have: one made here, or one from the closed table of shipped faces. */
const isFaceId = (id: string): boolean => ID.test(id) || isShipped(id);

const folder = (id: string): string => {
  if (isShipped(id)) return join(shippedFacesDir(), id);
  if (!ID.test(id)) throw new FaceRefused("No such face.", 404);
  return join(facesDir(), id);
};

/**
 * The folder of a face that may be written: a person's. Everything that
 * writes, saves or deletes asks here, so the face that comes with Enio is
 * the same on every machine and no request can change it in the checkout.
 */
const ownFolder = (id: string): string => {
  if (isShipped(id)) {
    throw new FaceRefused("This face comes with Enio and stays as it is. Save it under another name to make one of your own.", 409);
  }
  return folder(id);
};

/**
 * PNG or JPEG, and nothing in it but the picture.
 * @returns the extension, or the reason it is refused
 */
export function pictureKind(bytes: Buffer): { ext: "png" | "jpg" } | { refused: string } {
  const png = bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (png) {
    for (let at = 8; at + 12 <= bytes.length; ) {
      const length = bytes.readUInt32BE(at);
      const type = bytes.toString("latin1", at + 4, at + 8);
      // Text, the date and camera data: none of it is the picture.
      if (["tEXt", "zTXt", "iTXt", "eXIf", "tIME"].includes(type)) {
        return { refused: `This PNG carries ${type} data besides the picture. Save it again without metadata.` };
      }
      if (type === "IEND") return { ext: "png" };
      at += 12 + length;
    }
    return { refused: "This PNG is cut short." };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 4 <= bytes.length; ) {
      if (bytes[at] !== 0xff) return { refused: "This JPEG could not be read." };
      const marker = bytes[at + 1] ?? 0;
      // The picture's own data begins: nothing after it is a header.
      if (marker === 0xda) return { ext: "jpg" };
      // EXIF and XMP, IPTC, and a comment.
      if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
        return { refused: "This JPEG carries camera data besides the picture. Save it again without metadata." };
      }
      at += 2 + bytes.readUInt16BE(at + 2);
    }
    return { refused: "This JPEG is cut short." };
  }
  return { refused: "A face's picture is a PNG or a JPEG." };
}

function readJson(id: string): FaceFile | null {
  try {
    const face = JSON.parse(readFileSync(join(folder(id), JSON_NAME), "utf8")) as FaceFile;
    if (checkFace(face, id).length) return null;
    if (!isShipped(id)) return face;
    const shipped = { ...face, name: SHIPPED_FACES[id] ?? face.name };
    // With this person's settings over the checkout's, when they still make
    // a face; settings that no longer do are passed over, and it is as shipped.
    const mine = shippedSettings(id);
    if (!mine) return shipped;
    const set = { ...shipped, rev: shipped.rev + mine.rev, look: { ...shipped.look, ...mine.look } };
    return checkFace(set, id).length ? shipped : set;
  } catch {
    return null;
  }
}

/** The settings in something sent or stored: the known ones that are said, and nothing else. */
function settingsOf(look: unknown): Partial<FaceLook> {
  const out: Record<string, unknown> = {};
  if (!look || typeof look !== "object") return out;
  for (const key of FACE_SETTINGS) {
    const value = (look as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out as Partial<FaceLook>;
}

/** Where this person's settings for a face that comes with Enio are kept. `id` is from the closed table. */
const shippedSettingsPath = (id: string): string => join(avatarDir(), "shipped", `${id}.json`);

/** Those settings, and how many times they were set, which moves the face's revision so the window draws it again. */
function shippedSettings(id: string): { rev: number; look: Partial<FaceLook> } | null {
  try {
    const kept = JSON.parse(readFileSync(shippedSettingsPath(id), "utf8")) as { rev?: unknown; look?: unknown };
    if (!Number.isInteger(kept.rev) || (kept.rev as number) < 1) return null;
    return { rev: kept.rev as number, look: settingsOf(kept.look) };
  } catch {
    return null;
  }
}

/** A look as it is kept in a face's file: a setting left where it does nothing is left out. */
const keptLook = (look: FaceLook): FaceLook => ({
  headSize: look.headSize,
  feather: look.feather,
  background: look.background,
  teeth: look.teeth,
  flesh: look.flesh,
  ...(look.idle ? { idle: look.idle } : {}),
  ...(look.holdSeconds !== undefined ? { holdSeconds: look.holdSeconds } : {}),
  ...(look.followPointer !== undefined ? { followPointer: look.followPointer } : {}),
  ...(look.teethApart ? { teethApart: look.teethApart } : {}),
  ...(look.mouthReach !== undefined && look.mouthReach !== 1 ? { mouthReach: look.mouthReach } : {}),
  // Kept whenever it was said, the default included: a face keeps the
  // zoom it was saved at if the default is ever changed.
  ...(look.compactZoom !== undefined ? { compactZoom: look.compactZoom } : {}),
});

function writeWhole(path: string, value: unknown): void {
  const tmp = join(dirname(path), `.${process.pid}.${randomBytes(4).toString("hex")}.part`);
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

const isColour = (c: unknown): c is [number, number, number] =>
  Array.isArray(c) && c.length === 3 && c.every((v) => typeof v === "number" && v >= 0 && v <= 4);

/**
 * Everything wrong with a face, each in a sentence, all at once. `id` is the
 * folder its pictures must already be in.
 */
export function checkFace(face: unknown, id: string): string[] {
  const issues: string[] = [];
  if (!face || typeof face !== "object") return ["A face is an object."];
  const f = face as Partial<FaceFile>;
  if (f.format !== FACE_FORMAT) issues.push(`This is not a face of format ${FACE_FORMAT}.`);
  if (typeof f.name !== "string" || !f.name.trim() || f.name.length > FACE_LIMITS.name || /[\r\n\t]/.test(f.name)) {
    issues.push(`A face has a name of one line, up to ${FACE_LIMITS.name} characters.`);
  }
  if (!Number.isInteger(f.rev) || (f.rev ?? -1) < 0) issues.push("A face's revision is a whole number.");
  const look = f.look as Partial<FaceLook> | undefined;
  if (!look || typeof look !== "object") issues.push("A face says how it is framed.");
  else {
    if (!(typeof look.headSize === "number" && look.headSize >= 0.1 && look.headSize <= 1)) issues.push("The head's size is between 0.1 and 1.");
    if (!(typeof look.feather === "number" && look.feather >= 0 && look.feather <= 0.5)) issues.push("The edge fade is between 0 and 0.5.");
    for (const key of ["background", "teeth", "flesh"] as const) {
      if (!isColour(look[key])) issues.push(`The ${key} colour is three numbers.`);
    }
    if (look.idle !== undefined && !(FACE_IDLE as readonly unknown[]).includes(look.idle)) {
      issues.push(`What a face does left alone is one of: ${FACE_IDLE.join(", ")}.`);
    }
    if (look.holdSeconds !== undefined && !(typeof look.holdSeconds === "number" && look.holdSeconds >= 0 && look.holdSeconds <= 60)) {
      issues.push("The eyes stay on the person for between 0 and 60 seconds.");
    }
    if (look.followPointer !== undefined && typeof look.followPointer !== "boolean") {
      issues.push("Whether the eyes follow the pointer is yes or no.");
    }
    if (look.teethApart !== undefined && !(typeof look.teethApart === "number" && Math.abs(look.teethApart) <= FACE_TEETH_APART_MOST)) {
      issues.push(`The teeth are moved by at most ${FACE_TEETH_APART_MOST} either way.`);
    }
    if (look.mouthReach !== undefined && !(typeof look.mouthReach === "number" && look.mouthReach >= FACE_MOUTH_REACH[0] && look.mouthReach <= FACE_MOUTH_REACH[1])) {
      issues.push(`How far the mouth moves is between ${FACE_MOUTH_REACH[0]} and ${FACE_MOUTH_REACH[1]}.`);
    }
    if (look.compactZoom !== undefined && !(typeof look.compactZoom === "number" && look.compactZoom >= FACE_COMPACT_ZOOM[0] && look.compactZoom <= FACE_COMPACT_ZOOM[1])) {
      issues.push(`The compact avatar's zoom is between ${FACE_COMPACT_ZOOM[0]} and ${FACE_COMPACT_ZOOM[1]}.`);
    }
  }
  if (!Array.isArray(f.images) || f.images.length === 0) {
    issues.push("A face has at least its portrait.");
    return issues;
  }
  if (f.images.length > FACE_KEY_ROLES.length + 1) issues.push("A face has one picture for each thing it can show, and no more.");
  const seen = new Set<string>();
  const roles: readonly string[] = ["neutral", ...FACE_KEY_ROLES];
  let dir: string | null = null;
  try {
    dir = folder(id);
  } catch {
    issues.push("No such face.");
  }
  for (const [n, image] of f.images.entries()) {
    const at = `Picture ${n + 1}`;
    if (!image || typeof image !== "object") {
      issues.push(`${at} is not a picture.`);
      continue;
    }
    if (typeof image.role !== "string" || !roles.includes(image.role)) issues.push(`${at} is of a kind nobody knows.`);
    else if (seen.has(image.role)) issues.push(`There are two pictures for ${image.role}.`);
    else seen.add(image.role);
    if (typeof image.file !== "string" || !FILE.test(image.file)) issues.push(`${at} names no file of this face.`);
    else if (dir && !existsSync(join(dir, image.file))) issues.push(`${at} names a file that was never sent.`);
    for (const side of ["width", "height"] as const) {
      const v = image[side];
      if (!Number.isInteger(v) || v < 16 || v > FACE_LIMITS.side) issues.push(`${at} has no ${side} a picture can have.`);
    }
    const p = image.points;
    if (!Array.isArray(p) || p.length !== FACE_POINTS || !p.every((v) => Number.isInteger(v) && Math.abs(v) < 1e7)) {
      issues.push(`${at} does not have its ${FACE_POINTS / 3} landmarks.`);
    }
    if (image.gain !== undefined && !isColour(image.gain)) issues.push(`${at} has a gain that is not three numbers.`);
  }
  if (!seen.has("neutral")) issues.push("A face has a portrait: the picture called neutral.");
  return issues;
}

export function listFaces(): FaceSummary[] {
  let ids: string[] = [];
  try {
    ids = readdirSync(facesDir()).filter((name) => ID.test(name));
  } catch {
    // No face of a person's yet; the ones that come with Enio are still listed.
  }
  const out: FaceSummary[] = [];
  for (const id of ids.sort()) {
    const face = readJson(id);
    if (face) out.push(summaryOf(id, face));
  }
  // Newest first: the one just saved is the one looked for.
  out.sort((a, b) => b.saved - a.saved);
  // After a person's own, in the table's order: they are always there.
  for (const id of Object.keys(SHIPPED_FACES)) {
    const face = readJson(id);
    if (face) out.push(summaryOf(id, face));
  }
  return out;
}

export function readFace(id: string): FaceFile {
  const face = readJson(id);
  if (!face) throw new FaceRefused("No such face.", 404);
  return face;
}

/**
 * A folder for a face not yet saved. One left unfinished for a day is
 * somebody's closed window, and is cleared the next time one is made.
 *
 * Given a saved face to start `from`, the new folder holds that face's
 * pictures, file for file: a save in the builder is a new face and the one
 * before it is kept, and a picture sent again from the page would have been
 * drawn and compressed again, a little worse each save. Only the pictures the
 * face names are copied, under the names they already have.
 */
export function createFace(from?: unknown): { id: string } {
  let pictures: { dir: string; files: string[] } | null = null;
  if (from !== undefined && from !== null) {
    if (typeof from !== "string") throw new FaceRefused("No such face.", 404);
    pictures = { dir: folder(from), files: readFace(from).images.map((i) => i.file) };
  }
  mkdirSync(facesDir(), { recursive: true });
  const now = Date.now();
  for (const name of readdirSync(facesDir())) {
    if (!ID.test(name) || existsSync(join(facesDir(), name, JSON_NAME))) continue;
    try {
      if (now - statSync(join(facesDir(), name)).mtimeMs > 24 * 3600_000) rmSync(join(facesDir(), name), { recursive: true, force: true });
    } catch {
      // Gone already.
    }
  }
  if (readdirSync(facesDir()).filter((name) => ID.test(name)).length >= FACE_LIMITS.faces) {
    throw new FaceRefused(`There are already ${FACE_LIMITS.faces} faces. Delete one first.`, 409);
  }
  const id = randomBytes(6).toString("hex");
  mkdirSync(join(facesDir(), id));
  for (const file of pictures?.files ?? []) {
    if (FILE.test(file) && existsSync(join(pictures!.dir, file))) copyFileSync(join(pictures!.dir, file), join(facesDir(), id, file));
  }
  return { id };
}

/** One picture into a face's folder, named by what it is. */
export function putFaceImage(id: string, bytes: Buffer): { file: string } {
  const dir = ownFolder(id);
  if (!existsSync(dir)) throw new FaceRefused("No such face.", 404);
  if (bytes.length > FACE_LIMITS.imageBytes) throw new FaceRefused("That picture is too large.", 413);
  const kind = pictureKind(bytes);
  if ("refused" in kind) throw new FaceRefused(kind.refused);
  const file = `${createHash("sha256").update(bytes).digest("hex").slice(0, 24)}.${kind.ext}`;
  if (existsSync(join(dir, file))) return { file };
  if (readdirSync(dir).filter((name) => FILE.test(name)).length >= FACE_LIMITS.files) {
    throw new FaceRefused("This face has too many pictures waiting. Save it, or start again.", 409);
  }
  const tmp = join(dir, `.${file}.${process.pid}.part`);
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, join(dir, file));
  return { file };
}

/**
 * Save a face. The revision named is the one the sender last saw: a save
 * from a window that has fallen behind is answered with the newest and
 * changes nothing. Pictures the face no longer names are removed after the
 * file is in place, never before.
 */
export function saveFace(id: string, sent: unknown): FaceSummary {
  const dir = ownFolder(id);
  if (!existsSync(dir)) throw new FaceRefused("No such face.", 404);
  const stored = readJson(id);
  const body = (sent && typeof sent === "object" ? sent : {}) as Partial<FaceFile>;
  if ((stored?.rev ?? 0) !== body.rev) {
    throw new FaceRefused("This face was saved from somewhere else since it was opened.", 409);
  }
  const next = { ...body, format: FACE_FORMAT, rev: (stored?.rev ?? 0) + 1 } as FaceFile;
  const issues = checkFace(next, id);
  if (issues.length) throw new FaceRefused(issues[0] ?? "This face cannot be saved.", 400, issues);
  // Every save is a face of its own, so a name used twice is two rows of a
  // list that nothing but the hour tells apart: a name is one face. Asked
  // before anything is written, and of the reserved names first, so the name
  // of the face that comes with Enio is kept even where that face is missing.
  const reserved = RESERVED_FACE_NAMES.find((name) => sameFaceName(name, next.name));
  if (reserved) throw new FaceRefused(`"${reserved}" is the name of the face that comes with Enio. Give this one another name.`, 409);
  const taken = listFaces().find((f) => f.id !== id && sameFaceName(f.name, next.name));
  if (taken) throw new FaceRefused(`There is already a face called "${taken.name}". Give this one another name.`, 409);
  const face: FaceFile = {
    format: FACE_FORMAT,
    name: next.name.trim(),
    rev: next.rev,
    images: next.images.map((i) => ({
      role: i.role,
      file: i.file,
      width: i.width,
      height: i.height,
      points: i.points,
      ...(i.gain ? { gain: i.gain } : {}),
    })),
    look: keptLook(next.look),
  };
  writeWhole(join(dir, JSON_NAME), face);
  const kept = new Set(face.images.map((i) => i.file));
  for (const name of readdirSync(dir)) {
    if (name === JSON_NAME || kept.has(name)) continue;
    try {
      unlinkSync(join(dir, name));
    } catch {
      // A leftover costs disk and nothing else.
    }
  }
  return summaryOf(id, face);
}

/**
 * Change how a saved face is shown, on that face. The one write that is not
 * a new face: it takes the settings of `FACE_SETTINGS` and nothing else, so
 * no picture, point, colour or name can be changed by it, and a face cannot
 * be lost to it. It names the revision the sender last saw, as a save does.
 *
 * For a person's face the settings go into its file. For the face that comes
 * with Enio they are this person's and go into the data folder: the checkout
 * is not written, and another computer shows that face as it shipped.
 */
export function setFaceLook(id: string, sent: unknown): FaceSummary {
  const stored = readJson(id);
  if (!stored) throw new FaceRefused("No such face.", 404);
  const body = (sent && typeof sent === "object" ? sent : {}) as { rev?: unknown; look?: unknown };
  if (body.rev !== stored.rev) throw new FaceRefused("This face was saved from somewhere else since it was opened.", 409);
  const look = { ...stored.look, ...settingsOf(body.look) } as FaceLook;
  const next: FaceFile = { ...stored, rev: stored.rev + 1, look };
  const issues = checkFace(next, id);
  if (issues.length) throw new FaceRefused(issues[0] ?? "These settings cannot be kept.", 400, issues);
  if (isShipped(id)) {
    const path = shippedSettingsPath(id);
    mkdirSync(dirname(path), { recursive: true });
    // Every setting as it now is, a zero included: left out, the checkout's would show through.
    writeWhole(path, { rev: (shippedSettings(id)?.rev ?? 0) + 1, look: settingsOf(look) });
  } else {
    writeWhole(join(folder(id), JSON_NAME), { ...next, look: keptLook(look) });
  }
  const now = readJson(id);
  if (!now) throw new FaceRefused("These settings cannot be kept.");
  return summaryOf(id, now);
}

/** The path of one of a face's pictures, only if the face names it. */
export function faceImagePath(id: string, file: string): string {
  const face = readFace(id);
  if (!FILE.test(file) || !face.images.some((i) => i.file === file)) throw new FaceRefused("No such picture.", 404);
  return join(folder(id), file);
}

export function deleteFace(id: string): void {
  const dir = ownFolder(id);
  if (!existsSync(dir)) throw new FaceRefused("No such face.", 404);
  rmSync(dir, { recursive: true, force: true });
}

export const AVATAR_KINDS = ["glb", "photo"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/**
 * The face a new install wears: the first of the ones that come with Enio.
 * A row of the closed table, so what is worn unpicked is a face every
 * install has and never something read from a person's data.
 */
export const DEFAULT_FACE: string = Object.keys(SHIPPED_FACES)[0] ?? "";

/**
 * Which face Enio shows. What a person picked, when it is still there: a
 * photo face deleted or damaged since is the 3D head again, and the sidecar
 * is left as it was, so the face comes back when its folder does.
 *
 * With nothing picked it is the face that comes with Enio, unless a 3D head
 * was set up on this machine: setting one up was the choosing, before there
 * was a menu to choose in, and an install from then must not change face
 * under its person. Nothing is written for it, so it stays "not picked" and
 * a head set up later is still what shows. A person who picks the 3D head
 * with none set up gets the card that offers one, as before: "glb" in the
 * sidecar is a choice, and no default stands in front of a choice.
 */
export function activeAvatar(): { kind: AvatarKind; face: FaceSummary | null } {
  const meta = readAvatarMeta();
  if (meta.kind === "photo" && typeof meta.face === "string" && isFaceId(meta.face)) {
    const face = readJson(meta.face);
    if (face) return { kind: "photo", face: summaryOf(meta.face, face) };
  }
  const picked = (AVATAR_KINDS as readonly unknown[]).includes(meta.kind);
  if (!picked && !avatarInstalled() && isShipped(DEFAULT_FACE)) {
    const face = readJson(DEFAULT_FACE);
    if (face) return { kind: "photo", face: summaryOf(DEFAULT_FACE, face) };
  }
  return { kind: "glb", face: null };
}

export function setActiveAvatar(kind: unknown, face?: unknown): { kind: AvatarKind; face: FaceSummary | null } {
  if (kind === "glb") {
    writeAvatarMeta({ kind: "glb" });
    return activeAvatar();
  }
  if (kind !== "photo") throw new FaceRefused(`A face is one of: ${AVATAR_KINDS.join(", ")}.`);
  if (typeof face !== "string" || !isFaceId(face) || !readJson(face)) throw new FaceRefused("No such face.", 404);
  writeAvatarMeta({ kind: "photo", face });
  return activeAvatar();
}

/**
 * What the builder may have said in Enio's voice at one time. It tries a
 * face on a sentence; it is not a way to read a book aloud from a window
 * that is otherwise kept to a person's faces.
 */
export const SPEECH_LIMIT = 600;

/** The text of a request to speak, or the reason it is refused. */
export function speechText(sent: unknown): string {
  const input = (sent as { input?: unknown } | null)?.input;
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) throw new FaceRefused("There is nothing to say.");
  if (text.length > SPEECH_LIMIT) throw new FaceRefused(`A face is tried on ${SPEECH_LIMIT} characters at most at a time.`, 413);
  return text;
}

/**
 * The builder's own files: what `face-builder/` builds, and the landmark
 * model from the data folder. A closed list, so no part of a request is ever
 * a path.
 */
const BUILDER_FILES: Record<string, [string, string]> = {
  "": ["index.html", "text/html; charset=utf-8"],
  "index.html": ["index.html", "text/html; charset=utf-8"],
  "bundle.js": ["bundle.js", "text/javascript; charset=utf-8"],
  "styles.css": ["styles.css", "text/css; charset=utf-8"],
  "wasm/vision_wasm_internal.js": ["wasm/vision_wasm_internal.js", "text/javascript; charset=utf-8"],
  "wasm/vision_wasm_internal.wasm": ["wasm/vision_wasm_internal.wasm", "application/wasm"],
};

export const builderDir = (): string => process.env.ENIO_FACE_BUILDER_DIR || join(projectRoot, "face-builder", "dist");
export const landmarkModel = (): string => join(config.dataDir, "avatar", "models", "face_landmarker.task");

export function builderFile(name: string): { path: string; type: string } | null {
  if (name === "model/face_landmarker.task") return { path: landmarkModel(), type: "application/octet-stream" };
  const found = Object.hasOwn(BUILDER_FILES, name) ? BUILDER_FILES[name] : undefined;
  return found ? { path: join(builderDir(), found[0]), type: found[1] } : null;
}

/** What stands between this machine and a builder that opens. */
export function builderStatus(): { ready: boolean; missing: string | null } {
  if (!existsSync(join(builderDir(), "index.html")) || !existsSync(join(builderDir(), "bundle.js"))) {
    return { ready: false, missing: "The face builder is not built. In the Enio folder run: npm run face-builder" };
  }
  if (!existsSync(landmarkModel())) {
    return { ready: false, missing: "The model that finds a face in a picture is not on this computer." };
  }
  return { ready: true, missing: null };
}

/**
 * The policy the builder's page is served with: scripts from here and
 * WebAssembly, no eval, and nothing fetched from anywhere but this server.
 * MediaPipe tries to report its use to Google when it starts; this is what
 * stops it.
 */
export const BUILDER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self' blob:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
