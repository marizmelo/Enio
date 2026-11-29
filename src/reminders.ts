/**
 * A reminder, as a plan step the harness writes.
 *
 * Asked "set a reminder to call Tom at 5pm", the operator's plan was a
 * guess at the Reminders window: File > New Reminder, type the text, click
 * "Save". Reminders has no Save button, and the time was typed into the
 * title. The card looked right and the plan failed on its third step.
 *
 * Reminders can be told directly: a name, a date with or without a time,
 * a list. So a reminder is not something to click through, and not
 * something for a 4B model to script either: it is three facts, read off
 * the person's words by grammar, and a script compiled from them. The
 * plan still goes to the approval sheet like any other, and the sheet
 * shows the script that will run with the date written out, so what was
 * read from "at 5pm" is what the person approves.
 *
 * Both readers are closed lists. A request this does not recognise, or a
 * time it cannot read with certainty ("every Monday", "in a fortnight",
 * "at half past"), returns null and the turn goes to the model as it did
 * before: a reminder set for the wrong time is worse than a plan that has
 * to be corrected by hand.
 */

export interface When {
  /** The moment, in this machine's time. For an all-day date, its midnight. */
  at: Date;
  /** A day with no time said: due that day, with no alert at an hour nobody chose. */
  allDay: boolean;
}

