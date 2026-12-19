import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
// Type-only: erased at compile time, so it cannot beat the env setup above.
import type { RunEvent } from "./pipelines.js";

const scratch = mkdtempSync(join(tmpdir(), "enio-pipelines-"));
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-such-mcp.json");
// The executor drives full turns with a scripted model; routing would spend
// the script on classification calls.
process.env.ENIO_ROUTING = "0";
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const pipelines = await import("./pipelines.js");
const abilities = await import("./abilities.js");
const specialists = await import("./specialists.js");
const { validatePipeline, extractArtifacts, composePipeline } = pipelines;

const node = (id: string, abilityId: string) => ({ id, abilityId, prompt: `do ${id}` });

test("validation: cycles, unknown abilities, port mismatches are refusals", () => {
  // Unknown ability.
  let v = validatePipeline([node("a", "no-such-ability")], []);
  assert.ok(!v.ok && /Unknown ability/.test(v.reason));

  // Future ability cannot run.
  v = validatePipeline([node("a", "create-image")], []);
  assert.ok(!v.ok && /not built yet/.test(v.reason));

  // Cycle.
  v = validatePipeline(
    [node("a", "web-search"), node("b", "create-document")],
    [
      { from: "a", to: "b" },
      { from: "b", to: "a" },
    ],
  );
  assert.ok(!v.ok && /accept|loop/i.test(v.reason));

  // Port mismatch: remember outputs text only... web-search accepts text, so
  // use a genuinely incompatible pair: screenshot (image/file out) -> remember
  // (text in only).
  v = validatePipeline(
    [node("s", "screenshot"), node("r", "remember")],
    [{ from: "s", to: "r" }],
  );
  assert.ok(!v.ok && /does not accept/.test(v.reason));
});

test("validation: a diamond resolves to a correct topological order", () => {
  const v = validatePipeline(
    [
      node("top", "web-search"),
      node("left", "create-document"),
      node("right", "file-search"),
      node("bottom", "create-document"),
    ],
    [
      { from: "top", to: "left" },
      { from: "top", to: "right" },
      { from: "left", to: "bottom" },
      { from: "right", to: "bottom" },
    ],
  );
  assert.ok(v.ok);
  const order = v.order;
  assert.equal(order[0], "top");
  assert.equal(order[3], "bottom");
});

test("artifact extraction is pinned to the tools' exact wording", () => {
  // These strings are VERBATIM from the tools. If fs.ts, desktop.ts or
  // email.ts reword their output, this failing loudly is the feature.
  assert.deepEqual(extractArtifacts("write_file", "Wrote 512 bytes to notes/report.md"), [
    { type: "document", path: "notes/report.md" },
  ]);
  // A write that replaced a file says where the old one went, on the same
  // line. That is not part of the path: read as one, the chip pointed at a
  // file that does not exist.
  assert.deepEqual(
    extractArtifacts(
      "write_file",
      "Wrote 48 bytes to src/app.js (previous version kept: stash/2026-11-26T10-00-00-app.js)",
    ),
    [{ type: "document", path: "src/app.js" }],
  );
  // A name with a bracket of its own is still the whole name: written
  // fresh, ending in one, and overwritten -- where the kept copy's name
  // carries the same bracket. Only the note the writer adds is cut.
  assert.deepEqual(extractArtifacts("write_file", "Wrote 9 bytes to notes (1).md"), [
    { type: "document", path: "notes (1).md" },
  ]);
  assert.deepEqual(extractArtifacts("write_file", "Wrote 9 bytes to draft (old)"), [
    { type: "document", path: "draft (old)" },
  ]);
  assert.deepEqual(
    extractArtifacts(
      "write_file",
      "Wrote 9 bytes to dir (v2)/notes (1).md (previous version kept: stash/2026-11-26T10-00-00-000-notes (1).md)",
    ),
    [{ type: "document", path: "dir (v2)/notes (1).md" }],
  );
  // edit_file speaks the same first line, so the canvas reloads on an edit
  // exactly as it does on a write.
  assert.deepEqual(
    extractArtifacts("edit_file", "Wrote 12 bytes to a/b.ts\nReplaced 1 passage at line 3."),
    [{ type: "document", path: "a/b.ts" }],
  );
  assert.deepEqual(
    extractArtifacts(
      "take_screenshot",
      "Screenshot saved to /Users/x/enio-workspace/screen-123.png\n\nA desktop with a browser open.",
    ),
    [{ type: "image", path: "/Users/x/enio-workspace/screen-123.png" }],
  );
  assert.deepEqual(
    extractArtifacts(
      "send_email",
      "Written, not sent.\nSaved to /Users/x/enio-workspace/draft-1.eml\n\nFrom: me@b.c\nTo: a@b.c\nSubject: Hi\n\nBody.",
    ),
    [{ type: "email_draft", path: "/Users/x/enio-workspace/draft-1.eml" }],
  );
  assert.deepEqual(extractArtifacts("propose_plan", "Proposed, not run. Steps:\n1. x"), [
    { type: "plan" },
  ]);
  // A screenshot may append a note about how it was captured; the path must
  // still be found, or a pipeline step would silently produce no artifact.
  assert.deepEqual(
    extractArtifacts(
      "take_screenshot",
      "Screenshot saved to /Users/x/enio-workspace/screen-9.png\n\n(Captured the whole screen — the frontmost window's bounds were unreadable.)\n\nA browser.",
    ),
    [{ type: "image", path: "/Users/x/enio-workspace/screen-9.png" }],
  );
  assert.deepEqual(extractArtifacts("read_file", "   1 | hello"), []);
});

test("examples: shipped files load; user example shadows by name", async () => {
  const loaded = pipelines.loadPipelineExamples();
  assert.ok(loaded.some((e) => e.name === "research-brief"));
  pipelines.saveExample({
    name: "research-brief",
    prompt: "my own version",
    nodes: [node("n1", "web-search")],
    edges: [],
  });
  const after = pipelines.loadPipelineExamples();
  const mine = after.filter((e) => e.name === "research-brief");
  assert.equal(mine.length, 1, "one name, one example");
  assert.equal(mine[0]!.prompt, "my own version");
});

test("a pipeline teaches the composer only after it has run successfully", async () => {
  const { getDb } = await import("./memory/db.js");
  const saved = pipelines.savePipeline({
    name: "teachable-flow",
    description: "gather the facts and write them up",
    nodes: [node("n1", "web-search"), node("n2", "create-document")],
    edges: [{ from: "n1", to: "n2" }],
  });

  // Saved but never run: not an example. An abandoned draft must not shape
  // how the next pipeline gets composed.
  assert.ok(!pipelines.loadPipelineExamples().some((e) => e.name === "teachable-flow"));
  assert.equal(pipelines.hasSuccessfulRun(saved.id), false);

  // A failed run does not vouch either.
  getDb()
    .prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES ('r-f', ?, 1, 2, 'failed')`,
    )
    .run(saved.id);
  assert.ok(!pipelines.loadPipelineExamples().some((e) => e.name === "teachable-flow"));

  // One green run flips it: the flow becomes few-shot, carrying the compose
  // prompt it was born from.
  getDb()
    .prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES ('r-s', ?, 3, 4, 'succeeded')`,
    )
    .run(saved.id);
  assert.equal(pipelines.hasSuccessfulRun(saved.id), true);
  const example = pipelines.loadPipelineExamples().find((e) => e.name === "teachable-flow");
  assert.ok(example, "a succeeded pipeline joins the composer library");
  assert.equal(example!.prompt, "gather the facts and write them up");
});

