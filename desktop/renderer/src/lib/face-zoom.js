// A person's zoom of the face in the panel: what a wheel or a two-finger
// scroll makes of it, and where it is remembered.
//
// It is the window's and never the face's. How big a face is kept at
// (`headSize`) is part of the face and is set in the builder, the same on
// every window that shows it; this is how near one person sat to it here,
// and it is undone by one press. So it is kept in the window's own storage,
// by face, and no request carries it. The compact avatar does not read it:
// that size is the face's own (`compactZoom`), whatever the panel was left at.

import { panelZoom, zoomRange } from "./face/engine/pack.js";

const KEY = "enio.face-zoom";
// More faces than a person can have (a hundred, and the ones that ship):
// past it the oldest entries go, which are faces deleted long ago.
const KEPT = 120;
// A wheel reports lines or pages on some mice, and pixels everywhere else.
const LINE = 16;
const PAGE = 320;
// One event moves the head by at most this much, however far a flick says.
const MOST = 240;

/** Whether a zoom is anything but the face's own size, to the eye. */
export const isZoomed = (zoom) => Math.abs(panelZoom(zoom) - 1) > 0.01;

/**
 * The zoom after one wheel event, held to what this face may be zoomed to
 * (`look`: its caps are worked out from the size it is kept at). Scrolling
 * up is nearer and down is further, as a map has it; which way the fingers
 * move for "up" is the system's own setting. A pinch arrives as a wheel with
 * the control key down and small numbers, so it is read at a quicker rate.
 *
 * Held at each event and not only where it is drawn: a zoom that ran on
 * past a cap unseen would have to be scrolled all the way back before the
 * head moved again.
 */
export function zoomAfterWheel(zoom, event, look = null) {
  const from = panelZoom(zoom, look);
  const unit = event?.deltaMode === 1 ? LINE : event?.deltaMode === 2 ? PAGE : 1;
  const delta = Number(event?.deltaY) * unit;
  if (!Number.isFinite(delta) || delta === 0) return from;
  const by = Math.max(-MOST, Math.min(MOST, delta));
  return panelZoom(from * Math.exp(-by * (event.ctrlKey ? 0.01 : 0.0018)), look);
}

/** Whether a zoom is at one of this face's caps, and which: "in", "out" or null. */
export function atCap(zoom, look = null) {
  const [least, most] = zoomRange(look);
  const at = panelZoom(zoom, look);
  if (most > 1 && at >= most - 1e-6) return "in";
  if (least < 1 && at <= least + 1e-6) return "out";
  return null;
}

function stored(storage) {
  try {
    const all = JSON.parse(storage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

const ownStorage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** The zoom a face was left at in this window; its own size when nothing reads. */
export function readFaceZoom(id, storage = ownStorage()) {
  if (!storage || typeof id !== "string") return 1;
  const all = stored(storage);
  // A face's id is a person's or the table's, and the store is a plain object.
  return Object.hasOwn(all, id) ? panelZoom(all[id]) : 1;
}

/** Remember a face's zoom; its own size is remembered by forgetting it. */
export function keepFaceZoom(id, zoom, storage = ownStorage()) {
  if (!storage || typeof id !== "string" || !id) return;
  try {
    const all = stored(storage);
    delete all[id];
    if (isZoomed(zoom)) all[id] = Math.round(panelZoom(zoom) * 1000) / 1000;
    const ids = Object.keys(all);
    for (const old of ids.slice(0, Math.max(0, ids.length - KEPT))) delete all[old];
    if (Object.keys(all).length) storage.setItem(KEY, JSON.stringify(all));
    else storage.removeItem(KEY);
  } catch {
    // A window that cannot remember still zooms.
  }
}
