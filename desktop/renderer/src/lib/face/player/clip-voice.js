// Clips of speech played in order, and what the mouth is doing meanwhile.
//
// Enio's voice hands over a clip and when each word falls in it. This plays
// the clips one after another on an audio context and reads the mouth off
// that context's own clock, the one the sound plays on, so the lips cannot
// drift from the voice however the frames fall. The pane's photo face and
// the builder both speak through it, which is what makes the builder's
// mouth the one Enio will have.

import { layTimedVisemes, layTimedWords, mouthAt, speechLife } from "../engine/visemes.js";

/**
 * @param shapes what lipsync-en makes of one word: `{ visemes, times, durations }`
 */
export function createClipVoice(audioCtx, shapes) {
  // Clips and markers in the order they were asked for. A marker is called
  // when everything before it has been said.
  const queue = [];
  let playing = null;

  const pump = () => {
    while (!playing && queue.length) {
      const item = queue.shift();
      if (item.marker) {
        try {
          item.marker();
        } catch (err) {
          console.warn("[face] a speech marker threw", err);
        }
        continue;
      }
      const source = audioCtx.createBufferSource();
      source.buffer = item.audio;
      source.connect(audioCtx.destination);
      const mine = { source, startAt: audioCtx.currentTime + 0.03, steps: item.steps };
      playing = mine;
      source.onended = () => {
        if (playing !== mine) return;
        playing = null;
        pump();
      };
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      source.start(mine.startAt);
    }
  };

  return {
    /** What the live face asks each frame: the mouth now, or nothing when silent. */
    mouth() {
      if (!playing) return null;
      const ms = (audioCtx.currentTime - playing.startAt) * 1000;
      return { say: mouthAt(playing.steps, ms), nod: speechLife(playing.steps, ms), talking: true };
    },
    /** @param utterance `{ audio, words, wtimes, wdurations }`, or with `visemes`, `vtimes`, `vdurations` where the voice names its own shapes */
    speakAudio(utterance) {
      const steps = utterance.visemes
        ? layTimedVisemes(utterance.visemes, utterance.vtimes, utterance.vdurations)
        : layTimedWords(utterance.words, utterance.wtimes, utterance.wdurations, shapes);
      queue.push({ audio: utterance.audio, steps });
      pump();
    },
    speakMarker(marker) {
      queue.push({ marker });
      pump();
    },
    /** Cuts what is being said and drops what was waiting, markers included. */
    stopSpeaking() {
      queue.length = 0;
      const was = playing;
      playing = null;
      if (!was) return;
      was.source.onended = null;
      try {
        was.source.stop();
      } catch {
        // Not started yet, or over already.
      }
    },
  };
}