/** Scripted SSE model, the integration.test.ts idiom. */
function scriptModel(turns: Array<{ content?: string; toolCall?: { name: string; args: unknown } }>) {
  const queue = [...turns];
  globalThis.fetch = (async () => {
    const turn = queue.shift() ?? { content: "(exhausted)" };
    const frames: string[] = [];
    if (turn.toolCall) {
      frames.push(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: {
                      name: turn.toolCall.name,
                      arguments: JSON.stringify(turn.toolCall.args),
                    },
                  },
                ],
              },
            },
          ],
        })}\n\n`,
      );
    }
    if (turn.content) {
      frames.push(
        `data: ${JSON.stringify({ choices: [{ delta: { content: turn.content } }] })}\n\n`,
      );
    }
    frames.push("data: [DONE]\n\n");
    return new Response(frames.join(""), { status: 200 });
  }) as typeof fetch;
}

const originalFetch = globalThis.fetch;

test("composer: valid JSON composes; an invented ability is a refusal", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  try {
    scriptModel([
      {
        content:
          '{"nodes": [{"id": "n1", "ability": "web-search", "prompt": "find it"}, ' +
          '{"id": "n2", "ability": "create-document", "prompt": "write it up"}], ' +
          '"edges": [{"from": "n1", "to": "n2"}]}',
      },
    ]);
    const good = await composePipeline("research and write", registry, []);
    assert.ok(good.ok, good.reason);
    assert.equal(good.nodes!.length, 2);
    assert.equal(good.edges!.length, 1);

    scriptModel([
      { content: '{"nodes": [{"id": "n1", "ability": "summon-demons", "prompt": "x"}], "edges": []}' },
    ]);
    const bad = await composePipeline("do the thing", registry, []);
    assert.ok(!bad.ok, "an ability outside the closed list must be refused, never coerced");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an automation is revised by edits the model lists, and a step it does not list cannot change", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const current = {
    nodes: [
      { id: "n1", abilityId: "web-search", prompt: "find it", position: { x: 10, y: 20 }, note: "mine" },
      { id: "n2", abilityId: "create-document", prompt: "write it up", position: { x: 300, y: 20 } },
    ],
    edges: [{ from: "n1", to: "n2" }],
  };
  // What the model is shown, and what it is asked.
  const seen: string[] = [];
  const answer = (content: string) => {
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages: Array<{ role: string; content: string }> };
      seen.push(body.messages.map((m) => m.content).join("\n---\n"));
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
    }) as typeof fetch;
  };
  try {
    // One step edited, one added at the end. The step no edit names comes
    // back as the very object it was, canvas place and note with it.
    answer('{"changes": [{"op": "edit", "id": "n2", "prompt": "write it up in Portuguese"}, {"op": "add", "ability": "prompt", "prompt": "give me the three main points", "after": "n2"}]}');
    const out = await pipelines.revisePipeline(current, "write it in Portuguese and add the three main points", registry, []);
    assert.ok(out.ok, out.reason);
    assert.deepEqual(out.nodes, [
      { id: "n1", abilityId: "web-search", prompt: "find it", position: { x: 10, y: 20 }, note: "mine" },
      { id: "n2", abilityId: "create-document", prompt: "write it up in Portuguese", position: { x: 300, y: 20 } },
      { id: "n3", abilityId: "prompt", prompt: "give me the three main points" },
    ]);
    assert.equal(out.nodes![0], current.nodes[0], "not rewritten: the same step");
    assert.deepEqual(out.edges, [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }]);
    assert.match(seen.at(-1)!, /Steps: \[\{"id":"n1","ability":"web-search","prompt":"find it"\}/);
    assert.match(seen.at(-1)!, /Request: write it in Portuguese and add the three main points/);
    assert.match(seen.at(-1)!, /A step you do not list stays exactly as it is/);
    assert.doesNotMatch(seen.at(-1)!.split("Steps: ").at(-1)!, /position|"note"/, "where a step sits is not the model's to read or write");
    // Nothing was stored: the caller's graph is as it was.
    assert.equal(current.nodes.length, 2);
    assert.equal(current.nodes[1]!.prompt, "write it up");

    // Refused whole, never coerced: a step or an ability that is not
    // there, an edit that is no edit, every step removed, no JSON.
    answer('{"changes": [{"op": "edit", "id": "n9", "prompt": "x"}]}');
    const ghost = await pipelines.revisePipeline(current, "change step nine", registry, []);
    assert.ok(!ghost.ok && /named a step or an ability that does not exist/.test(ghost.reason ?? ""), ghost.reason);
    answer('{"changes": [{"op": "add", "ability": "summon-demons", "prompt": "x"}]}');
    assert.equal((await pipelines.revisePipeline(current, "do magic", registry, [])).ok, false);
    answer('{"changes": [{"op": "replace-all", "nodes": []}]}');
    assert.equal((await pipelines.revisePipeline(current, "start over", registry, [])).ok, false);
    answer('{"changes": [{"op": "remove", "id": "n1"}, {"op": "remove", "id": "n2"}]}');
    const emptied = await pipelines.revisePipeline(current, "remove everything", registry, []);
    assert.ok(!emptied.ok && /every step/.test(emptied.reason ?? ""));
    answer("I would rather not.");
    assert.equal((await pipelines.revisePipeline(current, "anything", registry, [])).ok, false);

    // A request these edits cannot do is said to be no change, with what
    // can be asked.
    for (const nothing of ['{"changes": []}', '{"changes": [{"op": "edit", "id": "n1", "prompt": "find it"}]}', '{"changes": [{"op": "edit", "id": "n1"}]}']) {
      answer(nothing);
      const out2 = await pipelines.revisePipeline(current, "make it nicer somehow", registry, []);
      assert.ok(!out2.ok && /did not come out as a change/.test(out2.reason ?? ""), nothing);
      assert.match(out2.reason ?? "", /whose account a step uses is set on the step itself/);
    }

    // An automation built by hand may be longer than the composer makes
    // them: a change that does not grow it is not refused for its size.
    const long = {
      nodes: Array.from({ length: 9 }, (_, i) => ({ id: `n${i + 1}`, abilityId: "prompt", prompt: `step ${i + 1}` })),
      edges: Array.from({ length: 8 }, (_, i) => ({ from: `n${i + 1}`, to: `n${i + 2}` })),
    };
    answer('{"changes": [{"op": "edit", "id": "n1", "prompt": "shorter"}]}');
    assert.equal((await pipelines.revisePipeline(long, "make step one shorter", registry, [])).ok, true);
    answer('{"changes": [{"op": "remove", "id": "n9"}]}');
    assert.equal((await pipelines.revisePipeline(long, "remove the last step", registry, [])).ok, true);
    answer('{"changes": [{"op": "add", "ability": "prompt", "prompt": "one more"}]}');
    const grown = await pipelines.revisePipeline(long, "add one more", registry, []);
    assert.ok(!grown.ok && /more than eight steps/.test(grown.reason ?? ""));
    // An answer in no shape that can be applied is said to be that, not
    // blamed on a step that does not exist.
    answer('{"changes": "edit n1"}');
    const shapeless = await pipelines.revisePipeline(current, "reword it", registry, []);
    assert.ok(!shapeless.ok && /did not come back in a form that can be applied/.test(shapeless.reason ?? ""), shapeless.reason);
    // Null where a place could be is no place, as the model writes it.
    answer('{"changes": [{"op": "add", "ability": "prompt", "prompt": "three points", "after": null, "before": null}]}');
    assert.equal((await pipelines.revisePipeline(current, "add the three main points", registry, [])).ok, true);

    const asked = seen.length;
    // Whose account a step uses cannot be set by asking: said without a
    // model round, with where it is set.
    for (const text of ["use my work account", "send it from Enio's account instead", "switch accounts"]) {
      const refused = await pipelines.revisePipeline(current, text, registry, []);
      assert.ok(!refused.ok && /choose from its Account menu/.test(refused.reason ?? ""), text);
    }
    assert.equal(seen.length, asked, "none reached the model");
    // A request that only mentions an account is an ordinary request.
    answer('{"changes": [{"op": "add", "ability": "prompt", "prompt": "check the balance"}]}');
    assert.equal((await pipelines.revisePipeline(current, "add a step that checks my bank account balance", registry, [])).ok, true);
    answer('{"changes": [{"op": "add", "ability": "prompt", "prompt": "tell the accountant"}]}');
    assert.equal((await pipelines.revisePipeline(current, "add a note for my accountant", registry, [])).ok, true);
    const asked2 = seen.length;
    assert.deepEqual(await pipelines.revisePipeline(current, "   ", registry, []), { ok: false, reason: "Say what to change." });
    assert.equal((await pipelines.revisePipeline({ nodes: [], edges: [] }, "add a step", registry, [])).ok, false);
    assert.equal(seen.length, asked2, "neither reached the model");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("edits applied to an automation: the wiring follows the step, and nothing else moves", () => {
  const n = (id: string, abilityId: string, prompt: string, extra: Record<string, unknown> = {}) => ({ id, abilityId, prompt, ...extra });
  const chain = {
    nodes: [n("n1", "web-search", "find it"), n("n2", "prompt", "summarise", { note: "keep" }), n("n3", "create-document", "write it", { account: "user" })],
    edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }],
  };
  const apply = (changes: Parameters<typeof pipelines.applyChanges>[1], from = chain) => {
    const out = pipelines.applyChanges(from, changes);
    assert.ok(out.ok, JSON.stringify(out));
    return { ids: out.nodes.map((x) => x.id), edges: out.edges.map((e) => `${e.from}>${e.to}`), nodes: out.nodes };
  };

  // Nothing listed: nothing changed, and the very same steps.
  const none = apply([]);
  assert.deepEqual(none.nodes, chain.nodes);
  assert.equal(none.nodes[1], chain.nodes[1]);

  // An edit that says what the step already says is no edit: the same step.
  assert.equal(apply([{ op: "edit", id: "n1", prompt: "find it" }]).nodes[0], chain.nodes[0]);

  // An edit touches one step and no wire.
  const edited = apply([{ op: "edit", id: "n1", prompt: "find chili" }]);
  assert.deepEqual(edited.edges, ["n1>n2", "n2>n3"]);
  assert.equal(edited.nodes[0]!.prompt, "find chili");
  assert.equal(edited.nodes[1], chain.nodes[1]);
  assert.equal(edited.nodes[2], chain.nodes[2]);

  // Added at the end, with no place named: after the last step.
  assert.deepEqual(apply([{ op: "add", ability: "prompt", prompt: "three points" }]), {
    ids: ["n1", "n2", "n3", "n4"],
    edges: ["n1>n2", "n2>n3", "n3>n4"],
    nodes: [...chain.nodes, n("n4", "prompt", "three points")],
  });
  // After a step in the middle: it takes that step's place in front of what it fed.
  const mid = apply([{ op: "add", ability: "prompt", prompt: "pick the best", after: "n1" }]);
  assert.deepEqual([mid.ids, mid.edges], [["n1", "n4", "n2", "n3"], ["n2>n3", "n4>n2", "n1>n4"]]);
  // Before a step: it takes that step's place behind what fed it.
  const front = apply([{ op: "add", ability: "prompt", prompt: "pick the best", before: "n3" }]);
  assert.deepEqual([front.ids, front.edges.sort()], [["n1", "n2", "n4", "n3"], ["n1>n2", "n2>n4", "n4>n3"]]);
  // Before the first step: nothing feeds it, so it only feeds.
  const first = apply([{ op: "add", ability: "prompt", prompt: "ask which cuisine", before: "n1" }]);
  assert.deepEqual(first.ids, ["n4", "n1", "n2", "n3"]);
  assert.ok(first.edges.includes("n1>n2") && first.edges.includes("n2>n3"));

  // Removed from the middle: its neighbours are joined across the gap,
  // and the ids of what is left do not move.
  const cut = apply([{ op: "remove", id: "n2" }]);
  assert.deepEqual([cut.ids, cut.edges], [["n1", "n3"], ["n1>n3"]]);
  assert.equal(cut.nodes[1], chain.nodes[2], "the step that stayed kept its account and everything else");
  // The first step removed: what is left is left as it was.
  assert.deepEqual(apply([{ op: "remove", id: "n1" }]).ids, ["n2", "n3"]);

  // Another ability under the same id is another step: the account it
  // was set to does not come with it, and a wire that no longer fits goes.
  const swapped = apply([{ op: "edit", id: "n3", ability: "prompt", prompt: "just say it" }]);
  assert.deepEqual(swapped.nodes[2], n("n3", "prompt", "just say it"));
  assert.deepEqual(swapped.edges, ["n1>n2", "n2>n3"]);

  // A connection is made only where the earlier step produces something
  // the later one takes. A document does not feed a web search, so that
  // step is added and left unwired for the person to place -- never wired
  // wrongly, which a hand-drawn connection would also be refused.
  const unfit = apply([{ op: "add", ability: "web-search", prompt: "look it up", after: "n3" }]);
  assert.deepEqual([unfit.ids, unfit.edges], [["n1", "n2", "n3", "n4"], ["n1>n2", "n2>n3"]]);
  // Removing the step between two that do not fit each other joins nothing.
  const gap = apply([{ op: "remove", id: "n2" }], {
    nodes: [n("n1", "create-document", "write"), n("n2", "prompt", "shorten"), n("n3", "web-search", "check it")],
    edges: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }],
  });
  assert.deepEqual([gap.ids, gap.edges], [["n1", "n3"], []]);

  // Two steps both asked for after the same step come out in the order
  // they were asked for, as a chain. Placed one by one behind that step
  // they came out reversed.
  const two = apply([
    { op: "add", ability: "prompt", prompt: "translate it", after: "n3" },
    { op: "add", ability: "prompt", prompt: "shorten it", after: "n3" },
  ]);
  assert.deepEqual(two.nodes.slice(3).map((x) => x.prompt), ["translate it", "shorten it"]);
  assert.deepEqual(two.edges, ["n1>n2", "n2>n3", "n3>n4", "n4>n5"]);
  // The same thing said by naming the step added a line above.
  const named = apply([
    { op: "add", ability: "prompt", prompt: "translate it", after: "n3" },
    { op: "add", ability: "prompt", prompt: "shorten it", after: "n4" },
  ]);
  assert.deepEqual([named.ids, named.edges], [["n1", "n2", "n3", "n4", "n5"], ["n1>n2", "n2>n3", "n3>n4", "n4>n5"]]);
  // A place that names no step, here or added above, is not guessed at.
  const lost = pipelines.applyChanges(chain, [{ op: "add", ability: "prompt", prompt: "x", after: "n9" }]);
  assert.ok(!lost.ok && /next to "n9", which is not a step here/.test(lost.reason));

  // Several at once, in order; an edit to a step removed a moment ago is nothing.
  const many = apply([
    { op: "remove", id: "n2" },
    { op: "edit", id: "n2", prompt: "gone" },
    { op: "edit", id: "n1", prompt: "find chili" },
    { op: "add", ability: "prompt", prompt: "three points" },
  ]);
  assert.deepEqual([many.ids, many.edges], [["n1", "n3", "n4"], ["n1>n3", "n3>n4"]]);
  // A new id never collides with one that is there.
  const taken = apply([{ op: "add", ability: "prompt", prompt: "x" }], { nodes: [n("n1", "prompt", "a"), n("n3", "prompt", "b")], edges: [] });
  assert.deepEqual(taken.ids.length, new Set(taken.ids).size);
  // The caller's automation is never written to.
  assert.deepEqual(chain.nodes.map((x) => x.id), ["n1", "n2", "n3"]);
  assert.equal(chain.edges.length, 2);
});

test("executor: a two-node chain hands node 1's document to node 2, with the right specialists", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const { writeFileSync } = await import("node:fs");
  const registry = await buildRegistry();

  writeFileSync(join(scratch, "workspace", "seed.md"), "seed");

  const pipeline = pipelines.savePipeline({
    name: "chain-test",
    nodes: [
      { id: "n1", abilityId: "create-document", prompt: "write the report" },
      { id: "n2", abilityId: "create-document", prompt: "extend the report" },
    ],
    edges: [{ from: "n1", to: "n2" }],
  });

  try {
    // Each node's model calls write_file (a REAL tool run against the
    // scratch workspace), then answers. A document step that only answers
    // has not made its document (the test after the next one).
    scriptModel([
      { toolCall: { name: "write_file", args: { path: "report.md", content: "hello world" } } },
      { content: "Report written." },
      { toolCall: { name: "write_file", args: { path: "report-2.md", content: "hello again" } } },
      { content: "Extended the report." },
    ]);

    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(pipeline, registry, (e) => events.push(e));
    assert.equal(outcome.status, "succeeded");

    const finished = events.filter((e) => e.type === "node_finished");
    assert.equal(finished.length, 2);
    const first = finished[0] as Extract<RunEvent, { type: "node_finished" }>;
    const doc = first.artifacts.find((a: { type: string; path?: string }) => a.type === "document");
    assert.ok(doc?.path, "node 1's write_file surfaced as a document artifact");
    // In the run's asset: one dated folder for everything its steps make.
    assert.match(doc!.path!, /^assets\/\d{4}-\d{2}-\d{2}-\d{4}-report\/report\.md$/);
    // And the file really exists -- the tool ran for real.
    const { existsSync, readFileSync } = await import("node:fs");
    assert.ok(existsSync(join(scratch, "workspace", doc!.path!)));
    // It says what made it: the automation, by name, with no conversation.
    const origin = JSON.parse(
      readFileSync(join(scratch, "workspace", doc!.path!, "..", ".asset.json"), "utf8"),
    ) as { source: string; automation: string; conversationId: string | null; agents: string[] };
    assert.equal(origin.source, "automation");
    assert.equal(origin.automation, "chain-test");
    assert.equal(origin.conversationId, null);
    assert.deepEqual(origin.agents, ["coder"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a failed node skips its downstream and persists partial results", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();

  const pipeline = pipelines.savePipeline({
    name: "fail-test",
    nodes: [
      { id: "a", abilityId: "create-document", prompt: "first" },
      { id: "b", abilityId: "create-document", prompt: "second" },
    ],
    edges: [{ from: "a", to: "b" }],
  });

  try {
    // The model server "goes away" for node a: fetch rejects.
    globalThis.fetch = (async () => {
      throw new Error("model server unreachable");
    }) as typeof fetch;

    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(pipeline, registry, (e) => events.push(e));
    assert.equal(outcome.status, "failed");
    assert.ok(events.some((e) => e.type === "node_failed" && e.nodeId === "a"));
    assert.ok(events.some((e) => e.type === "node_skipped" && e.nodeId === "b"));

    const { getDb } = await import("./memory/db.js");
    const row = getDb()
      .prepare(`SELECT status, node_results FROM pipeline_runs WHERE id = ?`)
      .get(outcome.runId) as { status: string; node_results: string };
    assert.equal(row.status, "failed");
    const results = JSON.parse(row.node_results) as Array<{ nodeId: string; status: string }>;
    assert.equal(results.find((r) => r.nodeId === "b")?.status, "skipped");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/** A scripted model that also keeps what each request asked of it. */
function recordingModel(turns: Array<{ content?: string; toolCall?: { name: string; args: unknown } }>, during?: (n: number) => void) {
  const asked: Array<{ last: string; system: string; tools: string[] }> = [];
  const queue = [...turns];
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    // Only the model's own requests are scripted: a remembered fact asks
    // for an embedding through the same fetch, and took a scripted turn.
    if (!/chat\/completions/.test(String(url))) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ role: string; content: unknown }>;
      tools?: Array<{ function: { name: string } }>;
    };
    const messages = body.messages ?? [];
    asked.push({
      last: String(messages.filter((m) => m.role === "user").at(-1)?.content ?? ""),
      system: String(messages.find((m) => m.role === "system")?.content ?? ""),
      tools: (body.tools ?? []).map((t) => t.function.name),
    });
    during?.(asked.length);
    const turn = queue.shift() ?? { content: "(exhausted)" };
    const frames: string[] = [];
    if (turn.toolCall) {
      frames.push(
        `data: ${JSON.stringify({
          choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: turn.toolCall.name, arguments: JSON.stringify(turn.toolCall.args) } }] } }],
        })}\n\n`,
      );
    }
    if (turn.content) frames.push(`data: ${JSON.stringify({ choices: [{ delta: { content: turn.content } }] })}\n\n`);
    frames.push("data: [DONE]\n\n");
    return new Response(frames.join(""), { status: 200 });
  }) as typeof fetch;
  return asked;
}

test("executor: a step that calls none of its own tools is asked once more, then fails and says what it said", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const draft = (prompt: string, then?: string) => ({
    id: `work-${Math.random().toString(36).slice(2)}`,
    name: "(draft)",
    description: "",
    nodes: [
      { id: "n1", abilityId: "remember", prompt },
      ...(then ? [{ id: "n2", abilityId: "prompt", prompt: then }] : []),
    ],
    edges: then ? [{ from: "n1", to: "n2" }] : [],
    createdAt: Date.now(),
    lastRunAt: null,
  });
  try {
    // The reply that was a green step: the call written out as a sentence.
    let asked = recordingModel([
      { content: 'Set preference to "Answer concisely"' },
      { content: "Would you like me to save that?" },
    ]);
    let events: RunEvent[] = [];
    let outcome = await pipelines.runPipeline(draft("Remember that I prefer short answers", "Say it back"), registry, (e) => events.push(e));
    assert.equal(outcome.status, "failed");
    const failed = events.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>;
    assert.equal(failed.error, 'The step ended and nothing was saved. It said: "Would you like me to save that?"');
    // Nothing downstream runs on a step that did not happen.
    assert.ok(events.some((e) => e.type === "node_skipped" && e.nodeId === "n2"));
    // Asked twice, the second time with the two facts it lacked.
    assert.equal(asked.length, 2);
    assert.doesNotMatch(asked[0]!.last, /has run once already/);
    assert.match(asked[1]!.last, /^Remember that I prefer short answers\n\n\(Today is [^)]+\)\n\n\(This is one step of an automation, and it has run once already: nothing was saved\. Nobody is here to answer/);
    assert.match(asked[1]!.last, /Call remember or set_preference now/);
    // Not shown its own first reply: a clean second turn.
    assert.doesNotMatch(JSON.stringify(asked[1]), /Set preference to/);
    // And the trace holds the step's own words, not what it was told the
    // second time: that text was once recorded as a question nobody answered.
    const { getDb } = await import("./memory/db.js");
    const logged = getDb().prepare("SELECT content FROM messages WHERE role = 'user' AND content LIKE 'Remember that I prefer%'").all() as Array<{ content: string }>;
    assert.ok(logged.length >= 2 && logged.every((m) => m.content === "Remember that I prefer short answers"), JSON.stringify(logged));

    // The second asking is enough when it makes the call.
    asked = recordingModel([
      { content: "Noted!" },
      { toolCall: { name: "remember", args: { fact: "The user prefers short answers" } } },
      { content: "Saved." },
    ]);
    events = [];
    outcome = await pipelines.runPipeline(draft("Remember that I prefer short answers"), registry, (e) => events.push(e));
    assert.equal(outcome.status, "succeeded");
    assert.equal((events.find((e) => e.type === "node_finished") as Extract<RunEvent, { type: "node_finished" }>).reply, "Saved.");

    // And a step that does its work the first time is asked once.
    asked = recordingModel([
      { toolCall: { name: "remember", args: { fact: "The team demo is every Thursday" } } },
      { content: "Saved." },
    ]);
    outcome = await pipelines.runPipeline(draft("Remember that my team demo is every Thursday"), registry, () => {});
    assert.equal(outcome.status, "succeeded");
    assert.equal(asked.length, 2);
    assert.ok(asked.every((a) => !/has run once already/.test(a.last)));

    // A step whose reply IS its work is never held to a call.
    recordingModel([{ content: "Three names." }]);
    const plain = { ...draft("x"), nodes: [{ id: "n1", abilityId: "prompt", prompt: "Write three names for a bakery" }] };
    assert.equal((await pipelines.runPipeline(plain, registry, () => {})).status, "succeeded");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a step is told nobody can answer, and a step that only asks is not handed the tools that write", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const code = (prompt: string) => ({
    id: `code-${Math.random().toString(36).slice(2)}`,
    name: "(draft)",
    description: "",
    nodes: [{ id: "n1", abilityId: "develop-app", prompt }],
    edges: [],
    createdAt: Date.now(),
    lastRunAt: null,
  });
  try {
    let asked = recordingModel([{ toolCall: { name: "search_code", args: { query: "test" } } }, { content: "They pass." }]);
    await pipelines.runPipeline(code("Run my project's tests and explain any failure"), registry, () => {});
    assert.ok(asked[0]!.tools.includes("run_command") && asked[0]!.tools.includes("read_file"));
    assert.ok(!asked[0]!.tools.includes("write_file") && !asked[0]!.tools.includes("edit_file"), asked[0]!.tools.join(","));
    assert.match(asked[0]!.system, /This turn is one step of an automation the user set up, and nobody is reading along\./);

    // Asked for a change, it holds them as it always did.
    asked = recordingModel([{ toolCall: { name: "search_code", args: { query: "test" } } }, { content: "Fixed." }]);
    await pipelines.runPipeline(code("Fix the failing test in my project"), registry, () => {});
    assert.ok(asked[0]!.tools.includes("write_file") && asked[0]!.tools.includes("edit_file"));

    // A withheld tool cannot be reached by naming it anyway.
    asked = recordingModel([
      { toolCall: { name: "write_file", args: { path: "sneaked.md", content: "x" } } },
      { toolCall: { name: "search_code", args: { query: "test" } } },
      { content: "Done." },
    ]);
    await pipelines.runPipeline(code("Explain how the tests in my project are run"), registry, () => {});
    const { existsSync } = await import("node:fs");
    assert.ok(!existsSync(join(scratch, "workspace", "sneaked.md")));

    // A conversation is not told any of it.
    const { runTurn } = await import("./agent.js");
    const { startSession } = await import("./memory/store.js");
    asked = recordingModel([{ content: "Hello." }]);
    await runTurn("Run my project's tests and explain any failure", [], registry, startSession(), {}, { specialist: "coder" });
    assert.ok(asked[0]!.tools.includes("write_file"));
    assert.doesNotMatch(asked[0]!.system, /one step of an automation/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a plan proposed inside a run fails the step and is discarded", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const { getDb } = await import("./memory/db.js");
  const { proposePlan, getPlan, listPendingPlans } = await import("./plans.js");
  const registry = await buildRegistry();
  let planId = "";
  try {
    // What propose_plan leaves behind, written while the step's turn is
    // running and under the run's own session: desktop control is off in
    // this suite, so the tool itself is not there to write it.
    recordingModel([{ content: "Here is what I would do." }], () => {
      const session = (getDb().prepare("SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
      planId = proposePlan({ sessionId: session, summary: "Create a note", kind: "applescript", steps: [{ summary: "new note", script: "-- never run" }] }).id;
    });
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      { id: "plan-in-step", name: "(draft)", description: "", nodes: [{ id: "n1", abilityId: "prompt", prompt: "Create a note with my grocery list" }], edges: [], createdAt: Date.now(), lastRunAt: null },
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "failed");
    const failed = events.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>;
    assert.match(failed.error, /^This step wrote a plan for this computer, and a plan runs only after you approve it\. An automation has nowhere to ask, so nothing ran and the plan was discarded\./);
    // Not left waiting for a card no window will draw.
    assert.equal(getPlan(planId)?.status, "declined");
    assert.ok(!listPendingPlans().some((p) => p.id === planId));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("what a step has to call, and what it is not given, are read off its words", () => {
  const { getAbility } = abilities;
  const work = (id: string, prompt: string) => pipelines.stepWork(getAbility(id)!, prompt).map((w) => w.undone);
  const withheld = (id: string, prompt: string) => pipelines.stepWithheld(getAbility(id)!, prompt);

  // A calendar step is done by a reading unless it asks for an addition.
  assert.deepEqual(work("calendar", "What's on my calendar this week?"), ["the calendar and the todos were not read"]);
  for (const adds of [
    "Add lunch with Ana on Friday at noon, with a Meet link",
    "Add finish the deck to my todos for tomorrow",
    "Schedule a call with Tom on Monday at 10",
    "please book the dentist for Tuesday 9am",
    "Can you put the demo on my calendar for Thursday?",
    "Create an event for the launch on the 12th",
    "Set up a meeting with the team tomorrow at 3",
  ]) {
    assert.ok(pipelines.asksForAddition(adds), adds);
    assert.equal(work("calendar", adds)[0], "nothing was added", adds);
  }
  // The same verbs meaning something else, and things a calendar step makes
  // that are not on the calendar.
  for (const not of [
    "Add up the hours of meetings this week",
    "Put together an agenda from this week's events",
    "Schedule for next week, as a list",
    "Create a summary of my week",
    "Make a list of everything due tomorrow",
    "What did I add yesterday?",
    "Tell me whether I can add a lunch on Friday",
  ]) {
    assert.ok(!pipelines.asksForAddition(not), not);
  }

  // A mail step that asks for a message has to write one.
  assert.deepEqual(work("read-email", "Did anything important arrive today?"), ["the mailbox was not read"]);
  // The narrower work first: it is what the second run and the failure name.
  assert.equal(work("read-email", "Send Ana a note that the draft is ready")[0], "no message was written");
  assert.deepEqual(work("send-email", "the team with a summary"), ["no message was written"]);

  // A Code step is held to a call when it asks for something done or names
  // something in the project; handed another step's result to explain, it
  // is not.
  assert.equal(work("develop-app", "Read my project and describe how it is structured").length, 1);
  assert.deepEqual(work("develop-app", "Fix the failing test in my project").at(-1), "nothing in the project was changed");
  assert.equal(work("develop-app", "Describe how the tests are organised").length, 1);
  assert.equal(work("develop-app", "Explain what the step before this found").length, 0);

  // Steps whose reply is their work.
  assert.deepEqual(work("prompt", "Write three names"), []);
  assert.deepEqual(work("ask-bigger-model", "write a 5,000-word strategy memo from my notes"), []);

  // The tools that write: kept from a Code step that only asks, and from
  // every search.
  for (const reads of [
    "Run my project's tests and explain any failure",
    "Read my project and describe how it is structured",
    "What does src/login.js do?",
    "Can you check whether the tests pass?",
    "List the TODO comments",
  ]) {
    assert.deepEqual(withheld("develop-app", reads), ["write_file", "edit_file"], reads);
  }
  for (const changes of [
    "Fix the failing test in my project",
    "Run the tests and fix what fails",
    "Check the config and bump the version",
    "Read the README and add an install section",
    "Write a script that prints the totals",
    "Run the linter with --fix",
    "Run the tests until they pass",
    "Serve this page locally so I can look at it",
    "Turn these results into a CSV file",
  ]) {
    assert.deepEqual(withheld("develop-app", changes), [], changes);
  }
  assert.deepEqual(withheld("file-search", "Fix every TODO you find"), ["write_file", "edit_file"]);

  // A computer step opens an app when that is what it asks, and is not
  // handed open_app otherwise.
  assert.deepEqual(work("control-mac", "Open Spotify"), ["no app was opened"]);
  assert.deepEqual(withheld("control-mac", "Open Spotify"), []);
  assert.deepEqual(work("control-mac", "Create a note with my grocery list"), ["nothing on this computer was read, and no saved script was run"]);
  assert.deepEqual(withheld("control-mac", "Create a note with my grocery list"), ["open_app"]);
  assert.deepEqual(withheld("control-mac", "What is on my calendar today?"), ["open_app"]);
  assert.deepEqual(withheld("create-document", "Describe the project"), []);

  // Every tool a step is held to is one its agent holds: a name that
  // drifted would make the step impossible to finish.
  for (const ability of abilities.ABILITIES) {
    // The step in an app is the keeper's, which is in no fixed list;
    // app-step.test.ts holds its tools to the keeper's own.
    if (abilities.APP_NAMING_STEPS.includes(ability.id)) continue;
    const held = new Set(specialists.SPECIALISTS.find((sp) => sp.name === ability.specialist)?.tools ?? []);
    // Withheld-when-unconfigured tools are still the agent's by name; two
    // are the researcher's on some installs only.
    for (const w of ability.work ?? []) {
      for (const t of w.tools) {
        assert.ok(held.has(t) || ["web_fetch_rendered", "find_file", "take_screenshot"].includes(t), `${ability.id}: ${t} is not a tool of ${ability.specialist}`);
      }
    }
    for (const t of [ability.withholds ?? []].flat().flatMap((w) => w.tools)) assert.ok(held.has(t), `${ability.id} withholds ${t}`);
  }
});

test("a step's report loses the offer it ends on, and nothing else", () => {
  const cut = pipelines.withoutOffer;
  // The endings the steps gave when run on the model.
  assert.equal(
    cut("The most urgent one appears to be Marta's request. Would you like me to draft a response to any of these?"),
    "The most urgent one appears to be Marta's request.",
  );
  assert.equal(
    cut("- **30 November**: Dentist\n- **1 December**: Quarterly planning\n\nLet me know if you'd like to adjust or add anything!"),
    "- **30 November**: Dentist\n- **1 December**: Quarterly planning",
  );
  assert.equal(
    cut("Check the implementation in `src/total.js`.\n\nIf you'd like, I can help you locate and fix the issue in `src/total.js`. Would you like me to proceed?"),
    "Check the implementation in `src/total.js`.",
  );
  assert.equal(cut("Got it — your team demo is every Thursday. Let me know if you'd like to set a reminder or check anything related to it."), "Got it — your team demo is every Thursday.");
  // A question that is the content, and an offer that is not at the end.
  assert.equal(cut("Which of the three names fits a bakery best?"), "Which of the three names fits a bakery best?");
  assert.equal(cut("Would you like fries with that? is the line the page opens with."), "Would you like fries with that? is the line the page opens with.");
  assert.equal(cut("Let me know is the name of the file.\nIt has three lines."), "Let me know is the name of the file.\nIt has three lines.");
  // A reply that is nothing but the offer is left whole: the step's work
  // is judged on what it called, and its failure quotes what it said.
  assert.equal(cut("Would you like to confirm the lunch with Ana?"), "Would you like to confirm the lunch with Ana?");
  assert.equal(cut("Done."), "Done.");
});

test("run_pipeline: selection from the vouched list, and never from inside a run", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const { getDb } = await import("./memory/db.js");
  const registry = await buildRegistry();
  const tool = registry.byName.get("run_pipeline")!;
  assert.ok(tool, "run_pipeline is registered");

  // Vouched target: one node, one green run on record.
  const target = pipelines.savePipeline({
    name: "vouched-target",
    nodes: [node("n1", "prompt")],
    edges: [],
  });
  getDb()
    .prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES ('rv', ?, 1, 2, 'succeeded')`,
    )
    .run(target.id);

  // Unvouched: saved, never run.
  pipelines.savePipeline({ name: "never-ran", nodes: [node("n1", "prompt")], edges: [] });

  // Unknown and unvouched names are refusals that teach the closed list.
  let out = String(await tool.run({ name: "no-such-flow" }));
  assert.match(out, /No pipeline named/);
  assert.match(out, /vouched-target/, "the refusal lists what IS eligible");
  out = String(await tool.run({ name: "never-ran" }));
  assert.match(out, /No pipeline named/, "an unvouched pipeline is not selectable");

  // A vouched one runs (scripted model answers the single prompt node).
  scriptModel([{ content: "Step handled." }]);
  out = String(await tool.run({ name: "vouched-target" }));
  globalThis.fetch = originalFetch;
  assert.match(out, /"vouched-target" finished/);
  assert.match(out, /Step handled/);

  // Recursion: a pipeline whose node tries to start another pipeline is
  // refused by the tool itself -- compounding hand-offs wearing a different
  // hat. The node's own turn still completes.
  const outer = pipelines.savePipeline({
    name: "outer-flow",
    nodes: [{ id: "n1", abilityId: "prompt", prompt: "start the other one" }],
    edges: [],
  });
  scriptModel([
    { toolCall: { name: "run_pipeline", args: { name: "vouched-target" } } },
    { content: "Could not chain." },
  ]);
  const events: RunEvent[] = [];
  await pipelines.runPipeline(outer, registry, (e) => events.push(e));
  globalThis.fetch = originalFetch;
  const finished = events.find((e) => e.type === "node_finished") as
    | Extract<RunEvent, { type: "node_finished" }>
    | undefined;
  assert.ok(finished, "the outer node still completes");
  // The refusal reached the model as the tool result; the trace of this run
  // must show no second pipeline run started.
  // Two runs on record: the seeded one and the tool-driven one above. The
  // recursion attempt must not have added a third.
  const runs = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM pipeline_runs WHERE pipeline_id = ?`)
    .get(target.id) as { n: number };
  assert.equal(runs.n, 2, "the recursion attempt started no run");
});

test("suggested drafts: mapping is a lookup, duplicates collapse, junk drops", () => {
  // The canonical research turn: search, fetch, write. Fetch collapses into
  // the search step (same ability), leaving a two-step chain.
  let draft = pipelines.draftFromToolSequence(
    "look things up and write them down",
    "ran 4 times",
    ["web_search", "web_fetch", "write_file"],
    "research MLX quantization and write a summary",
  );
  assert.ok(draft);
  assert.deepEqual(
    draft!.nodes.map((n) => n.abilityId),
    ["web-search", "create-document"],
  );
  // The first step carries what was actually asked; edges are a linear chain.
  assert.equal(draft!.nodes[0]!.prompt, "research MLX quantization and write a summary");
  assert.deepEqual(draft!.edges, [{ from: "n1", to: "n2" }]);

  // Unmapped tools drop out; if fewer than two steps survive there is no
  // chain to suggest.
  assert.equal(
    pipelines.draftFromToolSequence("t", "r", ["current_time", "weather", "web_search"]),
    null,
  );

  // Three reads are one file-search step, not three.
  draft = pipelines.draftFromToolSequence("t", "r", [
    "read_file",
    "read_file",
    "list_dir",
    "write_file",
  ]);
  assert.deepEqual(
    draft!.nodes.map((n) => n.abilityId),
    ["file-search", "create-document"],
  );

  // A chain the validator would refuse (screenshot -> remember: no shared
  // port) must not be offered as a draft.
  assert.equal(pipelines.draftFromToolSequence("t", "r", ["take_screenshot", "remember"]), null);
});

test("same-name save updates; renaming onto a taken name is refused", () => {
  const first = pipelines.savePipeline({
    name: "one-name",
    nodes: [node("n1", "prompt")],
    edges: [],
  });
  // No id, same name: the user means the same pipeline. Before this rule
  // every re-save quietly minted another row and by-name lookups became
  // first-match lotteries.
  const again = pipelines.savePipeline({
    name: "one-name",
    nodes: [node("n1", "prompt"), node("n2", "prompt")],
    edges: [{ from: "n1", to: "n2" }],
  });
  assert.equal(again.id, first.id);
  assert.equal(pipelines.listPipelines().filter((p) => p.name === "one-name").length, 1);
  assert.equal(again.nodes.length, 2);

  const other = pipelines.savePipeline({ name: "other-name", nodes: [node("n1", "prompt")], edges: [] });
  assert.throws(
    () => pipelines.savePipeline({ id: other.id, name: "one-name", nodes: other.nodes, edges: [] }),
    /already exists/,
  );
});

test("a running pipeline can be stopped; the run is cancelled, never vouched", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const stoppable = pipelines.savePipeline({
    name: "stoppable-flow",
    nodes: [
      { id: "n1", abilityId: "prompt", prompt: "first" },
      { id: "n2", abilityId: "prompt", prompt: "second" },
    ],
    edges: [{ from: "n1", to: "n2" }],
  });

  // Nothing running yet: a stop is a clean refusal, not a queued intent.
  assert.equal(pipelines.stopPipeline(stoppable.id), false);

  scriptModel([{ content: "step one done" }, { content: "should never stream" }]);
  const events: RunEvent[] = [];
  const result = await pipelines.runPipeline(stoppable, registry, (e) => {
    events.push(e);
    // The user presses Stop while the first node is working.
    if (e.type === "node_started" && e.nodeId === "n1") {
      assert.equal(pipelines.stopPipeline(stoppable.id), true);
    }
  });
  globalThis.fetch = originalFetch;

  assert.equal(result.status, "cancelled");
  assert.ok(events.some((e) => e.type === "node_skipped" && e.nodeId === "n2"));
  assert.equal(pipelines.hasSuccessfulRun(stoppable.id), false, "a stopped run vouches nothing");
});

test("saving after a draft run adopts it, so the pipeline is born vouched", async () => {
  const { getDb } = await import("./memory/db.js");
  // A draft run: pipeline_id points at an ephemeral id no pipelines row has.
  getDb()
    .prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status)
       VALUES ('draft-run', 'ephemeral-draft-id', 1, 2, 'succeeded')`,
    )
    .run();
  const saved = pipelines.savePipeline({ name: "born-vouched", nodes: [node("n1", "prompt")], edges: [] });
  assert.equal(pipelines.hasSuccessfulRun(saved.id), false);
  assert.equal(pipelines.adoptRun("draft-run", saved.id), true);
  assert.equal(pipelines.hasSuccessfulRun(saved.id), true);
  // A run that already belongs to a saved pipeline is history, not a
  // transferable credential.
  const other = pipelines.savePipeline({ name: "would-be-thief", nodes: [node("n1", "prompt")], edges: [] });
  assert.equal(pipelines.adoptRun("draft-run", other.id), false);
});

