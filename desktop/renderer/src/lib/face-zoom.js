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

/**
 * The zoom a face opens at in the panel, before a person has zoomed it: a
 * little nearer than the size it is kept at, which leaves a head with more
 * air round it than a tall side panel wants. One number for every face, so
 * the face that comes with Enio and a person's own are the same size there;
 * it was first done by making Enio's own head bigger, and then Enio was
 * bigger than every face a person made. Inside every face's range: the
 * most a face may be zoomed is never under `PANEL_HEAD[1]` times a head
 * that fills the stage.
 */
export const PANEL_DEFAULT_ZOOM = 1.2;

/** Whether a zoom is anything but the one a face opens at, to the eye. */
export const isZoomed = (zoom) => Math.abs(panelZoom(zoom) - PANEL_DEFAULT_ZOOM) > 0.01;

/** A zoom as a share of the one a face opens at, which is what "100%" is to the person. */
export const zoomShare = (zoom) => panelZoom(zoom) / PANEL_DEFAULT_ZOOM;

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

/** The zoom a face was left at in this window; the one every face opens at when nothing reads. */
export function readFaceZoom(id, storage = ownStorage()) {
  if (!storage || typeof id !== "string") return PANEL_DEFAULT_ZOOM;
  const all = stored(storage);
  // A face's id is a person's or the table's, and the store is a plain object.
  const kept = Object.hasOwn(all, id) ? all[id] : null;
  return typeof kept === "number" && Number.isFinite(kept) ? panelZoom(kept) : PANEL_DEFAULT_ZOOM;
}

/** Remember a face's zoom; the one it opens at is remembered by forgetting it. */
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