export interface ReminderAsk {
  title: string;
  when: When | null;
  list: string | null;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const month = (word: string) => MONTHS.findIndex((m) => m.startsWith(word.toLowerCase().replace(/\.$/, "").slice(0, 3)));
const MONTH_WORD = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY_WORD = `(?:${WEEKDAYS.join("|")})`;

const HOUR_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
// "to two people", "at one point": a number word that counts something.
const HOUR_NOT_AN_HOUR = "people|persons|friends|times|things|items|places|points?|or|and|of|more|at|hundred|thousand";

// A part of the day said instead of an hour. The hour is a convention, and
// it is on the card for the person to change.
const PART_OF_DAY: Record<string, number> = { morning: 9, noon: 12, midday: 12, afternoon: 14, evening: 18, tonight: 20, night: 20, midnight: 0 };

interface Piece {
  day?: { y: number; m: number; d: number };
  /** The day was named by its weekday, so "already gone" means next week's. */
  weekday?: boolean;
  minutes?: number;
  /** An hour said without am or pm: a part of the day beside it decides which. */
  bare?: boolean;
  /** A part of the day ("morning"), not an hour. */
  part?: boolean;
  shift?: number; // minutes from now
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayOf = (d: Date) => ({ y: d.getFullYear(), m: d.getMonth(), d: d.getDate() });
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** An hour as people say it. "at 5" is the afternoon and "at 10" the
 *  morning; the card shows which was taken. */
function clock(hour: number, minute: number, meridiem: string | undefined): { minutes: number; bare: boolean } | null {
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const h = (hour % 12) + (/^p/i.test(meridiem) ? 12 : 0);
    return { minutes: h * 60 + minute, bare: false };
  }
  if (hour > 23) return null;
  if (hour >= 13 || hour === 0) return { minutes: hour * 60 + minute, bare: false };
  return { minutes: (hour <= 7 ? hour + 12 : hour) * 60 + minute, bare: true };
}

/**
 * One phrase of when, at the end of `text`: what it says and how much of
 * the text it took. Tried in order; the first that matches wins.
 */
function trailingPiece(text: string, now: Date): { piece: Piece; rest: string } | null {
  const take = (re: RegExp, read: (m: RegExpExecArray) => Piece | null) => {
    const m = re.exec(text);
    if (!m) return null;
    const piece = read(m);
    return piece ? { piece, rest: text.slice(0, m.index).replace(/[\s,]+$/, "") } : null;
  };
  return (
    // "in 20 minutes", "in 2 hours", "in 3 days"
    take(/(?:^|\s)in\s+(\d{1,3}|an?|one|two|three)\s+(minute|min|hour|hr|day)s?$/i, (m) => {
      const n = /^\d/.test(m[1]!) ? Number(m[1]) : { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]!.toLowerCase()]!;
      const unit = m[2]!.toLowerCase();
      if (unit.startsWith("d")) return { day: dayOf(addDays(now, n)) };
      return { shift: n * (unit.startsWith("h") ? 60 : 1) };
    }) ??
    // "at 5pm", "at 17:30", "5:30 pm", "at 10"
    take(/(?:^|\s)(?:(?:at|by|@)\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)$/i, (m) => clock(Number(m[1]), Number(m[2] ?? 0), m[3])) ??
    take(/(?:^|\s)(?:at|by|@)\s+(\d{1,2})(?:[:.](\d{2}))?$/i, (m) => clock(Number(m[1]), Number(m[2] ?? 0), undefined)) ??
    take(/(?:^|\s)(\d{1,2}):(\d{2})$/i, (m) => clock(Number(m[1]), Number(m[2]), undefined)) ??
    // "half past 5", "quarter past 5", "quarter to 6" (the hour as said, afternoon for one to seven)
    take(/(?:^|\s)(?:at\s+)?(half|quarter|a\s+quarter)\s+(past|to)\s+(\d{1,2})(?:\s*(a\.?m\.?|p\.?m\.?))?$/i, (m) => {
      const hour = clock(Number(m[3]), 0, m[4]);
      if (!hour) return null;
      const offset = /half/i.test(m[1]!) ? 30 : 15;
      if (/half/i.test(m[1]!) && /to/i.test(m[2]!)) return null; // "half to five" is not said
      const minutes = hour.minutes + (/past/i.test(m[2]!) ? offset : -offset);
      return minutes < 0 ? null : { minutes, bare: hour.bare };
    }) ??
    // "at noon", "at midnight"
    take(/(?:^|\s)(?:at|by)\s+(noon|midday|midnight)$/i, (m) => ({ minutes: PART_OF_DAY[m[1]!.toLowerCase()]! * 60 })) ??
    // "tomorrow morning" is two pieces; "in the morning", "this evening", "tonight"
    take(/(?:^|\s)(?:(?:in\s+the|this)\s+)?(morning|afternoon|evening|night)$/i, (m) => ({ minutes: PART_OF_DAY[m[1]!.toLowerCase()]! * 60, part: true })) ??
    take(/(?:^|\s)tonight$/i, () => ({ day: dayOf(now), minutes: PART_OF_DAY.tonight! * 60, part: true })) ??
    take(/(?:^|\s)(?:for\s+|by\s+)?today$/i, () => ({ day: dayOf(now) })) ??
    take(/(?:^|\s)(?:for\s+|by\s+)?tomorrow$/i, () => ({ day: dayOf(addDays(now, 1)) })) ??
    // "on Friday", "next friday", "this friday", "friday"
    take(new RegExp(`(?:^|\\s)(?:(?:on|for|by|this|next)\\s+)?(${DAY_WORD})$`, "i"), (m) => {
      const want = WEEKDAYS.indexOf(m[1]!.toLowerCase());
      // The coming one: said on a Friday, "Friday" is today, and the time
      // decides below whether today is still possible.
      const ahead = (want - now.getDay() + 7) % 7;
      return { day: dayOf(addDays(now, ahead)), weekday: true };
    }) ??
    // "on December 3", "Dec 3rd", "on 3 December", "on the 3rd of December"
    take(new RegExp(`(?:^|\\s)(?:(?:on|for|by)\\s+)?(${MONTH_WORD})\\s+(\\d{1,2})(?:st|nd|rd|th)?$`, "i"), (m) => monthDay(month(m[1]!), Number(m[2]), now)) ??
    take(new RegExp(`(?:^|\\s)(?:(?:on|for|by)\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORD})$`, "i"), (m) => monthDay(month(m[2]!), Number(m[1]), now))
  );
}

function monthDay(m: number, d: number, now: Date): Piece | null {
  if (m < 0 || d < 1 || d > 31) return null;
  let y = now.getFullYear();
  const made = new Date(y, m, d);
  if (made.getMonth() !== m) return null; // "February 30"
  // A date already gone is next year's.
  if (made < startOfDay(now)) y += 1;
  return { day: { y, m, d } };
}

