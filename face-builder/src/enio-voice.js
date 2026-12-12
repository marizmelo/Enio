// The builder speaking with Enio's own voice.
//
// The same clip Enio would play, through the same player and the same
// estimate of where each word falls as the window uses, so the mouth seen
// here is the mouth Enio will have. One sentence is asked for at a time,
// as Enio asks, and the next is fetched while the one before plays.

import { LipsyncEn } from "@met4citizen/talkinghead/modules/lipsync-en.mjs";
import { createClipVoice } from "@face/player/clip-voice.js";
// The window's own estimate, not a copy of it: when the voice starts saying
// where its words fall, both stop using it together.
import { estimateWordTimes } from "../../desktop/renderer/src/lib/word-timing.js";

// What the agent takes at one time (SPEECH_LIMIT in src/avatar-faces.ts).
const AT_MOST = 600;

/** The text as the pieces it is said in: sentences, and a long one cut at a space. */
export function sentencesOf(text) {
  const out = [];
  for (const m of String(text).matchAll(/[^.!?…]+[.!?…]*["')\]]*\s*/g)) {
    let rest = m[0].trim();
    while (rest.length > AT_MOST) {
      const cut = rest.lastIndexOf(" ", AT_MOST);
      const at = cut > 0 ? cut : AT_MOST;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (/[\p{L}\p{N}]/u.test(rest)) out.push(rest);
  }
  return out;
}

let made = null;
/** One audio context and one player for the page, made on the first press. */
export function enioVoice() {
  if (!made) {
    const audioCtx = new AudioContext();
    const lipsync = new LipsyncEn();
    made = createClipVoice(audioCtx, (word) => lipsync.wordsToVisemes(lipsync.preProcessText(String(word))));
    made.audioCtx = audioCtx;
  }
  return made;
}

/**
 * Says `text` in Enio's voice.
 * @param onEnd called once, with nothing when it was all said or stopped,
 *   or with a sentence for the person when the voice could not be used
 * @returns a function that stops it
 */
export function speakAsEnio(text, { onStart, onEnd } = {}) {
  const voice = enioVoice();
  voice.stopSpeaking();
  let over = false;
  const finish = (problem = null) => {
    if (over) return;
    over = true;
    onEnd?.(problem);
  };
  const clip = async (sentence) => {
    const res = await fetch("/avatar/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: sentence }) });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error?.message ?? `Enio answered ${res.status}.`);
    }
    return voice.audioCtx.decodeAudioData(await res.arrayBuffer());
  };
  (async () => {
    const sentences = sentencesOf(text);
    try {
      let next = sentences.length ? clip(sentences[0]) : null;
      for (let i = 0; i < sentences.length; i++) {
        const audio = await next;
        if (over) return;
        // Asked for while this one plays, so there is no gap between them.
        next = i + 1 < sentences.length ? clip(sentences[i + 1]) : null;
        next?.catch(() => {});
        if (i === 0) onStart?.();
        voice.speakAudio({ audio, ...estimateWordTimes(sentences[i], audio.duration * 1000) });
      }
      voice.speakMarker(() => finish());
    } catch (err) {
      voice.stopSpeaking();
      finish(err?.message ?? String(err));
    }
  })();
  return () => {
    voice.stopSpeaking();
    finish();
  };
}