test("a node inherits its ability's MCP server; others get nothing", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const base = await buildRegistry();
  let toggled = 0;
  const mcpTool: import("./types.js").ToolDef = {
    name: "home__toggle",
    description: "toggle a light",
    parameters: { type: "object", properties: {}, required: [] },
    origin: "mcp",
    server: "home-assistant",
    async run() {
      toggled++;
      return "toggled";
    },
  };
  const registry = {
    all: [...base.all, mcpTool],
    byName: new Map([...base.byName, [mcpTool.name, mcpTool]]),
    dropped: base.dropped,
  };

  // automate-house declares requiredServer "home": its node turns see the
  // connected server's tools even though the operator specialist does not.
  const withServer = pipelines.savePipeline({
    name: "lights-flow",
    nodes: [{ id: "n1", abilityId: "automate-house", prompt: "toggle the light" }],
    edges: [],
  });
  scriptModel([
    { toolCall: { name: "home__toggle", args: {} } },
    { content: "Light toggled." },
  ]);
  let result = await pipelines.runPipeline(withServer, registry, () => {});
  globalThis.fetch = originalFetch;
  assert.equal(result.status, "succeeded");
  assert.equal(toggled, 1, "the MCP tool ran inside the node's turn");

  // An ability with no declaration inherits nothing: the same call is an
  // unknown tool inside a prompt node, and the stub never executes.
  const without = pipelines.savePipeline({
    name: "no-server-flow",
    nodes: [{ id: "n1", abilityId: "prompt", prompt: "toggle the light" }],
    edges: [],
  });
  scriptModel([
    { toolCall: { name: "home__toggle", args: {} } },
    { content: "Could not." },
  ]);
  result = await pipelines.runPipeline(without, registry, () => {});
  globalThis.fetch = originalFetch;
  assert.equal(toggled, 1, "no inheritance without a declared server");
});

