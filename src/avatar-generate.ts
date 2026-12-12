import { FACE_KEY_ROLES, FaceRefused } from "./avatar-faces.js";
import { askForPicture, pictureProviders, setPictureModel, type PictureSent } from "./cloud.js";

/**
 * The pictures a photo face is made from, asked of an image model.
 *
 * A face wants a portrait and up to eleven more pictures of the same head
 * with one part changed. Somebody who has no such photographs can have a
 * model make them, and what the model has to be told is exact and dull:
 * straight on, the whole head in the frame, a flat background, and for
 * every picture after the first "this same picture, with only the mouth
 * changed". So the prompts are written here, once, from a short description
 * of the person, and the builder shows them to be copied into any image
 * tool.
 *
 * With a key saved for a provider that makes pictures, the same prompts can
 * be sent from the builder. That is a send, and it is held to what every
 * other send in Enio is held to:
 *
 * - A person's press on the builder's page, on an authed route. No tool,
 *   turn, automation or schedule reaches this file.
 * - What leaves is the text of one function, `promptFor`, and for every
 *   picture but the portrait the portrait itself, which is the point: it is
 *   the picture being changed. Nothing else about the person or the machine.
 * - The text is made from a closed list of kinds of picture and a closed
 *   list of things said about a face, each cut to a line. It is not free
 *   text from the page: a route that sent any words and any picture to a
 *   billed image model would be that provider's API with Enio's key on it.
 *   Like a described change to an app it carries no mark: it reads nothing
 *   that can move between the look and the press, so the text the builder
 *   was given for these words is the text that is sent for them.
 * - Once, to the provider named, with no second provider behind it and no
 *   second try. One at a time: a second press while a picture is being made
 *   is refused, because each is billed.
 * - What comes back goes to the builder as bytes and is nothing until the
 *   person saves the face: it is drawn afresh there like any picture, and a
 *   picture nobody wants is removed like any other.
 */

/** What can be said about the face, in the order it is asked for. */
export const PICTURE_TRAITS = ["gender", "age", "ethnicity", "skin", "hair", "eyes", "features", "clothing", "background", "style"] as const;
export type PictureTrait = (typeof PICTURE_TRAITS)[number];
export type Traits = Record<PictureTrait, string>;

/** How each is asked for, and what it looks like filled in. */
export const TRAIT_HINTS: Record<PictureTrait, { label: string; example: string }> = {
  gender: { label: "Gender", example: "woman" },
  age: { label: "Age", example: "in her early 30s" },
  ethnicity: { label: "Ethnicity", example: "Brazilian, mixed heritage" },
  skin: { label: "Skin", example: "warm medium-brown skin with natural texture" },
  hair: { label: "Hair", example: "dark hair tied back off the forehead" },
  eyes: { label: "Eyes", example: "dark brown eyes" },
  features: { label: "Features", example: "light freckles, full brows" },
  clothing: { label: "Clothing", example: "plain dark grey crew-neck top" },
  background: { label: "Background", example: "flat mid-grey" },
  style: { label: "Style", example: "photorealistic studio photograph" },
};

/** One line each: a description of a face, not a place to write a prompt. */
export const TRAIT_LIMIT = 80;
/** The portrait sent to be changed, at most. The builder sends it smaller. */
export const PORTRAIT_LIMIT = 8 * 1024 * 1024;

export type PictureRole = "neutral" | (typeof FACE_KEY_ROLES)[number];
export const PICTURE_ROLES: readonly PictureRole[] = ["neutral", ...FACE_KEY_ROLES];

/**
 * What is said about the face, made fit to be put in a sentence: one line,
 * nothing but what can be read, cut to length. It never refuses, because
 * the builder asks on every key.
 */
export function traitsOf(sent: unknown): Traits {
  const given = (sent && typeof sent === "object" ? sent : {}) as Record<string, unknown>;
  const out = {} as Traits;
  for (const key of PICTURE_TRAITS) {
    const said = Object.hasOwn(given, key) && typeof given[key] === "string" ? (given[key] as string) : "";
    out[key] = said
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, TRAIT_LIMIT)
      // It ends a clause of a sentence that goes on.
      .replace(/[\s.,;:]+$/, "");
  }
  return out;
}

