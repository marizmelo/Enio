import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "./config.js";
import { hubDir } from "./model-settings.js";
import { neutralizeControlTokens } from "./sanitize.js";
import { activeVisionBackend, mlxVisionPort, mlxVisionServeArgs, ocrAvailable, readImage } from "./vision.js";

/**
 * The camera: a picture of the person, sent by the window with a message,
 * and read into text for the agent that talks.
 *
 * The camera itself is the window's (desktop/renderer/src/lib/camera.js):
 * a person's switch there opens it, a self-view says it is open, and one
 * picture rides on each message they send while it is. Nothing here opens
 * a camera and nothing here can: the agent has no way to one, no tool
 * takes a picture, and a turn has a picture only because its caller, the
 * chat route, was sent one. camera.test.ts walks the sources for that.
 *
 * What this file holds is everything after the picture arrives:
 *
 *  - `frameFrom`: what the window sent, held to a shape. A JPEG, of a
 *    size a camera's picture has, and nothing else.
 *  - `asksAboutSeen`: a closed grammar for the question that is surely
 *    about the picture ("what am I holding?"). The router is shown the
 *    message and not that a camera is on, and sent "what do you see?" to
 *    the agent that takes screenshots.
 *  - `readFrame`: the picture as text, by the vision model when one is
 *    up and by OCR when none is, which is how every image reaches a
 *    model here (vision.ts). The main model never becomes multimodal.
 *  - `seenBlock`: how that text is said to the model.
 *  - The vision model's server, started when a person turns the camera
 *    on and stopped when they turn it off. Without it a picture is read
 *    for its text alone, which answers "what does this say" and nothing
 *    about what anybody is holding.
 *
 * The picture is not kept. It lives in a scratch file for the one read
 * and the route deletes it; what is kept is what was read off it, in the
 * turn's trace, as an attached image's reading is.
 */

/** The most a picture may weigh, decoded. A 1280-wide JPEG from a webcam
 *  is a tenth of this; the chat route's own body cap is four megabytes. */
export const FRAME_BYTES = 2_000_000;

const JPEG_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * The picture a chat request carried, or null. It is a JPEG as a data URL,
 * which is what a canvas in the window writes, and anything else is no
 * picture: the bytes are about to be written to a file and handed to a
 * model server, so what they are is checked and not taken from the label.
 */
export function frameFrom(sent: unknown): Buffer | null {
  if (typeof sent !== "string" || sent.length > Math.ceil(FRAME_BYTES * 1.4) + 32) return null;
  const m = JPEG_URL.exec(sent);
  if (!m) return null;
  const bytes = Buffer.from(m[1]!, "base64");
  if (bytes.length < 64 || bytes.length > FRAME_BYTES) return null;
  // A JPEG opens FF D8 FF and closes FF D9.
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) return null;
  return bytes;
}

/**
 * The picture as a scratch file, for the one read a turn makes of it, and
 * the way to delete it. Null when no picture was sent or it cannot be
 * written: a turn with no picture, never a failed turn.
 *
 * The picture is of a person. It is readable by them alone, it is in the
 * system's scratch folder and not the data folder (so no export, backup
 * of the workspace or asset list ever holds one), and whoever asked for
 * it drops it when the turn ends, however the turn ends.
 */
export async function holdFrame(sent: unknown): Promise<{ path: string; drop: () => void } | null> {
  const bytes = frameFrom(sent);
  if (!bytes) return null;
  const path = join(tmpdir(), `enio-camera-${randomUUID()}.jpg`);
  try {
    await writeFile(path, bytes, { mode: 0o600 });
  } catch {
    return null;
  }
  let dropped = false;
  return {
    path,
    drop: () => {
      if (dropped) return;
      dropped = true;
      void rm(path, { force: true }).catch(() => {});
    },
  };
}

/** What is said round a request, taken off before it is read. */
const LEAD = String.raw`^\s*(?:(?:hey|hi|ok|okay|so|and|now)[,\s]+)?(?:enio[,:\s]+)?(?:(?:ok|okay|so|and|now)[,\s]+)?(?:please[,\s]+)?`;
const TAIL = String.raw`\s*[.!?]*\s*$`;

/** The screen is the operator's to look at, and a camera being on does not
 *  change which was asked about. */
const NAMES_SCREEN = /\b(?:screen|screenshot|window|desktop|display|monitor|tab|browser)\b/i;

