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
const { STARTED_BY, cannotStartAt, leftWaiting, newRun, runFromRecord, runReducer, runSummary, runWord, skippedText, startedByText, stepsFrom, tookBack, tookText } = await import(LIB);

type Step = { nodeId: string; status: string; reply: string; error: string; carried?: boolean; files: string[]; wrote: unknown; tookBack: string; messages: Array<{ id: string; status?: string }>; tool: string; tools: string[]; content: string; ms: number };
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

// A step's reply is plain text, and an address in it could not be opened.
describe("a run started at one step", () => {
  const edges = [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "x", to: "c" }];

  test("the step and everything after it run, and nothing else", () => {
    assert.deepEqual([...stepsFrom("b", edges)].sort(), ["b", "c"]);
    assert.deepEqual([...stepsFrom("a", edges)].sort(), ["a", "b", "c"]);
    assert.deepEqual([...stepsFrom("c", edges)], ["c"]);
    assert.deepEqual([...stepsFrom("b", null)], ["b"]);
  });

  test("it can start where every step that feeds it finished in the run shown, and says why when it cannot", () => {
    const done = (ids: string[], more: Record<string, unknown> = {}) =>
      ({ ...runFromRecord({ id: "r1", status: "succeeded", nodeResults: ids.map((nodeId) => ({ nodeId, status: "finished", reply: "ok" })) }), ...more }) as Run;
    // A first step with nothing feeding what follows it needs no earlier run.
    assert.equal(cannotStartAt("a", [{ from: "a", to: "b" }], null), "");
    // With two first steps, starting at one leaves the other not run, and
    // the step they both feed needs what it said.
    assert.match(cannotStartAt("a", edges, null), /Run the whole automation once first/);
    assert.equal(cannotStartAt("a", edges, done(["x"])), "");
    // b runs b and c; c is also fed by x, which is not run.
    assert.match(cannotStartAt("b", edges, null), /Run the whole automation once first/);
    assert.match(cannotStartAt("b", edges, newRun(1)), /Run the whole automation once first/);
    assert.equal(cannotStartAt("b", edges, done(["a", "x"])), "");
    assert.match(cannotStartAt("b", edges, done(["a"])), /did not finish in the run shown/);
    assert.match(cannotStartAt("c", edges, done(["x"])), /did not finish in the run shown/);
    assert.equal(cannotStartAt("c", edges, done(["b", "x"])), "");
    // A step that failed there feeds nothing.
    const failed = runFromRecord({ id: "r2", status: "failed", nodeResults: [{ nodeId: "a", status: "failed", error: "no" }] }) as Run;
    assert.match(cannotStartAt("b", [{ from: "a", to: "b" }], failed), /did not finish/);
    assert.match(cannotStartAt("b", edges, done(["a", "x"], { live: true })), /under way/);
  });

  test("a step kept from the earlier run is listed and not counted as run", () => {
    const run = play(
      [
        { type: "run_started", runId: "r2", pipelineId: "p1", from: "b" },
        { type: "node_carried", nodeId: "a", reply: "Found three.", artifacts: [{ type: "file", path: "/w/a.md" }], by: "Claude API" },
        { type: "node_started", nodeId: "b" },
      ],
      newRun(100, "b", 2),
    ) as Run & { from: string | null; steps: Array<Step & { carried: boolean; by: string }> };
    assert.equal(run.from, "b");
    assert.deepEqual(run.steps.map((s) => [s.nodeId, s.status, s.carried]), [["a", "finished", true], ["b", "running", false]]);
    assert.equal(run.steps[0]!.reply, "Found three.");
    assert.deepEqual(run.steps[0]!.files, ["/w/a.md"]);
    assert.equal(run.steps[0]!.by, "Claude API");
    // Two steps run, whatever the automation holds; the kept one is not one of them.
    assert.equal(runSummary(run, 5), "Running step 1 of 2…");
    const ended = play(
      [
        { type: "node_finished", nodeId: "b", reply: "Three, listed.", artifacts: [] },
        { type: "node_started", nodeId: "c" },
        { type: "node_finished", nodeId: "c", reply: "Sent.", artifacts: [] },
        { type: "run_finished", status: "succeeded", runId: "r2" },
      ],
      run,
    );
    assert.equal(runSummary(ended, 5, "Summarize"), 'Ran from "Summarize": 2 of 2 steps finished.');
    assert.equal(runSummary(ended, 5), "Ran from a later step: 2 of 2 steps finished.");

    // The same run read back from the row the executor wrote.
    const read = runFromRecord({
      id: "r2",
      status: "succeeded",
      from: "b",
      nodeResults: [
        { nodeId: "a", status: "finished", reply: "Found three.", carried: true },
        { nodeId: "b", status: "finished", reply: "Three, listed." },
      ],
    }) as Run & { from: string | null; steps: Array<Step & { carried: boolean }> };
    assert.equal(read.from, "b");
    assert.deepEqual(read.steps.map((s) => s.carried), [true, false]);
    assert.equal(runSummary(read, 0, "Summarize"), 'Ran from "Summarize": 1 of 1 step finished.');
    // A whole run is said as it was.
    assert.equal(runSummary(runFromRecord({ id: "r3", status: "succeeded", nodeResults: [{ nodeId: "a", status: "finished", reply: "x" }] }), 1), "Ran: 1 of 1 step finished.");
  });
});

