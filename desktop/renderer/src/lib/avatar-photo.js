import { LipsyncEn } from "@met4citizen/talkinghead/modules/lipsync-en.mjs";
import { faceFromPack } from "./face/engine/pack.js";
import { createClipVoice } from "./face/player/clip-voice.js";
import { createLiveFace } from "./face/player/live-face.js";

/**
 * A photo face in the avatar pane: the second kind of head.
 *
 * It answers to what the pane and the speech sink ask of the 3D head
 * (`audioCtx`, `speakAudio`, `speakMarker`, `stopSpeaking`, `start`, `stop`),
 * so neither knows which face is on screen. The face itself is a saved one:
 * its landmarks and its pictures come from the agent, and nothing here finds
 * a face in a picture. That is the builder's work, done once.
 *
 * Speech goes through the clip voice (player/clip-voice.js), which times
 * the mouth off the clock the sound plays on.
 */
const AGENT_BASE = "http://127.0.0.1:8787";

// One face is kept between mounts: the pane is torn down and made again when
// it goes from thumbnail to panel, and the pictures are megabytes.
let kept = null;

/** The saved face `id`, as its moving face and its pictures. */
export function loadPhotoFace(id, rev) {
  const key = `${id}:${rev}`;
  if (kept?.key !== key) {
    const loading = (async () => {
      const token = await window.maple?.getToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetch(`${AGENT_BASE}/avatar/faces/${id}`, { headers });
      if (!res.ok) throw new Error(`the face returned ${res.status}`);
      const built = faceFromPack(await res.json());
      const pictures = await Promise.all(
        built.files.map(async (file) => {
          const got = await fetch(`${AGENT_BASE}/avatar/faces/${id}/images/${file}`, { headers });
          if (!got.ok) throw new Error(`a picture of the face returned ${got.status}`);
          // Decoded here, never given an address: the window's policy has no
          // need to allow pictures from the agent.
          return createImageBitmap(await got.blob());
        }),
      );
      for (const skip of built.skipped) console.warn(`[avatar] ${skip.role} is not in use: ${skip.reason}`);
      return { face: built.face, look: built.look, image: pictures[0], keyImages: pictures.slice(1) };
    })();
    kept = { key, loading };
    loading.catch(() => {
      if (kept?.key === key) kept = null;
    });
  }
  return kept.loading;
}

/**
 * @param compact the pane's thumbnail size, where a face is drawn bigger by what it asks
 * @param zoom the person's zoom of the panel's face, as it was left
 */
export function createPhotoHead(node, { compact = false, zoom = 1 } = {}) {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  canvas.setAttribute("aria-label", "Enio's face");
  node.appendChild(canvas);

  const audioCtx = new AudioContext();
  const lipsync = new LipsyncEn();
  const shapes = (word) => lipsync.wordsToVisemes(lipsync.preProcessText(String(word)));
  const voice = createClipVoice(audioCtx, shapes);
  const live = createLiveFace(canvas, { mouth: () => voice.mouth(), compact, zoom });

  // Drawn at the pane's own size, twice over on a dense screen and no more.
  const fit = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(node.clientWidth * ratio));
    const height = Math.max(1, Math.round(node.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  };
  const sized = new ResizeObserver(fit);
  sized.observe(node);
  fit();

  const moved = (e) => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    live.setPointer({ x: ((e.clientX - rect.left) * canvas.width) / rect.width, y: ((e.clientY - rect.top) * canvas.height) / rect.height });
  };
  const left = () => live.setPointer(null);
  // On the pane and not the canvas: the buttons drawn over the face are part
  // of the area a pointer is "over the face" in.
  const area = node.parentElement ?? node;
  area.addEventListener("pointermove", moved);
  area.addEventListener("pointerleave", left);

  return {
    audioCtx,
    showFace({ face, image, keyImages, look }) {
      live.setFace(face, image, keyImages, look);
    },
    start: () => live.start(),
    stop: () => live.stop(),
    /** The panel's zoom, as the face allows it; `setZoom` answers what it came to. */
    setZoom: (next) => live.setZoom(next),
    get zoom() {
      return live.zoom;
    },
    get look() {
      return live.look;
    },
    /** What the window's director asks of a face, carried out on this one. */
    apply(cmd) {
      if (cmd.cmd === "mood") live.setMood(cmd.mood);
      else if (cmd.cmd === "gaze") live.setGaze(cmd.target);
      else if (cmd.cmd === "listening") live.setListening(cmd.on);
      // A gesture needs shoulders, and a head on its own has none.
    },
    speakAudio: (utterance) => voice.speakAudio(utterance),
    speakMarker: (marker) => voice.speakMarker(marker),
    stopSpeaking: () => voice.stopSpeaking(),
    dispose() {
      voice.stopSpeaking();
      area.removeEventListener("pointermove", moved);
      area.removeEventListener("pointerleave", left);
      sized.disconnect();
      live.dispose();
      canvas.remove();
      audioCtx.close().catch(() => {});
    },
  };
}
