import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A code folder Enio made becomes a project by a person's press and no
 * other way. What breaks quietly here: a path that is not a made code
 * folder being attached, a second press making a second project, the
 * conversation left outside the project it now works in, and a tool
 * finding its way to any of it.
 */
const root = mkdtempSync(join(tmpdir(), "enio-made-project-"));
process.env.ENIO_DATA_DIR = join(root, "data");
process.env.ENIO_WORKSPACE = join(root, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(root, "machine");
process.env.ENIO_MCP_CONFIG = join(root, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(root, "skills");

const { filesToReadFirst, madeCode, onlyGreets, openMadeAsProject, projectHolding, sourceFiles } = await import("./made-project.js");
const { activeProject, closeProject, listProjects } = await import("./project.js");
const store = await import("./memory/store.js");
const { closeDb, getDb } = await import("./memory/db.js");

after(() => {
  closeDb();
  rmSync(root, { recursive: true, force: true });
});

const assets = join(root, "ws", "assets");
function asset(id: string, files: Record<string, string>, request = "build a todo app in react"): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(assets, id, name)), { recursive: true });
    writeFileSync(join(assets, id, name), text);
  }
  writeFileSync(join(assets, id, ".asset.json"), JSON.stringify({
    id, createdAt: Date.now(), request, agents: ["coder"], source: "chat", conversationId: null,
  }));
}
const APP = "2026-12-09-1936-react-todo-app";
asset(APP, {
  "react-todo-app/package.json": '{"name":"todo","scripts":{"dev":"vite"}}',
  "react-todo-app/package-lock.json": "{}",
  "react-todo-app/index.html": "<title>Todo App</title><div id=root></div><script type=module src=/src/main.jsx></script>",
  "react-todo-app/vite.config.js": "export default {};",
  "react-todo-app/src/main.jsx": "import App from './App';\n",
  "react-todo-app/src/App.jsx": "export default function App() { return null; }\n",
  "react-todo-app/src/index.css": "body { margin: 0 }\n",
  "react-todo-app/node_modules/react/index.js": "module.exports = {};",
  "react-todo-app/dist/bundle.js": "built",
  "react-todo-app/public/logo.png": "png",
});
asset("2026-12-09-1940-letter", { "letter.md": "# Dear Ana", "notes.md": "# Notes" }, "a letter");
const inApp = (rel: string) => `assets/${APP}/react-todo-app/${rel}`;

describe("a made code folder, opened as a project", () => {
  test("only a code folder the store holds is one", () => {
    assert.equal(madeCode(inApp("src/App.jsx"))?.folder, join(assets, APP, "react-todo-app"), "stepped into the one folder everything is in");
    assert.equal(madeCode("assets/2026-12-09-1940-letter/letter.md"), null, "documents are not a code project");
    assert.equal(madeCode("assets/nothing/here.js"), null);
    assert.equal(madeCode("../../etc/passwd"), null);
    assert.equal(madeCode(""), null);
    assert.throws(() => openMadeAsProject("assets/2026-12-09-1940-letter/letter.md"), /not a code folder Enio made/);
    assert.equal(listProjects().length, 0, "a refusal makes nothing");
  });

  test("the press makes a code project of that one folder, opens it, and brings the conversation", () => {
    closeProject();
    const sessionId = store.startSession();
    const project = openMadeAsProject(inApp("src/App.jsx"), sessionId);
    assert.equal(project.type, "code");
    assert.equal(project.name, "react todo app", "the folder's own name");
    assert.match(project.description, /^Made by Enio, asked for as: build a todo app in react$/);
    assert.deepEqual(project.attachments.map((a) => [a.alias, a.kind]), [["react-todo-app", "folder"]]);
    assert.equal(activeProject()?.id, project.id);
    const row = getDb().prepare("SELECT project_id AS p FROM sessions WHERE id = ?").get(sessionId) as { p: string | null };
    assert.equal(row.p, project.id, "the conversation is the project's now");
    assert.equal(projectHolding(join(assets, APP, "react-todo-app"))?.id, project.id);
  });

  test("an asset that holds two projects: the one the file is in", () => {
    // The owner's: a first try at the top of the dated folder, the live
    // app in a folder under it, a package.json in each.
    const TWO = "2026-12-09-2001-two-apps";
    asset(TWO, {
      "package.json": '{"name":"first-try"}',
      "src/App.jsx": "export default function Old() { return null; }\n",
      "todo/package.json": '{"name":"todo"}',
      "todo/src/App.jsx": "export default function App() { return null; }\n",
    });
    assert.equal(madeCode(`assets/${TWO}/todo/src/App.jsx`)?.folder, join(assets, TWO, "todo"));
    assert.equal(madeCode(`assets/${TWO}/src/App.jsx`)?.folder, join(assets, TWO));
  });

  test("a second press, from any file of it, opens the same project", () => {
    closeProject();
    const again = openMadeAsProject(inApp("index.html"));
    assert.equal(listProjects().length, 1);
    assert.equal(activeProject()?.id, again.id);
  });

  test("a conversation that has a project keeps it", () => {
    const first = listProjects()[0]!;
    const owned = store.startSession(); // stamped with the open project
    assert.equal(store.adoptConversation(owned, "another-project"), false);
    const row = getDb().prepare("SELECT project_id AS p FROM sessions WHERE id = ?").get(owned) as { p: string | null };
    assert.equal(row.p, first.id);
  });
});

