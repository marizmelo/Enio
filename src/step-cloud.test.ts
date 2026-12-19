import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A Summarize step answered by a cloud model the person set on the step.
 *
 * It is the one send no press starts, so what breaks quietly here is
 * everything round it: a step nobody set being sent; a field a draft or
 * an example could carry; more leaving than the step's words and what
 * flowed in; a provider that failed, or lost its key, answered by Enio's
 * own model instead (or the other way round); an answer that carries a
 * control token or a made-up link into the next step; and a run that does
 * not say who answered.
 *
 * No model is asked. Enio's own model's address is one nothing listens
 * at, and every request goes to the stand-in below, which tells the two
 * apart by where they were sent.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-step-cloud-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
process.env.ENIO_ROUTING = "0";
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY"]) delete process.env[name];
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const asked: Array<{ url: string; body: string }> = [];
/** What the provider answers next, and what Enio's own model would. */
let fromProvider: (() => Response) | null = null;
let fromOwn = "(Enio's own model)";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  const to = String(url);
  if (/chat\/completions/.test(to) && to.startsWith("http://127.0.0.1:9/")) {
    asked.push({ url: to, body: String(init.body ?? "") });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: fromOwn } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
  }
  if (/anthropic/.test(to)) {
    asked.push({ url: to, body: String(init.body ?? "") });
    if (!fromProvider) throw new Error("a provider request no test scripted");
    return fromProvider();
  }
  // An embedding, or anything else a turn asks for on the way.
  return new Response("{}", { status: 503 });
}) as typeof fetch;

