// Finds the face in a picture: MediaPipe's Face Landmarker, run once per
// picture, in this page only. The window that plays a face never loads it.
//
// Everything it needs is fetched from this page's own origin: the
// WebAssembly from the build, the model from Enio's data folder.

import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";

let ready = null;

function load() {
  ready ??= (async () => {
    const started = performance.now();
    const files = await FilesetResolver.forVisionTasks("wasm");
    const landmarker = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: "model/face_landmarker.task", delegate: "CPU" },
      runningMode: "IMAGE",
      numFaces: 1,
      outputFaceBlendshapes: true,
    });
    return { landmarker, loadMs: performance.now() - started };
  })();
  // A failed load is not kept, so the next picture tries again.
  ready.catch(() => {
    ready = null;
  });
  return ready;
}

/**
 * @returns the 478 landmarks of the one face found, with how long the model
 *   took to load and to read this picture
 */
export async function findFace(image) {
  const { landmarker, loadMs } = await load();
  const started = performance.now();
  const result = landmarker.detect(image);
  const detectMs = performance.now() - started;
  const landmarks = result.faceLandmarks?.[0];
  if (!landmarks) throw new Error("No face was found in this picture.");
  const shapes = {};
  for (const c of result.faceBlendshapes?.[0]?.categories ?? []) shapes[c.categoryName] = c.score;
  return { landmarks, shapes, loadMs, detectMs };
}
