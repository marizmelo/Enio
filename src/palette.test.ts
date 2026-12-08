import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * The grouped list of steps in the editor. What breaks quietly is a step
 * that ends up on no list: its category unknown to the window, or the
 * categories not sent at all.
 */
const LIB = "../desktop/renderer/src/lib/palette.js";
const { groupAbilities, planGroups, unavailableWord, automationsByKind, outsideApp, APP_STEP_HINTS, appsForStep, namesApp } = await import(LIB);
const { APP_NAMING_STEPS } = await import("./abilities.js");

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

test("the saved automations come under the kind each is, an app's first", () => {
  const saved = [
    { id: "1", name: "News brief", app: null },
    { id: "2", name: "Good Morning", app: { id: "good_morning", name: "Good Morning" } },
    { id: "3", name: "Inbox sweep" },
  ];
  const kinds = automationsByKind(saved);
  assert.deepEqual(
    kinds.map((k: { title: string; items: Array<{ name: string }> }) => `${k.title}: ${k.items.map((i) => i.name).join(", ")}`),
    ["App automations: Good Morning", "Enio automations: News brief, Inbox sweep"],
  );
  // Every automation is under exactly one, and a kind with none is not drawn.
  assert.equal(kinds.flatMap((k: { items: unknown[] }) => k.items).length, saved.length);
  assert.deepEqual(automationsByKind([saved[0]]).map((k: { id: string }) => k.id), ["enio"]);
  assert.deepEqual(automationsByKind(undefined), []);
});

test("in an app's automation a step is held back only when the agent says it reaches outside", () => {
  const owner = { id: "garden", name: "Garden" };
  assert.equal(outsideApp({ id: "web-search", inAppScope: false }, owner), true);
  assert.equal(outsideApp({ id: "app", inAppScope: true }, owner), false);
  assert.equal(outsideApp({ id: "web-search", inAppScope: false }, null), false, "one of Enio's holds any step");
  // An agent older than the window says nothing, and the save is the agent's to refuse.
  assert.equal(outsideApp({ id: "web-search" }, owner), false);
});

test("every step that names an app has its line, and its menu lists the apps that step can use", () => {
  // The kinds are the agent's and the sentences the window's: a kind
  // added there with no line here is a menu with nothing under it.
  assert.deepEqual(Object.keys(APP_STEP_HINTS).sort(), [...APP_NAMING_STEPS].sort());
  const apps = [
    { id: "contacts", collections: [{ id: "people" }], automation: null },
    { id: "good_morning", collections: [], automation: { pipeline: "p1" } },
    { id: "garden", collections: [{ id: "plants" }], automation: { pipeline: "p2" } },
  ];
  const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);
  assert.deepEqual(ids(appsForStep({ id: "app-find", namesApp: "in" }, apps)), ["contacts", "garden"], "a step in an app needs one that keeps something");
  assert.deepEqual(ids(appsForStep({ id: "app-run", namesApp: "runs" }, apps)), ["good_morning", "garden"], "and the step that runs one needs one that does something");
  assert.deepEqual(appsForStep({ id: "app", namesApp: "in" }, undefined), []);
  // An agent from before the kinds says nothing about any step.
  assert.deepEqual([namesApp({ id: "app" }), namesApp({ id: "web-search" }), namesApp({ id: "app-run", namesApp: "runs" }), namesApp(undefined)], ["in", null, "runs", null]);
});
