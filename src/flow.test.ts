import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-flow-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MCP_CONFIG = join(scratch, "none.json");
process.env.ENIO_ROUTING = "1";
// The model tier routes, so every model call a turn makes is one the script
// below can count. The fast tier would need the embedding model.
process.env.ENIO_FAST_ROUTE = "0";
delete process.env.ENIO_FLOW_PLANS;

const flow = await import("./flow.js");
const { runTurn } = await import("./agent.js");
const { buildRegistry } = await import("./tools/index.js");
const { validatePipeline, savePipeline, adoptRun } = await import("./pipelines.js");
const store = await import("./memory/store.js");
const { recordTurn } = await import("./memory/traces.js");
const { closeDb, getDb } = await import("./memory/db.js");
// The window's copy of the executor's schedule, which the plan's card
// numbers its steps by. A variable, so the compiler does not try to
// resolve a file outside src.
const RUN_ORDER = "../desktop/renderer/src/lib/run-order.js";
const { runOrder } = (await import(RUN_ORDER)) as {
  runOrder: <T extends { id: string }>(nodes: T[], edges?: Array<{ from: string; to: string }>) => T[];
};
import type { Message, Widget } from "./types.js";

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

/** Scripted model: each call takes the next reply, the last one repeats.
 *  Returns a counter, because what a plan must NOT do is call the model
 *  again after it was drafted. */
function script(...contents: string[]) {
  const queue = [...contents];
  const calls = { n: 0 };
  globalThis.fetch = (async () => {
    calls.n++;
    const content = queue.length > 1 ? queue.shift()! : queue[0] ?? "";
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, {
      status: 200,
    });
  }) as typeof fetch;
  return calls;
}

const TWO_AGENTS =
  '{"nodes": [{"id": "n1", "ability": "web-search", "prompt": "find budget laptops"}, ' +
  '{"id": "n2", "ability": "create-document", "prompt": "write up the three best"}], ' +
  '"edges": [{"from": "n1", "to": "n2"}]}';
const ONE_AGENT =
  '{"nodes": [{"id": "n1", "ability": "create-document", "prompt": "write the letter"}, ' +
  '{"id": "n2", "ability": "create-document", "prompt": "save it"}], "edges": []}';
/** TWO_AGENTS as a composer may write it: the step that runs second first. */
const LISTED_BACKWARDS =
  '{"nodes": [{"id": "n1", "ability": "create-document", "prompt": "write up the three best"}, ' +
  '{"id": "n2", "ability": "web-search", "prompt": "find budget laptops"}], ' +
  '"edges": [{"from": "n2", "to": "n1"}]}';

/** Restore pairs a trace step with the first reply at or after it; a tick
 *  apart keeps one record's step off another's reply. */
const tick = () => new Promise((r) => setTimeout(r, 5));
/** What the executor writes when a plan runs from its card (runPipeline):
 *  a run under the draft's own throwaway id, which no saved automation has,
 *  so a save can adopt it. */
const draftRan = (runId: string, status = "succeeded") =>
  getDb()
    .prepare(`INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES (?, ?, ?, ?, ?)`)
    .run(runId, `draft-${runId}`, Date.now(), Date.now(), status);

describe("which messages are shown to the composer", () => {
  test("two things joined in sequence are; one thing is not", () => {
    assert.equal(flowWhy("search the web for budget laptops and email me a summary"), "joined");
    assert.equal(flowWhy("look up the train times, then add the 9am one to my calendar"), "joined");
    assert.equal(flowWhy("what did the fed decide about rates this week"), null);
    assert.equal(flowWhy("add a retry to the fetch call in api/client.ts"), null);
    // A word inside another word is not a connective.
    assert.equal(flowWhy("where is the handler for incoming webhooks defined"), null);
  });

  test("short acknowledgements and pasted pages are left to the router", () => {
    assert.equal(flowWhy("yes and no"), null);
    assert.equal(flowWhy("try again and again"), null);
    assert.equal(flowWhy(`summarise this and tell me what matters: ${"lorem ipsum ".repeat(60)}`), null);
  });

  test("plan: is the explicit door, and the prefix is not part of the request", () => {
    const c = flow.flowCandidate("plan: email me a summary of today's AI news");
    assert.deepEqual(c, { why: "asked", request: "email me a summary of today's AI news" });
    assert.equal(flow.flowCandidate("plan: x"), null, "nothing to plan");
    // "make a plan for..." is also how someone asks for a travel plan.
    assert.equal(flowWhy("make a plan for my week in japan"), null);
  });

  function flowWhy(text: string) {
    return flow.flowCandidate(text)?.why ?? null;
  }
});

