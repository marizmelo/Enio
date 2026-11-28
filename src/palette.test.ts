import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * The grouped list of steps in the editor. What breaks quietly is a step
 * that ends up on no list: its category unknown to the window, or the
 * categories not sent at all.
 */
const LIB = "../desktop/renderer/src/lib/palette.js";
const { groupAbilities, planGroups, unavailableWord } = await import(LIB);

const cats = [
  { id: "think", title: "Think" },
  { id: "find", title: "Find" },
  { id: "make", title: "Make" },
];
const a = (id: string, category: string | undefined, availability = "available") => ({ id, category, availability });
const shape = (groups: Array<{ title: string; items: Array<{ id: string }> }>) =>
  groups.map((g) => `${g.title}: ${g.items.map((i) => i.id).join(", ")}`);

test("groups come in the agent's order, each ability under its own, empty groups left out", () => {
  const groups = groupAbilities(cats, [a("web", "find"), a("prompt", "think"), a("files", "find")]);
  assert.deepEqual(shape(groups), ["Think: prompt", "Find: web, files"]);
});

test("every ability is on the list exactly once, whatever its category says", () => {
  const abilities = [a("prompt", "think"), a("new-thing", "brand-new"), a("old", undefined), a("web", "find")];
  const groups = groupAbilities(cats, abilities);
  assert.deepEqual(shape(groups), ["Think: prompt", "Find: web", "Other: new-thing, old"]);
  assert.equal(groups.flatMap((g: { items: unknown[] }) => g.items).length, abilities.length);
  // An agent older than the window sends no categories at all.
  assert.deepEqual(shape(groupAbilities(undefined, abilities)), ["Other: prompt, new-thing, old, web"]);
  assert.deepEqual(groupAbilities(cats, []), []);
});

test("a step that cannot be added says why in one word", () => {
  assert.equal(unavailableWord(a("x", "think")), null);
  assert.equal(unavailableWord(a("x", "think", "setup")), "set up");
  assert.equal(unavailableWord(a("x", "think", "future")), "soon");
});

test("a computer plan always has its script steps, in the group for this computer", () => {
  const withComputer = [...cats, { id: "computer", title: "This computer" }];
  const groups = planGroups(withComputer, [a("prompt", "think"), a("shot", "computer")]);
  const computer = groups.find((g: { id: string }) => g.id === "computer");
  assert.deepEqual(computer.scripts.map((s: { kind: string }) => s.kind), ["applescript", "shell", "python"]);
  assert.deepEqual(computer.items.map((i: { id: string }) => i.id), ["shot"]);
  // Every other group is there too, with no scripts of its own.
  assert.deepEqual(groups.filter((g: { scripts: unknown[] }) => g.scripts.length > 0).map((g: { id: string }) => g.id), ["computer"]);
  assert.ok(groups.some((g: { id: string }) => g.id === "think"));
  // First, whatever the agent's order: it holds the only steps a plan can take.
  assert.equal(groups[0].id, "computer");
  assert.equal(new Set(groups.map((g: { id: string }) => g.id)).size, groups.length, "no group twice");
  // No such category sent, or no abilities at all: the plan can still be added to.
  for (const made of [planGroups(cats, [a("prompt", "think")]), planGroups(undefined, []), planGroups(withComputer, [])]) {
    assert.equal(made.filter((g: { scripts: unknown[] }) => g.scripts.length === 3).length, 1);
  }
});
