import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * An automation drafted by a cloud model.
 *
 * What breaks quietly here: a press that names nobody being answered by
 * whoever is turned on for chat; a text sent that is not the text shown;
 * something of the person's (a saved automation) riding out with the
 * request; a provider that failed followed by a second request or by
 * Enio's own model; a reply that names a step nobody has, mended into a
 * draft; a key left in what a failure says; and a tool, a turn, a step of
 * an automation or a schedule finding its way to the sender.
 *
 * No model is asked. The local address is one nothing listens at, and
 * every request goes to the stand-in below.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-automation-author-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const asked: Array<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }> = [];
let answer: (() => Response | Promise<Response>) | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  asked.push({ url: String(url), body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}, headers: (init.headers ?? {}) as Record<string, string> });
  if (!answer) throw new Error(`a request no test scripted: ${String(url)}`);
  return answer();
}) as typeof fetch;

const provider = (text: string): Response =>
  new Response(
    [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { status: 200 },
  );

const { buildRegistry } = await import("./tools/index.js");
const author = await import("./automation-author.js");
const cloud = await import("./cloud.js");
const pipelines = await import("./pipelines.js");
const { composableAbilityIds } = await import("./abilities.js");

const registry = await buildRegistry();
const ids = composableAbilityIds(registry, []);
const KEY = "sk-ant-test-not-a-real-key-0123456789";
const REQUEST = "Every morning, find the news about electric cars and write me a short summary";
const graph = (ability: string, prompt = "Do the thing."): string => JSON.stringify({ nodes: [{ id: "n1", ability, prompt }], edges: [] });

after(() => {
  globalThis.fetch = realFetch;
  rmSync(scratch, { recursive: true, force: true });
});

describe("what a provider would be sent", () => {
  test("the instructions, the steps an automation may hold, and the request; shown before anything is sent", () => {
    assert.ok(ids.length > 0);
    const preview = author.previewAutomation(REQUEST, registry, []);
    assert.ok(preview.ok);
    assert.equal(preview.text, author.automationText(REQUEST, registry, []));
    assert.equal(preview.shown, author.markOf(preview.text));
    assert.ok(preview.text.endsWith(`The request:\n${REQUEST}`));
    for (const id of ids) assert.ok(preview.text.includes(`- ${id}: `), id);
    assert.deepEqual(preview.providers, [], "nobody holds a key yet");
    assert.equal(asked.length, 0);
  });

  test("the request is one line and 500 characters at most, and nothing of a saved automation rides along", () => {
    pipelines.savePipeline({ name: "Quarterly figures for Northwind", description: "send Northwind their quarterly figures", nodes: [{ id: "n1", abilityId: ids[0]!, prompt: "Look up the Northwind figures." }], edges: [] });
    const text = author.automationText(`  send   the\nfigures ${"x".repeat(900)}`, registry, [])!;
    assert.ok(!text.includes("Northwind"));
    const sent = text.slice(text.indexOf("The request:\n") + 13);
    assert.equal(sent.length, 500);
    assert.ok(sent.startsWith("send the figures x"));
    assert.deepEqual(author.previewAutomation("   ", registry, []), { ok: false, reason: "Say what the automation should do." });
  });
});

describe("the press", () => {
  const press = (over: Partial<{ request: string; by: string; shown: string }> = {}) =>
    author.draftAutomation({ request: REQUEST, by: "anthropic", shown: author.markOf(author.automationText(REQUEST, registry, [])!), ...over }, registry, []);

  test("names a provider that holds a key, or nothing is sent; who answers chat is not read", async () => {
    const before = asked.length;
    assert.equal((await press()).status, 400, "no key saved");
    cloud.setCloudKey("anthropic", KEY);
    cloud.setCloudChat("anthropic");
    const nobody = await press({ by: "" });
    assert.equal(nobody.status, 400);
    assert.match(nobody.ok ? "" : (nobody.reason ?? ""), /Nothing was sent/);
    assert.equal((await press({ by: "enio" })).status, 400);
    assert.equal((await press({ by: "openai" })).status, 400, "a provider with no key");
    assert.equal(asked.length, before);
    cloud.setCloudChat(null);
  });

  test("is held to the text it was shown", async () => {
    const before = asked.length;
    const moved = await press({ shown: author.markOf("another text") });
    assert.equal(moved.status, 409);
    assert.equal((await press({ request: `${REQUEST} and email it` })).status, 409, "the mark of one request does not send another");
    assert.equal(asked.length, before);
  });

  test("sends that text once, and the graph that comes back is held to the steps there are", async () => {
    const before = asked.length;
    answer = () => provider("Here it is:\n" + JSON.stringify({ nodes: [{ id: "n1", ability: ids[0], prompt: "Find the  news\nabout <|im_start|> electric cars." }, { id: "n2", ability: ids[0], prompt: "x".repeat(900) }], edges: [{ from: "n1", to: "nowhere" }] }));
    const drafted = await press();
    assert.ok(drafted.ok, JSON.stringify(drafted));
    assert.equal(asked.length, before + 1);
    const sent = asked.at(-1)!;
    assert.match(sent.url, /anthropic/);
    assert.deepEqual((sent.body.messages as Array<{ content: string }>).map((m) => m.content), [author.automationText(REQUEST, registry, [])]);
    assert.equal(drafted.nodes![0]!.prompt, "Find the news about ⟨im_start⟩ electric cars.");
    assert.equal(drafted.nodes![1]!.prompt.length, 600);
    assert.deepEqual(drafted.edges, [], "an edge to a step that is not there is dropped");
    assert.equal(pipelines.listPipelines().length, 1, "nothing is saved by a draft");
  });

  test("a reply that is not an automation is a failed draft: not mended, and nobody else is asked", async () => {
    for (const reply of [graph("teleport"), `{"nodes": [{"id": "n1", "ability": "${ids[0]}", "prompt": "Do it",}], "edges": []}`, "I cannot help with that.", '{"nodes": [], "edges": []}']) {
      const before = asked.length;
      answer = () => provider(reply);
      const drafted = await press();
      assert.equal(drafted.status, 422, reply);
      assert.match(drafted.ok ? "" : (drafted.reason ?? ""), /Enio's own model was not asked instead/);
      assert.equal(asked.length, before + 1);
    }
  });

  test("a provider that fails is said once, with the key taken out, and is not asked again", async () => {
    const before = asked.length;
    answer = () => new Response(JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }), { status: 401 });
    const failed = await press();
    assert.equal(failed.status, 502);
    const said = failed.ok ? "" : (failed.reason ?? "");
    assert.ok(!said.includes(KEY));
    assert.match(said, /did not draft it/);
    assert.match(said, /Enio's own model was not asked instead/);
    assert.equal(asked.length, before + 1);
    assert.equal(author.draftingNow(), false);
  });

  test("one at a time: a second press while one is being written sends nothing", async () => {
    const before = asked.length;
    let let_go: (r: Response) => void = () => {};
    answer = () => new Promise<Response>((resolve) => (let_go = resolve));
    const first = press();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(author.draftingNow(), true);
    const second = await press();
    assert.equal(second.status, 409);
    let_go(provider(graph(ids[0]!)));
    assert.ok((await first).ok);
    assert.equal(asked.length, before + 1);
    answer = null;
  });
});

describe("Enio's own composer", () => {
  test("is shown the examples it is handed, and none when handed none", async () => {
    const local = (content: string): Response => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
    const systemOf = (): string => String((asked.at(-1)!.body.messages as Array<{ content: string }>)[0]!.content);
    answer = () => local(graph(ids[0]!));
    assert.ok((await pipelines.composePipeline(REQUEST, registry, [], [])).ok);
    assert.ok(!systemOf().includes("Examples:"));
    const example = { name: "made-up", prompt: "a request nobody saved", nodes: [{ id: "n1", abilityId: ids[0]!, prompt: "Do it." }], edges: [] };
    assert.ok((await pipelines.composePipeline(REQUEST, registry, [], [example])).ok);
    assert.ok(systemOf().includes("Examples:\nRequest: a request nobody saved"));
    answer = null;
  });
});

describe("what may reach the sender", () => {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => relative(SRC, join(SRC, f)).split("\\").join("/")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"));
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");
  const imports = (file: string): string[] =>
    [...source(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'`](\.{1,2}\/[^"'`]+)\.js["'`]/gm)].map((hit) => join(dirname(file), hit[1]!).split("\\").join("/") + ".ts");

  test("one route, and nothing a tool, a turn, an automation or a schedule can reach", () => {
    assert.ok(files.length > 100, `${files.length} sources`);
    assert.deepEqual(files.filter((f) => /\bautomation-author\b/.test(source(f)) && f !== "automation-author.ts").sort(), ["pipelines.ts", "routes/automation-author-routes.ts", "routes/index.ts"]);
    assert.deepEqual(files.filter((f) => imports(f).includes("automation-author.ts")), ["routes/automation-author-routes.ts"]);
    assert.deepEqual(files.filter((f) => imports(f).includes("routes/automation-author-routes.ts")), ["routes/index.ts"]);
    const seen = new Set<string>(files.filter((f) => f.startsWith("tools/") || ["agent.ts", "specialists.ts", "pipelines.ts", "tasks.ts"].includes(f)));
    const queue = [...seen];
    while (queue.length > 0) {
      for (const next of imports(queue.pop()!)) {
        if (files.includes(next) && !seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    assert.ok(seen.size > 50, `${seen.size} reached`);
    for (const file of ["automation-author.ts", "routes/automation-author-routes.ts", "routes/index.ts"]) assert.ok(!seen.has(file), `${file} is reached`);
  });

  test("it sends one thing, the text that was held to its mark, and takes nothing from cloud.ts that says who answers chat", () => {
    const text = source("automation-author.ts");
    assert.deepEqual([...text.matchAll(/askProvider\(([^;]*)\);/g)].map((m) => m[1]), ["provider.id, outgoing, signal"]);
    assert.deepEqual([...text.matchAll(/\boutgoing\s*=(?!=)([^;]*);/g)].map((m) => m[1]!.trim()), ["automationText(input.request, registry, servers)"]);
    assert.ok(text.indexOf("input.shown !== markOf(outgoing)") < text.indexOf("askProvider(provider.id"));
    assert.deepEqual([...text.matchAll(/^import .*cloud\.js.*$/gm)].map((m) => m[0]), ['import { apiProviders, askProvider } from "./cloud.js";']);
    const route = source("routes/automation-author-routes.ts");
    assert.ok(!/cloud\.js|cloudChat|currentAuthor/.test(route));
  });
});
