/**
 * Playing replies aloud.
 *
 * The audio is synthesised by the agent rather than the system voice, so every
 * client sounds the same and the model is loaded once in one process. Playback
 * lives here because this is where it can be interrupted: a new reply must cut
 * off the previous one rather than talk over it.
 *
 * Utterances are queued rather than played as they arrive. Speech is spoken in
 * sentences as the answer streams, and synthesis of sentence two finishes while
 * sentence one is still being read -- without a queue they would overlap.
 *
 * Synthesis runs ahead of playback, which is the whole reason the queue holds
 * pending blobs rather than strings. Draining used to synthesise and play in
 * lockstep, so every full stop cost a silent round trip to the server -- about
 * a second and a half each, which on a long answer is most of what you hear.
 * Now the next sentences are already being made while the current one is being
 * read, and the gap is whatever is left of the last one when playback ends.
 */

// Relative, not the @/ alias: this module is imported by the node test
// suite, which has no bundler to resolve aliases.
import { WARM_MS, createPrimer, outputContext } from "./audio-out.js";
import { agentBase, agentToken } from "./host.js";

/**
 * How many sentences to synthesise ahead.
 *
 * Two is enough to cover the round trip for anything longer than a few words,
 * and small enough that stopping mid-answer does not waste much: everything in
 * flight is discarded, and the server synthesises one at a time regardless, so
 * queueing the whole reply would only move the wait rather than remove it.
 */
const LOOKAHEAD = 2;

let queue = [];
let draining = false;
let generation = 0;

/**
 * Where a synthesised sentence goes to be played.
 *
 * The plain path is an audio element. While the avatar is on screen the
 * sentences go through it instead, because its library plays audio on its
 * own clock and times the mouth off that clock -- lips and sound must share
 * one source. The queue, the lookahead, the generation bump and the drain
 * promise all stay here, so the voice loop and the read-aloud button see no
 * difference. A sink may reject only BEFORE it has queued anything; the
 * element then says the sentence instead, and nothing plays twice.
 */
const htmlAudioSink = {
  current: null,
  play(blob) {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    this.current = audio;
    return new Promise((resolve) => {
      audio.addEventListener("ended", resolve, { once: true });
      audio.addEventListener("error", resolve, { once: true });
      // stopSpeaking() PAUSES the element, and a paused element never fires
      // "ended" — without this listener the drain promise hangs forever
      // after a stop. Invisible while nothing awaited speak() past a stop;
      // fatal to the voice loop, which does. Natural end fires "ended", not
      // "pause", so this cannot double-resolve the normal path.
      audio.addEventListener("pause", resolve, { once: true });
      audio.play().catch(resolve);
    }).then(() => {
      if (this.current === audio) {
        // Revoked as well as released: each utterance is a fresh object URL,
        // and leaving them attached leaks the conversation's audio into memory.
        URL.revokeObjectURL(url);
        this.current = null;
      }
    });
  },
  stop() {
    if (!this.current) return;
    this.current.pause();
    URL.revokeObjectURL(this.current.src);
    this.current = null;
  },
};
/**
 * The plain path, through one audio context held for the whole session.
 *
 * The element above opens a new output stream for every sentence, and a
 * stream that has just been opened does not deliver its first moments —
 * which was the first word of every reply. A context is opened once, kept
 * awake by the primer (audio-out.js), and each clip is a buffer started on
 * it. The element stays as the fallback for a body that will not decode and
 * for anywhere without Web Audio.
 *
 * Rejects only before anything is audible, the contract every sink keeps,
 * so the caller can hand the same clip to the element without it playing
 * twice.
 */
const contextSink = {
  current: null,
  async play(blob) {
    const ctx = outputContext();
    if (!ctx) throw new Error("no Web Audio here");
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (ctx.state === "suspended") await ctx.resume();
    await new Promise((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const entry = { source, resolve };
      this.current = entry;
      source.onended = () => {
        if (this.current === entry) this.current = null;
        resolve();
      };
      source.start();
    });
  },
  stop() {
    const entry = this.current;
    if (!entry) return;
    this.current = null;
    try {
      entry.source.onended = null;
      entry.source.stop();
      entry.source.disconnect();
    } catch {
      // Not started, or already over.
    }
    // A stopped source fires no "ended" once its handler is gone, and the
    // drain is waiting on this promise.
    entry.resolve();
  },
};
const sharedPrimer = createPrimer(outputContext);

let sink = null;

/** Route playback through `next` ({play(blob, text), stop(), prime?(ms),
 *  warmFor?()}); null restores the plain path. */
