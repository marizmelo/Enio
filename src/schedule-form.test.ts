import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * The structured-schedule ⇄ cron mapping behind the desktop's schedule
 * editor. The invariant that matters: describeSchedule never outputs a cron
 * expression — the raw string is storage, and anything the closed shapes
 * don't cover reads "Custom schedule" rather than leaking syntax.
 */
const LIB = "../desktop/renderer/src/lib/schedule.js";
const { composeSchedule, parseSchedule, describeSchedule } = await import(LIB);

describe("composeSchedule", () => {
  test("writes the closed shapes", () => {
    assert.equal(composeSchedule({ repeat: "hourly" }), "0 * * * *");
    assert.equal(composeSchedule({ repeat: "daily", time: "09:00" }), "0 9 * * *");
    assert.equal(composeSchedule({ repeat: "weekdays", time: "08:30" }), "30 8 * * 1-5");
    assert.equal(
      composeSchedule({ repeat: "weekly", time: "17:15", days: [5, 1] }),
      "15 17 * * 1,5",
    );
    assert.equal(
      composeSchedule({ repeat: "monthly", time: "07:00", dayOfMonth: 15 }),
      "0 7 15 * *",
    );
  });

  test("refuses what would fire wrong instead of guessing", () => {
    assert.equal(composeSchedule({ repeat: "weekly", time: "09:00", days: [] }), null);
    assert.equal(composeSchedule({ repeat: "monthly", time: "09:00", dayOfMonth: 42 }), null);
    assert.equal(composeSchedule({ repeat: "fortnightly", time: "09:00" }), null);
    assert.equal(composeSchedule({ repeat: "daily", time: "not-a-time" }), null);
  });
});

describe("parseSchedule", () => {
  test("round-trips everything the builder writes", () => {
    for (const form of [
      { repeat: "hourly", time: "09:00", days: [], dayOfMonth: 1 },
      { repeat: "daily", time: "06:45", days: [], dayOfMonth: 1 },
      { repeat: "weekdays", time: "09:00", days: [1, 2, 3, 4, 5], dayOfMonth: 1 },
      { repeat: "weekly", time: "17:15", days: [1, 5], dayOfMonth: 1 },
      { repeat: "monthly", time: "07:00", days: [], dayOfMonth: 15 },
    ] as const) {
      const cron = composeSchedule(form);
      assert.ok(cron, `${form.repeat} must compose`);
      assert.deepEqual(parseSchedule(cron), form, `${form.repeat} must round-trip`);
    }
  });

  test("a shape the builder cannot write parses to null, not to a wrong form", () => {
    for (const cron of ["*/5 * * * *", "0 9 * 6 *", "0 9 1 * 1", "0 22 29-31 * *", "garbage", ""]) {
      assert.equal(parseSchedule(cron), null, cron);
    }
  });
});

describe("describeSchedule", () => {
  test("speaks plain words, never cron", () => {
    assert.equal(describeSchedule("0 * * * *"), "Every hour");
    assert.match(describeSchedule("0 9 * * *"), /^Daily at /);
    assert.match(describeSchedule("30 8 * * 1-5"), /^Weekdays at /);
    assert.match(describeSchedule("15 17 * * 1,5"), /^Mon, Fri at /);
    assert.match(describeSchedule("0 7 15 * *"), /^Monthly on the 15th at /);
    // Ordinals that trip naive suffixing.
    assert.match(describeSchedule("0 7 1 * *"), /the 1st/);
    assert.match(describeSchedule("0 7 2 * *"), /the 2nd/);
    assert.match(describeSchedule("0 7 3 * *"), /the 3rd/);
    assert.match(describeSchedule("0 7 11 * *"), /the 11th/);
    assert.match(describeSchedule("0 7 21 * *"), /the 21st/);
  });

  test("a CLI-authored exotic cron shows as Custom schedule, not as syntax", () => {
    for (const cron of ["*/10 * * * *", "0 9 * 6 1", "not cron at all"]) {
      const label = describeSchedule(cron);
      assert.equal(label, "Custom schedule");
      assert.ok(!label.includes("*"), "no cron syntax may leak into the chip");
    }
  });
});

// The Schedule node of the Automations editor: the window's way to the
// schedule an automation already had, drawn on the canvas. What breaks
// quietly is a save that writes a schedule nobody chose, or deletes one.
const { DEFAULT_SCHEDULE, SCHEDULE_NODE, firstSteps, scheduleNodeData, scheduleNodeLine, scheduleOnSave } = await import(LIB);

describe("the Schedule node", () => {
  test("a new one is daily at nine and is written on save", () => {
    const data = scheduleNodeData(null);
    assert.deepEqual(data.form, DEFAULT_SCHEDULE);
    assert.equal(data.changed, true);
    assert.deepEqual(scheduleOnSave(data, null), { set: "0 9 * * *" });
    assert.doesNotMatch(scheduleNodeLine(data), /\*/);
  });

  test("one opened with its automation writes nothing until a picker is touched", () => {
    const data = scheduleNodeData("30 8 * * 1-5");
    assert.deepEqual(data.form, { repeat: "weekdays", time: "08:30", days: [1, 2, 3, 4, 5], dayOfMonth: 1 });
    assert.equal(scheduleOnSave(data, "30 8 * * 1-5"), null);
    const moved = { ...data, form: { ...data.form, time: "07:00" }, changed: true };
    assert.deepEqual(scheduleOnSave(moved, "30 8 * * 1-5"), { set: "0 7 * * 1-5" });
    // Touched and put back as it was: nothing to write.
    assert.equal(scheduleOnSave({ ...data, changed: true }, "30 8 * * 1-5"), null);
  });

  test("a schedule from the terminal is kept as it is, and never shown as cron", () => {
    const data = scheduleNodeData("*/5 * * * *");
    assert.equal(data.changed, false);
    assert.equal(scheduleNodeLine(data), "Custom schedule");
    assert.equal(scheduleOnSave(data, "*/5 * * * *"), null);
    // A picker touched replaces it with what the pickers say.
    assert.deepEqual(scheduleOnSave({ ...data, changed: true }, "*/5 * * * *"), { set: "0 9 * * *" });
  });

  test("only a node the person took off the canvas clears a schedule", () => {
    assert.equal(scheduleOnSave(null, "0 9 * * *"), null);
    assert.equal(scheduleOnSave(null, "0 9 * * *", false), null);
    assert.deepEqual(scheduleOnSave(null, "0 9 * * *", true), { clear: true });
    assert.equal(scheduleOnSave(null, null, true), null);
  });

  test("a week with no day picked is said, not saved", () => {
    const data = { form: { repeat: "weekly", time: "09:00", days: [], dayOfMonth: 1 }, cron: null, changed: true };
    assert.match(scheduleOnSave(data, null)?.error ?? "", /at least one day/);
    assert.equal(scheduleNodeLine(data), "Pick at least one day");
  });

  test("it is drawn joined to the steps a run starts with, and is no step's id", () => {
    const nodes = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.deepEqual(firstSteps(nodes, [{ source: "a", target: "b" }]), ["a", "c"]);
    assert.deepEqual(firstSteps(nodes, []), ["a", "b", "c"]);
    assert.deepEqual(firstSteps([], []), []);
    // A step's id is "n…" (the editor's) or the composer's; never this.
    assert.match(SCHEDULE_NODE, /^__/);
  });
});
