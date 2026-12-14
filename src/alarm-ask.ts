/**
 * An alarm or a timer, read off the person's words: when, and what for.
 *
 * "Put a alarm for 9.55am for me" went to the operator, whose plan was a
 * guess at the Calendar window: File > New Event, the time typed as text,
 * a click on a Save button Calendar does not have. Before that it was the
 * same guess at Reminders. There is no better plan to write: the Clock app
 * has no command line and no scripting dictionary, so no order of
 * preference among shell, AppleScript and clicking gets a 4B model to an
 * alarm. An alarm is two facts, a time and a label, which is the shape a
 * grammar reads (reminders.ts is the precedent, and its reader of "when"
 * is the one used here).
 *
 * What is read is an alarm of Enio's own (alarms.ts), not the Clock
 * app's. A request that names another home ("in the Clock app", "on my
 * phone") is left alone and routed as before.
 *
 * Closed lists throughout. Three things can come of a message:
 *   - null: it does not open as an alarm request, and nothing changes;
 *   - something to do: set one, list them, cancel one;
 *   - "unread": it IS an alarm request and the time is not one this reads.
 *     That is answered by the harness, in a sentence that says how to say
 *     it, because handed to the model it becomes the Calendar plan again.
 */
import { POLITE, readWhen } from "./reminders.js";

export type AlarmAsk =
  | { kind: "set"; at: Date; label: string; timer: boolean }
  | { kind: "unread"; why: "when" | "repeats" | "gone" }
  | { kind: "list" }
  /** `minutes`: the hour said with it ("cancel the 7am alarm"), as minutes
   *  of the day; two when the hour was said with no am or pm. */
  | { kind: "cancel"; all: boolean; minutes: number[] };

export const DEFAULT_LABEL = "Alarm";
export const WAKE_LABEL = "Wake up";
export const TIMER_LABEL = "Timer";
export const LABEL_LIMIT = 80;
/** A timer longer than this is an alarm, and is asked for as one. */
const TIMER_LIMIT_MS = 24 * 3_600_000;

// Somewhere else to put it, said outright. Not Enio's to take.
const OTHER_HOME =
  /\b(?:clock\s+app|alarms?\s+app|timers?\s+app|the\s+clock|iphone|ipad|(?:my|the)\s+phone|(?:my|the)\s+watch|calendar|reminders?\s+app|in\s+reminders|shortcuts?|siri|alexa|google\s+home|homepod)\b/i;
// Two requests in one message: the second is somebody else's work.
const AND_THEN = /\b(?:and|then)\s+(?:then\s+)?(?:remind|email|send|text|message|open|play|add|tell|write|search|check|turn|call\s+me)\b/i;
const REPEATS = /\b(?:every|each|daily|weekly|monthly|weekdays?|weekends?|recurring|repeating|repeat)\b/i;

const SET_ALARM = new RegExp(
  `${POLITE}(?:(?:set|put|add|create|make|schedule|start)\\s+(?:up\\s+)?(?:me\\s+)?(?:(?:an?|another|the|my|one)\\s+)?(?:new\\s+)?alarm` +
    `|i\\s+(?:need|want)\\s+an?\\s+alarm|i(?:'d|’d|\\s+would)\\s+like\\s+an?\\s+alarm` +
    // "alarm for 7am", with no verb: only with a time straight after it.
    // "The alarm in the hall went off" is somebody telling Enio something.
    `|(?:an?\\s+)?alarm(?=\\s+(?:(?:for|at|in)\\s+(?:\\d|an?\\s|half|quarter|noon|midday|midnight|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)|tomorrow\\b|today\\b|tonight\\b)))\\b(.*)$`,
  "is",
);
const WAKE_ME = new RegExp(`${POLITE}wake\\s+me(?:\\s+up)?\\b(.*)$`, "is");

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty-five": 45, "forty five": 45, fifty: 50, sixty: 60, ninety: 90,
};
const COUNT = `(?:\\d{1,3}|${Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join("|")})`;
const UNIT = "(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)";
// "10 minutes", "1 hour 30 minutes", "an hour and a half", "half an hour", "5-minute"
const DURATION = `(?:half\\s+an?\\s+hour|an?\\s+hour\\s+and\\s+a\\s+half|${COUNT}[\\s-]*${UNIT}(?:(?:\\s+and)?\\s+${COUNT}[\\s-]*${UNIT})?)`;
const VERB = "(?:set|start|put|add|create|make|run|give\\s+me)";
const TIMER_FOR = new RegExp(`${POLITE}(?:${VERB}\\s+(?:up\\s+)?(?:me\\s+)?)?(?:(?:an?|another|the|my)\\s+)?timer\\s+(?:for|of)\\s+(${DURATION})(?:\\s+(?:for|called|named)\\s+(.+))?$`, "is");
const N_TIMER = new RegExp(`${POLITE}(?:${VERB}\\s+(?:up\\s+)?(?:me\\s+)?)?(?:(?:an?|another)\\s+)?(${DURATION})\\s+timer(?:\\s+(?:for|called|named)\\s+(.+))?$`, "is");
const SPAN = new RegExp(`^\\s*(?:for|in)\\s+(${DURATION})\\s*$`, "i");
const BARE_TIMER = new RegExp(`${POLITE}${VERB}\\s+(?:up\\s+)?(?:me\\s+)?(?:an?|another|the|my)\\s+timer\\b(.*)$`, "is");

