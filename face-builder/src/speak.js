// Says a sentence aloud and plans the mouth for it.
//
// The voice here is the computer's own (the browser's speech synthesis, and
// only voices that run on this machine), standing in for Enio's: this page
// has no way to Enio's voice, and what is being judged is the lips. The
// words become mouth shapes by the module Enio's 3D head already uses.
//
// Nothing knows in advance how long a synthesised word will take, or even
// when the sound begins: a voice says it has started and can then take two
// seconds to make its first sound. So the lips wait for the voice to report
// its first word, and each time it reports another, that word and the ones
// after it are laid out again from that moment, at the pace the voice has
// been keeping. A voice that reports no words is laid out whole, by
// estimate, from when it said it started.

import { LipsyncEn } from "@met4citizen/talkinghead/modules/lipsync-en.mjs";
import { MS_PER_UNIT, layWords, relayFrom, unitsOf } from "@face/engine/visemes.js";

const lipsync = new LipsyncEn();

// Silence after a word, in lipsync-en's units, for the mark it ends with.
const PAUSE = { ",": 3, ";": 3.5, ":": 3.5, ".": 5, "!": 5, "?": 5, "…": 5 };

export function wordsOf(text) {
  const words = [];
  for (const m of text.matchAll(/\S+/g)) {
    const v = lipsync.wordsToVisemes(lipsync.preProcessText(m[0]));
    if (!v.visemes.length) continue;
    words.push({ visemes: v.visemes, times: v.times, durations: v.durations, pause: PAUSE[m[0].at(-1)] ?? 0, from: m.index, to: m.index + m[0].length });
  }
  return words;
}

/** English voices that run on this computer. One that needs the network is never offered. */
export function localVoices() {
  const all = globalThis.speechSynthesis?.getVoices?.() ?? [];
  return all.filter((v) => v.localService && /^en\b/i.test(v.lang));
}

// Whether a voice says when its words begin, learned the first time it is
// used. Most voices that run on the machine do.
const reportsWords = new Map();
// How long a voice is given to report its first word before it is taken for
// one that never will.
const FIRST_WORD_MS = 3000;

// The browser can drop an utterance nothing refers to before its events
// arrive, so the ones being spoken are held here.
const held = new Set();

/**
 * @param onPlan called with `{ steps, origin, heard }` each time the plan
 *   changes: the timeline, the `performance.now()` its times count from, and
 *   how it is being timed: "waiting" for the first word, then "words" or
 *   "estimate"; "silent" when no voice could be used
 * @returns a function that stops it
 */
export function speak(text, { voice = null, rate = 1, onPlan, onEnd } = {}) {
  const words = wordsOf(text);
  const synth = globalThis.speechSynthesis;
  let msPerUnit = MS_PER_UNIT / rate;
  let steps = [];
  let origin = 0;
  let timer = 0;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    held.clear();
    onEnd?.();
  };
  if (!words.length) {
    finish();
    return () => {};
  }

  const silent = () => {
    origin = performance.now();
    const plan = layWords(words, 0, msPerUnit);
    onPlan?.({ steps: plan.steps, origin, heard: "silent" });
    timer = setTimeout(finish, plan.endMs + 300);
  };
  if (!synth || !voice) {
    silent();
    return finish;
  }

  const utter = new SpeechSynthesisUtterance(text);
  utter.voice = voice;
  utter.lang = voice.lang;
  utter.rate = rate;
  let started = false;
  let heard = "waiting";
  let lastIndex = -1;
  let lastAt = 0;
  let firstWord = 0;
  const byEstimate = () => {
    if (over || heard !== "waiting") return;
    reportsWords.set(voice.name, false);
    heard = "estimate";
    origin = performance.now();
    steps = layWords(words, 0, msPerUnit).steps;
    onPlan?.({ steps, origin, heard });
  };
  utter.onstart = () => {
    started = true;
    clearTimeout(timer);
    origin = performance.now();
    onPlan?.({ steps, origin, heard });
    if (reportsWords.get(voice.name) === false) byEstimate();
    else firstWord = setTimeout(byEstimate, FIRST_WORD_MS);
  };
  utter.onboundary = (e) => {
    if (!started || (e.name && e.name !== "word")) return;
    clearTimeout(firstWord);
    reportsWords.set(voice.name, true);
    const now = performance.now() - origin;
    const index = words.findIndex((w) => e.charIndex < w.to);
    if (index < 0) return;
    // The word before this one is now known to have taken this long, which
    // says how fast this voice is going. A word followed by a pause says
    // nothing about pace, and neither does one whose neighbour went unreported.
    if (index === lastIndex + 1 && lastIndex >= 0 && !words[lastIndex].pause) {
      const units = unitsOf(words[lastIndex]);
      if (units > 0) msPerUnit = Math.min(130, Math.max(40, 0.6 * msPerUnit + (0.4 * (now - lastAt)) / units));
    }
    lastIndex = index;
    lastAt = now;
    heard = "words";
    steps = relayFrom(steps, words, index, now, msPerUnit).steps;
    onPlan?.({ steps, origin, heard });
  };
  const ended = () => {
    clearTimeout(firstWord);
    if (started) {
      const now = performance.now() - origin;
      steps = steps.filter((s) => s.at < now).concat([{ at: now + 40, viseme: "sil" }]);
      onPlan?.({ steps, origin, heard });
    }
    finish();
  };
  utter.onend = ended;
  utter.onerror = ended;
  held.add(utter);
  synth.cancel();
  synth.speak(utter);
  // A voice that never starts is not waited for: the lips are still worth seeing.
  timer = setTimeout(() => {
    if (started || over) return;
    utter.onstart = null;
    utter.onboundary = null;
    utter.onend = null;
    utter.onerror = null;
    synth.cancel();
    silent();
  }, 1800);
  return () => {
    utter.onend = null;
    utter.onerror = null;
    synth.cancel();
    ended();
  };
}
