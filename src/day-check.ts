/**
 * The day a calendar addition is for, held against the day that was asked.
 *
 * Turning "Friday" into a date is arithmetic against the clock, and a model
 * this size does not do it: asked on Sunday 29 November to "add lunch with
 * Ana on Friday at noon", the calendar step called add_event with
 * 2026-11-30 and reported "Friday, 30 November" — a Monday, and an event
 * a person would have found on the wrong day. The reading side already
 * learned this (remindersByDay): dates are not handed to the model to
 * compare. Two things here, both arithmetic done by the harness:
 *
 *   daysAhead    the coming days with their dates, so naming a day is a
 *                lookup in a short list rather than a sum
 *   dayMismatch  what was asked against what the call carries, checked
 *                exactly before the calendar is touched
 *   dayLabel     a date in a reading, with its weekday said beside it
 *   clockText    a moment Google gave, as this computer's clock shows it
 *   instantText  a time written on this computer's clock, as the moment it is
 *
 * A leaf: it imports nothing, and every function takes its clock.
 */

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const two = (n: number): string => String(n).padStart(2, "0");
const ymd = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const dayFrom = (now: Date, n: number): Date => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);

/**
 * The next two weeks, one day a line, for the planner's role. Two weeks so
 * "next Friday" is in it whichever Friday is meant; the day's name comes
 * first because that is what is looked up.
 */
export function daysAhead(now: Date, count = 14): string {
  const lines: string[] = [];
  for (let n = 0; n < count; n++) {
    const d = dayFrom(now, n);
    const name = WEEKDAYS[d.getDay()]!;
    const lead = n === 0 ? `today, ${name}` : n === 1 ? `tomorrow, ${name}` : n < 7 ? name : `${name} of next week`;
    lines.push(`${lead}: ${ymd(d)}`);
  }
  return (
    "The dates of the days ahead. To turn a day's name into a date, copy it from this list; do not work it out.\n" +
    lines.join("\n")
  );
}

/**
 * A date as a reading prints it: its weekday in front, and "today" or
 * "tomorrow" when it is one. Asked what was on this week, the calendar step
 * read "2026-11-30 15:30" and reported "Tuesday, November 30", a Monday:
 * the weekday is arithmetic too, so the row carries it. Anything that does
 * not open with a date comes back as it was.
 */
export function dayLabel(date: string, now: Date): string {
  const given = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!given) return date;
  const day = new Date(Number(given[1]), Number(given[2]) - 1, Number(given[3]));
  if (Number.isNaN(day.getTime())) return date;
  const called = `${given[1]}-${given[2]}-${given[3]}`;
  const which = called === ymd(dayFrom(now, 0)) ? " (today)" : called === ymd(dayFrom(now, 1)) ? " (tomorrow)" : "";
  return `${WEEKDAYS[day.getDay()]} ${called}${which}`;
}

/**
 * A moment from a connected account, as "YYYY-MM-DD HH:MM" on this
 * computer's clock.
 *
 * Google answers with an instant: "2026-11-30T22:00:00.000Z". The readings
 * used to print its first sixteen characters, which is the time in
 * Greenwich. On a computer in California a 2pm lunch was listed at 22:00,
 * and a message that arrived at five in the afternoon was dated the next
 * day. Which hour and which day an instant falls on is arithmetic, like the
 * weekday above, and the model was being handed the wrong answer to it.
 *
 * Only a value that says its zone is converted. One with none ("2026-11-30
 * 14:00", or a bare date) is already somebody's clock and comes back in the
 * same shape, untouched: a todo's due date is a day and not a moment, and
 * moving it across a zone would move it to the day before.
 */
export function clockText(value: string): string {
  const text = value.trim();
  if (/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const at = new Date(text);
    if (!Number.isNaN(at.getTime())) return `${ymd(at)} ${two(at.getHours())}:${two(at.getMinutes())}`;
  }
  return text.slice(0, 16).replace("T", " ");
}