export function setSpeechSink(next) {
  sink = next;
}

/**
 * Wake the output that the next sentence will come out of.
 *
 * Called the moment speech becomes likely — a message sent with read-aloud
 * on, the conversation mode opening — and again on every sentence queued,
 * so the output is already up when the first clip arrives. A face has its
 * own audio context, so it primes its own; without one it is the shared
 * context. Safe to call at any rate: it only extends a timer.
 */
export function primeSpeech(ms = 6000) {
  if (sink?.prime) sink.prime(ms);
  else sharedPrimer.prime(ms);
}

/**
 * Wake the shared output and resolve when a sound started into it will be
 * heard from its first sample. The wake chime's: it plays through the
 * shared context whether or not a face is shown, after hours in which
 * nothing was said, and a chime played into an output still coming up is
 * a chime nobody hears. Called when an utterance is put to the wake check
 * (so the check's own third of a second is the warm-up) and awaited before
 * the chime. Resolves at once where there is no Web Audio.
 */
export async function warmSharedOutput(ms = 3000) {
  if (!outputContext()) return;
  sharedPrimer.prime(ms);
  const cold = WARM_MS - sharedPrimer.warmFor();
  if (cold > 0) await new Promise((r) => setTimeout(r, cold));
}

/** How long the output about to be used has been awake. Infinity when
 *  there is nothing to wake (no Web Audio): the element needs no wait. */
function warmFor() {
  if (sink?.warmFor) return sink.warmFor();
  return outputContext() ? sharedPrimer.warmFor() : Infinity;
}

/** Unregister, but only if `which` is still the one registered: a pane
 *  unmounting must not evict a newer pane's sink. */
export function clearSpeechSink(which) {
  if (sink === which) sink = null;
}

/**
 * Ask the agent to load the voice model now.
 *
 * Fire and forget: the answer is 202 the moment the load starts, and there is
 * nothing to do with the result. Called when speech is switched on, so the
 * model is ready by the time there is a sentence to say -- otherwise the first
 * spoken reply of a session waits about four and a half seconds for a load
 * that could have happened while the user was still reading.
 */