const LEAD = String.raw`^\s*(?:(?:hey|ok|okay|hi)[,\s]+)?(?:enio[,:\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?`;
const THING = "(?:alarms?|timers?)";
const LIST_FORMS = [
  new RegExp(`${LEAD}(?:what|which)\\s+${THING}\\s+(?:do\\s+i\\s+have|have\\s+i\\s+(?:got|set)|are\\s+(?:set|on|there|active|waiting|running)|is\\s+set)\\b`, "i"),
  new RegExp(`${LEAD}(?:do\\s+i\\s+have|are\\s+there|is\\s+there|have\\s+i\\s+got)\\s+(?:any|an|a)\\s+${THING}(?:\\s+(?:set|on|waiting|active|going|running))?\\s*$`, "i"),
  new RegExp(`${LEAD}(?:show|list)\\s+(?:me\\s+)?(?:(?:all\\s+)?(?:my|the)\\s+|all\\s+)?${THING}\\s*$`, "i"),
  new RegExp(`${LEAD}(?:what(?:'s|’s|\\s+is|\\s+are)\\s+my\\s+${THING}|when\\s+is\\s+my\\s+(?:next\\s+)?alarm|my\\s+alarms)\\s*$`, "i"),
];
const CANCEL = new RegExp(
  `${POLITE}(?:cancel|delete|remove|clear|stop|turn\\s+off|switch\\s+off|dismiss|unset)\\s+(all\\s+(?:of\\s+)?)?(?:(?:the|my|that|this|your)\\s+)?(?:(\\S+(?:\\s*[ap]\\.?m\\.?)?)\\s+)?(alarms?|timers?)(?:\\s+(?:for|at)\\s+(.+))?\\s*$`,
  "is",
);

/** A count and a unit, in milliseconds; null when it is not one this reads. */
function durationMs(text: string): number | null {
  const said = text.trim().toLowerCase();
  if (/^half\s+an?\s+hour$/.test(said)) return 30 * 60_000;
  if (/^an?\s+hour\s+and\s+a\s+half$/.test(said)) return 90 * 60_000;
  const re = new RegExp(`(${COUNT})[\\s-]*(${UNIT})`, "gi");
  let total = 0;
  let found = 0;
  for (const m of said.matchAll(re)) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!.toLowerCase()];
    if (n === undefined) return null;
    const unit = m[2]!.toLowerCase();
    total += n * (unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1000);
    found += 1;
  }
  return found > 0 && total > 0 ? total : null;
}

