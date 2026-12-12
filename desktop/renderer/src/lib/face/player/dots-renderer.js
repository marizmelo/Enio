// The landmarks as coloured dots, the way SYSTMS-Pose draws a pose: one
// filled circle per point, a fixed colour per part of the face. On black it
// is the picture a video model is driven with; over the photo it shows what
// the rig is doing to the face.

import { DOT_GROUPS, IRIS_L, IRIS_R } from "../engine/regions.js";

const IRIS_OF_R = new Set([IRIS_R.center, ...IRIS_R.rim]);
const IRIS_OF_L = new Set([IRIS_L.center, ...IRIS_L.rim]);

/**
 * @param ctx a 2D context whose canvas is the stage
 * @param background null to draw over what is there, or a CSS colour to fill first
 * @param view where the picture sits on the stage, from engine/stage.js
 */
export function drawDots(ctx, face, pose, { radius, background = null, view = { scale: 1, x: 0, y: 0 } } = {}) {
  const { width, height } = ctx.canvas;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }
  // SYSTMS-Pose's size: 2.5 at a 1280 short edge, scaled with the stage.
  const r = radius ?? Math.max(1.2, 2.5 * (Math.min(width, height) / 1280) * 1.45);
  for (const group of DOT_GROUPS) {
    ctx.fillStyle = `rgb(${group.colour.join(",")})`;
    for (const i of group.points) {
      // An iris behind a closed lid is not drawn, as the pose leaves it out.
      if (pose.blinkR > 0.72 && IRIS_OF_R.has(i)) continue;
      if (pose.blinkL > 0.72 && IRIS_OF_L.has(i)) continue;
      ctx.beginPath();
      ctx.arc(pose.skin[i * 2] * view.scale + view.x, pose.skin[i * 2 + 1] * view.scale + view.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