test("export as skill: vouched only, parses cleanly, never overwrites", async () => {
  const { getDb } = await import("./memory/db.js");
  const { loadSkills } = await import("./skills.js");
  const pipeline = pipelines.savePipeline({
    name: "Morning News Brief",
    description: "gather AI news and write a brief",
    nodes: [
      { id: "n1", abilityId: "web-search", prompt: "find today's AI news" },
      { id: "n2", abilityId: "create-document", prompt: "write the brief" },
    ],
    edges: [{ from: "n1", to: "n2" }],
  });

  // Unvouched: refused with the run-first message.
  assert.throws(() => pipelines.exportPipelineSkill(pipeline.id), /Run it successfully once/);

  getDb()
    .prepare(
      `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES ('skill-run', ?, 1, 2, 'succeeded')`,
    )
    .run(pipeline.id);

  const skill = pipelines.exportPipelineSkill(pipeline.id);
  assert.equal(skill.name, "morning-news-brief");

  // The written file must actually load as a skill, or the export is noise.
  const set = loadSkills();
  const loaded = set.skills.find((s) => s.name === "morning-news-brief");
  assert.ok(loaded, `not loaded; problems: ${JSON.stringify(set.problems)}`);
  assert.ok(loaded!.description.length > 0);
  // The exact (spaced) pipeline name is the trigger, steps ride in order.
  assert.ok(loaded!.body.includes('name: "Morning News Brief"'));
  const first = loaded!.body.indexOf("1. Web search");
  const second = loaded!.body.indexOf("2. Create document");
  assert.ok(first > -1 && second > first, loaded!.body);

  // Never overwrites: the skill is the user's document now.
  assert.throws(() => pipelines.exportPipelineSkill(pipeline.id), /already exists/);
});

