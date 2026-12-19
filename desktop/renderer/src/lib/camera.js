// The camera: a person's switch in the window, and the one place it is
// opened.
//
// While it is on, one picture rides on each message the person sends from
// the message box or says in a voice conversation, and the agent reads it
// into text for the reply (src/camera.ts). That is all "video" means here:
// nothing is streamed, nothing is watched between messages, and no picture
// is taken that a message of theirs did not carry.
//
// Rules, each one a way this could surprise somebody:
//  - Only a person's press opens it. Nothing the agent sends can: there is
//    no event, tool or reply that reaches `openCamera`.
//  - It is off at every launch and after every reload. The microphone's
//    wake word is remembered; a camera that opens by itself is not
//    something to find out about from its light.
//  - On is never without something on screen that says so and ends it
//    (CameraView.jsx, above the message box).
//  - A picture is the camera's own, not the mirrored self-view: text held
//    up to it has to be readable.
//  - The picture is kept by nobody. The window holds it on the message it
//    was sent with until the conversation is left; the agent reads it and
//    deletes it.

import { agentBase, agentToken } from "./host.js";

/** The longest side of a picture that is sent. Enough for a label held up
 *  to the camera to be read, and a tenth of what the agent will take. */
export const FRAME_SIDE = 1024;
export const FRAME_QUALITY = 0.8;

/** The size a picture is drawn at: never larger than the camera's own, and
 *  its longest side never over `max`. Whole pixels, never zero. */
export function frameSize(width, height, max = FRAME_SIDE) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return null;
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/** Why the camera could not be opened, in a sentence a person can act on. */
export function whyNot(err) {
  const name = err?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Enio was not allowed to use the camera. Allow it under System Settings, Privacy & Security, Camera.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found on this computer.";
  if (name === "NotReadableError" || name === "AbortError") return "The camera could not be started. Another app may be holding it.";
  return "The camera could not be opened.";
}

const OFF = Object.freeze({ on: false, opening: false, error: null, sees: null, why: null });

let state = OFF;
let stream = null;
// Plays the stream so a picture can be drawn from it. Never in the page:
// the self-view has its own element.
let player = null;
// Which opening this is, so an answer for one that was since closed is
// dropped.
let epoch = 0;
let poll = null;
const listeners = new Set();

function set(next) {
  state = Object.freeze({ ...state, ...next });
  for (const fn of listeners) fn();
}

export function subscribeCamera(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function cameraState() {
  return state;
}

/** The live stream, for the self-view. Null while the camera is off. */
export function cameraStream() {
  return stream;
}

/** Whether this page can open a camera at all. */
export function canOpenCamera() {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
}

async function tellAgent(on, { keepalive = false } = {}) {
  const token = await agentToken().catch(() => null);
  const res = await fetch(`${agentBase()}/camera`, {
    method: on === null ? "GET" : "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(on === null ? {} : { body: JSON.stringify({ on }) }),
    keepalive,
  });
  if (!res.ok) throw new Error(`camera returned ${res.status}`);
  return res.json();
}

/** The vision model takes a while to load: ask until it has, or has not. */
function watchStarting(mine) {
  clearInterval(poll);
  let asked = 0;
  poll = setInterval(async () => {
    if (mine !== epoch || !state.on) return clearInterval(poll);
    asked += 1;
    const now = await tellAgent(null).catch(() => null);
    if (mine !== epoch || !state.on) return;
    if (now && now.sees !== "starting") {
      clearInterval(poll);
      set({ sees: now.sees, why: now.why ?? null });
    } else if (asked >= 90) {
      clearInterval(poll);
      set({ sees: "text", why: "The vision model did not start. Until it does, Enio reads only the text in the picture." });
    }
  }, 2000);
}

/** A person's press: open the camera. Resolves to whether it opened. */
export async function openCamera() {
  if (state.on || state.opening) return state.on;
  if (!canOpenCamera()) {
    set({ error: "This window cannot use a camera." });
    return false;
  }
  const mine = ++epoch;
  set({ opening: true, error: null });
  let got = null;
  try {
    got = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
    });
  } catch (err) {
    if (mine === epoch) set({ ...OFF, error: whyNot(err) });
    return false;
  }
  // Closed while the system was asking: let it go again.
  if (mine !== epoch) {
    for (const track of got.getTracks()) track.stop();
    return false;
  }
  stream = got;
  player = document.createElement("video");
  player.muted = true;
  player.playsInline = true;
  player.srcObject = got;
  player.play().catch(() => {});
  // Unplugged, or taken away in System Settings: off, and said.
  for (const track of got.getVideoTracks()) {
    track.addEventListener("ended", () => {
      if (mine === epoch && state.on) closeCamera("The camera stopped.");
    });
  }
  set({ on: true, opening: false, error: null, sees: null, why: null });
  // The agent's half: the vision model comes up with the camera. A camera
  // whose agent cannot be told still opens; its pictures are read as text.
  tellAgent(true)
    .then((now) => {
      if (mine !== epoch || !state.on) return;
      set({ sees: now.sees, why: now.why ?? null });
      if (now.sees === "starting") watchStarting(mine);
    })
    .catch(() => {});
  return true;
}

/** Off: the tracks are stopped, which is what puts the camera's light out. */
export function closeCamera(error = null, { leaving = false } = {}) {
  const was = state.on || state.opening;
  epoch += 1;
  clearInterval(poll);
  poll = null;
  if (stream) for (const track of stream.getTracks()) track.stop();
  stream = null;
  if (player) {
    player.pause?.();
    player.srcObject = null;
  }
  player = null;
  set({ ...OFF, error });
  if (was) tellAgent(false, { keepalive: leaving }).catch(() => {});
}

/**
 * The camera's picture now, as a JPEG data URL, or null: the camera is off,
 * or it has not delivered a frame yet. Never throws; a message without its
 * picture is still a message.
 */
export function cameraFrame() {
  if (!state.on || !player) return null;
  try {
    const size = frameSize(player.videoWidth, player.videoHeight);
    if (!size) return null;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext("2d").drawImage(player, 0, 0, size.width, size.height);
    const url = canvas.toDataURL("image/jpeg", FRAME_QUALITY);
    return url.startsWith("data:image/jpeg;base64,") ? url : null;
  } catch {
    return null;
  }
}

// A window that goes away takes its camera with it, and the agent is told,
// or the vision model it started stays loaded with nobody using it.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (state.on || state.opening) closeCamera(null, { leaving: true });
  });
}