/** The one change each further picture shows. Held to FACE_KEY_ROLES by a test, both ways. */
const CHANGES: Record<(typeof FACE_KEY_ROLES)[number], string> = {
  "mouth-ah": 'Change only the mouth: open wide as if saying "ah", jaw dropped, upper and lower teeth both visible, tongue resting low. Eyes and brows unchanged.',
  "mouth-ee": 'Change only the mouth: teeth closed together, lips parted and stretched as if saying "ee", both rows of teeth clearly visible. Not a smile: cheeks and eyes unchanged.',
  "mouth-oo": 'Change only the mouth: lips rounded and pushed slightly forward into a small circle as if saying "oo". Eyes and brows unchanged.',
  "mouth-mm": 'Change only the mouth: lips pressed firmly together as if humming "mm". Eyes and brows unchanged.',
  "mouth-ff": 'Change only the mouth: lower lip tucked lightly under the upper front teeth as if saying "f", upper teeth visible. Eyes and brows unchanged.',
  smile: "Change only the expression: a warm, natural smile with the lips closed, corners of the mouth raised, cheeks slightly lifted. Brows unchanged.",
  "smile-teeth": "Change only the expression: a wide, natural smile showing the upper teeth, cheeks lifted. Brows unchanged.",
  "eyes-closed": "Change only the eyes: both eyes gently closed, eyelids relaxed, not squeezed. Brows unchanged, mouth closed.",
  "eyes-half": "Change only the eyes: both eyes half closed, the upper lids lowered over the top half of the irises. Brows unchanged, mouth closed.",
  "brows-up": "Change only the eyebrows: both raised high as in surprise. Eyes open and unchanged, mouth closed.",
  "brows-down": "Change only the eyebrows: both drawn down and together in a slight frown. Eyes open and unchanged, mouth closed.",
};

const LOCK =
  "Same person, same photograph: identical face, head position, head angle, camera, framing, lighting, hair, clothing and background. Do not turn, tilt, move or resize the head. The eyes still look directly into the lens. Everything not described stays exactly as it is.";

/** What a tool with a box for it is told to leave out of the portrait. */
export const NEGATIVE_PROMPT =
  "profile view, three-quarter view, tilted head, looking away, glasses, sunglasses, hat, hand on face, hair over eyes, hair over mouth, open mouth, teeth, strong shadows, busy background, gradient background, text, watermark, cropped head, cropped chin";

/**
 * The words an image model is given for one picture.
 *
 * The portrait's are made of what was said about the face, and say the same
 * things about the camera whatever that was, because those are what a face
 * needs to be found and moved. Every other picture's say what changes and
 * nothing about the person: the person is in the portrait sent with them.
 */
export function promptFor(role: PictureRole, traits: Traits): string {
  if (role !== "neutral") return `Edit this photo. ${CHANGES[role]} ${LOCK}`;
  const who = [traits.ethnicity, traits.gender || "person"].filter(Boolean).join(" ");
  const withThese = [traits.skin, traits.hair, traits.eyes, traits.features].filter(Boolean).join(", ");
  return [
    `${traits.style || "Photorealistic studio photograph"}.`,
    // The age after the noun, because it is as often "in her early 30s" as "young".
    `Head-and-shoulders portrait of ${/^[aeiou]/i.test(who) ? "an" : "a"} ${who}${traits.age ? `, ${traits.age}` : ""}${withThese ? `, with ${withThese}` : ""}${traits.clothing ? `, wearing ${traits.clothing}` : ""}.`,
    "Facing the camera exactly straight on, head level, not tilted or turned, looking directly into the lens.",
    "Neutral relaxed expression, mouth closed with the lips together and not pressed, eyes fully open.",
    "The whole head is in the frame, all of the hair and the chin included, centred, filling about 60% of the image height.",
    "Hair is kept off the face: the forehead, both eyebrows, both eyes and the full jawline are clearly visible.",
    "Soft, even, frontal lighting with no hard shadows on the face.",
    `Plain ${traits.background || "flat mid-grey"} background with no gradient, no texture and no cast shadow.`,
    "No glasses, no hat, no hands, nothing in front of the face, no text. Square image, sharp focus on the face.",
  ].join(" ");
}

