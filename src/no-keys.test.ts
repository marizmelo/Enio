import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * No key ships with the code.
 *
 * A cloud model's key is saved from the window into `cloud.json` in the
 * machine's state folder, outside this checkout, and Enio's own bearer
 * token is beside it. Neither belongs in a file that is committed or
 * packed into the app, and nothing else in the toolchain looks: a key
 * pasted into a test to try one request, or a state folder pointed inside
 * the checkout for an afternoon, commits like any other line.
 *
 * So this reads every text file the repository holds and fails on anything
 * shaped like a real key. The keys the suites make up are deliberately too
 * short to match ("sk-ant-author-test-0001"); a made-up key long enough to
 * match fails here, and the answer is a shorter one, never an exception.
 *
 * What it cannot see: a key in a shape nobody listed, and the history. The
 * shapes are the providers' as they are commonly issued, not read from a
 * reference, so this is a net and not a proof.
 */
const ROOT = join(import.meta.dirname, "..");

/** Folders that are not the repository's own text: dependencies, build
 *  output, the packaged app, the model runtime, and git's own. */
const SKIP = new Set(["node_modules", ".git", "dist", "build", "runtime", "__pycache__", "worktrees"]);
const TEXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|sh|py|yml|yaml|html|css|svg|plist|swift|applescript|txt|toml)$|(?:^|\/)(?:LICENSE|\.gitignore|\.env[^/]*)$/;

function textFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) textFiles(full, out);
    } else if (entry.isFile() && TEXT.test(full) && entry.name !== "package-lock.json") {
      out.push(relative(ROOT, full).split("\\").join("/"));
    }
  }
  return out;
}

/** What a real key looks like, by who issues it. */
const SHAPES: Array<[string, RegExp]> = [
  ["an Anthropic key", /\bsk-ant-[A-Za-z0-9_-]{40,}/],
  ["an OpenAI key", /\bsk-(?!ant-)[A-Za-z0-9_-]{40,}/],
  ["a Google key", /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/],
  ["an xAI key", /\bxai-[A-Za-z0-9]{40,}/],
  ["a GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];
const shapeOf = (text: string): string | null => SHAPES.find(([, shape]) => shape.test(text))?.[0] ?? null;

describe("no key ships with the code", () => {
  const files = textFiles(ROOT);

  test("the repository was found, and the reading catches each shape", () => {
    // This runs from a build folder. A walk that came back empty would pass everything below.
    assert.ok(files.length > 400, `${files.length} files under ${ROOT}`);
    for (const known of ["src/cloud.ts", "src/cloud-chat.test.ts", "desktop/main.js", "desktop/renderer/src/App.jsx", "docs/models.md", "CLAUDE.md", ".gitignore", "searxng/settings.yml"]) {
      assert.ok(files.includes(known), known);
    }
    // Built here and never written out, so this file is not what it looks for.
    const tail = (n: number): string => "aB3".repeat(n).slice(0, n);
    for (const real of [`sk-ant-api03-${tail(90)}`, `sk-proj-${tail(60)}`, `sk-${tail(48)}`, `AIza${tail(35)}`, `xai-${tail(80)}`, `ghp_${tail(36)}`, `-----BEGIN ${"PRIVATE"} KEY-----`]) {
      assert.ok(shapeOf(`const key = "${real}";`), `${real.slice(0, 8)}… is read as a key`);
    }
    // And the made-up keys the suites use are not: they are short on purpose.
    for (const made of ["sk-ant-author-test-0001", "sk-ant-TURNSECRET-0123456789abcdefghij", "sk-openai-CUTTEST-0123456789abcdefghij", "AIzaSy-CHATSECRET-0123456789abcdefghi", "xai-CHATSECRET-0123456789abcdef"]) {
      assert.equal(shapeOf(made), null, made);
    }
  });

  test("no file holds anything shaped like a real key", () => {
    const found: string[] = [];
    for (const file of files) {
      // A bundle or a data file that grew past this is not source.
      if (statSync(join(ROOT, file)).size > 4_000_000) continue;
      const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
      lines.forEach((line, i) => {
        const what = shapeOf(line);
        // The place and the kind, never the value: a failure is printed.
        if (what) found.push(`${file}:${i + 1} holds ${what}`);
      });
    }
    assert.deepEqual(found, [], "take the key out, and revoke it at the provider: it has been on disk in a checkout");
  });

  test("where keys are kept is never a file of the repository", () => {
    // cloud.json and token live in the machine's state folder. One of them
    // inside the checkout means that folder was pointed here.
    const kept = files.filter((file) => /(?:^|\/)(?:cloud\.json|token|\.env(?:\.[^/]*)?)$/.test(file));
    assert.deepEqual(kept, []);
    const ignored = readFileSync(join(ROOT, ".gitignore"), "utf8").split("\n").map((line) => line.trim());
    for (const rule of ["token", "cloud.json", ".env", ".env.*", "*.pem"]) assert.ok(ignored.includes(rule), `.gitignore lists ${rule}`);
  });

  test("the packaged app is made of the window's own files and nothing else", () => {
    // A folder added to this list is packed into every installed copy. It
    // fails here by being new, and whoever adds it says what is in it.
    const build = (JSON.parse(readFileSync(join(ROOT, "desktop", "package.json"), "utf8")) as { build: { files: string[]; extraResources?: unknown; extraFiles?: unknown } }).build;
    // background.js is the keep-running setting and the restart delay: it
    // reads and writes one switch and holds nothing of a person's.
    // model-server.js is the table of model servers and which one the agent
    // will use: addresses and a rule, nothing of a person's.
    assert.deepEqual(build.files, ["assets/**/*", "main.js", "package.json", "preload.js", "appearance.js", "terminal.js", "terminal-watch.js", "background.js", "model-server.js", "renderer/**/*"]);
    assert.equal(build.extraResources, undefined);
    assert.equal(build.extraFiles, undefined);
  });

  test("every file the window's main process loads is in the package", () => {
    // The list above is written by hand, and a file main.js requires that is
    // not on it builds and signs clean and fails when the installed app is
    // opened: background.js was left off for a day and nothing said so.
    const desktop = join(ROOT, "desktop");
    const listed = new Set((JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")) as { build: { files: string[] } }).build.files);
    const seen = new Set(["main.js", "preload.js"]);
    const queue = [...seen];
    const missing: string[] = [];
    while (queue.length) {
      const file = queue.pop() as string;
      const source = readFileSync(join(desktop, file), "utf8");
      for (const match of source.matchAll(/require\(\s*["'](\.\/[^"']+)["']\s*\)/g)) {
        const name = (match[1] as string).slice(2);
        const asked = name.endsWith(".js") || name.endsWith(".json") ? name : `${name}.js`;
        if (!listed.has(asked)) missing.push(`${file} requires ${asked}`);
        else if (asked.endsWith(".js") && !seen.has(asked)) { seen.add(asked); queue.push(asked); }
      }
    }
    assert.ok(seen.size > 2, "main.js was read and requires files of its own");
    assert.deepEqual(missing, [], "add the file to build.files in desktop/package.json, and to the list above");
  });
});
