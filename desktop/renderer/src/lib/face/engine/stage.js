// Where the picture sits on the stage.
//
// The look this face is after is a head floating in the middle of a flat
// colour, small enough that there is colour all round it. A portrait is
// seldom framed that way, so the picture is not drawn where it was taken: it
// is scaled until the face is the size asked for and moved until the face is
// in the middle. What the picture does not cover is the background colour,
// and the picture's own edge is faded into it by whatever draws it.

import { FACE_OVAL } from "./regions.js";

export const STAGE_DEFAULTS = Object.freeze({
  // The face, forehead to chin, as a share of the stage's height.
  headSize: 0.36,
  // Where the middle of the face goes, down the stage. A little under half:
  // hair stands above a face and nothing hangs below a head with no neck.
  centreY: 0.56,
});

/**
 * @param stage `{ width, height }` of what is drawn on
 * @returns `{ scale, x, y }`: a point of the picture at (px, py) is drawn at
 *   (px * scale + x, py * scale + y)
 */
export function frameHead(face, stage, options = {}) {
  const { headSize, centreY } = { ...STAGE_DEFAULTS, ...options };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const i of FACE_OVAL) {
    const x = face.rest[i * 2];
    const y = face.rest[i * 2 + 1];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const tall = Math.max(1, maxY - minY);
  const scale = (stage.height * Math.max(0.05, headSize)) / tall;
  return {
    scale,
    x: stage.width / 2 - (scale * (minX + maxX)) / 2,
    y: stage.height * centreY - (scale * (minY + maxY)) / 2,
  };
}

/** The picture as it was taken: for a stage that is the picture's own size. */
export const WHOLE_PICTURE = Object.freeze({ scale: 1, x: 0, y: 0 });