describe("what a code folder is made of", () => {
  const folder = join(assets, APP, "react-todo-app");
  test("names only: nothing installed, built, locked or binary", () => {
    assert.deepEqual(sourceFiles(folder), ["index.html", "package.json", "vite.config.js", "src/App.jsx", "src/index.css", "src/main.jsx"]);
    assert.deepEqual(sourceFiles(folder, 2), ["index.html", "package.json"]);
  });

  test("read first: newest edit first, whole files within the cap, no configuration", () => {
    const at = (rel: string, seconds: number) => utimesSync(join(folder, rel), seconds, seconds);
    at("index.html", 1000);
    at("src/main.jsx", 2000);
    at("src/index.css", 3000);
    at("src/App.jsx", 4000);
    assert.deepEqual(filesToReadFirst(folder, 10_000), ["src/App.jsx", "src/index.css", "src/main.jsx", "index.html"]);
    assert.deepEqual(filesToReadFirst(folder, 10_000, 2), ["src/App.jsx", "src/index.css"]);
    // A file that does not fit is passed over, never cut; the next is tried.
    writeFileSync(join(folder, "src/App.jsx"), "x".repeat(500));
    at("src/App.jsx", 4000);
    assert.deepEqual(filesToReadFirst(folder, 100), ["src/index.css", "src/main.jsx"]);
    assert.deepEqual(filesToReadFirst(folder, 5), []);
  });
});

describe("a message that is not about the code", () => {
  test("is a greeting or a thank-you and nothing else; anything else is read for", () => {
    for (const said of ["hello", "Hi there", "thanks!", "thank you so much", "ok", "great.", "good morning", "got it"]) {
      assert.equal(onlyGreets(said), true, said);
    }
    for (const said of [
      "fix it",
      "still not loading CSS", // the owner's
      "the css is broken",
      "ok, make the delete button red",
      "thanks, now add a counter",
      "hello world is not printing",
      "why is the list empty?",
      "do I need to recompile, or is it hot reload?",
      "good, but the heading is wrong",
    ]) assert.equal(onlyGreets(said), false, said);
  });
});

describe("a project is made and opened by a person", () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const src = join(repo, "src");
  const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .filter((f) => statSync(join(src, f)).isFile());

  test("nothing but the authed routes names the call that does it", () => {
    assert.ok(sources.length > 100, `walked ${sources.length} sources`);
    const naming = sources.filter((f) => /\b(openMadeAsProject|adoptConversation)\b/.test(readFileSync(join(src, f), "utf8"))).sort();
    assert.deepEqual(naming, ["made-project.ts", "memory/store.ts", "server.ts"]);
    // And no tool makes, attaches to or opens a project by any other name.
    const tools = sources.filter((f) => f.startsWith("tools/"));
    assert.ok(tools.length > 10, `walked ${tools.length} tool sources`);
    const reaching = tools.filter((f) => /\b(createProject|attachPath|openProject|closeProject)\b/.test(readFileSync(join(src, f), "utf8")));
    assert.deepEqual(reaching, []);
  });
});
