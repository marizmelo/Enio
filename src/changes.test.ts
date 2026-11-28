import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * The before/after of a change asked for in words. What matters is what
 * a person would approve without noticing: a rewrite that also dropped a
 * step, or changed one the request never mentioned. So every step of both
 * lists has to land in exactly one row, with the right word on it.
 */
const LIB = "../desktop/renderer/src/lib/changes.js";
const { automationChanges, planChanges, changeSummary, changesAnything, edgesDiffer } = await import(LIB);

type Row = { status: string; before: { id?: string; summary?: string } | null; after: { id?: string; summary?: string } | null };
const node = (id: string, abilityId: string, prompt: string) => ({ id, abilityId, prompt });
const step = (summary: string, script: string, kind?: string) => ({ summary, script, ...(kind ? { kind } : {}) });
const shape = (rows: Row[], name: (s: { id?: string; summary?: string }) => string | undefined) =>
  rows.map((r) => `${r.status}:${r.before ? name(r.before) : "-"}>${r.after ? name(r.after) : "-"}`);
const ids = (rows: Row[]) => shape(rows, (s) => s.id);
const names = (rows: Row[]) => shape(rows, (s) => s.summary);

describe("an automation's steps are the same step when they have the same id", () => {
  const before = [node("n1", "web-search", "find it"), node("n2", "create-document", "write it up")];

  test("kept, changed, added and removed", () => {
    assert.deepEqual(ids(automationChanges(before, before)), ["same:n1>n1", "same:n2>n2"]);
    assert.deepEqual(
      ids(automationChanges(before, [before[0], node("n2", "create-document", "write it up in Portuguese"), node("n3", "prompt", "three points")])),
      ["same:n1>n1", "changed:n2>n2", "added:->n3"],
    );
    // Dropped while "only rewording" another: the removal has its own row.
    assert.deepEqual(ids(automationChanges(before, [node("n2", "create-document", "write it up, shorter")])), ["removed:n1>-", "changed:n2>n2"]);
    // The same id with another ability is that step changed, not a new one.
    assert.deepEqual(ids(automationChanges(before, [node("n1", "prompt", "just answer"), before[1]])), ["changed:n1>n1", "same:n2>n2"]);
    // Even with the same words under it: which agent does the step is the step.
    assert.deepEqual(ids(automationChanges(before, [node("n1", "prompt", "find it"), before[1]])), ["changed:n1>n1", "same:n2>n2"]);
    // A step put in front.
    assert.deepEqual(ids(automationChanges(before, [node("n0", "prompt", "first"), ...before])), ["added:->n0", "same:n1>n1", "same:n2>n2"]);
    // Everything replaced: nothing is paired by position, because an id is
    // the only thing that makes two automation steps the same step.
    assert.deepEqual(ids(automationChanges(before, [node("a", "prompt", "x")])), ["removed:n1>-", "removed:n2>-", "added:->a"]);
    assert.deepEqual(automationChanges([], []), []);
  });

  test("every step of both lists is in exactly one row", () => {
    const after = [node("n2", "create-document", "write it up"), node("n9", "prompt", "new"), node("n1", "web-search", "find it, twice")];
    const rows = automationChanges(before, after) as Row[];
    assert.deepEqual(rows.filter((r) => r.before).map((r) => r.before!.id).sort(), ["n1", "n2"]);
    assert.deepEqual(rows.filter((r) => r.after).map((r) => r.after!.id).sort(), ["n1", "n2", "n9"]);
  });
});

describe("a plan's steps have only their order", () => {
  const before = [step("Open Notes", "open -a Notes", "shell"), step("New note", 'tell app "Notes" to make new note'), step("Type the list", "keystroke milk")];

  test("identical steps line up, and what is between them pairs off", () => {
    assert.deepEqual(names(planChanges(before, before)), ["same:Open Notes>Open Notes", "same:New note>New note", "same:Type the list>Type the list"]);
    // One step rewritten in Python: that step changed, its neighbours kept.
    const python = [before[0], step("New note", "import subprocess", "python"), before[2]];
    assert.deepEqual(names(planChanges(before, python)), ["same:Open Notes>Open Notes", "changed:New note>New note", "same:Type the list>Type the list"]);
    // A step added at the end, one in the middle, one at the front.
    assert.deepEqual(names(planChanges(before, [...before, step("Close it", "quit")])).at(-1), "added:->Close it");
    assert.deepEqual(names(planChanges(before, [before[0], step("Wait", "sleep 1", "shell"), before[1], before[2]]))[1], "added:->Wait");
    assert.deepEqual(names(planChanges(before, [step("First", "true", "shell"), ...before]))[0], "added:->First");
    // A step removed while another was reworded.
    assert.deepEqual(names(planChanges(before, [before[0], step("Type the list", "keystroke milk, eggs")])), [
      "same:Open Notes>Open Notes",
      "changed:New note>Type the list",
      "removed:Type the list>-",
    ]);
    // The kind alone is a change: it decides which interpreter runs the text.
    assert.deepEqual(names(planChanges([step("x", "echo 1", "shell")], [step("x", "echo 1", "python")])), ["changed:x>x"]);
    // No kind means AppleScript, as it does when the plan runs.
    assert.deepEqual(names(planChanges([step("x", "beep")], [step("x", "beep", "applescript")])), ["same:x>x"]);
    // A summary reworded is shown too: it is what the card says the step does.
    assert.deepEqual(names(planChanges([step("x", "beep")], [step("y", "beep")])), ["changed:x>y"]);
  });

  test("every step of both lists is in exactly one row, whatever was done to them", () => {
    const after = [step("Type the list", "keystroke milk"), step("A", "a"), step("Open Notes", "open -a Notes", "shell"), step("B", "b")];
    const rows = planChanges(before, after) as Row[];
    assert.equal(rows.filter((r) => r.before).length, before.length);
    assert.equal(rows.filter((r) => r.after).length, after.length);
    assert.deepEqual(rows.filter((r) => r.after).map((r) => r.after!.summary), after.map((s) => s.summary), "in the order they would run");
  });
});

describe("what a proposal amounts to", () => {
  test("in words, and whether it is anything", () => {
    const before = [node("n1", "web-search", "find it"), node("n2", "create-document", "write it up")];
    const rows = automationChanges(before, [before[0], node("n2", "create-document", "shorter"), node("n3", "prompt", "x")]);
    assert.equal(changeSummary(rows), "1 changed, 1 added, 1 kept");
    assert.equal(changesAnything(rows), true);
    const none = automationChanges(before, before);
    assert.equal(changeSummary(none), "2 kept");
    assert.equal(changesAnything(none), false);
    assert.equal(changeSummary([]), "nothing");
  });

  test("the wiring between steps is compared too", () => {
    const e = (from: string, to: string) => ({ from, to });
    assert.equal(edgesDiffer([e("n1", "n2")], [e("n1", "n2")]), false);
    assert.equal(edgesDiffer([e("n1", "n2"), e("n2", "n3")], [e("n2", "n3"), e("n1", "n2")]), false);
    assert.equal(edgesDiffer([e("n1", "n2")], [e("n2", "n1")]), true);
    assert.equal(edgesDiffer([e("n1", "n2")], []), true);
    assert.equal(edgesDiffer([], [e("n1", "n2")]), true);
  });
});
