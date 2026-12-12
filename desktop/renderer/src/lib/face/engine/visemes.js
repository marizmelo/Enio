// Mouth shapes for speech, and a timeline of them read at a moment.
//
// The fifteen names are the Oculus visemes, which is what Enio's speech path
// already produces for the 3D head (TalkingHead's lipsync-en). Each is four
// numbers for this rig: how open, how wide, how rounded, and how far the
// upper lip lifts off the teeth. The values are set
// by eye on two faces, not SYSTMS-Pose's Preston Blair table, which is the
// next thing to port.
//
// "How open" below zero is lips pressed together: -1 is as shut as this face
// goes. A photo's lips are often a little apart at rest, and b, m and p are
// the shapes an eye checks a talking face by.

export const VISEMES = {
  sil: [0, 0, 0, 0],
  PP: [-1, 0, 0.06, 0],
  // The lower lip comes up to the upper teeth, which the lifted lip shows.
  FF: [-0.5, 0.08, 0, 0.5],
  TH: [0.12, 0.06, 0, 0.3],
  DD: [0.14, 0.1, 0, 0.3],
  kk: [0.18, 0.06, 0, 0.22],
  CH: [0.12, 0, 0.45, 0.25],
  SS: [0.07, 0.26, 0, 0.45],
  nn: [0.11, 0.08, 0, 0.22],
  RR: [0.16, 0, 0.32, 0.15],
  aa: [0.56, 0.08, 0, 0.4],
  E: [0.32, 0.3, 0, 0.55],
  I: [0.2, 0.4, 0, 0.6],
  O: [0.42, 0, 0.55, 0.12],
  U: [0.18, 0, 0.8, 0.08],
};

// How long one of lipsync-en's units lasts, at a voice's ordinary pace: its
// units are near one phoneme each, and speech runs at about thirteen a
// second. A voice that reports its words corrects this as it goes.
export const MS_PER_UNIT = 76;

/**
 * The mouth at `ms` into a timeline of `{ at, viseme }` steps in milliseconds,
 * ended by a step that is `sil`.
 *
 * It is the average of the shapes over a short stretch of time round the
 * moment, a little ahead of it. That is what a mouth does: it never holds a
 * shape, a short sound only pulls it part of the way, and it starts toward
 * the next sound before the last is over. It also needs nothing remembered
 * between frames, so the same moment always gives the same mouth.
 */
export function mouthAt(timeline, ms, windowMs = 120, leadMs = 35) {
  let open = 0;
  let wide = 0;
  let round = 0;
  let lift = 0;
  if (timeline?.length) {
    const from = ms + leadMs - windowMs / 2;
    const to = from + windowMs;
    for (let i = 0; i < timeline.length; i++) {
      const begins = timeline[i].at;
      if (begins >= to) break;
      const ends = i + 1 < timeline.length ? timeline[i + 1].at : Infinity;
      if (ends <= from) continue;
      const shape = VISEMES[timeline[i].viseme] ?? VISEMES.sil;
      const share = (Math.min(ends, to) - Math.max(begins, from)) / windowMs;
      open += shape[0] * share;
      wide += shape[1] * share;
      round += shape[2] * share;
      lift += (shape[3] ?? 0) * share;
    }
  }
  return { mouthOpen: open, smile: wide, pucker: round, lipUp: lift };
}

// How big a face's mouth shapes may be made, as a share of the table's own.
export const MOUTH_REACH = [0.3, 1.3];

/**
 * A spoken mouth shape at the size one face wants it. The table's shapes are
 * one size for every face, measured in the distance between the eyes, and
 * on some photographs that is more than the lips can take: they are pulled
 * thin, where at rest they are the photograph's own. Lips pressing shut for
 * a b, an m or a p are left whole, since a mouth that only half closes on
 * those reads as not closing at all.
 */
export function sizedMouth(say, reach = 1) {
  if (reach === 1) return say;
  return {
    mouthOpen: say.mouthOpen < 0 ? say.mouthOpen : say.mouthOpen * reach,
    smile: say.smile * reach,
    pucker: say.pucker * reach,
    lipUp: say.lipUp * reach,
  };
}

/**
 * What the rest of the face does while the mouth talks: the head dips a
 * little on a stressed sound and the brows ride slightly higher through a
 * phrase. A mouth that talks on a still head reads as a mask. Both are read
 * off the timeline itself, so they need nothing remembered either.
 */
