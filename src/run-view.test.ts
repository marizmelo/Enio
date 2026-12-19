import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A run of an automation as the editor's run panel draws it: built from
 * the executor's events while it runs, or read from the row it wrote. The
 * window's own module; that the panel draws it was driven by hand in a
 * browser against a scratch agent.
 */
const LIB = "../desktop/renderer/src/lib/run-view.js";
const { STARTED_BY, leftWaiting, newRun, runFromRecord, runReducer, runSummary, runWord, skippedText, startedByText, tookBack, tookText } = await import(LIB);

type Step = { nodeId: string; status: string; reply: string; error: string; files: string[]; wrote: unknown; tookBack: string; messages: Array<{ id: string; status?: string }>; tool: string; tools: string[]; content: string; ms: number };
type Run = { id: string | null; status: string; live: boolean; startedBy: string | null; finishedAt: number | null; error: string; steps: Step[] };
const play = (events: Record<string, unknown>[], from: Run = newRun(100)): Run => events.reduce<Run>((r, e) => runReducer(r, e, 200), from);

describe("a run, as the editor shows it", () => {
  test("steps are listed in the order they ran, with what each said and left", () => {
    const card = { id: "d1", to: ["ana@example.net"], subject: "Hi", status: "pending" };
    const wrote = { app: "contacts", title: "Bruno Dias", kind: "added", undo: { app: "contacts", seq: 3, version: 1 } };
    let run = play([
      { type: "run_started", runId: "r1", pipelineId: "p1" },
      // The canvas holds b before a; the executor reached a first.
      { type: "node_started", nodeId: "a" },
      { type: "node_tool", nodeId: "a", tool: "web_search" },
      { type: "node_content", nodeId: "a", content: "Look" },
      { type: "node_content", nodeId: "a", content: "ing…" },
    ]);
    assert.equal(run.id, "r1");
    assert.equal(run.steps[0]!.tool, "web_search");
    assert.equal(run.steps[0]!.content, "Looking…");
    assert.equal(runSummary(run, 3), "Running step 1 of 3…");

    run = play(
      [
        { type: "node_finished", nodeId: "a", reply: "Found it.", artifacts: [{ type: "text", text: "Found it." }, { type: "document", path: "/ws/a.md" }, { type: "document", path: "/ws/a.md" }], ms: 1500 },
        { type: "node_started", nodeId: "b" },
        { type: "node_finished", nodeId: "b", reply: "Wrote it.", artifacts: [], wrote, messages: [card, null, { subject: "no id" }], ms: 20 },
        { type: "node_skipped", nodeId: "c", reason: "an earlier step failed" },
        { type: "run_finished", status: "succeeded", runId: "r1" },
      ],
      run,
    );
    assert.deepEqual(run.steps.map((s) => s.nodeId), ["a", "b", "c"]);
    assert.equal(run.steps[0]!.reply, "Found it.");
    assert.equal(run.steps[0]!.content, "", "the reply takes the place of what was being written");
    assert.equal(run.steps[0]!.tool, "");
    assert.deepEqual(run.steps[0]!.tools, ["web_search"]);
    assert.deepEqual(run.steps[0]!.files, ["/ws/a.md"], "a file is named once, and text is not a file");
    assert.deepEqual(run.steps[1]!.messages, [card], "only a card with an id is a card");
    assert.deepEqual(run.steps[1]!.wrote, wrote);
    assert.equal(skippedText(run.steps[2]), "Not run: an earlier step failed.");
    assert.equal(skippedText({ error: "" }), "Not run.");
    assert.equal(run.live, false);
    assert.equal(run.finishedAt, 200);
    assert.equal(runSummary(run, 3), "Ran: 2 of 3 steps finished.");
    assert.equal(leftWaiting(run), true);

    // Taking a row back is said on its step, and its Undo is gone.
    run = tookBack(run, "b", "Taken back: Bruno Dias is not in the app.");
    assert.equal(run.steps[1]!.wrote, null);
    assert.equal(run.steps[1]!.tookBack, "Taken back: Bruno Dias is not in the app.");
    assert.equal(tookBack(run, "nobody", "x"), run, "a step that is not there is not made up");
    assert.equal(tookBack(null, "b", "x"), null);
  });

  test("how a run ended is said from what the executor said, and nothing rounds it up", () => {
    const failed = play([
      { type: "node_started", nodeId: "a" },
      { type: "node_failed", nodeId: "a", error: "The step ended and no message was written.", messages: [{ id: "d9" }], ms: 9 },
      { type: "run_finished", status: "failed", runId: "r2" },
    ]);
    assert.equal(failed.steps[0]!.error, "The step ended and no message was written.");
    assert.equal(failed.steps[0]!.messages.length, 1, "a message written before the step failed is still waiting");
    assert.equal(runSummary(failed, 1), "Did not finish: 0 of 1 step finished.");

    const stopped = play([
      { type: "node_started", nodeId: "a" },
      { type: "node_finished", nodeId: "a", reply: "ok", artifacts: [] },
      { type: "node_skipped", nodeId: "b", reason: "stopped by the user" },
      { type: "run_finished", status: "cancelled", runId: "r3" },
    ]);
    assert.equal(runSummary(stopped, 2), "Stopped by you: 1 of 2 steps finished.");

    // The stream ended with a step still working: it did not finish.
    const cut = play([{ type: "node_started", nodeId: "a" }, { type: "run_finished", status: "failed", error: "This pipeline is already running." }]);
    assert.equal(cut.steps[0]!.status, "failed");
    assert.match(cut.steps[0]!.error, /ended before this step did/);

    // Refused before any step: the reason is the run's, and no step is listed.
    const refused = play([{ type: "run_finished", status: "failed", error: "A pipeline needs at least one step." }]);
    assert.equal(refused.steps.length, 0);
    assert.equal(refused.error, "A pipeline needs at least one step.");
    assert.equal(runSummary(refused, 0), "It did not start.");

    // A status nobody knows is a failure, never a success.
    assert.equal(play([{ type: "run_finished", status: "splendid" }]).status, "failed");
    assert.equal(runSummary(newRun(1), 2), "Starting…");
    // Events that are not events change nothing.
    const run = newRun(1);
    assert.equal(runReducer(run, null), run);
    assert.equal(runReducer(run, { type: "node_finished" }), run);
    assert.equal(runReducer(run, { type: "something_new", nodeId: "a" }), run);
    assert.equal(runReducer(null, { type: "run_started" }), null);
  });

  test("a past run reads as a finished one, and counts the steps it recorded", () => {
    const run = runFromRecord({
      id: "r9",
      startedAt: 5,
      finishedAt: 9,
      status: "failed",
      startedBy: "schedule",
      nodeResults: [
        { nodeId: "a", status: "finished", reply: "Read 3 messages.", artifacts: [{ type: "document", path: "/ws/x.md" }], messages: [{ id: "d1", status: "sent" }], ms: 40 },
        { nodeId: "gone", status: "failed", reply: "", artifacts: [], error: "No account." },
        { status: "finished" },
        null,
      ],
    });
    assert.equal(run.live, false);
    assert.deepEqual(run.steps.map((s: Step) => [s.nodeId, s.status]), [["a", "finished"], ["gone", "failed"]]);
    assert.deepEqual(run.steps[0].files, ["/ws/x.md"]);
    assert.equal(run.steps[1].error, "No account.");
    // The automation may have other steps today: the run's own count.
    assert.equal(runSummary(run, 7), "Did not finish: 1 of 2 steps finished.");
    assert.equal(leftWaiting(run), false, "a message already sent is not waiting");
    assert.equal(startedByText(run.startedBy), "on its schedule");

    // A run whose row never got its ending (Enio was quit under it).
    const open = runFromRecord({ id: "r0", startedAt: 1, status: "running", nodeResults: [] });
    assert.equal(runSummary(open, 2), "This run did not record how it ended.");
    assert.equal(runWord("running"), "did not record its end");
    assert.equal(runFromRecord({ status: "odd" }).status, "failed");
    assert.equal(runFromRecord(null), null);
    assert.equal(runWord("succeeded"), "ran");
    assert.equal(runWord("cancelled"), "stopped");
    assert.equal(runWord("failed"), "did not finish");
  });

  test("who started a run is the agent's closed list, said in the window's words", () => {
    // Read from the source, so the two lists cannot drift apart: a
    // starter the agent stores and the window has no words for would be
    // shown as nothing.
    const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "pipelines.ts");
    const found = /export const RUN_STARTERS = \[([^\]]+)\] as const;/.exec(readFileSync(src, "utf8"));
    assert.ok(found, "RUN_STARTERS is where this test looks for it");
    const agents = found[1]!.split(",").map((s) => s.trim().replace(/"/g, "")).filter(Boolean);
    assert.deepEqual(Object.keys(STARTED_BY).sort(), [...agents].sort());
    assert.equal(startedByText("constructor"), "", "a name every object answers to is not a starter");
    assert.equal(startedByText(null), "");
    assert.equal(tookText(13450), "13.4 s");
    assert.equal(tookText(22), "22 ms");
    assert.equal(tookText(0), "");
  });
});
