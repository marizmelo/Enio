import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * What the Scripts tab sends when a script is saved.
 *
 * The server fills in whatever the body leaves out: AppleScript for the
 * kind, not safe for the vouch. The client used to send only the summary
 * and the script, so ticking "safe" on the tab stored nothing and the box
 * came back unticked, and a shell or Python script edited there was run
 * as AppleScript and refused. Nothing failed where anyone could see it,
 * which is why the body is pinned here.
 */
const LIB = "../desktop/renderer/src/lib/recipes.js";

(globalThis as unknown as { window: unknown }).window = {};
const { saveRecipe } = await import(LIB);

function capture(): { bodies: Array<Record<string, unknown>> } {
  const seen = { bodies: [] as Array<Record<string, unknown>> };
  globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
    seen.bodies.push(JSON.parse(init?.body ?? "{}"));
    return new Response(JSON.stringify({ name: "x", ran: false }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return seen;
}

test("the safe tick and the script's kind reach the server", async () => {
  const seen = capture();
  await saveRecipe("tidy_downloads", { summary: "Tidy", script: "ls ~/Downloads", kind: "shell", safe: true });
  assert.deepEqual(seen.bodies[0], { summary: "Tidy", script: "ls ~/Downloads", kind: "shell", safe: true });
});

test("unticking is sent as false, not left out", async () => {
  const seen = capture();
  await saveRecipe("tidy_downloads", { summary: "Tidy", script: "ls", kind: "shell", safe: false });
  assert.equal(seen.bodies[0]!.safe, false);
});

test("a new script names neither, and the server's defaults stand", async () => {
  const seen = capture();
  await saveRecipe("say_hi", { summary: "Hi", script: 'display dialog "hi"' });
  assert.deepEqual(seen.bodies[0], { summary: "Hi", script: 'display dialog "hi"' });
});