test("renaming a pipeline cascades to the tasks that reference it by name", async () => {
  const tasks = await import("./tasks.js");
  const saved = pipelines.savePipeline({
    name: "cascade-source",
    nodes: [node("n1", "prompt")],
    edges: [],
  });
  // Both the reserved auto-schedule name and a hand-named CLI task point at
  // the pipeline by NAME; a rename that skipped either would rot it silently
  // until the next fire.
  tasks.addTask({ name: `auto-${saved.id}`, pipeline: "cascade-source", schedule: "0 9 * * *" });
  tasks.addTask({ name: "my-cli-task", pipeline: "cascade-source", schedule: "0 8 * * *" });

  pipelines.savePipeline({
    id: saved.id,
    name: "cascade-renamed",
    nodes: saved.nodes,
    edges: saved.edges,
  });
  assert.equal(tasks.getTask(`auto-${saved.id}`)?.pipeline, "cascade-renamed");
  assert.equal(tasks.getTask("my-cli-task")?.pipeline, "cascade-renamed");

  // Re-saving under the same name touches nothing.
  pipelines.savePipeline({
    id: saved.id,
    name: "cascade-renamed",
    nodes: saved.nodes,
    edges: saved.edges,
  });
  assert.equal(tasks.getTask("my-cli-task")?.pipeline, "cascade-renamed");
  tasks.removeTask("my-cli-task");
  tasks.removeTask(`auto-${saved.id}`);
  pipelines.deletePipeline(saved.id);
});