export function speechLife(timeline, ms) {
  const now = Math.max(0, mouthAt(timeline, ms, 380, 0).mouthOpen);
  const phrase = Math.max(0, mouthAt(timeline, ms, 1500, 0).mouthOpen);
  return { pitch: 9 * (now - phrase), brow: 0.9 * phrase };
}

/** A timeline from `[viseme, ms]` pairs, with the closing silence added. */
export function timelineOf(pairs) {
  const out = [];
  let at = 0;
  for (const [viseme, ms] of pairs) {
    out.push({ at, viseme });
    at += ms;
  }
  out.push({ at, viseme: "sil" });
  return out;
}

/** How many units a word takes, from what lipsync-en made of it. */
export function unitsOf(word) {
  const last = (word?.visemes?.length ?? 0) - 1;
  return last < 0 ? 0 : word.times[last] + word.durations[last];
}

/**
 * Words laid out in time from `startMs`: each word's shapes over the time its
 * units take, a breath of silence after a word that ends a phrase.
 *
 * @param words what lipsync-en's wordsToVisemes gave for each word, with
 *   `pause` (units of silence after it) where the text had punctuation
 * @returns `{ steps, starts }`: the timeline, and when each word begins
 */
export function layWords(words, startMs = 0, msPerUnit = MS_PER_UNIT) {
  const steps = [];
  const starts = [];
  let at = startMs;
  for (const word of words) {
    starts.push(at);
    const count = word?.visemes?.length ?? 0;
    for (let j = 0; j < count; j++) steps.push({ at: at + word.times[j] * msPerUnit, viseme: word.visemes[j] });
    at += unitsOf(word) * msPerUnit;
    if (word?.pause > 0) {
      steps.push({ at, viseme: "sil" });
      at += word.pause * msPerUnit;
    }
  }
  steps.push({ at, viseme: "sil" });
  return { steps, starts, endMs: at };
}

/**
 * A plan corrected by a voice that says when a word begins: what was laid out
 * from that word on is dropped, and those words are laid out again from now.
 * What is already past is kept, since the mouth at a moment is read from the
 * shapes on both sides of it.
 */
export function relayFrom(steps, words, index, nowMs, msPerUnit = MS_PER_UNIT) {
  const kept = steps.filter((s) => s.at < nowMs);
  const rest = layWords(words.slice(index), nowMs, msPerUnit);
  return { steps: kept.concat(rest.steps), endMs: rest.endMs };
}

/**
 * A timeline for words whose times are known: each word's shapes spread over
 * the time that word takes, with silence where the gap before the next is
 * long enough to see. This is what Enio's own voice gives (a clip, and when
 * each word falls in it), where `layWords` has only the text to go by.
 *
 * @param shapes what lipsync-en makes of one word: `{ visemes, times, durations }`
 * @param wtimes, wdurations when each word begins and how long it lasts, in ms
 */
export function layTimedWords(words, wtimes, wdurations, shapes) {
  const steps = [];
  let end = 0;
  for (let i = 0; i < (words?.length ?? 0); i++) {
    const from = Number(wtimes?.[i]);
    const lasts = Number(wdurations?.[i]);
    if (!(from >= 0) || !(lasts > 0)) continue;
    const word = shapes(words[i]);
    const units = unitsOf(word);
    if (!(units > 0)) continue;
    if (from - end > 60) steps.push({ at: end, viseme: "sil" });
    const per = lasts / units;
    for (let j = 0; j < word.visemes.length; j++) steps.push({ at: from + word.times[j] * per, viseme: word.visemes[j] });
    end = Math.max(end, from + lasts);
  }
  steps.push({ at: end, viseme: "sil" });
  return steps;
}

/** A timeline from shapes a voice named itself, each with when it begins and how long it lasts. */
export function layTimedVisemes(visemes, vtimes, vdurations) {
  const steps = [];
  let end = 0;
  for (let i = 0; i < (visemes?.length ?? 0); i++) {
    const from = Number(vtimes?.[i]);
    if (!(from >= 0)) continue;
    if (from - end > 60) steps.push({ at: end, viseme: "sil" });
    steps.push({ at: from, viseme: Object.hasOwn(VISEMES, visemes[i]) ? visemes[i] : "sil" });
    end = Math.max(end, from + Math.max(0, Number(vdurations?.[i]) || 0));
  }
  steps.push({ at: end, viseme: "sil" });
  return steps;
}
