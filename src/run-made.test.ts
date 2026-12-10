import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * "Launch the app" in a conversation that made one is the coder's. The
 * grammar is closed and the list of what it leaves alone is the point: a
 * request that names an app is a computer app's, and is routed as before.
 */
const root = mkdtempSync(join(tmpdir(), "enio-run-made-"));
process.env.ENIO_DATA_DIR = join(root, "data");
process.env.ENIO_WORKSPACE = join(root, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(root, "machine");
process.env.ENIO_MCP_CONFIG = join(root, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(root, "skills");

const { asksToRunMade, madeCodeWords, runsWhatItMade } = await import("./run-made.js");

describe("launch the app, said of the one the conversation made", () => {
  test("is read when nothing names the app", () => {
    for (const said of [
      "launch the app for me", // the owner's
      "run the app",
      "Start the dev server",
      "can you start the server again?",
      "please launch my app",
      "ok, run the project now",
      "serve the site locally",
      "preview the app in the browser",
      "spin up the dev server for me please",
    ]) assert.equal(asksToRunMade(said), true, said);
  });

  test("is left to the router when an app is named, or it is another thing asked", () => {
    for (const said of [
      "launch the Notes app",
      "open the app",
      "open Chrome",
      "launch Spotify for me",
      "run the tests",
      "run the todo app's tests",
      "start a timer",
      "how do I launch the app?",
      "why does the app not start?",
      "launch the app and email Ana the link",
      "start the server on port 8080 with the debug flag",
      "run it",
      "launch",
    ]) assert.equal(asksToRunMade(said), false, said);
  });

  test("only a conversation that made a code project counts", () => {
    const store = join(root, "ws", "assets");
    const asset = (id: string, conversationId: string, files: Record<string, string>) => {
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(store, id, name, ".."), { recursive: true });
        writeFileSync(join(store, id, name), text);
      }
      writeFileSync(join(store, id, ".asset.json"), JSON.stringify({
        id, createdAt: Date.now(), request: id.includes("todo") ? "build a todo app in react" : "a letter", agents: ["coder"], source: "chat", conversationId, conversationTitle: "", projectId: null,
      }));
    };
    asset("2026-12-09-1936-react-todo-app", "conv-code", { "package.json": '{"name":"todo","scripts":{"dev":"vite"}}', "index.html": "<div id=root></div>", "src/main.jsx": "1" });
    asset("2026-12-09-1940-letter", "conv-doc", { "letter.md": "# Dear Ana" });
    assert.deepEqual([...madeCodeWords("conv-code")!].sort(), ["app", "build", "react", "todo"]);
    assert.equal(madeCodeWords("conv-doc"), null, "a document is not something to launch");
    assert.equal(madeCodeWords("conv-nothing"), null);
    assert.equal(madeCodeWords(null), null);
    // Called the way its maker would call it (the owner's second try).
    assert.equal(runsWhatItMade("launch the todo app for me", "conv-code"), true);
    assert.equal(runsWhatItMade("start the react todo app", "conv-code"), true);
    assert.equal(runsWhatItMade("launch the app", "conv-code"), true);
    // Another app's name is another app, and nothing made is nothing to run.
    assert.equal(runsWhatItMade("launch the Notes app", "conv-code"), false);
    assert.equal(runsWhatItMade("launch the calendar app for me", "conv-code"), false);
    assert.equal(runsWhatItMade("launch the todo app for me", "conv-doc"), false);
    assert.equal(runsWhatItMade("launch the app", "conv-nothing"), false);
  });
});
