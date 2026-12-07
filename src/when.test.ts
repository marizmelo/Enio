import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * When a conversation was, as the history list says it. The edge is what goes
 * wrong unseen: a date written through the machine's locale reads 12/06 on
 * one Mac and 06/12 on the next, and one built from UTC is yesterday's for
 * anybody west of Greenwich in the evening.
 */
const LIB = "../desktop/renderer/src/lib/when.js";
const { ago } = await import(LIB);

const MIN = 60_000;
const DAY = 1440 * MIN;
// Local noon, so a whole number of days back is still the local day meant.
const now = new Date(2026, 11, 6, 12, 0).getTime();
const at = (ms: number, extra = {}) => ago(now - ms, { now, ...extra });

test("recent is relative", () => {
  assert.equal(at(20_000), "now");
  assert.equal(at(20_000, { justNow: "just now" }), "just now");
  assert.equal(at(13 * MIN), "13m ago");
  assert.equal(at(3 * 60 * MIN), "3h ago");
  assert.equal(at(DAY), "1d ago");
  assert.equal(at(5 * DAY), "5d ago");
});

test("after five days it is the date, month first and padded", () => {
  assert.equal(at(6 * DAY), "11/30/2026");
  assert.equal(at(35 * DAY), "11/01/2026");
  assert.equal(at(340 * DAY), "12/31/2025");
});

test("the date is the local day, not Greenwich's", () => {
  // Eleven at night local, a week back: UTC has it as the next day for
  // anybody west of Greenwich, and that is not the day they talked.
  const late = new Date(2026, 10, 20, 23, 30).getTime();
  assert.equal(ago(late, { now }), "11/20/2026");
});
