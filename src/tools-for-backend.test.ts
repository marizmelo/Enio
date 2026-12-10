import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The registry is built for real, so everything it reads is redirected.
const scratch = mkdtempSync(join(tmpdir(), "enio-tools-for-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_BACKEND;
delete process.env.ENIO_ROUTING;
delete process.env.MAPLE_BACKEND;
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";

const { toolsFor, complete } = await import("./model.js");
const { BACKENDS } = await import("./backends.js");
const { toWireTool } = await import("./types.js");
const { installApp } = await import("./apps/manifest.js");
const records = await import("./tools/records.js");

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  rmSync(scratch, { recursive: true, force: true });
});

assert.equal(installApp("contacts").ok, true);
const wire = () => records.buildRecordTools().map(toWireTool);
type Arg = { type?: string; properties?: Record<string, unknown>; additionalProperties?: unknown; enum?: string[] };
const arg = (tools: ReturnType<typeof wire>, tool: string, key: string) => tools.find((t) => t.function.name === tool)!.function.parameters.properties[key] as Arg;

describe("the tools as a backend is sent them", () => {
  test("the record tools are built, and their values name no field", () => {
    // If this stops holding, the tests below are about nothing.
    const tools = wire();
    assert.deepEqual(tools.map((t) => t.function.name).sort(), ["add_record", "change_record", "find_records", "show_view"]);
    for (const name of ["add_record", "change_record"]) {
      assert.equal(arg(tools, name, "values").type, "object");
      assert.deepEqual(arg(tools, name, "values").properties, {});
      assert.equal(Object.hasOwn(arg(tools, name, "values"), "additionalProperties"), false);
    }
  });

  test("Enio's own server is sent them as they were measured, byte for byte", () => {
    const tools = wire();
    const before = JSON.stringify(tools);
    const sent = toolsFor(BACKENDS.maple!, tools);
    assert.equal(sent, tools, "not even copied");
    assert.equal(JSON.stringify(sent), before);
  });

  test("a server that enforces the schema is told the argument takes any field", () => {
    // llama.cpp writes a grammar from the schema, and an object that names
    // no field was an object that holds none: every form was values: {}.
    for (const id of ["llamacpp", "ollama", "lmstudio", "custom", "apple"]) {
      const tools = wire();
      const before = JSON.stringify(tools);
      const sent = toolsFor(BACKENDS[id]!, tools);
      for (const name of ["add_record", "change_record"]) assert.equal(arg(sent, name, "values").additionalProperties, true, `${name} on ${id}`);
      assert.equal(JSON.stringify(tools), before, "the registry's own definitions are not written to");
      // Nothing else about them moves.
      const closed = JSON.parse(JSON.stringify(sent)) as typeof sent;
      for (const name of ["add_record", "change_record"]) delete (arg(closed, name, "values") as Record<string, unknown>).additionalProperties;
      assert.equal(JSON.stringify(closed), before);
    }
  });

  test("only an argument that names no field is opened, and one that already says is left alone", () => {
    const tool = (properties: Record<string, unknown>) => ({ type: "function" as const, function: { name: "t", description: "", parameters: { type: "object" as const, properties, required: [] } } });
    const open = (properties: Record<string, unknown>) => toolsFor({ openObjects: true }, [tool(properties)])[0]!.function.parameters.properties as Record<string, Arg>;
    assert.equal(open({ a: { type: "object" } }).a!.additionalProperties, true, "no field list at all");
    assert.equal(open({ a: { type: "object", properties: {} } }).a!.additionalProperties, true);
    assert.equal(open({ a: { type: "object", properties: {}, additionalProperties: false } }).a!.additionalProperties, false, "closed on purpose stays closed");
    assert.equal(Object.hasOwn(open({ a: { type: "object", properties: { x: { type: "string" } } } }).a!, "additionalProperties"), false, "a listed field is the list");
    assert.equal(Object.hasOwn(open({ a: { type: "string" } }).a!, "additionalProperties"), false);
    assert.equal(Object.hasOwn(open({ a: { type: "array", items: { type: "object" } } }).a!, "additionalProperties"), false, "one level only");
    // A tool that takes nothing is an empty object at the top, and that is right.
    const none = tool({});
    assert.equal(toolsFor({ openObjects: true }, [none])[0], none);
    assert.equal(Object.hasOwn(none.function.parameters, "additionalProperties"), false);
  });

  test("every backend says which it is, and only the managed server is sent them closed", () => {
    assert.deepEqual(Object.values(BACKENDS).filter((b) => !b.openObjects).map((b) => b.id), ["maple"]);
    for (const b of Object.values(BACKENDS)) assert.equal(typeof b.openObjects, "boolean", b.id);
  });

  test("a request carries the tools the way the active backend takes them", async () => {
    // The default backend is the managed server: the request holds them as built.
    let body: { tools?: unknown } = {};
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      body = JSON.parse(String(init?.body));
      return new Response("data: [DONE]\n\n", { status: 200 });
    }) as typeof fetch;
    const tools = wire();
    await complete([{ role: "user", content: "hello" }], tools);
    assert.equal(JSON.stringify(body.tools), JSON.stringify(tools));
  });
});
