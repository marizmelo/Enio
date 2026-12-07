import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * The window's side of an app being changed while one of its forms, or the
 * way to undo a row, is on screen. Both go wrong with nothing to see: a
 * select draws the dash over a value the form still posts, and an Undo
 * pressed after the change puts a row back as the app no longer is.
 *
 * Only what the window's library does is held here. That the components use
 * it is driven in a browser, which the suite has not got.
 */
const LIB = "../desktop/renderer/src/lib/apps.js";
const { mendChoices, undoChange } = await import(LIB);

const fields = [
  { id: "title", type: "text" },
  { id: "genre", type: "select", options: [{ value: "novel", label: "Novel" }, { value: "essays", label: "Essays" }] },
  { id: "tags", type: "multiSelect", options: [{ value: "a", label: "A" }] },
];

test("a choice that is no longer an option goes back to the row's, or to nothing", () => {
  assert.deepEqual(mendChoices(fields, { title: "Emma", genre: "poetry" }, { genre: "novel" }), { title: "Emma", genre: "novel" });
  // A new row has nothing to go back to.
  assert.deepEqual(mendChoices(fields, { title: "Solaris", genre: "poetry" }, null), { title: "Solaris", genre: null });
  // Nor has a row whose own value is the one that went.
  assert.deepEqual(mendChoices(fields, { genre: "poetry" }, { genre: "poetry" }), { genre: null });
});

test("several choices keep the ones that are still options", () => {
  assert.deepEqual(mendChoices(fields, { tags: ["a", "gone"] }, { tags: ["a"] }), { tags: ["a"] });
  assert.deepEqual(mendChoices(fields, { tags: ["gone"] }, null), { tags: [] });
});

test("a choice that still is one, an empty one, and every other key are left as they are", () => {
  // `hidden` is a value no field draws: a card carries it to the save.
  assert.deepEqual(mendChoices(fields, { title: "x", genre: "essays", hidden: "rides along" }, null), { title: "x", genre: "essays", hidden: "rides along" });
  // Emptied on purpose is not mended back to what the row holds.
  assert.deepEqual(mendChoices(fields, { genre: null }, { genre: "novel" }), { genre: null });
  assert.deepEqual(mendChoices(fields, { genre: "" }, { genre: "novel" }), { genre: "" });
  // A field that came without its options says nothing about what is one.
  assert.deepEqual(mendChoices([{ id: "genre", type: "select" }], { genre: "poetry" }, null), { genre: "poetry" });
  assert.deepEqual(mendChoices(fields, undefined, null), {});
});

test("what is given is not changed in place", () => {
  const held = { genre: "poetry", tags: ["a", "gone"] };
  mendChoices(fields, held, null);
  assert.deepEqual(held, { genre: "poetry", tags: ["a", "gone"] });
});

test("a row's Undo names the app's version it was given, and none when it was given none", async () => {
  const sent: Array<{ url: string; body: unknown }> = [];
  const g = globalThis as unknown as { window?: unknown; fetch: unknown };
  const before = { window: g.window, fetch: g.fetch };
  g.window = { maple: { getToken: async () => "t" } };
  g.fetch = async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    await undoChange("library", 7, 3);
    // Version 0 is a version: an app never changed is still one that can be.
    await undoChange("library", 8, 0);
    // An agent older than this window gives no version; then none is sent,
    // and the agent takes it as it always did.
    await undoChange("library", 9, undefined);
  } finally {
    g.window = before.window;
    g.fetch = before.fetch;
  }
  assert.deepEqual(sent.map((s) => s.body), [{ seq: 7, version: 3 }, { seq: 8, version: 0 }, { seq: 9 }]);
  assert.ok(sent.every((s) => s.url.endsWith("/apps/library/undo")));
});