// Words that say when in a way this does not read. Left in a title they
// mean the reading is not the whole of what was said, so nothing is read.
const UNREAD_WHEN =
  /\b(?:every|each|daily|weekly|monthly|yearly|weekdays?|weekends?|fortnight|next\s+(?:week|month|year)|in\s+(?:a|an|\w+)\s+(?:weeks?|months?|years?)|half\s+(?:past|to)|quarter\s+(?:past|to)|o'?clock|later|sometime|eventually|an?\s+hour\s+before|before\s+\w+|after\s+\w+)\b|\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b(?:at|by|around)\s+\d{1,2}\b|\b(?:at|by|around)\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?!\s+(?:people|persons|friends|times|things|items|places|points?))|\b\d{1,2}:\d{2}\b|\b(?:on|by)\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}\b/i;

/**
 * Split what was said into what to be reminded of and when.
 *
 * The when is read from the end, a phrase at a time ("on Friday at 10",
 * "tomorrow morning"), and from the front when it leads ("tomorrow, call
 * Tom"). Null when a time is said in a way this does not read.
 */
export function readWhen(text: string, now: Date): { rest: string; when: When | null } | null {
  let rest = text
    .trim()
    .replace(/[.!\s]+$/, "")
    // An hour said as a word, where an hour is expected: "at five", "half
    // past five", "five pm". Left as a word it stayed in the reminder's
    // name ("Call Tom at five") with no time set.
    .replace(new RegExp(`\\b(at|by|past|to|around)\\s+(${HOUR_WORDS.join("|")})\\b(?!\\s+(?:${HOUR_NOT_AN_HOUR}))`, "gi"), (_m, lead: string, word: string) => `${lead} ${HOUR_WORDS.indexOf(word.toLowerCase()) + 1}`)
    .replace(new RegExp(`\\b(${HOUR_WORDS.join("|")})\\s*(a\\.?m\\.?|p\\.?m\\.?)(?=$|[\\s,.])`, "gi"), (_m, word: string, half: string) => `${HOUR_WORDS.indexOf(word.toLowerCase()) + 1}${half}`);
  const pieces: Piece[] = [];
  for (let i = 0; i < 3; i++) {
    const found = trailingPiece(rest, now);
    if (!found) break;
    pieces.push(found.piece);
    rest = found.rest;
  }
  // The when said first: "tomorrow to call Tom", "at 8 in the evening to
  // stretch", "in 20 minutes to check the oven", "for Friday: pay rent".
  // What stands before the first " to " or colon has to be when and
  // nothing else.
  if (pieces.length === 0) {
    const cut = /\s+to\s+|\s*:\s+|,\s+/.exec(rest);
    if (cut && cut.index > 0) {
      let lead = rest.slice(0, cut.index).replace(/^for\s+/i, "");
      const led: Piece[] = [];
      for (let i = 0; i < 3; i++) {
        const found = trailingPiece(lead, now);
        if (!found) break;
        led.push(found.piece);
        lead = found.rest;
      }
      if (led.length > 0 && !lead.trim()) {
        pieces.push(...led);
        rest = rest.slice(cut.index + cut[0].length);
      }
    }
  }
  if (UNREAD_WHEN.test(rest)) return null;
  if (pieces.length === 0) return { rest, when: null };

  const shift = pieces.find((p) => p.shift !== undefined)?.shift;
  if (shift !== undefined) {
    if (pieces.length > 1) return null; // "in 20 minutes tomorrow" is not a thing this reads
    return { rest, when: { at: new Date(now.getTime() + shift * 60_000), allDay: false } };
  }
  const days = pieces.filter((p) => p.day);
  const clocks = pieces.filter((p) => p.minutes !== undefined && !p.part);
  const parts = pieces.filter((p) => p.part);
  // Two days, or two hours: not understood.
  if (new Set(days.map((p) => JSON.stringify(p.day))).size > 1 || clocks.length > 1) return null;
  let minutes = clocks[0]?.minutes ?? parts[0]?.minutes;
  // "at 8 in the evening", "tomorrow morning at 7": the hour, in the half
  // of the day that was said.
  if (clocks[0]?.bare && parts[0] && minutes !== undefined) {
    minutes = ((Math.floor(minutes / 60) % 12) + (parts[0].minutes! >= 12 * 60 ? 12 : 0)) * 60 + (minutes % 60);
  }

  const said = days[0];
  if (minutes === undefined) {
    const d = said!.day!;
    return { rest, when: { at: new Date(d.y, d.m, d.d), allDay: true } };
  }
  const base = said?.day ? new Date(said.day.y, said.day.m, said.day.d) : startOfDay(now);
  const on = (dayShift: number) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayShift, Math.floor(minutes! / 60), minutes! % 60);
  let at = on(0);
  if (at <= now) {
    // An hour already gone. With no day said it is tomorrow's; on a weekday
    // that is today it is next week's; said of "today" outright it cannot
    // be right, and nothing is read.
    if (!said) at = on(1);
    else if (said.weekday) at = on(7);
    else return null;
  }
  return { rest, when: { at, allDay: false } };
}