/** Everything the builder shows: the words made fit, each picture's prompt, and who could make them. */
export function picturePrompts(sent: unknown): {
  traits: Traits;
  hints: typeof TRAIT_HINTS;
  prompts: Record<PictureRole, string>;
  negative: string;
  makers: ReturnType<typeof pictureProviders>;
} {
  const traits = traitsOf(sent);
  const prompts = Object.fromEntries(PICTURE_ROLES.map((role) => [role, promptFor(role, traits)])) as Record<PictureRole, string>;
  return { traits, hints: TRAIT_HINTS, prompts, negative: NEGATIVE_PROMPT, makers: pictureProviders() };
}

function portraitOf(sent: unknown): PictureSent {
  if (typeof sent !== "string" || sent.length === 0) throw new FaceRefused("This picture is made by changing the portrait, and no portrait was sent.");
  if (sent.length > Math.ceil((PORTRAIT_LIMIT * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(sent)) throw new FaceRefused("That portrait is too large to send.", 413);
  const bytes = Buffer.from(sent, "base64");
  const png = bytes.length > 12 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!png && !jpeg) throw new FaceRefused("The portrait has to be a PNG or a JPEG.");
  return { type: png ? "image/png" : "image/jpeg", bytes };
}

// One at a time, for the whole of Enio: each is billed, and two presses on
// one button must not be two pictures.
let making: AbortController | null = null;

/** Whether a picture is being made now. */
export const pictureUnderWay = (): boolean => making !== null;

/** Stops the picture being made, if one is: the builder's Stop, and a window that closed. */
export function stopPicture(): boolean {
  if (!making) return false;
  making.abort();
  return true;
}

/**
 * One picture from one provider, for one press.
 *
 * @param sent `{ by, role, traits, portrait?, model? }`: who is asked, which
 *   picture, what was said about the face, the portrait as base64 for every
 *   picture but the portrait, and the model to ask if not the kept one
 * @throws FaceRefused for a request that is refused before anything is sent
 */
export async function generatePicture(sent: unknown): Promise<{ ok: true; bytes: Buffer; type: string; by: string; model: string } | { ok: false; error: string }> {
  const body = (sent && typeof sent === "object" ? sent : {}) as Record<string, unknown>;
  const role = PICTURE_ROLES.find((r) => r === body.role);
  if (!role) throw new FaceRefused(`A picture is one of: ${PICTURE_ROLES.join(", ")}.`);
  const maker = pictureProviders().find((p) => p.id === body.by);
  // Named by the press and never picked here: a request that names nobody
  // must not become a billed one because a key happens to be saved.
  if (!maker) throw new FaceRefused("No key is saved for that provider, or it does not make pictures.");
  const text = promptFor(role, traitsOf(body.traits));
  const portrait = role === "neutral" ? null : portraitOf(body.portrait);
  if (making) throw new FaceRefused("A picture is already being made. Wait for it, or stop it.", 409);
  if (typeof body.model === "string" && body.model.trim() && body.model.trim() !== maker.model) {
    try {
      // The model named with the press is the one asked from now on.
      setPictureModel(maker.id, body.model);
    } catch (err) {
      throw new FaceRefused((err as Error).message);
    }
  }
  const control = new AbortController();
  making = control;
  try {
    const answer = await askForPicture(maker.id, text, portrait, control.signal);
    if (!answer.ok) return { ok: false, error: answer.error === "cancelled" ? "Stopped. Nothing was made." : answer.error };
    return answer;
  } finally {
    if (making === control) making = null;
  }
}
