import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A stop reaches the model while it is still reading.
 *
 * The check for a stop ran only as text arrived, so a turn stopped during
 * the read of a long request (the larger part of a turn on a local model)
 * carried on until the first word. Nothing failed: the person's next
 * message just waited behind a reply nobody would read.
 */

const scratch = mkdtempSync(join(tmpdir(), "enio-stop-turn-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");
const { runTurn } = await import("./agent.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
const registry = { all: [], byName: new Map(), dropped: [] };

/** A model that takes the request and says nothing, as one does while it
 *  reads. `ended` is how its request was ended by the caller. */
function silent() {
  const seen = { asked: 0, ended: 0 };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (/huggingface/.test(String(url))) throw new Error("no network in tests");
    seen.asked++;
    return new Response(
      new ReadableStream({
        start(c) {
          init?.signal?.addEventListener("abort", () => {
            seen.ended++;
            c.error(new DOMException("This operation was aborted", "AbortError"));
          });
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  return seen;
}

describe("a stop while the model has said nothing yet", () => {
  test("ends the request and the turn, with nothing stored as the reply", async () => {
    const sid = store.startSession();
    const history: Array<{ role: string; content: unknown }> = [];
    const seen = silent();
    let stop = false;
    setTimeout(() => {
      stop = true;
    }, 150).unref();
    const began = Date.now();
    try {
      await assert.rejects(
        runTurn("tell me a long story", history as never, registry as never, sid, { shouldStop: () => stop }, { specialist: "generalist" }),
        /Stopped by the user\./,
      );
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(Date.now() - began < 5_000, "the turn ended on the stop, not on a deadline");
    assert.equal(seen.asked, 1, "one request, and no second one after the stop");
    assert.equal(seen.ended, 1, "the request itself was ended");
    assert.equal(history.some((m) => m.role === "assistant"), false);
    assert.doesNotMatch(store.transcriptOf(sid), /^assistant:/m);
  });

  test("a turn nobody stops is not touched by the clock", async () => {
    const sid = store.startSession();
    const history: Array<{ role: string; content: unknown }> = [];
    globalThis.fetch = (async (url: unknown) => {
      if (/huggingface/.test(String(url))) throw new Error("no network in tests");
      return new Response(
        new ReadableStream({
          start(c) {
            const enc = new TextEncoder();
            // Longer than the clock's tick before the first word.
            setTimeout(() => {
              c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Once upon a time." } }] })}\n\n`));
              c.enqueue(enc.encode("data: [DONE]\n\n"));
              c.close();
            }, 450);
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    try {
      const result = await runTurn("tell me a story", history as never, registry as never, sid, { shouldStop: () => false }, { specialist: "generalist" });
      assert.equal(result.reply, "Once upon a time.");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