const POLITE = String.raw`^\s*(?:(?:hey|ok|okay|hi)[,\s]+)?(?:enio[,:\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?`;
// "remind me to call Tom at 5pm", "remind me tomorrow to call Tom"
const REMIND_ME = new RegExp(`${POLITE}remind\\s+me\\s+(?!how\\b|what\\b|why\\b|where\\b|who\\b|which\\b|when\\b|about\\b|of\\b|again\\b)(.+)$`, "is");
// "set a reminder to call Tom at 5pm", "add a reminder for tomorrow: pay rent", "new reminder: buy stamps"
const SET_A_REMINDER = new RegExp(
  `${POLITE}(?:(?:(?:set|add|create|make|put|schedule)\\s+(?:up\\s+)?|i\\s+(?:need|want)\\s+|i(?:'d|’d|\\s+would)\\s+like\\s+)(?:an?|another|me\\s+an?)\\s+(?:new\\s+)?reminder|new\\s+reminder)\\b[\\s,:–—-]*(.+)$`,
  "is",
);
// "add milk to my reminders", "add milk to my Groceries list in Reminders", "put pay rent on my reminders list"
const ADD_TO_REMINDERS = new RegExp(
  `${POLITE}(?:add|put)\\s+(.+?)\\s+(?:to|on|in|into)\\s+(?:my\\s+|the\\s+)?(?:reminders(?:\\s+list|\\s+app)?|(?:"([^"]+)"|([\\p{L}][\\p{L}\\p{N} ]{0,30}?))\\s+list\\s+in\\s+reminders)\\s*$`,
  "isu",
);

/**
 * Whether a message asks for a reminder, and what it says.
 *
 * Null when it does not open that way, when a question or a look-up is
 * hidden in it, when the time cannot be read with certainty, or when
 * nothing is left to be reminded of.
 */
