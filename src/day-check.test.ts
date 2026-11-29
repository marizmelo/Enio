import { strict as assert } from "node:assert";
import { test } from "node:test";
import { dayMismatch, daysAhead } from "./day-check.js";

// Sunday 29 November 2026, mid-morning: the day the calendar step put
// Friday's lunch on Monday the 30th.
const NOW = new Date(2026, 10, 29, 10, 15);

test("the days ahead are a list to copy from, each day with its date", () => {
  const text = daysAhead(NOW);
  const lines = text.split("\n");
  assert.match(lines[0]!, /copy it from this list; do not work it out\.$/);
  assert.deepEqual(lines.slice(1, 9), [
    "today, Sunday: 2026-11-29",
    "tomorrow, Monday: 2026-11-30",
    "Tuesday: 2026-12-01",
    "Wednesday: 2026-12-02",
    "Thursday: 2026-12-03",
    "Friday: 2026-12-04",
    "Saturday: 2026-12-05",
    "Sunday of next week: 2026-12-06",
  ]);
  assert.equal(lines.length, 15);
  assert.equal(lines.at(-1), "Saturday of next week: 2026-12-12");
  // Across a year's end the dates are still written from numbers.
  assert.match(daysAhead(new Date(2026, 11, 30, 9)), /\ntomorrow, Thursday: 2026-12-31\nFriday: 2027-01-01\n/);
});

test("an addition dated for another day than the one asked is refused, with the right date", () => {
  const ask = "Add lunch with Ana on Friday at noon, with a Meet link";
  // What the model called.
  assert.equal(
    dayMismatch(ask, "2026-11-30 12:00", NOW),
    "2026-11-30 is a Monday, not a Friday. The coming Friday is 2026-12-04, and the one after is 2026-12-11.",
  );
  // The coming Friday, and the one after for "next Friday".
  assert.equal(dayMismatch(ask, "2026-12-04 12:00", NOW), null);
  assert.equal(dayMismatch("Schedule the review for next Friday at 3", "2026-12-11 15:00", NOW), null);
  assert.equal(dayMismatch("Schedule the review for next Friday at 3", "2026-12-04 15:00", NOW), null);
  // A Friday behind today is not the one meant.
  assert.equal(dayMismatch(ask, "2026-11-27 12:00", NOW), "2026-11-27 is a Friday that has passed. The coming Friday is 2026-12-04.");
  // Named on its own day, today counts.
  assert.equal(dayMismatch("Add a call on Sunday at 5", "2026-11-29 17:00", NOW), null);

  // Today and tomorrow are one date each.
  assert.equal(dayMismatch("Add finish the deck to my todos for tomorrow", "2026-11-30", NOW), null);
  assert.equal(dayMismatch("Add finish the deck to my todos for tomorrow", "2026-11-29", NOW), "2026-11-29 is not tomorrow: tomorrow is 2026-11-30.");
  assert.equal(dayMismatch("Put a reminder to call Tom on my calendar tonight at 8", "2026-11-30 20:00", NOW), "2026-11-30 is not today: today is 2026-11-29.");
  assert.equal(dayMismatch("add the dentist today at 3pm", "2026-11-29T15:00", NOW), null);
});

test("the day check stays out of anything it is not sure of", () => {
  const wrong = "2026-11-30 12:00";
  // No day named, or more than one.
  assert.equal(dayMismatch("Add lunch with Ana at noon", wrong, NOW), null);
  assert.equal(dayMismatch("Add lunch on Friday and dinner on Saturday", wrong, NOW), null);
  assert.equal(dayMismatch("Move Friday's lunch to tomorrow", wrong, NOW), null);
  // A date written out decides, whatever day is named beside it.
  for (const dated of [
    "Add lunch on Friday the 4th",
    "Add lunch on Friday, December 4",
    "Add lunch on Friday 4 Dec",
    "Add lunch on Friday 2026-12-04",
    "Add lunch on Friday 12/4",
  ]) {
    assert.equal(dayMismatch(dated, wrong, NOW), null, dated);
  }
  // Something that repeats is not one day.
  assert.equal(dayMismatch("Add the team demo every Thursday at 10", wrong, NOW), null);
  // A day in the output of the step before is not this step's day.
  assert.equal(dayMismatch("Add the meeting from these results\n\nResults from the previous steps:\n\nAna: are you free Friday?", wrong, NOW), null);
  assert.match(dayMismatch("Add lunch on Friday\n\nResults from the previous steps:\n\nTom wrote on Tuesday", wrong, NOW) ?? "", /^2026-11-30 is a Monday, not a Friday/);
  // A date that is not one, or missing: the tool's own business.
  assert.equal(dayMismatch("Add lunch on Friday", "", NOW), null);
  assert.equal(dayMismatch("Add lunch on Friday", "Friday noon", NOW), null);
  // "May" the month, not the verb, is the only month that is also a word:
  // a request with "may" and a number reads as dated and is left alone.
  assert.equal(dayMismatch("Add lunch on Friday, may 4", wrong, NOW), null);
});