/** A label as it is kept: one line, no quotation marks round it, capitalised. */
export function tidyLabel(text: string, fallback: string): string {
  const one = text
    .replace(/\s+/g, " ")
    .replace(/^[\s,:–—-]+/, "")
    .replace(/^(?:to|for|that|called|named|labell?ed|titled|saying|that\s+says)\s+/i, "")
    .replace(/^["“'](.+)["”']$/, "$1")
    .replace(/[\s,;:.!]+$/, "")
    .trim();
  if (one.length < 2) return fallback;
  return (one.charAt(0).toUpperCase() + one.slice(1)).slice(0, LABEL_LIMIT);
}

/**
 * The time an alarm is for, read from words that say only that (and maybe
 * what it is for): "7:30 am", "at 7 tomorrow", "in 20 minutes", "9.55am".
 *
 * An hour said with no am or pm is read by an alarm's own convention, not
 * a reminder's. With no day said it is the next time a clock shows that
 * hour: "alarm for 7" said at ten at night is seven in the morning, and
 * said at two in the afternoon it is seven that evening. Asked to be woken
 * it is the morning. With a day said and no half of the day, the
 * reminder's convention stands. Whichever was taken is in the reply.
 */
export function readAlarmTime(
  words: string,
  now: Date,
  opts: { wake?: boolean } = {},
): { ok: true; at: Date; rest: string } | { ok: false; why: "when" | "repeats" | "gone" } {
  if (REPEATS.test(words)) return { ok: false, why: "repeats" };
  const text = words
    .trim()
    .replace(/[.!?\s]+$/, "")
    // "7 o'clock" is the hour, said in full.
    .replace(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*o['’]?\s?clock\b/gi, "$1")
    // "for 7", "for half past six": an alarm is "for" a time where a
    // reminder is "at" one, and the reader of when knows "at".
    .replace(/\bfor\s+(?!\d{1,3}[\s-]*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?)\b)(?=(?:\d{1,2}(?:[:.]\d{2})?(?:\s*[ap]\.?m\.?)?(?:\s|$))|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter|a\s+quarter|noon|midday|midnight)\b)/gi, "at ")
    // "at 7 30": minutes said after a space.
    .replace(/\b(at\s+\d{1,2})\s+(\d{2})\b(?!\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?))/gi, "$1:$2");
  const read = readWhen(text, now);
  if (!read || !read.when || read.when.allDay) {
    // A day or an hour that has gone is said as that; anything else is a
    // time this does not read.
    if (!read && /\btoday\b/i.test(text)) return { ok: false, why: "gone" };
    return { ok: false, why: "when" };
  }
  let at = read.when.at;
  const clock = read.clock;
  if (clock?.bare) {
    const h12 = Math.floor(clock.minutes / 60) % 12;
    const m = clock.minutes % 60;
    const day = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    const on = (base: Date, hour: number, dayShift = 0) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayShift, hour, m);
    if (opts.wake) {
      // Twelve, to somebody asking to be woken, is noon.
      const hour = h12 === 0 ? 12 : h12;
      if (clock.daySaid) at = on(day, hour);
      else {
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        at = on(today, hour);
        if (at <= now) at = on(today, hour, 1);
      }
    } else if (!clock.daySaid) {
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const next = [on(today, h12), on(today, h12 + 12), on(today, h12, 1)].find((d) => d > now);
      at = next!;
    }
  }
  if (at <= now) return { ok: false, why: "gone" };
  return { ok: true, at, rest: read.rest };
}

/**
 * Whether a message asks for an alarm or a timer of Enio's own, and what
 * it says. Null when it does not, and for a message that is also another
 * request or names another place to put it.
 */
export function alarmRequest(text: string, now: Date): AlarmAsk | null {
  const said = text.trim();
  if (!said || said.length > 200 || /\n/.test(said)) return null;
  if (OTHER_HOME.test(said) || AND_THEN.test(said)) return null;
  const body = said.replace(/[?.!\s]+$/, "");

  if (LIST_FORMS.some((re) => re.test(body))) return { kind: "list" };

  const cancel = CANCEL.exec(body);
  if (cancel) {
    const [, all, before, thing, after] = cancel;
    // "cancel the 7am alarm", "cancel my alarm for 7:30". A word before
    // "alarm" that is not a time ("the fire alarm") is not this.
    const hour = (after ?? before ?? "").trim();
    if (before && !/^\d/.test(before) && !/^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|next|first|last)$/i.test(before)) return null;
    let minutes: number[] = [];
    if (hour && /\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight/i.test(hour)) {
      const read = readWhen(`at ${hour.replace(/^(?:at|for)\s+/i, "")}`, now);
      const clock = read?.clock;
      if (!clock) return null;
      const m = clock.minutes % (12 * 60);
      minutes = clock.bare ? [m, m + 12 * 60] : [clock.minutes];
    }
    return { kind: "cancel", all: Boolean(all) || (/s$/i.test(thing!) && minutes.length === 0), minutes };
  }

  // A timer: a length of time, and maybe what it is for.
  const timed = TIMER_FOR.exec(body) ?? N_TIMER.exec(body);
  if (timed) {
    const ms = durationMs(timed[1]!);
    if (ms === null || ms > TIMER_LIMIT_MS) return { kind: "unread", why: "when" };
    return { kind: "set", at: new Date(now.getTime() + ms), label: tidyLabel(timed[2] ?? "", TIMER_LABEL), timer: true };
  }
  if (BARE_TIMER.test(body)) return { kind: "unread", why: "when" };

  const wake = WAKE_ME.exec(body);
  const tail = (wake ?? SET_ALARM.exec(body))?.[1];
  if (tail === undefined) return null;

  // "…for me", "…please", "…thanks": said to Enio, not part of the time.
  // "the alarm clock for 7" is the alarm.
  let rest = tail.replace(/^\s*clock\b/i, "");
  for (let i = 0; i < 3; i++) rest = rest.replace(/[\s,]+(?:for\s+me|please|pls|thanks|thank\s+you)\s*$/i, "");
  // A label said outright, at the end.
  let label = "";
  const called = /\s+(?:called|named|labell?ed|titled|saying|that\s+says)\s+["“']?(.+?)["”']?\s*$/i.exec(rest);
  if (called) {
    label = called[1]!;
    rest = rest.slice(0, called.index);
  }
  if (!rest.trim()) return { kind: "unread", why: "when" };
  // "an alarm for 20 minutes", "in half an hour": a length of time from now.
  const span = SPAN.exec(rest);
  if (span) {
    const ms = durationMs(span[1]!);
    if (ms === null || ms > TIMER_LIMIT_MS) return { kind: "unread", why: "when" };
    return { kind: "set", at: new Date(now.getTime() + ms), label: tidyLabel(label, wake ? WAKE_LABEL : DEFAULT_LABEL), timer: true };
  }
  const read = readAlarmTime(rest, now, { wake: Boolean(wake) });
  if (!read.ok) return { kind: "unread", why: read.why };
  // What is left is what the alarm is for ("to call Tom"). A number or a
  // word of when still in it means the reading is not the whole of what
  // was said.
  const left = read.rest.replace(/^[\s,:–—-]+/, "").replace(/^(?:for|at|on|in)\s*$/i, "").trim();
  if (/\d/.test(left) || /\b(?:am|pm|noon|midnight|morning|evening|tonight|tomorrow|today|minutes?|hours?)\b/i.test(left)) return { kind: "unread", why: "when" };
  return { kind: "set", at: read.at, label: tidyLabel(label || left, wake ? WAKE_LABEL : DEFAULT_LABEL), timer: false };
}