describe("figures the drafter added are pointed out", () => {
  test("a price and a year nobody gave are named; the user's own numbers are not", () => {
    assert.deepEqual(
      flow.addedFigures(
        "search the web for the best budget laptops and write up the three best",
        "Search for the best budget laptops under $600, top models in 2024, and pick 3.",
      ),
      ["$600", "2024"],
    );
    assert.deepEqual(flow.addedFigures("add the 9am train on the 12th", "Add the 9 am train on the 12th to the calendar"), []);
    assert.deepEqual(flow.addedFigures("schedule a picnic on saturday", "Schedule a picnic for Saturday at 3:00"), ["3:00"]);
  });

  test("the plan says so under the step it is in", () => {
    const reply = flow.flowReply({
      id: "f",
      request: "find budget laptops and write them up",
      nodes: [
        { id: "n1", abilityId: "web-search", title: "Web search", agent: "researcher", prompt: "Find laptops under $600" },
        { id: "n2", abilityId: "create-document", title: "Create document", agent: "coder", prompt: "Write them up" },
      ],
      edges: [],
    });
    assert.match(reply, /Find laptops under \$600\n   Not in your request, added by the drafter: \$600\.\n2\. /);
    assert.doesNotMatch(reply, /Write them up\n   Not in your request/);
  });
});

describe("a request for more than one agent ends on a draft", () => {
  test("the turn returns the plan, draws its card, runs nothing, and is restorable", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    const history: Message[] = [];
    const widgets: Widget[] = [];
    const tools: string[] = [];
    const calls = script(TWO_AGENTS, "THIS MUST NEVER BE ASKED FOR");

    const result = await runTurn(
      "search the web for budget laptops and write up the three best",
      history,
      registry,
      sessionId,
      { onWidget: (w) => widgets.push(w), onToolStart: (name) => tools.push(name) },
    );

    assert.equal(calls.n, 1, "one call drafts the plan; no route, no answer, no step runs");
    assert.deepEqual(tools, []);
    assert.deepEqual(result.toolsUsed, []);
    assert.match(result.reply, /Nothing has run yet/);
    assert.match(result.reply, /1\. \*\*Web search\*\* \(researcher\): find budget laptops/);
    assert.match(result.reply, /2\. \*\*Create document\*\* \(coder\): write up the three best/);

    assert.equal(widgets.length, 1);
    const card = widgets[0]!;
    assert.equal(card.type, "flow");
    if (card.type !== "flow") return;
    assert.deepEqual(card.nodes.map((n) => [n.abilityId, n.agent]), [["web-search", "researcher"], ["create-document", "coder"]]);
    assert.deepEqual(card.edges, [{ from: "n1", to: "n2" }]);

    // The conversation keeps both sides, so "now also email it" has context.
    assert.equal(history.length, 2);
    // And the card survives a restart: it was the only way into the draft.
    const restored = store.conversationMessages(sessionId).find((m) => m.role === "assistant")!;
    assert.deepEqual((restored.flow as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id), ["n1", "n2"]);
  });

  test("steps for one agent are an ordinary turn: the plan is dropped and the router decides", async () => {
    const registry = await buildRegistry();
    const widgets: Widget[] = [];
    const calls = script(ONE_AGENT, '{"specialist": "generalist"}', "Here is the letter.");
    const result = await runTurn(
      "write a cover letter for the analyst role and save it",
      [],
      registry,
      store.startSession(),
      { onWidget: (w) => widgets.push(w) },
    );
    assert.equal(widgets.length, 0);
    assert.equal(result.reply, "Here is the letter.");
    assert.ok(calls.n >= 3, "the composer, then the router, then the answer");
  });

  test("a composer that returns nothing usable costs the turn nothing", async () => {
    const registry = await buildRegistry();
    script("I am not sure what you mean.", '{"specialist": "generalist"}', "An ordinary answer.");
    const result = await runTurn("tell me about rome and its history", [], registry, store.startSession());
    assert.equal(result.reply, "An ordinary answer.");
  });

  test("an @mention is the user choosing the agent: no plan is drafted", async () => {
    const registry = await buildRegistry();
    const widgets: Widget[] = [];
    const calls = script("Answered directly.");
    const result = await runTurn(
      "search the web for budget laptops and write up the three best",
      [],
      registry,
      store.startSession(),
      { onWidget: (w) => widgets.push(w) },
      { specialist: "generalist" },
    );
    assert.equal(result.reply, "Answered directly.");
    assert.equal(widgets.length, 0);
    assert.equal(calls.n, 1, "no composer call, no router call");
  });

  test("the plan numbers its steps in the order they will run, however the composer listed them", async () => {
    const registry = await buildRegistry();
    script(LISTED_BACKWARDS);
    const draft = await flow.draftFlow("search the web for budget laptops and write up the three best", registry);
    assert.deepEqual(draft?.nodes.map((n) => n.id), ["n2", "n1"]);
    const reply = flow.flowReply(draft!);
    assert.match(reply, /1\. \*\*Web search\*\* \(researcher\): find budget laptops\n2\. \*\*Create document\*\* \(coder\)/);
  });

  test("asked for with plan:, one agent's steps are still a plan", async () => {
    const registry = await buildRegistry();
    script(ONE_AGENT);
    const draft = await flow.draftFlow("plan: write a cover letter for the analyst role", registry);
    assert.equal(draft?.nodes.length, 2);
    assert.equal(draft?.request, "write a cover letter for the analyst role");
    assert.match(flow.flowReply(draft!), /^Here is the plan\. Nothing has run yet\./);
  });
});