/**
 * Forms that are surely about what the camera shows. Each was written from
 * a sentence somebody says to a person who can see them, and each is held
 * in camera.test.ts beside the sentences it must leave alone. A miss costs
 * nothing: the message is routed as it always was.
 */
const SEEN_FORMS: RegExp[] = [
  // Whether Enio sees them: "can you see me?", "do you see this?"
  /\b(?:can|could|do|did)\s+you\s+see\s+(?:me|us|this|that|it|these|those|anything|what\s+i(?:'m|\s+am|\s+have)\b)/i,
  /\bwhat\s+(?:do|can|did)\s+you\s+see\b/i,
  /\bare\s+you\s+(?:seeing|looking\s+at|watching)\s+(?:me|us|this|that|it)\b/i,
  // Told to look, with nothing named after it: "look at this", "take a
  // look at this, what is it?". "Look at this code" names something else.
  new RegExp(String.raw`${LEAD}(?:(?:can|could|would|will)\s+you\s+)?(?:take\s+a\s+look|look)\s+at\s+(?:this|that|these|those|me)(?=\s*[,.!?:;]|\s*$|\s+and\s+tell\b)`, "i"),
  // What they are doing, as the whole question: "what am I doing tomorrow?"
  // is the calendar's.
  new RegExp(
    String.raw`\bwhat\s+am\s+i\s+(?:holding(?:\s+up)?|wearing|doing|showing(?:\s+you)?|pointing\s+(?:at|to)|carrying|eating|drinking|reading|looking\s+at)(?:\s+(?:right\s+)?now|\s+here|\s+in\s+my\s+hands?)?${TAIL}`,
    "i",
  ),
  /\bwhat(?:'s|\s+is|\s+do\s+i\s+have)\s+in\s+my\s+hands?\b/i,
  /\bwhat\s+i(?:'m|\s+am)\s+(?:holding|wearing|showing\s+you|pointing\s+(?:at|to))\b/i,
  /\bhow\s+many\s+fingers\s+(?:am\s+i|i(?:'m|\s+am)|do\s+you\s+see)\b/i,
  new RegExp(String.raw`\bhow\s+do\s+i\s+look(?:\s+(?:today|now|right\s+now|in\s+this(?:\s+\w+)?))?${TAIL}`, "i"),
  /\bdescribe\s+what\s+(?:you\s+(?:can\s+)?see|i(?:'m|\s+am)\s+(?:holding|wearing|doing|showing))\b/i,
  // "What is this?" and "what does this say?", as the whole message: with
  // more words after it, "this" is as often something in the conversation.
  new RegExp(
    String.raw`${LEAD}what(?:'s|\s+is|\s+are)\s+(?:this|that|these|those)(?:\s+(?:thing|object|one))?(?:\s+(?:i(?:'m|\s+am)\s+holding|in\s+my\s+hands?|called))?${TAIL}`,
    "i",
  ),
  new RegExp(String.raw`${LEAD}(?:(?:can|could)\s+you\s+(?:tell\s+me\s+)?)?what\s+does\s+(?:this|that|it)\s+say${TAIL}`, "i"),
  // The camera, said.
  /\b(?:on|in|through|from|at|to)\s+(?:the|my|your)\s+(?:camera|webcam)\b/i,
];

/** Whether a message is surely about what the camera shows. */
export function asksAboutSeen(text: string): boolean {
  const said = String(text ?? "");
  if (!said.trim() || said.length > 300 || NAMES_SCREEN.test(said)) return false;
  return SEEN_FORMS.some((form) => form.test(said));
}

/** One line of the person's words, for a sentence the harness writes. */
function oneLine(text: string, max: number): string {
  return String(text ?? "").replace(/["“”]/g, "'").replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * What the vision model is asked about a picture from the camera.
 *
 * A description first, because the main model is what answers and it can
 * only answer from what is written down; then the person's own words, so
 * that the detail they asked about (how many fingers, which colour, what
 * the label says) is among what is described. Their words are quoted and
 * cut to a line: they are a pointer for the description, not a request
 * the vision model is to carry out.
 */
export function frameQuestion(said: string): string {
  const words = oneLine(said, 300);
  return (
    "This picture is from a person's webcam. In at most four short sentences, say what it shows: " +
    "the person, what they are doing, and anything they are holding or showing to the camera, with its colour, shape, and any brand or label. " +
    "Copy any text you can read exactly as written. Say only what is in the picture." +
    (words ? ` They just said: "${words}". If that is about something in the picture, say that part first.` : "")
  );
}

/**
 * What is said under a reply when a picture rode on its message and was
 * not read. The window draws the picture on the message, so a reply that
 * never looked has to say so, or the thumbnail reads as "Enio saw this".
 */
export function notLooked(why: "acts" | "text"): string {
  return why === "acts"
    ? "Did not look at your camera for this reply: a picture is read only for a reply that talks, never for something to be done."
    : "Did not look at your camera for this reply: no vision model is running, so a picture is read only when you ask about what it shows.";
}

/** The most the vision model may write about one picture. The reply waits
 *  on every token of it: uncapped, on the owner's Mac, a look took 25 to
 *  33 seconds of a description that repeated itself, where the same
 *  picture's label alone came back in nine. */
export const FRAME_TOKENS = 160;

export interface FrameReading {
  /** What was read off the picture. Empty when nothing was. */
  text: string;
  /** By what: a vision model's description, text by OCR, or nothing. */
  method: "vlm" | "ocr" | "none";
}

/** readImage opens with the file's own facts in brackets, which for a
 *  scratch file is nothing the model should hear about. */
const FILE_FACTS = /^\[[^\]\n]*\]\s*/;
const NOTHING_READ = /^\((?:no text found|no way to read|OCR failed)/;

/** How long a turn waits on the camera. An attached file waits two
 *  minutes, because the person attached it; a picture that rides along is
 *  not worth that much of a conversation. */
const FRAME_DEADLINE_MS = 45_000;

/**
 * A picture as text. Never throws and never fails a turn: a picture that
 * cannot be read is a turn with no picture.
 */
export async function readFrame(path: string, said: string, deadlineMs = FRAME_DEADLINE_MS): Promise<FrameReading> {
  const none: FrameReading = { text: "", method: "none" };
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deadlineMs);
      timer.unref?.();
    });
    const reading = await Promise.race([readImage(path, frameQuestion(said), undefined, FRAME_TOKENS), late]);
    if (!reading || reading.method === "metadata") return none;
    const text = reading.text.replace(FILE_FACTS, "").trim();
    if (!text || NOTHING_READ.test(text)) return none;
    // A page held to the camera is untrusted text on its way into a
    // prompt, and this path does not pass executeCall.
    return { text: neutralizeControlTokens(text).slice(0, 4000), method: reading.method };
  } catch {
    return none;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * How a reading is said to the model.
 *
 * Worded as an attached image is (agent.ts, readAttachments): the content
 * is presented as available and as what to answer from, and no limitation
 * is named, because naming one is what makes a model this size announce
 * it. The second sentence is the About Enio lesson: what rides along on a
 * message is worked into the reply unless the model is told when it is
 * wanted.
 */
export function seenBlock(reading: FrameReading): string {
  if (!reading.text || reading.method === "none") return "";
  const what =
    reading.method === "vlm"
      ? "This is what it showed when they sent this message"
      : "This is the text that could be read in its picture when they sent this message";
  return (
    `The person's camera is on. ${what}, and it is available to you now. ` +
    "When their message is about what they are showing, holding, wearing or doing, answer directly from it, as someone who can see them. " +
    "When their message is about something else, answer that and do not bring the picture up.\n\n" +
    `--- what the camera shows ---\n${reading.text}\n--- end of what the camera shows ---`
  );
}

/** Said by the harness when a question is surely about the picture and
 *  nothing could be read off it: a fact it holds, and a model told
 *  nothing would guess. */
export function nothingSeen(vision: boolean): string {
  return vision
    ? "Your camera is on, but I could not make anything out in the picture it sent with that message. Check the self-view above the message box, and ask again."
    : "Your camera is on, but no vision model is running, so I can only read text in its picture, and I found none. " +
        "`enio vision --install` sets one up; after that it starts when you turn the camera on.";
}

// ---------------------------------------------------------------------
// The vision model's server, for as long as a camera is on.
// ---------------------------------------------------------------------

/** The one Enio started. A server the person started themself
 *  (`enio vision --serve`) is never in here and is never stopped. */
let started: ChildProcess | null = null;
let exitHooked = false;

function venvPython(): string {
  return join(config.visionVenvDir, "bin", "python");
}

/** Whether mlx-vlm is installed (`enio vision --install`). */
export function visionInstalled(): boolean {
  return existsSync(venvPython());
}

/** Whether the vision model's weights are on this computer. Starting the
 *  server without them is a download of gigabytes, and a camera button is
 *  not where one of those is started. */
export function visionWeightsHere(): boolean {
  return existsSync(join(hubDir(), `models--${config.visionMlxModel.replace("/", "--")}`, "snapshots"));
}

/** Whether the address Enio calls for vision is this computer. One that
 *  names another machine is where to ask, not something to start here. */
function visionIsLocal(): boolean {
  try {
    const host = new URL(config.visionMlxUrl).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  } catch {
    return false;
  }
}

function canStartVision(): boolean {
  const mode = String(config.visionMode).toLowerCase();
  const backend = String(config.visionBackend).toLowerCase();
  return (
    (mode === "auto" || mode === "vlm") &&
    (backend === "auto" || backend === "mlx") &&
    visionIsLocal() &&
    visionInstalled() &&
    visionWeightsHere()
  );
}

export interface CameraStatus {
  /** What a picture from the camera is read as, now. "pictures": a vision
   *  model describes it. "starting": that model is loading. "text": only
   *  the text in it is read. "nothing": it cannot be read at all. */
  sees: "pictures" | "starting" | "text" | "nothing";
  /** One sentence for the person when it is less than pictures. */
  why?: string;
}

/** What a picture is read as now. Asked, never cached: the server is
 *  started and stopped while Enio runs. */
export async function cameraStatus(): Promise<CameraStatus> {
  if (String(config.visionMode).toLowerCase() === "off") {
    return { sees: "nothing", why: "Reading images is turned off on this computer (ENIO_VISION_MODE=off)." };
  }
  if (String(config.visionMode).toLowerCase() !== "ocr" && (await activeVisionBackend())) return { sees: "pictures" };
  if (started) return { sees: "starting" };
  const text = await ocrAvailable();
  const how = !visionInstalled()
    ? "No vision model is installed. `enio vision --install` sets one up."
    : !visionWeightsHere()
      ? "The vision model has not been downloaded yet. Run `enio vision --serve` once to fetch it."
      : "The vision model is not running.";
  return text
    ? { sees: "text", why: `${how} Until then Enio reads only the text in the picture.` }
    : { sees: "nothing", why: how };
}

/** Whether a vision model would describe a picture read now, as opposed
 *  to its text alone being read. */
export async function seesPictures(): Promise<boolean> {
  try {
    return (await cameraStatus()).sees === "pictures";
  } catch {
    return false;
  }
}

/**
 * A person turned the camera on: bring the vision model up if it is here
 * and nothing is serving it. Answers at once; the model takes a while to
 * load and `cameraStatus` says when it has.
 */
export async function cameraOn(): Promise<CameraStatus> {
  const now = await cameraStatus();
  if (now.sees === "pictures" || now.sees === "starting" || !canStartVision()) return now;
  try {
    const log = openSync(join(config.dataDir, "vision-server.log"), "a");
    try {
      const child = spawn(venvPython(), mlxVisionServeArgs(), {
        stdio: ["ignore", log, log],
        // The weights are on disk (visionWeightsHere); with this the
        // server cannot decide to fetch anything on a camera's press.
        env: { ...process.env, HF_HUB_OFFLINE: "1" },
      });
      started = child;
      const gone = () => {
        if (started === child) started = null;
      };
      child.once("exit", gone);
      child.once("error", gone);
    } finally {
      closeSync(log);
    }
    if (!exitHooked) {
      exitHooked = true;
      // A server with no agent is three gigabytes nobody can reach.
      process.on("exit", () => started?.kill("SIGTERM"));
    }
  } catch {
    started = null;
    return cameraStatus();
  }
  return { sees: "starting" };
}

/** A person turned the camera off: let go of the server Enio started.
 *  The answer is of afterwards: asked the moment it was told to stop, a
 *  server on its way out still answers and reads as up. */
export async function cameraOff(): Promise<CameraStatus> {
  const child = started;
  started = null;
  if (child && child.exitCode === null) {
    await new Promise<void>((resolve) => {
      const done = setTimeout(resolve, 3000);
      done.unref?.();
      child.once("exit", () => {
        clearTimeout(done);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }
  return cameraStatus();
}

/** For a test: the port the server would bind, and whether one of Enio's
 *  own is held. */
export function visionHeld(): { port: number; ours: boolean } {
  return { port: mlxVisionPort(), ours: started !== null };
}
