import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const scratch = mkdtempSync(join(tmpdir(), "enio-handoff-chat-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "no-skills");

const { conversationText, writeConversationFile, HandoffChatRefused } = await import("./handoff-chat.js");
const { startSession, logMessage } = await import("./memory/store.js");
const { config } = await import("./config.js");

after(() => rmSync(scratch, { recursive: true, force: true }));

const THREAD = [
  { role: "user", content: "what is the capital of Peru?" },
  { role: "assistant", content: "Lima." },
  { role: "user", content: "set volume to 45 percent" },
  { role: "assistant", content: "Here is what I would do. Nothing has run yet." },
  { role: "assistant", content: "You ran the plan: Set the system volume to 45 percent" },
  { role: "user", content: "set volume to 60%" },
  { role: "assistant", content: "I did not manage to write the steps for that, so nothing is proposed and nothing has run." },
  { role: "user", content: 'The answer was not enough. Package this task into a handoff prompt for a bigger model: "set volume to 60%"' },
  { role: "assistant", content: "# Handoff: set volume to 60%\n\nPackage a clear, self-contained prompt for a larger AI model." },
  { role: "user", content: "hi" },
  { role: "assistant", content: "Hello! How can I assist you today?" },
];

describe("a conversation written up for an AI installed here", () => {
  test("the request, what Enio replied to it, and the conversation before it, as they are stored", () => {
    const text = conversationText(THREAD, "set volume to 60%", "macOS (darwin 25.0.0, arm64)")!;
    const part = (heading: string): string => text.split(`## ${heading}\n`)[1]!.split("\n## ")[0]!.trim();
    assert.match(text, /^# Hand-off: set volume to 60%\n/);
    assert.equal(part("The request"), "set volume to 60%");
    assert.equal(part("What Enio replied"), "I did not manage to write the steps for that, so nothing is proposed and nothing has run.");
    const before = part("The conversation before it");
    assert.ok(before.indexOf("what is the capital of Peru?") < before.indexOf("set volume to 45 percent"), "in order");
    assert.ok(before.includes("**Enio:**\n\nYou ran the plan: Set the system volume to 45 percent"));
    // What came after the request is not what it was asked about.
    assert.ok(!text.includes("Hello! How can I assist"));
    assert.match(text, /The computer: macOS \(darwin 25\.0\.0, arm64\)\./);
    assert.match(text, /You cannot run anything on their computer/);
  });

  test("the old hand-off's request and the prompt Enio's model wrote for it are left out, and are never the request", () => {
    const text = conversationText(THREAD, "hi", "x")!;
    assert.ok(!text.includes("Package this task"), "the request for a hand-off");
    assert.ok(!text.includes("Package a clear, self-contained prompt"), "what the model wrote for it");
    assert.ok(text.includes("set volume to 60%"));
    assert.equal(conversationText(THREAD, THREAD[7]!.content, "x"), null);
    assert.equal(conversationText(THREAD, "/ask-bigger-model @coder do it", "x"), null);
  });

  test("the newest message with those words is the one meant, however it was spaced or cased", () => {
    const text = conversationText(THREAD, "  Set  volume to 45 PERCENT ", "x")!;
    assert.ok(text.includes("## What Enio replied\n\nHere is what I would do. Nothing has run yet.\n\n---\n\nYou ran the plan"));
    assert.ok(!text.split("## The conversation before it")[1]!.includes("set volume to 60%"));
  });

  test("a request that is not in the conversation writes nothing", () => {
    assert.equal(conversationText(THREAD, "delete everything", "x"), null);
    assert.equal(conversationText(THREAD, "", "x"), null);
    assert.equal(conversationText([], "hi", "x"), null);
  });

  test("a long message is cut and said to be, and a long conversation keeps its newest end", () => {
    const long = [
      { role: "user", content: "FIRST " + "a".repeat(30_000) },
      { role: "assistant", content: "b".repeat(30_000) },
      { role: "user", content: "middle question" },
      { role: "assistant", content: "c".repeat(9_000) },
      { role: "user", content: "the last one" },
    ];
    const text = conversationText(long, "the last one", "x")!;
    assert.ok(text.length < 60_000, String(text.length));
    assert.ok(text.includes("[… the rest of this message is left out]"));
    assert.ok(text.includes("middle question"));
    assert.ok(text.includes("## What Enio replied\n\n(nothing)"));
    const first = conversationText([{ role: "user", content: "only this" }], "only this", "x")!;
    assert.ok(first.includes("(this was the first message)"));
  });

  test("the file is an asset of its own, named for a hand-off, and holds what is stored", () => {
    const sid = startSession();
    logMessage(sid, "user", "how do I mute the sound?");
    logMessage(sid, "assistant", "I cannot do that.");
    const { path } = writeConversationFile(sid, "how do I mute the sound?");
    assert.match(path, /^assets\/[^/]+\/handoff-chat-how-do-i-mute-the-sound\.md$/);
    const full = join(config.workspace, path);
    assert.ok(readFileSync(full, "utf8").includes("## What Enio replied\n\nI cannot do that."));
    assert.ok(existsSync(join(dirname(full), ".asset.json")), "with its origin beside it");
    assert.throws(() => writeConversationFile(sid, "something never asked"), HandoffChatRefused);
  });
});

describe("who writes it and who sends it", () => {
  // The suite runs from the build folder; the sources are beside it.
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [join(dir, e.name)] : [],
    );
  const all = files(src);

  test("the file is the harness's: this module asks no model and sends nothing", () => {
    assert.ok(all.length > 100, `${all.length} sources`);
    const own = readFileSync(join(src, "handoff-chat.ts"), "utf8");
    const imports = [...own.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(imports.sort(), ["./assets.js", "./config.js", "./memory/store.js", "node:fs", "node:os", "node:path"]);
    assert.ok(!/\bfetch\(|\bspawn\(|import\(/.test(own));
  });

  test("one route reaches it, off a press, and runs the file through an installed CLI only", () => {
    const naming = all.filter((f) => /\bwriteConversationFile\b/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1));
    assert.deepEqual(naming.sort(), ["handoff-chat.ts", "routes/handoffs-routes.ts"]);
    const route = readFileSync(join(src, "routes", "handoffs-routes.ts"), "utf8");
    const at = route.indexOf('"/handoffs/from-conversation"');
    const body = route.slice(at, route.indexOf("const answerRoute"));
    assert.match(body, /availableAgents\(\)\.find\(\(a\) => a\.kind === "cli" && a\.id === body\.provider\)/);
    assert.match(body, /if \(!agent \|\| !agent\.available\)/);
    assert.match(body, /conversationExists\(sessionId\)/);
    assert.ok(body.indexOf("writeConversationFile(") < body.indexOf("startHandoffRun(path, agent.id)"));
  });
});
