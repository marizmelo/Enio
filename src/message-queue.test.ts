import { describe, test } from "node:test";
import assert from "node:assert/strict";

/**
 * Messages sent while a reply is being written: taken at once, sent one
 * at a time in the order they came, and held when the reply before them
 * was stopped or failed. The rules are the window's own module; that the
 * window follows them was driven by hand against a slow stand-in model.
 */
const LIB = "../desktop/renderer/src/lib/message-queue.js";
const { EMPTY_QUEUE, QUEUE_LIMIT, isFull, nextUp, queueReducer } = await import(LIB);

type Q = { items: { id: string; text: string }[]; held: boolean; seq: number };
const run = (actions: Record<string, unknown>[], from: Q = EMPTY_QUEUE): Q => actions.reduce<Q>((q, a) => queueReducer(q, a), from);
const texts = (q: Q) => q.items.map((m) => m.text);
const free = { streaming: false, ready: true };

describe("messages sent while Enio replies", () => {
  test("go in the order they were sent, one at a time", () => {
    let q = run([{ type: "add", text: " first " }, { type: "add", text: "second" }, { type: "add", text: "   " }]);
    assert.deepEqual(texts(q), ["first", "second"], "trimmed, and nothing is not a message");
    assert.equal(nextUp(q, { streaming: true, ready: true }), null, "not while a reply is being written");
    assert.equal(nextUp(q, { streaming: false, ready: false }), null, "not while Enio is not there");
    const next = nextUp(q, free);
    assert.equal(next.text, "first");
    q = queueReducer(q, { type: "took", id: next.id });
    assert.deepEqual(texts(q), ["second"]);
    assert.equal(nextUp(q, free).text, "second");
  });

  test("a stopped or failed reply holds the rest until Resume", () => {
    for (const how of [{ stopped: true }, { failed: true }]) {
      let q = run([{ type: "add", text: "a" }, { type: "add", text: "b" }, { type: "turn-ended", ...how }]);
      assert.equal(q.held, true);
      assert.equal(nextUp(q, free), null, "nothing goes by itself");
      q = queueReducer(q, { type: "add", text: "c" });
      assert.deepEqual(texts(q), ["a", "b", "c"]);
      assert.equal(q.held, true, "one more waiting is not a go-ahead");
      q = queueReducer(q, { type: "resume" });
      assert.equal(nextUp(q, free).text, "a");
    }
  });

  test("a reply that ended as it should holds nothing, and neither does a stop with nothing waiting", () => {
    assert.equal(run([{ type: "add", text: "a" }, { type: "turn-ended" }]).held, false);
    const idle = run([{ type: "turn-ended", stopped: true }]);
    assert.equal(idle.held, false);
    assert.equal(run([{ type: "add", text: "later" }], idle).held, false, "a stop long ago does not hold what is sent now");
  });

  test("taking the last one back ends the hold", () => {
    let q = run([{ type: "add", text: "a" }, { type: "turn-ended", stopped: true }]);
    q = queueReducer(q, { type: "remove", id: q.items[0]!.id });
    assert.deepEqual(q.items, []);
    assert.equal(q.held, false);
    q = run([{ type: "add", text: "a" }, { type: "add", text: "b" }, { type: "turn-ended", failed: true }, { type: "clear" }]);
    assert.deepEqual([q.items.length, q.held], [0, false]);
  });

  test("removing one leaves the others in their order, and an id is never used twice", () => {
    let q = run([{ type: "add", text: "a" }, { type: "add", text: "b" }, { type: "add", text: "c" }]);
    q = queueReducer(q, { type: "remove", id: q.items[1]!.id });
    assert.deepEqual(texts(q), ["a", "c"]);
    q = queueReducer(q, { type: "add", text: "d" });
    assert.equal(new Set(q.items.map((m) => m.id)).size, 3);
    assert.notEqual(q.items[2]!.id, "q2", "not the id of the one that was removed");
    assert.equal(queueReducer(q, { type: "remove", id: "nobody" }), q);
  });

  test("only so many wait", () => {
    const q = run(Array.from({ length: QUEUE_LIMIT + 3 }, (_, i) => ({ type: "add", text: `m${i}` })));
    assert.equal(q.items.length, QUEUE_LIMIT);
    assert.equal(isFull(q), true);
    assert.equal(q.items.at(-1)!.text, `m${QUEUE_LIMIT - 1}`, "the ones past the limit are refused, not the early ones dropped");
  });
});