/** How long a timer runs, as it is said back: "10 minutes", "1 hour 30 minutes". */
export function sayDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const part = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : "");
  return [part(h, "hour"), part(m, "minute"), h === 0 && m < 5 ? part(s, "second") : ""].filter(Boolean).join(" ") || "0 seconds";
}

/* ── As a step of a plan ───────────────────────────────────────────────── */

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const two = (n: number) => String(n).padStart(2, "0");
/** A moment in this machine's own time, to the minute: what `--at` takes. */
export const localMinute = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;

/**
 * An alarm written as a step of a plan (`{"alarm": "Wake up", "when":
 * "7:30 am"}`), compiled to the one command that sets it.
 *
 * The model says what and when in words; the time is read here, by the
 * reader the conversation uses, wherever the model put it, and the command
 * is the harness's with the label quoted. A time that cannot be read is
 * refused, never guessed: the step would otherwise be a card that looks
 * set. A length of time is kept as a length, so a timer approved a minute
 * after it was proposed still runs for what was asked.
 */
export function alarmStep(
  step: Record<string, unknown>,
  stepSummary: string,
  now: Date,
  enio: { node: string; entry: string },
): { ok: true; summary: string; script: string } | { ok: false; reason: string } {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const what = text(step.alarm);
  const refuse = (why: string) => ({ ok: false as const, reason: `Cannot propose "${stepSummary || what}": ${why}` });
  const command = `${quote(enio.node)} ${quote(enio.entry)}`;
  for (const said of [text(step.when), what, stepSummary].filter(Boolean)) {
    if (REPEATS.test(said)) return refuse("an alarm rings once and cannot repeat. Tell the user that in one sentence. Do not call another tool.");
    const span = new RegExp(`^(?:(?:for|in)\\s+)?(${DURATION})$`, "i").exec(said.replace(/[.!\s]+$/, ""));
    const ms = span ? durationMs(span[1]!) : null;
    if (ms !== null && ms <= TIMER_LIMIT_MS) {
      const label = tidyLabel(said === what ? "" : what, TIMER_LABEL);
      return { ok: true, summary: `Timer: ${sayDuration(ms)}${label === TIMER_LABEL ? "" : `, ${label}`}`, script: `${command} timer ${quote(sayDuration(ms))} ${quote(label)}` };
    }
    const read = readAlarmTime(/^(?:for|in|at|on|tomorrow|today|tonight)\b/i.test(said) ? said : `at ${said}`, now, { wake: /\bwake\b/i.test(`${what} ${stepSummary}`) });
    if (!read.ok) {
      if (read.why === "gone") return refuse("that time has already passed. Tell the user that in one sentence. Do not call another tool.");
      continue;
    }
    // The label is what the model called it, unless that is where the
    // time was: then it is what was left beside the time.
    const label = tidyLabel(said === what ? read.rest : what, /\bwake\b/i.test(`${what} ${stepSummary}`) ? WAKE_LABEL : DEFAULT_LABEL);
    const hhmm = `${two(read.at.getHours())}:${two(read.at.getMinutes())}`;
    const day = read.at.toDateString() === now.toDateString() ? "today" : `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][read.at.getDay()]} ${read.at.getDate()}`;
    return {
      ok: true,
      summary: `Alarm: ${day} at ${hhmm}${label === DEFAULT_LABEL ? "" : `, ${label}`}`,
      script: `${command} alarm add --at ${quote(localMinute(read.at))} --label ${quote(label)}`,
    };
  }
  return refuse('an alarm needs a time I can read. Say it in "when", like "7:30 am", "tomorrow 6am" or "in 20 minutes".');
}