export function reminderRequest(text: string, now: Date): ReminderAsk | null {
  const said = text.trim();
  if (!said || said.length > 300 || /\n/.test(said)) return null;
  // A question that is not a polite request.
  if (/\?\s*$/.test(said) && !/^\s*(?:(?:hey|ok|okay|hi)[,\s]+)?(?:enio[,:\s]+)?(?:please\s+)?(?:can|could|would|will)\s+you\b/i.test(said)) return null;
  const body = said.replace(/[?\s]+$/, "");

  let what: string | undefined;
  let list: string | null = null;
  const added = ADD_TO_REMINDERS.exec(body);
  if (added) {
    what = added[1];
    list = (added[2] ?? added[3] ?? "").trim() || null;
  } else {
    what = (REMIND_ME.exec(body) ?? SET_A_REMINDER.exec(body))?.[1];
  }
  if (!what) return null;

  const read = readWhen(what, now);
  if (!read) return null;
  const title = read.rest
    // What joins the request to its subject: "to call Tom", "for: pay rent", "that the rent is due", "called X".
    .replace(/^[\s,:–—-]+/, "")
    .replace(/^(?:to|for|that|called|named|saying|:)\s*[:–—-]?\s*/i, "")
    .replace(/^[\s,:–—-]+/, "")
    .replace(/^["“](.+)["”]$/, "$1")
    .replace(/[\s,;:.!]+$/, "")
    .trim();
  // Something this cannot be: a reminder with something to look up in it,
  // or one that is really two requests.
  if (title.length < 2 || title.length > 160) return null;
  // A when that was said and not read is still in the title ("At 8 or so,
  // stretch"): the reading is not the whole of what was said.
  if (/^(?:at|in|on|by|around|about)\s+(?:\d|the\s+\d|an?\b|half\b|noon\b)/i.test(title)) return null;
  if (/\b(?:and\s+then|then\s+(?:email|send|text|message)|what(?:'s|\s+is)\s+on|latest|unread|https?:\/\/)\b/i.test(title)) return null;
  return { title: title.charAt(0).toUpperCase() + title.slice(1), when: read.when, list };
}

/** The date as it is said on the card: "Sat 28 Nov at 17:00", or the day alone. */
export function sayWhen(when: When): string {
  const d = when.at;
  const day = `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]!.slice(0, 3).replace(/^./, (c) => c.toUpperCase())}${
    d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear()}` : ""
  }`;
  return when.allDay ? day : `${day} at ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const quoted = (text: string) => `"${text.replace(/[\r\n]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/**
 * The script that makes the reminder.
 *
 * The date is built from numbers, never from a date string: `date "…"` is
 * read in the machine's own format, and the same text is the 3rd of
 * December on one Mac and the 12th of March on another. The day is set to
 * the 1st before the month so that no step passes through a date that
 * does not exist (the 31st, then a month with thirty days).
 *
 * A time said is an alert at that time; a day alone is due that day, with
 * no alert at an hour nobody chose.
 */
export function reminderScript(ask: ReminderAsk): string {
  const lines: string[] = [];
  const properties = [`name:${quoted(ask.title)}`];
  if (ask.when) {
    const d = ask.when.at;
    lines.push(
      "set theDate to (current date)",
      "set day of theDate to 1",
      `set year of theDate to ${d.getFullYear()}`,
      `set month of theDate to ${d.getMonth() + 1}`,
      `set day of theDate to ${d.getDate()}`,
      `set time of theDate to ${ask.when.allDay ? 0 : d.getHours() * 3600 + d.getMinutes() * 60}`,
    );
    properties.push(ask.when.allDay ? "allday due date:theDate" : "remind me date:theDate");
  }
  const make = `make new reminder with properties {${properties.join(", ")}}`;
  lines.push('tell application "Reminders"', ask.list ? `\ttell list ${quoted(ask.list)} to ${make}` : `\t${make}`, "end tell");
  return lines.join("\n");
}

/** The one line that says what the step does: what, when, and where. */
export function reminderSummary(ask: ReminderAsk): string {
  return `Remind: ${ask.title}${ask.when ? `, ${sayWhen(ask.when)}` : ""}${ask.list ? `, in the ${ask.list} list` : ""}`;
}

/* ── Reading them back ─────────────────────────────────────────────────── */

/**
 * The script that reads the open reminders, one row each: when it is due,
 * a tab, its name.
 *
 * The date is written out from numbers by the script itself. Asked for a
 * date as text, AppleScript answers in the machine's own format, which is
 * a different string on every Mac and not one to parse. A reminder made
 * with an alert and no due date (which is how `reminderScript` makes a
 * timed one) is read by its alert. One with neither is a row that opens
 * with "-".
 *
 * When the dates do not come back as one per name, every row opens with
 * "?": names only, and said to be names only. Calling those "no date"
 * would be a second way of telling the model something that was not read.
 *
 * The rows are made by a handler apart from the three fetches, so that
 * the part that can be wrong quietly is run by the tests on dates they
 * make up, without Reminders.
 */
export const REMINDER_ROWS_HANDLERS = [
  `on pad(n)`,
  `\treturn text -2 thru -1 of ("0" & n)`,
  `end pad`,
  `on stamp(d)`,
  `\treturn ((year of d) as text) & "-" & my pad((month of d) as integer) & "-" & my pad(day of d) & " " & my pad(hours of d) & ":" & my pad(minutes of d)`,
  `end stamp`,
  `on rows(theNames, theDues, theAlerts)`,
  `\tset out to {}`,
  `\tset dated to ((count of theDues) = (count of theNames)) and ((count of theAlerts) = (count of theNames))`,
  `\trepeat with i from 1 to (count of theNames)`,
  `\t\tif dated then`,
  `\t\t\tset d to item i of theDues`,
  `\t\t\tif d is missing value then set d to item i of theAlerts`,
  `\t\t\tif d is missing value then`,
  `\t\t\t\tset end of out to "-" & tab & (item i of theNames)`,
  `\t\t\telse`,
  `\t\t\t\tset end of out to (my stamp(d)) & tab & (item i of theNames)`,
  `\t\t\tend if`,
  `\t\telse`,
  `\t\t\tset end of out to "?" & tab & (item i of theNames)`,
  `\t\tend if`,
  `\tend repeat`,
  `\tset AppleScript's text item delimiters to linefeed`,
  `\tset joined to out as text`,
  `\tset AppleScript's text item delimiters to ""`,
  `\treturn joined`,
  `end rows`,
].join("\n");

export const OPEN_REMINDERS_SCRIPT = [
  REMINDER_ROWS_HANDLERS,
  `set theDues to {}`,
  `set theAlerts to {}`,
  `tell application "Reminders"`,
  `\tset theNames to name of (reminders whose completed is false)`,
  `\ttry`,
  `\t\tset theDues to due date of (reminders whose completed is false)`,
  `\t\tset theAlerts to remind me date of (reminders whose completed is false)`,
  `\tend try`,
  `end tell`,
  `return my rows(theNames, theDues, theAlerts)`,
].join("\n");

interface Row {
  name: string;
  /** null: it has no date. */
  at: Date | null;
  /** Midnight is how Reminders holds a day with no time said. */
  allDay: boolean;
}

const WEEKDAY_NAMES = WEEKDAYS.map((w) => w[0]!.toUpperCase() + w.slice(1));
const MONTH_NAMES = MONTHS.map((m) => m[0]!.toUpperCase() + m.slice(1));
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** How many of a section are written out. The heading still counts them
 *  all, so a long list is cut short without the number becoming wrong. */
const SHOWN = { day: 25, other: 12 };

/**
 * The reading, as the model is given it: every open reminder under the
 * day it is due, with the days worked out here.
 *
 * Which reminders are "today's" or "this week's" is date arithmetic, and
 * a model this size given a list of dates does it wrong: the reading used
 * to be names only, and before it said so every open reminder was called
 * today's. So the comparison is made by the harness against the clock and
 * the model is handed the answer as headings. Today, tomorrow and overdue
 * are always there, with "none" when there are none: a missing heading is
 * not a no, and the next reminder down the page gets called today's.
 *
 * A week runs Monday to Sunday here, and the heading says the days it
 * means, so "this week" is never left for the model to decide.
 */
export function remindersByDay(raw: string, now: Date): string {
  const rows: Row[] = [];
  let unread = false;
  for (const line of raw.split(/\r?\n/)) {
    const m = /^(?:(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)|([-?]))\t(.*)$/.exec(line);
    if (!m) {
      // A name that holds a line break: the rest of the row above.
      const last = rows[rows.length - 1];
      if (last && line.trim()) last.name += ` ${line.trim()}`;
      continue;
    }
    if (m[6] === "?") unread = true;
    const at = m[1] ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null;
    rows.push({ name: m[7]!.trim(), at, allDay: at ? at.getHours() === 0 && at.getMinutes() === 0 : false });
  }
  if (rows.length === 0) return "";

  if (unread) {
    return [
      "When these are due could not be read this time, so these are names only. Do not say which day any of them is for; if the user asked about a day, list them all and say the dates could not be read.",
      "",
      ...rows.map((r) => `- ${r.name}`),
    ].join("\n");
  }

  const today = startOfDay(now);
  const year = (d: Date) => (d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`);
  const dayName = (d: Date) => `${WEEKDAY_NAMES[d.getDay()]} ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}${year(d)}`;
  const daysFrom = (d: Date) => Math.round((startOfDay(d).getTime() - today.getTime()) / 86_400_000);

  // Monday to Sunday. getDay() counts from Sunday.
  const toSunday = (7 - today.getDay()) % 7;
  const weekEnd = addDays(today, toSunday);
  const nextStart = addDays(weekEnd, 1);
  const nextEnd = addDays(weekEnd, 7);

  const dated = rows.filter((r): r is Row & { at: Date } => r.at !== null);
  const on = (n: number) => dated.filter((r) => daysFrom(r.at) === n).sort((a, b) => a.at.getTime() - b.at.getTime());
  const between = (from: number, to: number) =>
    dated.filter((r) => daysFrom(r.at) >= from && daysFrom(r.at) <= to).sort((a, b) => a.at.getTime() - b.at.getTime());

  // A row says its own day. Under "Today: none" and "Tomorrow: 1", a row
  // that read "Buy milk, at 09:00" was given as today's, three times in
  // three: the heading above a row is easier to lose than a word in it.
  const near = (word: string) => (r: Row & { at: Date }) => (r.allDay ? `- ${r.name}, ${word}` : `- ${r.name}, ${word} at ${hhmm(r.at)}`);
  const onDay = (r: Row & { at: Date }) => `- ${r.name}, ${dayName(r.at)}${r.allDay ? "" : ` at ${hhmm(r.at)}`}`;

  const out: string[] = [`Today is ${dayName(now)}${year(now) ? "" : ` ${now.getFullYear()}`}.`];
  // `none` is the sentence said when a part is empty, for the ones a
  // question is most often about. Left out, the part is a question with
  // no answer on the page: asked what was overdue with nothing overdue,
  // the model named tomorrow's reminder.
  const part = (heading: string, list: string[], limit: number, none?: string): string[] => {
    if (list.length === 0 && !none) return [];
    return [
      `${heading}: ${list.length === 0 ? `none. ${none}` : list.length}`,
      ...list.slice(0, limit),
      ...(list.length > limit ? [`(and ${list.length - limit} more, not shown)`] : []),
    ];
  };
  const section = (heading: string, list: string[], limit: number, none?: string) => {
    const lines = part(heading, list, limit, none);
    if (lines.length) out.push("", ...lines);
  };
  // A week of several days is one block: a line that has added the days
  // up, then each day. With the days as headings of their own and "(this
  // week)" beside them, "any reminders this week?" got "none are due this
  // week" followed by tomorrow's, or the whole list under "this week".
  const weekBlock = (heading: string, total: number, none: string, parts: string[][]) => {
    out.push("", `${heading}: ${total === 0 ? `none. ${none}` : `${total} in all`}`, ...parts.flat());
  };

  const tomorrow = addDays(today, 1);
  const todays = part(`Today, ${dayName(today)}`, on(0).map(near("today")), SHOWN.day, "Nothing is due today.");
  const tomorrows = part(`Tomorrow, ${dayName(tomorrow)}`, on(1).map(near("tomorrow")), SHOWN.day, "Nothing is due tomorrow.");
  if (toSunday === 0) {
    // Sunday: the week ends today, and tomorrow is next week's Monday.
    weekBlock("This week, which ends today", on(0).length, "Nothing is due from today to the end of this week.", [todays]);
    weekBlock(`Next week, ${dayName(nextStart)} to ${dayName(nextEnd)}`, between(1, 7).length, "Nothing is due next week.", [
      tomorrows,
      part(`Later next week, up to ${dayName(nextEnd)}`, between(2, 7).map(onDay), SHOWN.other),
    ]);
  } else {
    weekBlock(`This week, today to ${dayName(weekEnd)}`, between(0, toSunday).length, "Nothing is due from today to the end of this week.", [
      todays,
      tomorrows,
      toSunday >= 2 ? part(`Later this week, up to ${dayName(weekEnd)}`, between(2, toSunday).map(onDay), SHOWN.other) : [],
    ]);
    section(`Next week, ${dayName(nextStart)} to ${dayName(nextEnd)}`, between(toSunday + 1, toSunday + 7).map(onDay), SHOWN.other);
  }
  section("After next week", between(toSunday + 8, Number.MAX_SAFE_INTEGER).map(onDay), SHOWN.other);
  section(
    "Overdue, from before today",
    dated
      .filter((r) => daysFrom(r.at) < 0)
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .map((r) => `- ${r.name}, was due ${dayName(r.at)}${r.allDay ? "" : ` at ${hhmm(r.at)}`}`),
    SHOWN.other,
    "Nothing is overdue.",
  );
  section("No date", rows.filter((r) => r.at === null).map((r) => `- ${r.name}`), SHOWN.other);
  return out.join("\n");
}