test("deleting a pipeline takes its schedules and their history with it", async () => {
  const tasks = await import("./tasks.js");
  const { getDb } = await import("./memory/db.js");
  const saved = pipelines.savePipeline({
    name: "doomed-flow",
    nodes: [node("n1", "prompt")],
    edges: [],
  });
  const t = tasks.addTask({
    name: `auto-${saved.id}`,
    pipeline: "doomed-flow",
    schedule: "0 9 * * *",
  });
  getDb()
    .prepare(`INSERT INTO task_runs (task_id, started_at, duration_ms, status) VALUES (?, 1, 5, 'ok')`)
    .run(t.id);

  pipelines.deletePipeline(saved.id);
  assert.equal(tasks.getTask(`auto-${saved.id}`), null, "a schedule without its flow is meaningless");
  const orphaned = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM task_runs WHERE task_id = ?`)
    .get(t.id) as { n: number };
  assert.equal(orphaned.n, 0, "task_runs follow via FK cascade");
});

test("single-agent mode keeps web_search inside the 16-tool ceiling", async () => {
  // This suite runs unrouted (ENIO_ROUTING=0), so buildRegistry caps at 16
  // and truncates the END of the builtin list. Twice now a new builtin has
  // pushed web_search past that edge silently -- the composer then reports
  // "web-search ability does not exist" and nothing else complains. The
  // priority order in tools/index.ts is the fix; this is the alarm.
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  assert.ok(registry.byName.has("web_search"), "web_search must survive the unrouted ceiling");
  assert.ok(registry.byName.has("write_file"));
  assert.ok(registry.byName.has("edit_file"));
  // list_dir is the designated casualty: registered last on purpose.
  assert.ok(registry.all.length <= 16);
});

test("a step's {{gaps}} expands to the most-asked open gaps, or says there are none", async () => {
  const gaps = await import("./memory/gaps.js");
  // The executor tests above answer some steps with no tool at all, which
  // is what the ledger records: this starts from an empty one.
  const { getDb } = await import("./memory/db.js");
  getDb().prepare("DELETE FROM gaps").run();
  assert.equal(pipelines.expandPromptTokens("Research:\n{{gaps}}\nDone."), "Research:\n(there are no open gaps right now)\nDone.");
  assert.equal(pipelines.expandPromptTokens("no token here"), "no token here");
  gaps.noteTurn({ question: "when is the Halvorsen contract renewal?", specialist: "generalist", basis: "model", toolNames: [], skillsInvoked: false, at: 1 });
  gaps.noteTurn({ question: "Halvorsen contract renewal — when?", specialist: "generalist", basis: "model", toolNames: [], skillsInvoked: false, at: 2 });
  gaps.noteTurn({ question: "who owns the Tanaka account?", specialist: "generalist", basis: "model", toolNames: [], skillsInvoked: false, at: 3 });
  const out = pipelines.expandPromptTokens("{{gaps}}");
  assert.match(out, /^1\. Halvorsen contract renewal — when\? \(asked 2 times\)\n2\. who owns the Tanaka account\? \(asked 1 time\)$/);
});

// The editor fills a step in from its template, and most templates open
// with "@agent". Every reading of how a step opens was made on the prompt
// whole, so a step typed in the editor was read as asking for nothing in
// particular: found from the owner's Web search step, which searched for
// "@researcher Search the web for …".
test("a step's words are read without the template's address", () => {
  const ability = (id: string) => abilities.ABILITIES.find((a) => a.id === id)!;
  const words = (id: string, prompt: string) => pipelines.stepWords(prompt, ability(id));
  assert.equal(words("calendar", "@planner Add lunch with Ana on Friday"), "Add lunch with Ana on Friday");
  assert.equal(words("web-search", "@researcher Search the web for ragdoll cats"), "Search the web for ragdoll cats");
  assert.equal(words("ask-bigger-model", "/ask-bigger-model @coder why is this slow"), "why is this slow");
  assert.equal(words("develop-app", "  @coder: fix the test"), "fix the test");
  // The person's own: an address that is nobody's, a path, a skill that
  // is not the step's, a mention further in.
  for (const [id, prompt] of [
    ["read-email", "@ana wrote yesterday, find it"],
    ["develop-app", "/tmp is full, clear it"],
    ["develop-app", "/ask-bigger-model about this"],
    ["read-email", "Write to @mail about the outage"],
    ["prompt", "Say hello"],
  ] as const) assert.equal(words(id, prompt), prompt, prompt);
  // An address with nothing after it is left as typed.
  assert.equal(words("develop-app", "@coder "), "@coder ");

  // Each template with a request after it is read as the request alone is.
  const read = (id: string, prompt: string) => {
    const said = pipelines.stepWords(prompt, ability(id));
    return {
      work: pipelines.stepWork(ability(id), said).map((w) => w.tools.join("|")),
      withheld: pipelines.stepWithheld(ability(id), said),
    };
  };
  let checked = 0;
  for (const [id, body] of [
    ["calendar", "Add lunch with Ana on Friday at noon"],
    ["develop-app", "Fix the failing test in the project"],
    ["develop-app", "Explain why the test fails"],
    ["control-mac", "Open Safari"],
    ["read-email", "Write Ana a note that I will be late"],
  ] as const) {
    const lead = /^(?:[@/][\w-]+\s+)+/.exec(ability(id).promptTemplate)?.[0];
    assert.ok(lead, `${id} has an address in its template`);
    assert.deepEqual(read(id, lead + body), read(id, body), lead + body);
    checked++;
  }
  assert.equal(checked, 5);
  // And those readings are the ones that were being lost.
  assert.ok(read("calendar", "@planner Add lunch on Friday").work.includes("add_event|add_todo"));
  assert.deepEqual(read("develop-app", "@coder Explain why the test fails").withheld, ["write_file", "edit_file"]);
  assert.deepEqual(read("control-mac", "@operator Open Safari").work, ["open_app"]);
  assert.ok(read("read-email", "@mail Write Ana a note that I will be late").work.includes("send_email"));
});

test("executor: no step is shown what memory holds or handed the tool that searches it; the Search memory step reads it, and asks no model", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const { rememberFact, forgetFact } = await import("./memory/store.js");
  const { runTurn } = await import("./agent.js");
  const { startSession } = await import("./memory/store.js");
  const registry = await buildRegistry();
  // The owner's memory held a cup final from July; their daily briefing led with it.
  const FACT = "Zorvania won the cup final news briefing in extra time.";
  const draft = (nodes: Array<{ id: string; abilityId: string; prompt: string }>, edges: Array<{ from: string; to: string }> = []) => ({
    id: `bare-${Math.random().toString(36).slice(2)}`,
    name: "(draft)",
    description: "",
    nodes,
    edges,
    createdAt: Date.now(),
    lastRunAt: null,
  });
  const shown = (asked: Array<{ last: string; system: string }>) => asked.map((a) => `${a.system}\n${a.last}`);
  try {
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    await rememberFact(FACT, { source: "user" });
    // A pinned fact rides on every message of a conversation. Asked for something
    // else, memory does not hand it on.
    const PINNED = "Plorvax keeps bees.";
    await rememberFact(PINNED, { source: "user", pinned: true });

    // The test can see a fact when one is shown: a message in a conversation has it.
    let asked = recordingModel([{ content: "It was played." }]);
    await runTurn("Write a news briefing about the cup final", [], registry, startSession(), {}, { specialist: "generalist" });
    assert.ok(shown(asked).some((text) => text.includes("Zorvania")));
    assert.ok(asked[0]!.tools.includes("recall"));

    // A first step, a step that was handed something, a step that reads the web, a
    // step of the librarian's: none has the fact, the map of memory, or the tool.
    asked = recordingModel(Array.from({ length: 8 }, () => ({ content: "The cup final was played." })));
    await pipelines.runPipeline(
      draft(
        [
          { id: "n1", abilityId: "prompt", prompt: "Write a news briefing about the cup final" },
          { id: "n2", abilityId: "prompt", prompt: "Say the news briefing about the cup final again as a list" },
        ],
        [{ from: "n1", to: "n2" }],
      ),
      registry,
      () => {},
    );
    await pipelines.runPipeline(draft([{ id: "n1", abilityId: "web-search", prompt: "the news briefing about the cup final" }]), registry, () => {});
    await pipelines.runPipeline(draft([{ id: "n1", abilityId: "library", prompt: "the news briefing about the cup final" }]), registry, () => {});
    assert.ok(asked.length >= 4, `asked ${asked.length}`);
    for (const [i, text] of shown(asked).entries()) {
      assert.ok(!text.includes("Zorvania"), text.slice(-300));
      assert.ok(!text.includes("<memory>"));
      assert.ok(!asked[i]!.tools.includes("recall"), asked[i]!.tools.join(","));
    }

    // The step that reads memory: the harness looks for the step's own words.
    asked = recordingModel([{ content: "Briefing: the final was played." }]);
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      draft(
        [
          { id: "n1", abilityId: "search-memory", prompt: "@librarian Search memory for cup final news briefing" },
          { id: "n2", abilityId: "prompt", prompt: "Write it up" },
        ],
        [{ from: "n1", to: "n2" }],
      ),
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "succeeded");
    const finished = events.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>;
    assert.equal(
      finished[0]!.reply,
      `From Enio's memory, for "cup final news briefing". These were kept earlier and are not new findings.\n\nKept facts:\n- ${FACT}`,
    );
    // No model was asked for it, and the step after was handed it as material.
    assert.equal(asked.length, 1);
    assert.ok(asked[0]!.last.includes(FACT));

    // With nothing to look for it fails and says so; with nothing found it says that and goes on.
    const empty: RunEvent[] = [];
    assert.equal((await pipelines.runPipeline(draft([{ id: "n1", abilityId: "search-memory", prompt: "@librarian Search memory for" }]), registry, (e) => empty.push(e))).status, "failed");
    assert.match((empty.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>).error, /does not say what to look for in memory/);
    forgetFact(FACT);
    forgetFact(PINNED);
    const none: RunEvent[] = [];
    assert.equal((await pipelines.runPipeline(draft([{ id: "n1", abilityId: "search-memory", prompt: "Search memory for qwzx plorb" }]), registry, (e) => none.push(e))).status, "succeeded");
    assert.equal((none.find((e) => e.type === "node_finished") as Extract<RunEvent, { type: "node_finished" }>).reply, 'Nothing in memory matches "qwzx plorb".');

    // What is looked for is the step's words without the words that say to look.
    for (const [said, query] of [
      ["Search memory for my sister's birthday", "my sister's birthday"],
      ["search my memory for the lease.", "the lease"],
      ["Look in memory for what Ana said", "what Ana said"],
      ["What do I know about the offsite?", "the offsite"],
      ["recall the offsite", "the offsite"],
      ["the offsite", "the offsite"],
      ["Search memory for", ""],
    ] as const) {
      assert.equal(pipelines.memoryQuery(said), query, said);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a Summarize step that was handed something has what it was not given named under its reply", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const draft = (nodes: Array<{ id: string; abilityId: string; prompt: string }>, edges: Array<{ from: string; to: string }>) => ({
    id: `stray-${Math.random().toString(36).slice(2)}`,
    name: "(draft)",
    description: "",
    nodes,
    edges,
    createdAt: Date.now(),
    lastRunAt: null,
  });
  try {
    recordingModel([
      // A first step was asked to write, and what it writes is its own.
      { content: "Yolo County SPCA charges $250." },
      // The step after it was handed that and added to it.
      { content: "**Yolo County SPCA** charges $250, and Fluffington Rescue charges $975. See https://fluffington.example/fees" },
      { content: "Nothing more." },
    ]);
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      draft(
        [
          { id: "n1", abilityId: "prompt", prompt: "Name a rescue and its fee" },
          { id: "n2", abilityId: "prompt", prompt: "Say it again as a list" },
          { id: "n3", abilityId: "prompt", prompt: "Anything else?" },
        ],
        [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }],
      ),
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "succeeded");
    const finished = events.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>;
    assert.equal(finished[0]!.reply, "Yolo County SPCA charges $250.", "a first step is not read: nothing flowed in");
    // Left in, and named under it, after the line about the link.
    assert.equal(
      finished[1]!.reply,
      "**Yolo County SPCA** charges $250, and Fluffington Rescue charges $975. See (link left out)\n\n" +
        `${pipelines.linksLeftOut(1)}\n\n${pipelines.notGivenLine(["Fluffington Rescue", "$975"])}`,
    );
    // The third was handed the second's reply, its line included, and adds nothing.
    assert.equal(finished[2]!.reply, "Nothing more.");
    assert.match(pipelines.notGivenLine(["A"]), /^\[Not in anything this step was given: A\. It was left in/);
    assert.match(pipelines.notGivenLine(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]), /: a, b, c, d, e, f, g, h, and 2 more\. They were left in/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a link a step was never given is taken out of its reply, and the reply says so", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const registry = await buildRegistry();
  const given = "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento";
  const made = "https://www.fluffbuddies.org/ragdolls";
  const draft = {
    id: `links-${Math.random().toString(36).slice(2)}`,
    name: "(draft)",
    description: "",
    nodes: [
      { id: "n1", abilityId: "prompt", prompt: `Name two rescues. One is listed at ${given}` },
      { id: "n2", abilityId: "prompt", prompt: "List each with its link" },
    ],
    edges: [{ from: "n1", to: "n2" }],
    createdAt: Date.now(),
    lastRunAt: null,
  };
  try {
    const asked = recordingModel([
      { content: `Fluff Buddies and Adopt a Pet (${given}).` },
      { content: `1. Fluff Buddies: ${made}\n2. Adopt a Pet: ${given}` },
    ]);
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(draft, registry, (e) => events.push(e));
    assert.equal(outcome.status, "succeeded");
    const finished = events.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>;
    // The first step's link was in its own words: untouched, and no note.
    assert.equal(finished[0]!.reply, `Fluff Buddies and Adopt a Pet (${given}).`);
    // The second was given one address by the step before and wrote two.
    assert.equal(
      finished[1]!.reply,
      `1. Fluff Buddies: (link left out)\n2. Adopt a Pet: ${given}\n\n${pipelines.linksLeftOut(1)}`,
    );
    assert.doesNotMatch(finished[1]!.reply, /fluffbuddies\.org/);
    assert.equal(asked.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("executor: a run can start at one step, with what an earlier run left of the steps before it; it does not vouch for the automation", async () => {
  const { buildRegistry } = await import("./tools/index.js");
  const { getDb } = await import("./memory/db.js");
  const registry = await buildRegistry();
  const nodes = [
    { id: "n1", abilityId: "prompt", prompt: "Name a colour" },
    { id: "n2", abilityId: "prompt", prompt: "Say the colour again" },
    { id: "n3", abilityId: "prompt", prompt: "Say the colour once more" },
  ];
  const edges = [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }];
  const saved = pipelines.savePipeline({ name: `from-step-${Math.random().toString(36).slice(2)}`, description: "", nodes, edges });
  const other = pipelines.savePipeline({ name: `from-step-other-${Math.random().toString(36).slice(2)}`, description: "", nodes, edges });
  const stored = (runId: string) =>
    JSON.parse((getDb().prepare(`SELECT node_results AS r FROM pipeline_runs WHERE id = ?`).get(runId) as { r: string }).r) as Array<{ nodeId: string; status: string; reply: string; carried?: boolean }>;
  try {
    // Nothing has run: only the first step can be started from.
    recordingModel([]);
    await assert.rejects(pipelines.runPipeline(saved, registry, () => {}, null, "window", { nodeId: "n2" }), /has no output from the last run/);
    await assert.rejects(pipelines.runPipeline(saved, registry, () => {}, null, "window", { nodeId: "nope" }), /not in this automation/);

    // A whole run in which the second step fails: the model server refuses its request.
    let n = 0;
    const real = recordingModel([{ content: "teal is the colour." }]);
    const scripted = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: unknown) => {
      if (/chat\/completions/.test(String(url)) && ++n > 1) return new Response("no", { status: 500 });
      return scripted(url as never, init as never);
    }) as typeof fetch;
    const first = await pipelines.runPipeline(saved, registry, () => {}, null, "window");
    assert.equal(first.status, "failed");
    assert.equal(real.length, 1);
    assert.equal(pipelines.hasSuccessfulRun(saved.id), false);

    // The third step cannot start from that run: the step that feeds it did not finish.
    recordingModel([]);
    await assert.rejects(
      pipelines.runPipeline(saved, registry, () => {}, null, "window", { nodeId: "n3", runId: first.runId }),
      /"Summarize" step before this one has no output/,
    );
    // Nor from a run of another automation, or one that is not kept.
    await assert.rejects(pipelines.runPipeline(other, registry, () => {}, null, "window", { nodeId: "n2", runId: first.runId }), /another automation's/);
    await assert.rejects(
      pipelines.runPipeline(saved, registry, () => {}, null, "window", { nodeId: "n2", runId: "00000000-0000-0000-0000-000000000000" }),
      /is not kept/,
    );
    assert.equal(pipelines.pipelineIsRunning(saved.id), false);

    // Started at the second step: the first is not run again, and what it said flows in.
    let asked = recordingModel([{ content: "the colour is teal." }, { content: "teal." }]);
    const events: RunEvent[] = [];
    const second = await pipelines.runPipeline(saved, registry, (e) => events.push(e), null, "window", { nodeId: "n2", runId: first.runId });
    assert.equal(second.status, "succeeded");
    assert.equal(asked.length, 2);
    assert.ok(asked[0]!.last.includes("Say the colour again"));
    assert.ok(asked[0]!.last.includes("teal is the colour."), asked[0]!.last);
    assert.ok(!asked.some((a) => a.last.startsWith("Name a colour")));
    assert.deepEqual(
      events.filter((e) => e.type !== "node_content" && e.type !== "node_tool").map((e) => `${e.type}${"nodeId" in e ? `:${e.nodeId}` : ""}`),
      ["run_started", "node_carried:n1", "node_started:n2", "node_finished:n2", "node_started:n3", "node_finished:n3", "run_finished"],
    );
    assert.equal((events[0] as { from?: string }).from, "n2");
    const kept = stored(second.runId);
    assert.deepEqual(kept.map((r) => [r.nodeId, r.status, r.carried === true]), [["n1", "finished", true], ["n2", "finished", false], ["n3", "finished", false]]);
    assert.equal(kept[0]!.reply, "teal is the colour.");
    assert.equal(pipelines.listRuns(saved.id)[0]!.from, "n2");
    // Every step has now finished somewhere, and the automation has still not been seen to work whole.
    assert.equal(pipelines.hasSuccessfulRun(saved.id), false);

    // The next start can stand on that run: the first two are carried from it.
    asked = recordingModel([{ content: "teal, once more." }]);
    const third = await pipelines.runPipeline(saved, registry, () => {}, null, "window", { nodeId: "n3", runId: second.runId });
    assert.equal(third.status, "succeeded");
    assert.equal(asked.length, 1);
    assert.ok(asked[0]!.last.includes("the colour is teal."));
    assert.deepEqual(stored(third.runId).map((r) => r.carried === true), [true, true, false]);

    // A whole run is what vouches.
    recordingModel([{ content: "teal is the colour." }, { content: "the colour is teal." }, { content: "teal." }]);
    const whole = await pipelines.runPipeline(saved, registry, () => {}, null, "window");
    assert.equal(whole.status, "succeeded");
    assert.equal(pipelines.listRuns(saved.id)[0]!.from, null);
    assert.equal(pipelines.hasSuccessfulRun(saved.id), true);

    // What a caller may send as `from`.
    assert.deepEqual(pipelines.runFromOf({ nodeId: "n2", runId: first.runId }), { nodeId: "n2", runId: first.runId });
    assert.deepEqual(pipelines.runFromOf({ nodeId: "n2" }), { nodeId: "n2" });
    for (const bad of [null, "n2", [], {}, { nodeId: "" }, { nodeId: "n2", runId: "../x" }, { nodeId: 3 }]) assert.equal(pipelines.runFromOf(bad), null);
  } finally {
    globalThis.fetch = originalFetch;
    pipelines.deletePipeline(saved.id);
    pipelines.deletePipeline(other.id);
  }
});