describe("what a run did goes back into the conversation", () => {
  const nodes = [
    { id: "n1", abilityId: "web-search" },
    { id: "n2", abilityId: "create-document" },
    { id: "n3", abilityId: "send-email" },
  ];

  test("the outcome names each step with what its agent replied, the last one whole", () => {
    const long = "A finding. ".repeat(200);
    const text = flow.flowOutcome(
      nodes.slice(0, 2),
      [
        { nodeId: "n1", status: "finished", reply: long },
        { nodeId: "n2", status: "finished", reply: `Saved laptops.md. ${long}` },
      ],
      "succeeded",
    );
    assert.match(text, /^The plan ran: 2 of 2 steps finished\./);
    assert.match(text, /\*\*1\. Web search\*\* \(researcher\)/);
    assert.match(text, /\*\*2\. Create document\*\* \(coder\)\nSaved laptops\.md\./);
    // The earlier step is how the answer was reached: clipped. The last
    // finished step is the answer: whole.
    const [, first, second] = text.split(/\*\*\d\. /);
    assert.ok(first!.length < 800 && first!.includes("…"), `earlier step is clipped: ${first!.length}`);
    assert.ok(second!.length > long.length, "the last step is given whole");
  });

  test("a failed step and the ones it stranded are said, never smoothed over", () => {
    const text = flow.flowOutcome(
      nodes,
      [
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "failed", reply: "", error: "write_file was refused" },
        { nodeId: "n3", status: "skipped", reply: "" },
      ],
      "failed",
    );
    assert.match(text, /^The plan did not finish: 1 of 3 steps finished\./);
    assert.match(text, /Create document\*\* \(coder\): failed\. write_file was refused/);
    assert.match(text, /Send email\*\* \(mail\): not run/);
    assert.match(flow.flowOutcome(nodes, [], "cancelled"), /^You stopped the plan: 0 of 3 steps finished\./);
  });

  test("a step that finished without making what it was for is not counted as done", () => {
    const two = nodes.slice(0, 2);
    const narrated = flow.flowOutcome(
      two,
      [
        { nodeId: "n1", status: "finished", reply: "Found three.", made: [] },
        { nodeId: "n2", status: "finished", reply: "I described doing that, but I did not actually run anything.", made: [] },
      ],
      "succeeded",
    );
    assert.match(narrated, /^The plan ran: 2 of 2 steps finished, 1 of them without making what it was for\./);
    assert.match(narrated, /Create document\*\* \(coder\): finished without making a document\.\nI described/);
    // A web search is for an answer, not a file: making none is not a miss.
    assert.doesNotMatch(narrated, /Web search\*\* \(researcher\): finished without/);

    const wrote = flow.flowOutcome(
      two,
      [
        { nodeId: "n1", status: "finished", reply: "Found three.", made: [] },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md.", made: ["document"] },
      ],
      "succeeded",
    );
    assert.match(wrote, /^The plan ran: 2 of 2 steps finished\.\n/);
    // What was made is unknown: nothing is concluded from that.
    assert.match(
      flow.flowOutcome(two.slice(1), [{ nodeId: "n2", status: "finished", reply: "Done." }], "succeeded"),
      /^The plan ran: 1 of 1 step finished\.\n/,
    );
  });

  test("the reply lands in the thread, keeps its files, and the plan's card learns it ran", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    script(TWO_AGENTS);
    const widgets: Widget[] = [];
    await runTurn("search the web for budget laptops and write up the three best", [], registry, sessionId, {
      onWidget: (w) => widgets.push(w),
    });
    const card = widgets[0]!;
    assert.equal(card.type, "flow");
    if (card.type !== "flow") return;
    assert.match(card.id, /^[0-9a-f-]{36}$/);

    const before = store.conversationMessages(sessionId);
    assert.equal((before[1]!.flow as { ran?: string }).ran, undefined, "not run yet");

    // Restore pairs a trace step with the first reply at or after it; a
    // tick apart keeps this run's step off the plan's own reply.
    await new Promise((r) => setTimeout(r, 5));
    const reply = flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-1",
      nodes: card.nodes,
      edges: card.edges,
      results: [
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md." },
      ],
      status: "succeeded",
      artifacts: [{ type: "document", path: "laptops.md" }],
    });

    const after = store.conversationMessages(sessionId);
    assert.deepEqual(after.map((m) => m.role), ["user", "assistant", "assistant"]);
    assert.equal(after[2]!.content, reply);
    assert.deepEqual(after[2]!.artifacts, [{ type: "document", path: "laptops.md" }]);
    assert.equal((after[1]!.flow as { ran?: string }).ran, "succeeded");
    assert.equal(after[2]!.flow, undefined, "the outcome is a reply, not a second plan");
  });

  test("a reopened card shows the graph that last ran, which is what Run again sends", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    script(TWO_AGENTS);
    const widgets: Widget[] = [];
    await runTurn("search the web for budget laptops and write up the three best", [], registry, sessionId, {
      onWidget: (w) => widgets.push(w),
    });
    const card = widgets[0]!;
    if (card.type !== "flow") return assert.fail("no plan card");

    // Edited on the canvas: a step put at the end of the list and wired in
    // ahead of the others, with an account set on it. The canvas sends a
    // position and its own name for the step; the card's run sends the
    // rest as it holds it.
    const edited = [
      ...card.nodes.map((n) => ({ id: n.id, abilityId: n.abilityId, prompt: n.prompt })),
      { id: "n3", abilityId: "read-email", prompt: "the laptop deals in my inbox", account: "agent", title: "Whatever it says", position: { x: 1, y: 2 } },
    ];
    const editedEdges = [...card.edges, { from: "n3", to: "n1" }];
    await tick();
    draftRan("run-edited");
    const reply = flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-edited",
      nodes: edited,
      edges: editedEdges,
      // The executor reports the steps as it reaches them.
      results: [
        { nodeId: "n3", status: "finished", reply: "Two deals." },
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md." },
      ],
      status: "succeeded",
      artifacts: [],
    });
    assert.match(reply, /^The plan ran: 3 of 3 steps finished\./);

    const reopened = store.conversationMessages(sessionId)[1]!.flow as {
      ran?: string;
      runId?: string;
      nodes: Array<Record<string, unknown>>;
      edges: Array<{ from: string; to: string }>;
    };
    assert.equal(reopened.ran, "succeeded");
    assert.equal(reopened.runId, "run-edited", "Save adopts the run that ran these steps");
    assert.deepEqual(reopened.nodes.map((n) => n.id), ["n3", "n1", "n2"], "the edit, in the order it ran");
    assert.deepEqual(reopened.edges, editedEdges);
    const added = reopened.nodes[0]!;
    assert.equal(added.title, "Email", "named by the ability, not by the client's copy");
    assert.equal(added.agent, "mail");
    assert.equal(added.account, "agent", "a setting the step ran with is kept, or Run again runs without it");
    assert.equal(added.prompt, "the laptop deals in my inbox");
    assert.equal("position" in added, false, "the card lays nothing out");

    // Run again from the reopened card, and then a run of the two drafted
    // steps once more: each reopening shows the last of them.
    await tick();
    draftRan("run-draft-again", "failed");
    flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-draft-again",
      nodes: card.nodes,
      edges: card.edges,
      results: [
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "failed", reply: "", error: "write_file was refused" },
      ],
      status: "failed",
      artifacts: [],
    });
    const last = store.conversationMessages(sessionId)[1]!.flow as { ran?: string; runId?: string; nodes: Array<{ id: string }> };
    assert.equal(last.ran, "failed");
    assert.equal(last.runId, "run-draft-again");
    assert.deepEqual(last.nodes.map((n) => n.id), ["n1", "n2"]);
  });

  test("a run recorded before the graph was kept leaves the card the draft's steps", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    script(TWO_AGENTS);
    const widgets: Widget[] = [];
    await runTurn("search the web for budget laptops and write up the three best", [], registry, sessionId, {
      onWidget: (w) => widgets.push(w),
    });
    const card = widgets[0]!;
    if (card.type !== "flow") return assert.fail("no plan card");
    await tick();
    // The step as recordFlowOutcome wrote it until the graph was kept. The
    // run is there to adopt, and nothing says the card's steps are what ran.
    draftRan("old");
    const at = Date.now();
    recordTurn({
      sessionId,
      question: "(ran the plan)",
      reply: "The plan ran: 2 of 2 steps finished.",
      specialist: "generalist",
      systemPrompt: "(harness: flow_run)",
      memoryBlock: "",
      startedAt: at,
      durationMs: 0,
      iterations: 0,
      model: "test",
      steps: [
        {
          seq: 0,
          kind: "harness",
          name: "flow_run",
          args: JSON.stringify({ flowId: card.id, runId: "old", status: "succeeded", artifacts: [] }),
          output: "",
          error: null,
          durationMs: 0,
        },
      ],
    });
    store.logMessage(sessionId, "assistant", "The plan ran: 2 of 2 steps finished.");
    const reopened = store.conversationMessages(sessionId)[1]!.flow as {
      ran?: string;
      runId?: string;
      nodes: Array<{ id: string }>;
      edges: unknown;
    };
    assert.equal(reopened.ran, "succeeded");
    assert.deepEqual(reopened.nodes.map((n) => n.id), ["n1", "n2"]);
    assert.deepEqual(reopened.edges, card.edges);
    assert.equal(reopened.runId, undefined, "no run is offered to Save for steps it may not have run");
  });

  test("a run too long to keep whole still tells the card it ran, and the reply its files", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    script(TWO_AGENTS);
    const widgets: Widget[] = [];
    await runTurn("search the web for budget laptops and write up the three best", [], registry, sessionId, {
      onWidget: (w) => widgets.push(w),
    });
    const card = widgets[0]!;
    if (card.type !== "flow") return assert.fail("no plan card");
    await tick();
    // An edit that ran first, kept with its run.
    draftRan("run-edit");
    flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-edit",
      nodes: [...card.nodes, { id: "n3", abilityId: "read-email", prompt: "the deals in my inbox" }],
      edges: [...card.edges, { from: "n3", to: "n1" }],
      results: [
        { nodeId: "n3", status: "finished", reply: "Two deals." },
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md." },
      ],
      status: "succeeded",
      artifacts: [],
    });
    await tick();
    // Longer than a trace field holds: kept whole, it would be cut, and a
    // cut record does not parse at all.
    const long = card.nodes.map((n, i) => (i === 0 ? { ...n, prompt: "budget laptops ".repeat(2_000) } : n));
    draftRan("run-long");
    flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-long",
      nodes: long,
      edges: card.edges,
      results: [
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md." },
      ],
      status: "succeeded",
      artifacts: [{ type: "document", path: "assets/laptops.md" }],
    });
    const restored = store.conversationMessages(sessionId);
    const reopened = restored[1]!.flow as {
      ran?: string;
      runId?: string;
      nodes: Array<{ id: string; prompt?: string }>;
      edges: unknown;
    };
    assert.equal(reopened.ran, "succeeded");
    // Not the edit before it: that is not what ran last.
    assert.deepEqual(reopened.nodes.map((n) => n.prompt), card.nodes.map((n) => n.prompt), "the draft's steps");
    assert.deepEqual(reopened.edges, card.edges);
    assert.equal(reopened.runId, undefined, "and no run to adopt for them");
    assert.deepEqual(restored[3]!.artifacts, [{ type: "document", path: "assets/laptops.md" }]);
  });

  test("a reopened card offers its run to Save only while no automation holds it", async () => {
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    script(TWO_AGENTS);
    const widgets: Widget[] = [];
    await runTurn("search the web for budget laptops and write up the three best", [], registry, sessionId, {
      onWidget: (w) => widgets.push(w),
    });
    const card = widgets[0]!;
    if (card.type !== "flow") return assert.fail("no plan card");
    await tick();
    draftRan("run-to-save");
    flow.recordFlowOutcome({
      sessionId,
      flowId: card.id,
      runId: "run-to-save",
      nodes: card.nodes,
      edges: card.edges,
      results: [
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: "Saved laptops.md." },
      ],
      status: "succeeded",
      artifacts: [],
    });
    const reopened = () => store.conversationMessages(sessionId)[1]!.flow as { ran?: string; runId?: string };
    assert.equal(reopened().runId, "run-to-save");

    // Saved from the card, as the canvas saves: the automation takes the run.
    const saved = savePipeline({
      name: "Budget laptops, written up",
      nodes: card.nodes.map(({ id, abilityId, prompt }) => ({ id, abilityId, prompt })),
      edges: card.edges,
    });
    assert.equal(adoptRun("run-to-save", saved.id), true);
    // Reopened again, the card still ran, and has no run left to vouch for
    // a second automation.
    assert.equal(reopened().ran, "succeeded");
    assert.equal(reopened().runId, undefined);
  });

  test("the steps are numbered in the order they ran, not the order they were listed", () => {
    // A step put at the end of the list on the canvas and wired in first.
    const listed = [
      { id: "n1", abilityId: "web-search" },
      { id: "n2", abilityId: "create-document" },
      { id: "n3", abilityId: "read-email" },
    ];
    const long = "A finding. ".repeat(200);
    const text = flow.flowOutcome(
      listed,
      [
        { nodeId: "n3", status: "finished", reply: "Two deals." },
        { nodeId: "n1", status: "finished", reply: "Found three." },
        { nodeId: "n2", status: "finished", reply: `Saved laptops.md. ${long}` },
      ],
      "succeeded",
    );
    assert.match(text, /\*\*1\. Email\*\* \(mail\)\nTwo deals\.\n\n\*\*2\. Web search\*\* \(researcher\)\nFound three\.\n\n\*\*3\. Create document\*\* \(coder\)\nSaved laptops\.md\./);
    assert.ok(text.endsWith(long.trim()), "the step that ran last is the answer, given whole");

    // A run that ended before a step: what ran first, then what never did.
    const stopped = flow.flowOutcome(listed, [{ nodeId: "n3", status: "finished", reply: "Two deals." }], "cancelled");
    assert.match(stopped, /\*\*1\. Email\*\* \(mail\)\nTwo deals\.\n\n\*\*2\. Web search\*\* \(researcher\): not run\.\n\n\*\*3\. Create document\*\* \(coder\): not run\./);
  });

  test("the session a run works in is not a conversation: History and resume skip it", () => {
    const asked = store.startSession();
    store.logMessage(asked, "user", "search the web and write it up");
    store.logMessage(asked, "assistant", "Here is a plan.");
    // The run's own session, written to after the conversation: the newest
    // thing in the database, and the thing that used to be reopened.
    const working = store.startSession(asked);
    store.logMessage(working, "user", "Find budget laptops");
    store.logMessage(working, "assistant", "Found three.");

    const listed = store.listConversations(50).map((c) => c.id);
    assert.ok(listed.includes(asked));
    assert.ok(!listed.includes(working), "a run's working session is not listed, so it cannot be the one reopened");
    // Still there to be inspected, like any traced turn.
    assert.equal(store.conversationMessages(working).length, 2);
  });
});

