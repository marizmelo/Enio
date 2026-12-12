// The builder's way to Enio's faces.
//
// This page is served by Enio from /avatar/builder/ in a window of its own,
// and every request it makes goes to that same address. It holds no key:
// the window it runs in adds Enio's to each request on its way out, and the
// page's policy lets it reach nowhere else. Opened any other way (the local
// server used while working on it) there is no Enio behind it, and the page
// says so and offers no saving.

export const IN_ENIO = location.pathname.startsWith("/avatar/builder");

async function ask(path, options) {
  const res = await fetch(`/avatar${path}`, options);
  let body = null;
  try {
    body = await res.json();
  } catch {
    // An answer with no JSON in it is described by its status below.
  }
  if (!res.ok) {
    const error = new Error(body?.error?.message ?? `Enio answered ${res.status}.`);
    error.issues = body?.error?.issues ?? [];
    error.status = res.status;
    throw error;
  }
  return body;
}

const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export const listFaces = () => ask("/faces");
export const readFace = (id) => ask(`/faces/${id}`);
/** A new face; given a saved one, it starts with that face's pictures as they are kept. */
export const createFace = (from) => ask("/faces", from ? json("POST", { from }) : { method: "POST" });
export const saveFace = (id, face) => ask(`/faces/${id}`, json("PUT", face));
/** The In Enio settings, put on the saved face itself: no new face is made. */
export const setLook = (id, rev, look) => ask(`/faces/${id}/look`, json("PUT", { rev, look }));
export const deleteFace = (id) => ask(`/faces/${id}`, { method: "DELETE" });
export const useFace = (id) => ask("/active", json("POST", { kind: "photo", face: id }));
export const putImage = (id, blob) => ask(`/faces/${id}/images`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob });
export const imageUrl = (id, file) => `/avatar/faces/${id}/images/${file}`;

/** The prompts for a face's pictures, written by Enio from what is said about the face. */
export const prompts = (traits) => ask("/prompts", json("POST", { traits }));

/**
 * One picture, made by the provider named. A billed request, started only by
 * a press on the page.
 * @returns {Promise<Blob>} the picture
 */
export async function generate(body, signal) {
  const res = await fetch("/avatar/generate", { ...json("POST", body), signal });
  if (!res.ok) {
    let said = null;
    try {
      said = (await res.json())?.error?.message;
    } catch {
      // Described by its status below.
    }
    throw new Error(said ?? `Enio answered ${res.status}.`);
  }
  return res.blob();
}

export const stopGenerate = () => ask("/generate/stop", { method: "POST" });
