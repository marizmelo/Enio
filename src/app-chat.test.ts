import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

/**
 * What the window remembers about the chat beside an app: put away, or not.
 *
 * The way this goes wrong is a chat that cannot be found. A value in the
 * window's storage that is not what this wrote, or a storage that throws,
 * read as "closed" would open every app with no conversation beside it and
 * nothing saying why. So anything that cannot be read is the chat showing.
 *
 * Only the library is held here. That the column is hidden and not taken
 * out, and where the keyboard goes, are driven in a browser, which the
 * suite has not got.
 */
const KEY = "enio.app-chat-closed";
const kept = new Map<string, string>();
let broken = false;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => {
    if (broken) throw new Error("storage is not available");
    return kept.get(k) ?? null;
  },
  setItem: (k: string, v: string) => {
    if (broken) throw new Error("storage is full");
    kept.set(k, v);
  },
};

const LIB = "../desktop/renderer/src/lib/app-chat.js";
const { chatClosedFor, rememberChatClosed, chatMark } = await import(LIB);

beforeEach(() => {
  kept.clear();
  broken = false;
});

test("an app nobody touched has its chat showing", () => {
  assert.equal(chatClosedFor("contacts"), false);
});

test("closed is remembered for that app and no other, and opening takes it back off the list", () => {
  rememberChatClosed("contacts", true);
  rememberChatClosed("followups", true);
  assert.equal(chatClosedFor("contacts"), true);
  assert.equal(chatClosedFor("books"), false);
  rememberChatClosed("contacts", false);
  assert.equal(chatClosedFor("contacts"), false);
  assert.equal(chatClosedFor("followups"), true);
  assert.equal(kept.get(KEY), '["followups"]');
});

test("closed twice is listed once", () => {
  rememberChatClosed("contacts", true);
  rememberChatClosed("contacts", true);
  assert.equal(kept.get(KEY), '["contacts"]');
});

test("what cannot be read is the chat showing", () => {
  for (const stored of ["not json", '"contacts"', '{"contacts":true}', "null", "true", "[1, null, {}]"]) {
    kept.set(KEY, stored);
    assert.equal(chatClosedFor("contacts"), false, stored);
  }
  // And the next press still works over it.
  kept.set(KEY, "not json");
  rememberChatClosed("contacts", true);
  assert.equal(chatClosedFor("contacts"), true);
});

test("a storage that throws neither closes a chat nor breaks the press", () => {
  kept.set(KEY, '["contacts"]');
  broken = true;
  assert.equal(chatClosedFor("contacts"), false);
  assert.doesNotThrow(() => rememberChatClosed("contacts", true));
});

test("the mark moves when a message is added and when the last one grows, and not otherwise", () => {
  const asked = [{ role: "user", content: "how many people?" }];
  const writing = [...asked, { role: "assistant", content: "" }];
  const written = [...asked, { role: "assistant", content: "Three people." }];
  assert.notEqual(chatMark(asked), chatMark(writing));
  assert.notEqual(chatMark(writing), chatMark(written));
  assert.equal(chatMark(written), chatMark(written.map((m) => ({ ...m }))));
  assert.equal(typeof chatMark([]), "string");
});