export function warmVoice() {
  (async () => {
    try {
      const token = await agentToken();
      await fetch(`${agentBase()}/v1/audio/warm`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
    } catch {
      // The voice still works, it is just cold. Nothing to report.
    }
  })();
}

export function stopSpeaking() {
  // Bumped so anything already synthesising resolves into a queue nobody is
  // draining, instead of starting to talk after being told to stop.
  generation += 1;
  queue = [];
  draining = false;
  sink?.stop();
  contextSink.stop();
  htmlAudioSink.stop();
  announce(false);
}

async function synthesise(text) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}/v1/audio/speech`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ input: text }),
  });

  // 503 means the voice is unavailable, not that anything failed. The reply is
  // already on screen, so silence is the whole of the fallback.
  return res.ok ? await res.blob() : null;
}

/**
 * Start synthesis for the next few queued sentences.
 *
 * Idempotent per item -- an item that already has a request in flight keeps it
 * -- so this is safe to call on every enqueue and on every turn of the drain
 * loop, which is what keeps the pipeline full without tracking state.
 */
function pump(mine) {
  if (mine !== generation) return;
  let started = queue.filter((item) => item.blob !== null).length;
  for (const item of queue) {
    if (started >= LOOKAHEAD) break;
    if (item.blob === null) {
      item.blob = synthesise(item.text);
      started += 1;
    }
  }
}

/** Resolves when the current run of the queue has finished, not before. */
let drained = Promise.resolve();

/**
 * Whether anything is being read right now, for a stop control that lives
 * somewhere other than under the message it came from. A read-aloud of a long
 * answer outlives the hover that showed its own button, and the only other
 * way to silence it was to find that message again.
 */
const speakingListeners = new Set();
let speakingNow = false;
function announce(on) {
  if (speakingNow === on) return;
  speakingNow = on;
  for (const listener of speakingListeners) {
    try {
      listener(on);
    } catch {
      // A listener's problem is not the player's.
    }
  }
}
/** Subscribe to speaking on/off; called at once with the current state. Returns unsubscribe. */
export function onSpeaking(listener) {
  speakingListeners.add(listener);
  listener(speakingNow);
  return () => speakingListeners.delete(listener);
}

async function drain(mine) {
  // Joining an existing run rather than returning immediately: a caller that
  // awaits speak() is asking to know when the words have been said, and
  // answering "already done" while audio is still queued is a lie the UI then
  // shows as a stuck button.
  if (draining) return drained;

  draining = true;
  announce(true);
  let release;
  drained = new Promise((r) => (release = r));

  while (queue.length > 0 && mine === generation) {
    // Fill the pipeline before waiting on the head of it, so the sentences
    // after this one are already being synthesised while it plays.
    pump(mine);

    const item = queue.shift();
    const blob = await item.blob;
    if (!blob || mine !== generation) continue;

    // Held awake for as long as there is something to say, and never started
    // into cold: synthesis nearly always outlasts the warm-up, so this wait
    // is zero in practice and is here for the clip that arrives sooner.
    primeSpeech();
    const cold = WARM_MS - warmFor();
    if (cold > 0) await new Promise((r) => setTimeout(r, cold));
    if (mine !== generation) continue;

    const target = sink;
    let played = false;
    if (target) {
      try {
        await target.play(blob, item.text);
        played = true;
      } catch {
        // Rejected before queuing: the sentence is still owed, the plain way.
      }
    }
    if (!played && mine === generation) {
      try {
        await contextSink.play(blob);
        played = true;
      } catch {
        // No Web Audio, or a body it would not decode: the element says it.
      }
    }
    if (!played && mine === generation) await htmlAudioSink.play(blob);
  }

  // Only the current run may declare the player idle: a run cut short by
  // stopSpeaking() finishes its last await after a newer run has started.
  if (mine === generation) {
    draining = false;
    announce(false);
  }
  release();
}

/**
 * Queue text to be spoken.
 *
 * Called per sentence while the answer streams, so the first words are audible
 * about a second after they appear instead of after the whole reply has
 * finished — which on a long answer was the difference between speech feeling
 * live and feeling like a recording.
 */
/**
 * Markdown, as a person would read it aloud.
 *
 * The voice was performing the notation: "hash hash Cold Brew asterisk
 * asterisk" -- reading the source instead of the document. This mirrors the
 * grammar renderMarkdownish renders (headings, bold, bullets, inline code,
 * links) and sits inside speak() itself, so every utterance passes through
 * whether it came from the stream splitter or the read-aloud button. URLs
 * become their host: nobody wants a path read out character by character.
 */
export function spokenText(raw) {
  return String(raw ?? "")
    // A whole fenced block is named, not performed; a stray fence from a
    // block split across streamed sentences is dropped.
    .replace(/```[a-z]*\n[\s\S]*?```/gi, " code block. ")
    .replace(/```[a-z]*\n?/gi, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    // A link to the web or to a part of the app (enio://panel/…, which a
    // reply about setting something up ends on) is said as its words.
    .replace(/\[([^\]]+)\]\((?:https?|enio):\/\/[^)]+\)/g, "$1")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/https?:\/\/\S+/g, (u) => {
      try {
        return new URL(u).hostname.replace(/^www\./, "");
      } catch {
        return "a link";
      }
    })
    // A dot inside a name is said: "apple.com", "package.json", "Node.js".
    // The voice reads every "." as punctuation (kokoro splits on it and
    // phonemises the words between), so "apple.com" was "apple", a pause,
    // "com". Only where every part is two characters or more and each
    // after a dot starts with a letter: "e.g.", "a.m." and "U.S." keep
    // their stops, and "3.5" or "127.0.0.1" are left to be read as numbers.
    .replace(/(?<![\p{L}\p{N}_.-])[\p{L}\p{N}][\p{L}\p{N}_-]*(?:\.\p{L}[\p{L}\p{N}_-]*)+/gu, (name) => {
      const parts = name.split(".");
      return parts.every((p) => p.length >= 2) ? parts.join(" dot ") : name;
    })
    // Emoji are read as their names otherwise ("rocket", "sparkles"): the
    // voice performing decoration again. Pictographs go, with the joiners,
    // skin tones and variation selectors that compose them; keycap digits
    // keep their digit.
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}]\uFE0F?(?:\u200D[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}]\uFE0F?)*/gu, " ")
    .replace(/\u200D|\uFE0E|\uFE0F|\u20E3/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

export function speak(text) {
  const trimmed = spokenText(text);
  if (!trimmed) return Promise.resolve();
  queue.push({ text: trimmed, blob: null });
  // The output starts waking now, while the sentence is being made.
  primeSpeech();
  // Kicked off here rather than only in the drain loop, so the first sentence
  // starts being made the moment it is known, and the second while the first
  // is still playing.
  pump(generation);
  // Awaitable, so a "read aloud" button can show a stop icon for exactly as
  // long as there is something to stop.
  return drain(generation);
}

/**
 * Split streamed text into complete sentences, returning what is ready to
 * speak and what is still being written.
 *
 * Only splits on a terminator followed by a space, so "127.0.0.1" and "e.g."
 * do not become three utterances with pauses in the wrong places.
 */
export function takeSentences(buffer) {
  const match = buffer.match(/^[\s\S]*?[.!?](?=\s)/g);
  if (!match) return { ready: [], rest: buffer };

  let consumed = 0;
  const ready = [];
  for (const sentence of buffer.split(/(?<=[.!?])(?=\s)/)) {
    if (/[.!?]\s*$/.test(sentence) || /[.!?]$/.test(sentence.trim())) {
      ready.push(sentence.trim());
      consumed += sentence.length;
    } else break;
  }

  return { ready: ready.filter(Boolean), rest: buffer.slice(consumed) };
}

/** The least a first clause must hold to be worth saying on its own. A
 *  shorter one ("Well,", "Yes,") is a fragment whose clip is mostly the
 *  pause after it. */
const FIRST_CLAUSE_CHARS = 24;
/** And the least before a cut with no punctuation to justify it. */
const OPENING_CHARS = 44;
const OPENING_WORDS = 9;

/**
 * The opening clause of a reply, ready to speak before its sentence ends.
 *
 * Speech used to wait for the first full stop. Synthesis takes about two
 * fifths as long as the clip it makes, so a long opening sentence — eight
 * seconds read aloud — put three seconds of silence after its text was
 * already on screen, and that first wait is the one a person feels. Cut at
 * its first clause boundary the opening is a couple of seconds long and its
 * clip is ready in under one; the rest of the sentence is being made while
 * that plays.
 *
 * Only ever for the first thing said in a reply: every later sentence is
 * synthesised while the one before it plays, so splitting them would buy
 * nothing and cost the engine the sentence's natural rise and fall. A comma
 * between digits ("1,000") is not followed by a space and is not a boundary.
 */
export function takeFirstClause(buffer) {
  const text = String(buffer ?? "");
  const boundary = /[,;:](?=\s)|\s[—–-]\s/g;
  let m;
  while ((m = boundary.exec(text))) {
    const end = m.index + (m[0].length === 1 ? 1 : m[0].length - 1);
    const clause = text.slice(0, end).trim();
    if (clause.length >= FIRST_CLAUSE_CHARS && clause.split(/\s+/).length >= 4) {
      return { ready: [clause], rest: text.slice(end) };
    }
  }
  // A long opening with no punctuation in it at all still has places a
  // speaker would breathe: before the word that joins the next clause on.
  // Held to a full clause's worth of words first, so "bread and butter"
  // is never cut, and only once the joining word has itself arrived.
  const joiner = /\s(?=(?:and|but|or|so|because|which|while|when|where|although|though|since|unless|until|if)\s)/gi;
  while ((m = joiner.exec(text))) {
    const clause = text.slice(0, m.index).trim();
    if (clause.length >= OPENING_CHARS && clause.split(/\s+/).length >= OPENING_WORDS) {
      return { ready: [clause], rest: text.slice(m.index) };
    }
  }
  return { ready: [], rest: text };
}

/**
 * Speak a complete piece of text, a sentence at a time.
 *
 * For the read-aloud button under an answer, where the whole reply is known up
 * front. Handing it over as one utterance meant one synthesis request for the
 * entire thing and silence until it finished -- synthesis runs at roughly a
 * fifth of real time, so a reply that reads for a minute sat quiet for twelve
 * seconds before the first word. Split into sentences it uses the same
 * pipeline as streamed speech: the first sentence starts after its own
 * synthesis, and the rest are made while it plays.
 */
export function speakAll(text) {
  const { ready, rest } = takeSentences(String(text ?? ""));
  // takeSentences leaves the final sentence in `rest`, since it only splits on
  // a terminator followed by whitespace and the last one ends the string.
  // Cleaned here as well as in speak(), so an unspeakable tail -- a reply
  // that ends in an emoji leaves " 😊" as its last part -- is dropped before
  // the loop, not handed to speak() to answer with an already-settled
  // promise. The last promise is the one returned, and a settled one made
  // the read-aloud button flip back before the first word while the
  // sentences played on with nothing to stop them.
  const parts = [...ready, rest].map((part) => spokenText(part)).filter(Boolean);
  if (parts.length === 0) return Promise.resolve();

  let done = Promise.resolve();
  for (const part of parts) done = speak(part);
  // Every speak() joins the same drain, so the last is as good as all of them.
  return done;
}