/**
 * A time written with no zone, as the instant it is on this computer.
 *
 * The other direction of clockText. add_event carries "2026-11-30 14:00",
 * which is a time on the clock of whoever asked. Sent on as it was, the
 * script read it with `new Date()` on its own project's clock: right for
 * as long as the script and the computer were in one zone, and an event
 * at 2pm somewhere else the day they were not, which the reading would
 * then have shown faithfully at the wrong hour. The first real run came
 * back right only because both were on Pacific time.
 *
 * Built from the numbers, not parsed from the text: a bare date handed to
 * `Date` is midnight in Greenwich, which here is the afternoon before.
 * Anything this does not read exactly (a zone already on it, "2pm", a
 * 13th month) goes on untouched, to be read or refused as it was before.
 */
export function instantText(value: string): string {
  const text = value.trim();
  const given = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!given) return value;
  const [year, month, day, hour, minute, second] = given.slice(1).map((n) => Number(n ?? 0)) as [number, number, number, number, number, number];
  const at = new Date(year, month - 1, day, hour, minute, second);
  // Date rolls a 13th month or a 25th hour into the next one. A time that
  // is not one is not ours to correct.
  if (Number.isNaN(at.getTime()) || at.getMonth() !== month - 1 || at.getDate() !== day || hour > 23 || minute > 59 || second > 59) return value;
  return at.toISOString();
}

/** A date written out in the request: then the day's name is not what decides. */
const WRITTEN_DATE =
  /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/.]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?\s+\d{1,2}\b|\b\d{1,2}\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;

/**
 * Why this date is not the day the request names, or null.
 *
 * Checked only when the request is sure of one day: it names exactly one
 * of today, tomorrow or a weekday, and writes no date out. Anything else
 * — two days, "every Friday", "the 12th", a day that only appears in
 * another step's output — is left to the call as it was. A weekday passes
 * on any date that is that weekday and not behind today, so "next Friday"
 * may be either Friday; the list above is what makes it the right one.
 *
 * `request` is the person's message or a step's own words. `date` is the
 * call's argument, read by its first ten characters.
 */
export function dayMismatch(request: string, date: string, now: Date): string | null {
  const given = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!given) return null;
  // A step's text carries the steps before it under this heading. A day
  // named there is not the day this step was asked for.
  const said = request.split(/\n\s*Results from the previous steps:/)[0] ?? "";
  if (WRITTEN_DATE.test(said) || /\b(?:every|each|weekly|daily)\b/i.test(said)) return null;

  const named = new Set<string>();
  for (const m of said.matchAll(/\b(sun|mon|tues|wednes|thurs|fri|satur)day\b/gi)) named.add(`${m[1]!.toLowerCase()}day`);
  if (/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i.test(said)) named.add("today");
  if (/\btomorrow\b/i.test(said)) named.add("tomorrow");
  if (named.size !== 1) return null;
  const asked = [...named][0]!;

  const day = new Date(Number(given[1]), Number(given[2]) - 1, Number(given[3]));
  if (Number.isNaN(day.getTime())) return null;
  const called = `${given[1]}-${given[2]}-${given[3]}`;
  const isA = WEEKDAYS[day.getDay()]!;
  const today = dayFrom(now, 0);

  if (asked === "today" || asked === "tomorrow") {
    const want = ymd(dayFrom(now, asked === "today" ? 0 : 1));
    return called === want ? null : `${called} is not ${asked}: ${asked} is ${want}.`;
  }
  const wanted = WEEKDAYS.find((w) => w.toLowerCase() === asked)!;
  if (isA === wanted && day.getTime() >= today.getTime()) return null;
  const ahead = (WEEKDAYS.indexOf(wanted) - today.getDay() + 7) % 7;
  const coming = ymd(dayFrom(now, ahead));
  const after = ymd(dayFrom(now, ahead + 7));
  return isA === wanted
    ? `${called} is a ${wanted} that has passed. The coming ${wanted} is ${coming}.`
    : `${called} is a ${isA}, not a ${wanted}. The coming ${wanted} is ${coming}, and the one after is ${after}.`;
}
