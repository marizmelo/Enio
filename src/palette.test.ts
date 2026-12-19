import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

// Config reads these at module load, and the last tests import the
// executor: nothing here may open the developer's own data.
const dir = mkdtempSync(join(tmpdir(), "enio-palette-"));
process.env.ENIO_DATA_DIR = join(dir, "data");
process.env.ENIO_WORKSPACE = join(dir, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(dir, "machine");
process.env.ENIO_MCP_CONFIG = join(dir, "none.json");
process.env.ENIO_BUILTIN_SKILLS = join(dir, "skills");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";

/**
 * The grouped list of steps in the editor. What breaks quietly is a step
 * that ends up on no list: its category unknown to the window, or the
 * categories not sent at all.
 */
const LIB = "../desktop/renderer/src/lib/palette.js";
const { groupAbilities, planGroups, unavailableWord, automationsByKind, outsideApp, APP_STEP_HINTS, appsForStep, namesApp, stepStart } = await import(LIB);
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

// The owner's new Web search step opened with "@researcher Search the web
// for", and their word for the box was not to show the agent or the
// instruction in it. The box holds the slot; the stored prompt is the
// instruction with the words in it, which is what a model read before.
const { stepHint, stepPrompt, stepSaid } = await import(LIB);
const { ABILITIES } = await import("./abilities.js");
// As the window is sent them (GET /pipelines/abilities): the agent beside the template.
const kind = (id: string) => {
  const a = ABILITIES.find((x) => x.id === id)!;
  return { ...a, agent: a.specialist };
};

test("a new step starts from its instruction with nothing in the slot, and shows nothing", () => {
  assert.equal(stepStart(kind("web-search")), "Search the web for ");
  assert.equal(stepStart(kind("send-email")), "Send an email to ");
  assert.equal(stepStart(kind("find-file")), "Where is  on my computer?");
  for (const id of ["calendar", "ask-bigger-model", "prompt", "develop-app"]) assert.equal(stepStart(kind(id)), "", id);
  for (const a of ABILITIES) {
    const k = { ...a, agent: a.specialist };
    assert.doesNotMatch(stepStart(k), /^\s*[@/]/, a.id);
    assert.equal(stepSaid(k, stepStart(k)).words, "", a.id);
  }
  assert.equal(stepStart(undefined), "");
});

test("what is typed in the box is stored inside the step's instruction, and read back as typed", () => {
  // Key by key, spaces at either end included: a box that trimmed would
  // not let a second word be typed.
  for (const id of ["web-search", "find-file", "create-document", "send-email", "remember", "screenshot", "library", "file-search"]) {
    let stored = stepStart(kind(id));
    for (const typed of ["r", "ragdolls", "ragdolls ", "ragdolls in sacramento", " ragdolls in sacramento ", ""]) {
      const { framed } = stepSaid(kind(id), stored);
      assert.equal(framed, true, id);
      stored = stepPrompt(kind(id), typed, framed);
      assert.equal(stepSaid(kind(id), stored).words, typed, `${id}: ${JSON.stringify(typed)}`);
    }
  }
  assert.equal(stepPrompt(kind("web-search"), "ragdolls in sacramento", true), "Search the web for ragdolls in sacramento");
  assert.equal(stepPrompt(kind("find-file"), "the lease", true), "Where is the lease on my computer?");
  // A step with no instruction of its own is its words.
  assert.deepEqual(stepSaid(kind("calendar"), "Add lunch on Friday"), { words: "Add lunch on Friday", framed: false });
  assert.equal(stepPrompt(kind("calendar"), "Add lunch on Friday ", false), "Add lunch on Friday ");
});

test("a step saved by an earlier editor is shown without its address and instruction", () => {
  assert.deepEqual(
    stepSaid(kind("web-search"), "@researcher Search the web for ragdoll cats in sacramento, where can I buy them?\nshow me websites where I can reserve them"),
    { words: "ragdoll cats in sacramento, where can I buy them?\nshow me websites where I can reserve them", framed: true },
  );
  assert.deepEqual(stepSaid(kind("web-search"), "@researcher Search the web for"), { words: "", framed: true });
  assert.deepEqual(stepSaid(kind("calendar"), "@planner Add lunch on Friday"), { words: "Add lunch on Friday", framed: false });
  assert.deepEqual(stepSaid(kind("ask-bigger-model"), "/ask-bigger-model @coder why is this slow"), { words: "why is this slow", framed: false });
  assert.deepEqual(stepSaid(kind("find-file"), "@librarian Where is the lease on my computer?"), { words: "the lease", framed: true });
  // Edited once, the address is gone from what is stored and the rest is as it was.
  const old = "@researcher Search the web for ragdolls";
  const { words, framed } = stepSaid(kind("web-search"), old);
  assert.equal(stepPrompt(kind("web-search"), words + " in sacramento", framed), "Search the web for ragdolls in sacramento");
});

test("a prompt that does not fit its template is shown whole and stored as typed", () => {
  for (const [id, prompt] of [
    // The composer's or the terminal's, worded their own way.
    ["web-search", "Find ragdoll breeders near Sacramento"],
    ["send-email", "Write Ana a note that I will be late"],
    ["find-file", "Where is the lease?"],
    // Not the instruction: no whole word where it would end.
    ["web-search", "Search the web forever"],
    // Somebody else's address is the person's own text.
    ["read-email", "@ana wrote yesterday, find it"],
    ["develop-app", "/tmp is full, clear it"],
  ] as const) {
    assert.deepEqual(stepSaid(kind(id), prompt), { words: prompt, framed: false }, prompt);
    assert.equal(stepPrompt(kind(id), prompt + "!", false), prompt + "!");
  }
  // Worded as the instruction is, it is the instruction, however cased.
  assert.deepEqual(stepSaid(kind("web-search"), "search the web for standing desks"), { words: "standing desks", framed: true });
});

test("what the executor is handed reads as the step did before", async () => {
  // The stored prompt is the template with the words in its slot, less
  // the address the executor takes off anyway (stepWords).
  const { stepWords } = await import("./pipelines.js");
  for (const a of ABILITIES) {
    if (!a.promptTemplate.includes("___")) continue;
    const before = a.promptTemplate.replace("___", "the quarterly report");
    const now = stepPrompt({ ...a, agent: a.specialist }, "the quarterly report", stepSaid({ ...a, agent: a.specialist }, stepStart({ ...a, agent: a.specialist })).framed);
    assert.equal(stepWords(now, a), stepWords(before, a), a.id);
  }
});

test("an empty box suggests what goes in the slot", () => {
  assert.equal(stepHint(kind("web-search")), "For example: the latest news about AI models that run locally");
  assert.equal(stepHint(kind("calendar")), null);
  assert.equal(stepHint(undefined), null);
});