describe("the web addresses in a step's reply", () => {
  test("a step that left a message prints its first line, and the card is the message", async () => {
    // The step's reply says the message over again as the text it was
    // written in, ** marks and all, above the card that shows it drawn.
    const { saidShown } = await import(LIB);
    const reply = "I wrote this message. It has not been sent.\n\nFrom: enio@example.com\nTo: ana@example.net\nSubject: News\n\n1. **Title**: Ships attacked\n\nIt is waiting in the outbox for you to send.";
    assert.equal(saidShown({ reply, messages: [{ id: "m1" }] }), "I wrote this message. It has not been sent.");
    // A step that left none prints all it said.
    assert.equal(saidShown({ reply, messages: [] }), reply);
    assert.equal(saidShown({ reply: "  Five stories found.\n\n- One  ", messages: [] }), "Five stories found.\n\n- One");
    assert.equal(saidShown({ reply: "", messages: [{ id: "m1" }] }), "");
    assert.equal(saidShown({}), "");
  });

  test("each is cut out whole, and the text round it is as it was", async () => {
    const { withAddresses } = await import(LIB);
    const reply = "1. Adopt a Pet\n   - URL: https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento\n2. Done.";
    const parts = withAddresses(reply);
    assert.deepEqual(parts, [
      { text: "1. Adopt a Pet\n   - URL: " },
      { text: "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento", href: "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento" },
      { text: "\n2. Done." },
    ]);
    // Nothing is added or lost: the parts are the reply.
    assert.equal(parts.map((p: { text: string }) => p.text).join(""), reply);
  });

  test("what a sentence or markdown put after an address is not part of it", async () => {
    const { withAddresses } = await import(LIB);
    const hrefs = (text: string) => withAddresses(text).filter((p: { href?: string }) => p.href).map((p: { href: string }) => p.href);
    assert.deepEqual(hrefs("See https://a.org/b."), ["https://a.org/b"]);
    assert.deepEqual(hrefs("(see https://a.org/b)"), ["https://a.org/b"]);
    assert.deepEqual(hrefs("**https://a.org/b**"), ["https://a.org/b"]);
    assert.deepEqual(hrefs("[A](https://a.org/b), then"), ["https://a.org/b"]);
    // A bracket the address opened is its own.
    assert.deepEqual(hrefs("https://en.wikipedia.org/wiki/Ragdoll_(cat)"), ["https://en.wikipedia.org/wiki/Ragdoll_(cat)"]);
    // Two inside one sign-in link are one address.
    assert.deepEqual(hrefs("<https://x.org/in?continue=https://y.org/z>"), ["https://x.org/in?continue=https://y.org/z"]);
  });

  test("what is pressed is what is read, and only a web address is", async () => {
    const { withAddresses } = await import(LIB);
    for (const part of withAddresses("a https://a.org b http://b.org/c?d=1 c")) if (part.href) assert.equal(part.href, part.text);
    for (const plain of ["", "No link here.", "javascript:alert(1)", "file:///etc/passwd", "enio://panel/settings", "fluffbuddies.org", "https://", "(link left out)"]) {
      assert.deepEqual(withAddresses(plain), plain ? [{ text: plain }] : [], plain);
    }
    assert.deepEqual(withAddresses(null), []);
  });
});