describe("the card numbers its steps as the executor schedules them", () => {
  // Each graph passes the executor's own checks, so its order is the one a
  // run would take. The window cannot import the executor and has a copy.
  const graphs: Array<{ why: string; nodes: Array<{ id: string; abilityId: string; prompt: string }>; edges: Array<{ from: string; to: string }> }> = [
    {
      why: "a step added at the end of the list and wired in first",
      nodes: [
        { id: "n1", abilityId: "prompt", prompt: "a" },
        { id: "n2", abilityId: "library", prompt: "b" },
        { id: "n3", abilityId: "web-search", prompt: "c" },
      ],
      edges: [{ from: "n1", to: "n2" }, { from: "n3", to: "n1" }],
    },
    {
      why: "two steps feeding one",
      nodes: [
        { id: "a", abilityId: "web-search", prompt: "a" },
        { id: "b", abilityId: "read-email", prompt: "b" },
        { id: "c", abilityId: "prompt", prompt: "c" },
        { id: "d", abilityId: "send-email", prompt: "d" },
      ],
      edges: [{ from: "a", to: "c" }, { from: "b", to: "c" }, { from: "c", to: "d" }],
    },
    {
      why: "a step wired to nothing, listed last",
      nodes: [
        { id: "a", abilityId: "web-search", prompt: "a" },
        { id: "b", abilityId: "prompt", prompt: "b" },
        { id: "x", abilityId: "calendar", prompt: "x" },
      ],
      edges: [{ from: "a", to: "b" }],
    },
    {
      why: "a diamond listed backwards, its edges in no order",
      nodes: [
        { id: "d", abilityId: "send-email", prompt: "d" },
        { id: "c", abilityId: "prompt", prompt: "c" },
        { id: "b", abilityId: "library", prompt: "b" },
        { id: "a", abilityId: "web-search", prompt: "a" },
      ],
      edges: [{ from: "c", to: "d" }, { from: "a", to: "b" }, { from: "b", to: "c" }, { from: "a", to: "c" }],
    },
  ];

  for (const g of graphs) {
    test(g.why, () => {
      const valid = validatePipeline(g.nodes, g.edges);
      if (!valid.ok) return assert.fail(valid.reason);
      assert.deepEqual(runOrder(g.nodes, g.edges).map((n) => n.id), valid.order);
      // Running it again in that order runs it in that order.
      const again = validatePipeline(runOrder(g.nodes, g.edges), g.edges);
      assert.ok(again.ok && JSON.stringify(again.order) === JSON.stringify(valid.order));
    });
  }

  test("a graph the executor would refuse is still drawn whole", () => {
    const loop = [
      { id: "a", abilityId: "prompt", prompt: "a" },
      { id: "b", abilityId: "library", prompt: "b" },
      { id: "c", abilityId: "web-search", prompt: "c" },
    ];
    assert.deepEqual(
      runOrder(loop, [{ from: "a", to: "b" }, { from: "b", to: "a" }, { from: "x", to: "c" }]).map((n) => n.id),
      ["c", "a", "b"],
      "what could be scheduled, then the loop as listed; an edge to nothing is no edge",
    );
    const twice = [loop[0]!, { ...loop[1]!, id: "a" }];
    assert.equal(runOrder(twice, []), twice, "two steps with one id are left as they are");
  });
});