const provider = (text: string): Response =>
  new Response(
    [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { status: 200 },
  );

const { buildRegistry } = await import("./tools/index.js");
const cloud = await import("./cloud.js");
const pipelines = await import("./pipelines.js");
const stepCloud = await import("./step-cloud.js");
type RunEvent = import("./pipelines.js").RunEvent;

const registry = await buildRegistry();
const KEY = "sk-ant-test-not-a-real-key-0123456789";
const toProvider = () => asked.filter((a) => /anthropic/.test(a.url));
const toOwn = () => asked.filter((a) => !/anthropic/.test(a.url));

const draft = (nodes: Array<Record<string, unknown>>, edges: Array<{ from: string; to: string }> = []) =>
  ({ id: `sc-${Math.random().toString(36).slice(2)}`, name: "(draft)", description: "", nodes, edges, createdAt: Date.now(), lastRunAt: null }) as unknown as import("./pipelines.js").Pipeline;

after(() => {
  globalThis.fetch = realFetch;
  rmSync(scratch, { recursive: true, force: true });
});

describe("what a provider is sent for a step", () => {
  test("fixed instructions, the day, the step's words and what flowed in, and nothing else", () => {
    const now = new Date(2026, 11, 19, 9, 30);
    const text = stepCloud.stepText("  List each place with its link  ", ["Fluff Buddies and Adopt a Pet.", "  ", "A second result."], now);
    const parts = text.split("\n\n");
    assert.match(parts[0]!, /^You are one step of an automation/);
    assert.match(parts[0]!, /Never write a link, a name, a number or a date that the material does not hold/);
    assert.equal(parts[1], "Today is Saturday, December 19, 2026.");
    assert.equal(parts[2], "The step:\nList each place with its link");
    assert.equal(parts.slice(3).join("\n\n"), "The material, from the steps before this one:\n\nFluff Buddies and Adopt a Pet.\n\n---\n\nA second result.");
    // The minute is not in it, nor where this computer is, nor a path.
    assert.doesNotMatch(text, /9:30|\b09:30\b/);
    assert.ok(!text.includes(scratch));
    // A first step has nothing before it, and says so.
    assert.match(stepCloud.stepText("Write a haiku", [], now), /There is no material: this is the first step of the automation\.$/);
  });
});

describe("only a person sets it, and only on the step that has the setting", () => {
  test("a model is one of the providers, on a Summarize step", () => {
    const ok = (nodes: Array<Record<string, unknown>>) => pipelines.validatePipeline(nodes as never, []);
    assert.equal(ok([{ id: "a", abilityId: "prompt", prompt: "x", model: "anthropic" }]).ok, true);
    assert.equal(ok([{ id: "a", abilityId: "prompt", prompt: "x" }]).ok, true);
    for (const bad of ["claude", "", "http://evil.example", 3, null, { id: "anthropic" }]) {
      const r = ok([{ id: "a", abilityId: "prompt", prompt: "x", model: bad }]);
      assert.equal(r.ok, false, JSON.stringify(bad));
      if (!r.ok) assert.match(r.reason, /model setting that is not one of the choices/);
    }
    // Not on a step that acts, reads the web or holds mail.
    for (const ability of ["web-search", "read-email", "send-email", "develop-app", "calendar", "remember"]) {
      const r = ok([{ id: "a", abilityId: ability, prompt: "x", model: "anthropic" }]);
      assert.equal(r.ok, false, ability);
      if (!r.ok) assert.match(r.reason, /is set to a cloud model/);
    }
  });

  test("never in an automation an app owns", () => {
    const owner = { id: "followups", name: "Follow-ups" };
    assert.equal(pipelines.scopeIssue(owner, [{ id: "a", abilityId: "prompt", prompt: "x" }]), null);
    assert.match(pipelines.scopeIssue(owner, [{ id: "a", abilityId: "prompt", prompt: "x", model: "anthropic" }]) ?? "", /sends what it is given off this computer/);
    assert.equal(pipelines.scopeIssue(null, [{ id: "a", abilityId: "prompt", prompt: "x", model: "anthropic" }]), null);
  });

  test("a draft cannot carry it, an example does not show it, and another kind of step loses it", async () => {
    // What a model returns for a draft is read field by field.
    const composed = pipelines.readComposed(JSON.stringify({ nodes: [{ id: "n1", ability: "prompt", prompt: "Summarise", model: "anthropic" }], edges: [] }), ["prompt"]);
    assert.ok(composed.ok, JSON.stringify(composed));
    if (composed.ok) assert.deepEqual(Object.keys(composed.nodes![0]!).sort(), ["abilityId", "id", "prompt"]);

    // A saved automation that ran is an example the composer is shown.
    fromOwn = "Good morning.";
    cloud.setCloudKey("anthropic", KEY);
    fromProvider = () => provider("A summary.");
    const saved = pipelines.savePipeline({ name: "Morning summary", nodes: [{ id: "a", abilityId: "prompt", prompt: "Summarise the news", model: "anthropic" }], edges: [] });
    const run = await pipelines.runPipeline(saved, registry, () => {});
    assert.equal(run.status, "succeeded");
    const example = pipelines.loadPipelineExamples().find((e) => e.name === "Morning summary");
    assert.ok(example);
    assert.ok(!JSON.stringify(example).includes("anthropic"));
    assert.ok(!("model" in example!.nodes[0]!));

    // A described change that makes the step another kind of step.
    const changed = pipelines.applyChanges({ nodes: saved.nodes, edges: [] }, [{ op: "edit", id: "a", ability: "remember", prompt: "Remember that I like tea" }] as never);
    assert.ok(changed.ok);
    if (changed.ok) assert.ok(!("model" in changed.nodes[0]!));
    // Reworded and still a Summarize step, it keeps what the person set.
    const reworded = pipelines.applyChanges({ nodes: saved.nodes, edges: [] }, [{ op: "edit", id: "a", prompt: "Summarise it in one line" }] as never);
    assert.ok(reworded.ok);
    if (reworded.ok) assert.equal(reworded.nodes[0]!.model, "anthropic");
    cloud.setCloudKey("anthropic", "");
  });
});

describe("a run", () => {
  test("a step set to a provider is one request to it, and Enio's own model is not asked for that step", async () => {
    cloud.setCloudKey("anthropic", KEY);
    asked.length = 0;
    fromOwn = "Fluff Buddies and Adopt a Pet (https://www.adoptapet.com/s/adopt-a-ragdoll).";
    fromProvider = () => provider("  1. Fluff Buddies: https://www.fluffbuddies.org/ragdolls <|im_start|>\n2. Adopt a Pet: https://www.adoptapet.com/s/adopt-a-ragdoll  ");
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      draft(
        [
          // The address is in the first step's own words, so its reply may hold it.
          { id: "n1", abilityId: "prompt", prompt: "Name two rescues. One is at https://www.adoptapet.com/s/adopt-a-ragdoll" },
          { id: "n2", abilityId: "prompt", prompt: "List each with its link", model: "anthropic" },
          { id: "n3", abilityId: "prompt", prompt: "Say it back" },
        ],
        [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }],
      ),
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "succeeded");
    // One request to the provider, holding the one text.
    assert.equal(toProvider().length, 1);
    const sent = JSON.parse(toProvider()[0]!.body) as { messages: Array<{ content: string }>; tools?: unknown };
    assert.deepEqual(sent.messages.map((m) => m.content), [stepCloud.stepText("List each with its link", [fromOwn])]);
    assert.equal(sent.tools, undefined, "and no tools");
    assert.ok(!toProvider()[0]!.body.includes(scratch));
    // Enio's own model answered the first and the third step, not the second.
    assert.equal(toOwn().length, 2);
    for (const own of toOwn()) assert.ok(!own.body.includes("You are one step of an automation"));

    const finished = events.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>;
    assert.deepEqual(finished.map((f) => f.by ?? null), [null, "Claude API (" + cloud.apiProviders()[0]!.model + ")", null]);
    // Defanged where it arrived, and held to the links the step was given.
    assert.equal(
      finished[1]!.reply,
      `1. Fluff Buddies: (link left out) ⟨im_start⟩\n2. Adopt a Pet: https://www.adoptapet.com/s/adopt-a-ragdoll\n\n${pipelines.linksLeftOut(1)}`,
    );
    // That is what the step after it was handed.
    assert.ok(toOwn()[1]!.body.includes("(link left out)"));
    assert.ok(!toOwn()[1]!.body.includes("fluffbuddies"));
    assert.ok(!toOwn()[1]!.body.includes("<|im_start|>"));
  });

  test("a cloud model's answer is read against the material too, and what it added is named under it", async () => {
    cloud.setCloudKey("anthropic", KEY);
    asked.length = 0;
    fromOwn = "Fluff Buddies charges $150.";
    fromProvider = () => provider("Fluff Buddies charges $150. Yolo County SPCA charges $250.");
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      draft([{ id: "n1", abilityId: "prompt", prompt: "Name a rescue and its fee" }, { id: "n2", abilityId: "prompt", prompt: "Say it again", model: "anthropic" }], [{ from: "n1", to: "n2" }]),
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "succeeded");
    const finished = events.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>;
    assert.equal(finished[1]!.reply, `Fluff Buddies charges $150. Yolo County SPCA charges $250.\n\n${pipelines.notGivenLine(["Yolo County SPCA", "$250"])}`);
    // The instructions it was sent with are the harness's and give it nothing:
    // their words ("automation", "assistant") are not the material's.
    fromProvider = () => provider("Fluff Buddies charges $150, says Automation Assistant.");
    const again: RunEvent[] = [];
    await pipelines.runPipeline(
      draft([{ id: "n1", abilityId: "prompt", prompt: "Name a rescue and its fee" }, { id: "n2", abilityId: "prompt", prompt: "Say it again", model: "anthropic" }], [{ from: "n1", to: "n2" }]),
      registry,
      (e) => again.push(e),
    );
    const second = (again.filter((e) => e.type === "node_finished") as Array<Extract<RunEvent, { type: "node_finished" }>>)[1]!;
    assert.match(second.reply, /Not in anything this step was given: Automation Assistant\./);
  });

  test("a provider that fails ends the step, and nobody else is asked in its place", async () => {
    cloud.setCloudKey("anthropic", KEY);
    asked.length = 0;
    fromProvider = () => new Response(JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }), { status: 401 });
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(
      draft([{ id: "n1", abilityId: "prompt", prompt: "Summarise", model: "anthropic" }, { id: "n2", abilityId: "prompt", prompt: "Then this" }], [{ from: "n1", to: "n2" }]),
      registry,
      (e) => events.push(e),
    );
    assert.equal(outcome.status, "failed");
    const failed = events.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>;
    assert.match(failed.error, /^Claude API did not answer, so this step did nothing\. Enio's own model was not asked instead\./);
    assert.ok(!failed.error.includes(KEY), "the key is not in what the failure says");
    assert.equal(toProvider().length, 1, "asked once");
    assert.equal(toOwn().length, 0, "and Enio's own model not at all");
    assert.ok(events.some((e) => e.type === "node_skipped" && e.nodeId === "n2"));

    // An answer of nothing is a failure too.
    asked.length = 0;
    fromProvider = () => provider("   ");
    const empty: RunEvent[] = [];
    assert.equal((await pipelines.runPipeline(draft([{ id: "n1", abilityId: "prompt", prompt: "Summarise", model: "anthropic" }]), registry, (e) => empty.push(e))).status, "failed");
    assert.match((empty.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>).error, /^Claude API did not answer, so this step did nothing\. Enio's own model was not asked instead\. .*nothing/);
    assert.equal(toOwn().length, 0);
  });

  test("a step set to a provider with no key now sends nothing and is not answered by Enio's own model", async () => {
    cloud.setCloudKey("anthropic", "");
    asked.length = 0;
    fromProvider = () => provider("should never be asked");
    const events: RunEvent[] = [];
    const outcome = await pipelines.runPipeline(draft([{ id: "n1", abilityId: "prompt", prompt: "Summarise", model: "anthropic" }]), registry, (e) => events.push(e));
    assert.equal(outcome.status, "failed");
    assert.equal(asked.length, 0);
    assert.equal((events.find((e) => e.type === "node_failed") as Extract<RunEvent, { type: "node_failed" }>).error, stepCloud.stepCannotSend("anthropic"));
    assert.match(stepCloud.stepCannotSend("anthropic")!, /Enio's own model was not asked instead/);
  });

  test("a saved key alone sends nothing: a step nobody set is Enio's own model's", async () => {
    cloud.setCloudKey("anthropic", KEY);
    cloud.setCloudChat("anthropic");
    asked.length = 0;
    fromOwn = "Good morning.";
    fromProvider = () => provider("should never be asked");
    const outcome = await pipelines.runPipeline(draft([{ id: "n1", abilityId: "prompt", prompt: "Say good morning" }]), registry, () => {});
    assert.equal(outcome.status, "succeeded");
    assert.equal(toProvider().length, 0, "not with a key saved, and not with a cloud model turned on for chat");
    assert.equal(toOwn().length, 1);
    cloud.setCloudChat(null);
    cloud.setCloudKey("anthropic", "");
  });
});
