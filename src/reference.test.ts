import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

// Nothing here builds the registry, but the modules the reference reads
// load config, and config reads these at import. Redirected like every
// suite that could touch the developer's own folders.
const scratch = mkdtempSync(join(tmpdir(), "enio-reference-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-such-mcp.json");
// The packs that ship are part of the page.
delete process.env.ENIO_BUILTIN_PACKS;
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;

const ROOT = join(import.meta.dirname, "..");
const ref = await import("./reference.js");
const { NOTICES, NOTIFIER } = await import("./notices.js");

/** Every .ts under src that is not a test, with its path from the root. */
function sources(dir = join(ROOT, "src"), under = "src"): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = `${under}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sources(full, rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push({ file: rel, text: readFileSync(full, "utf8") });
  }
  return out;
}

/**
 * The reference is an output of the code. These tests are what make adding
 * something to Enio and not to the page a failing build, in the two ways
 * that can happen: a row added to a table the page reads, and a thing
 * added where there is no table, only a list in reference.ts with a
 * sentence per row.
 */
describe("the developer reference", () => {
  test("the page on disk is what the code says", () => {
    const file = join(ROOT, ref.REFERENCE_PATH);
    assert.ok(existsSync(file), `${ref.REFERENCE_PATH} is missing: run npm run reference`);
    const onDisk = readFileSync(file, "utf8");
    const now = ref.renderReference(ROOT);
    if (onDisk === now) return;
    // The first line that differs, so the failure says what was added
    // without printing a page.
    const a = onDisk.split("\n");
    const b = now.split("\n");
    const at = b.findIndex((line, i) => line !== a[i]);
    const line = at < 0 ? a.length : at;
    assert.fail(
      `${ref.REFERENCE_PATH} is out of step with the code. Run: npm run reference\n` +
        `first difference at line ${line + 1}:\n  on disk: ${a[line] ?? "(nothing)"}\n  code:    ${b[line] ?? "(nothing)"}`,
    );
  });

  test("the page comes out the same twice", () => {
    // A set iterated in insertion order, a folder listed unsorted: either
    // would make the first test pass on one machine and fail on the next.
    assert.equal(ref.renderReference(ROOT), ref.renderReference(ROOT));
  });

  test("every key GET /capabilities answers has a line, and no line is for a key that is gone", () => {
    const sent = ref.capabilityKeys(ROOT);
    // A reader that found nothing would agree with an empty list.
    assert.ok(sent.length >= 12, `only ${sent.length} keys were read from src/server.ts: the reader no longer finds the payload`);
    const said = Object.keys(ref.CAPABILITY_KEYS);
    assert.deepEqual(
      sent.filter((k) => !said.includes(k)),
      [],
      "a key was added to GET /capabilities with no line in CAPABILITY_KEYS (src/reference.ts)",
    );
    assert.deepEqual(
      said.filter((k) => !sent.includes(k)),
      [],
      "CAPABILITY_KEYS (src/reference.ts) describes a key GET /capabilities no longer sends",
    );
  });

  test("every group of HTTP paths has a line, and no line is for a group that is gone", () => {
    const found = ref.routeAreas(ROOT).map((r) => r.area);
    assert.ok(found.length >= 30, `only ${found.length} groups of paths were read from the sources: the reader no longer finds the routes`);
    const said = Object.keys(ref.ROUTE_AREAS);
    assert.deepEqual(
      found.filter((a) => !said.includes(a)),
      [],
      "a new first path segment has no line in ROUTE_AREAS (src/reference.ts)",
    );
    assert.deepEqual(
      said.filter((a) => !found.includes(a)),
      [],
      "ROUTE_AREAS (src/reference.ts) describes paths no source answers",
    );
  });

  test("every file that answers HTTP requests is read for its paths", () => {
    // A route module added to FEATURE_ROUTES under another name than
    // *-routes.ts would be answered and never listed.
    const index = readFileSync(join(ROOT, "src", "routes", "index.ts"), "utf8");
    const imported = [...index.matchAll(/from "\.\/([a-z-]+)\.js"/g)].map((m) => m[1]!);
    assert.ok(imported.length >= 10, "the route modules should be findable in src/routes/index.ts");
    for (const name of imported) assert.ok(name.endsWith("-routes"), `src/routes/${name}.ts is a route module the reference does not read`);
  });

  test("a notification is raised only where a row says so", () => {
    const naming = sources()
      .filter((s) => s.text.includes(NOTIFIER.name))
      .map((s) => s.file)
      // The table itself and the page's generator say the name; neither calls it.
      .filter((f) => f !== "src/notices.ts" && f !== "src/reference.ts");
    assert.ok(naming.includes(NOTIFIER.file), `${NOTIFIER.name} should be found in ${NOTIFIER.file}`);
    const rows = NOTICES.map((n) => n.from);
    assert.deepEqual(
      naming.filter((f) => !rows.includes(f)),
      [],
      `a file names ${NOTIFIER.name} with no row in NOTICES (src/notices.ts): say when it notifies and what it says`,
    );
    assert.deepEqual(
      rows.filter((f) => !naming.includes(f)),
      [],
      "NOTICES (src/notices.ts) has a row for a file that no longer notifies",
    );
    assert.equal(new Set(NOTICES.map((n) => n.id)).size, NOTICES.length, "two notices share an id");
  });

  test("no tool can raise a notification", () => {
    // The rule the table states. A tool that imported the notifier, or the
    // scheduler that holds it, would be a model deciding to interrupt.
    for (const s of sources(join(ROOT, "src", "tools"), "src/tools")) {
      assert.ok(!s.text.includes(NOTIFIER.name), `${s.file} names ${NOTIFIER.name}`);
    }
  });

  test("every file the page points a developer at exists", () => {
    const named = [...ref.SECTIONS.flatMap((s) => s.from), ...ref.ADDING.flatMap((a) => a.where), ...NOTICES.map((n) => n.from), NOTIFIER.file];
    for (const path of named) assert.ok(existsSync(join(ROOT, path)), `the reference names ${path}, which is not there`);
  });

  test("every agent, tool and step is on the page", async () => {
    // Held by the first test already, through the generator. Kept as its
    // own check so that a section dropped from SECTIONS fails here by name
    // and not as a diff.
    const page = ref.renderReference(ROOT);
    const { SPECIALISTS } = await import("./specialists.js");
    const { BUILTIN_TOOL_NAMES } = await import("./tool-traits.js");
    const { ABILITIES } = await import("./abilities.js");
    for (const s of SPECIALISTS) assert.ok(page.includes(`| \`${s.name}\` |`), `no row for the agent ${s.name}`);
    for (const t of BUILTIN_TOOL_NAMES) assert.ok(page.includes(`| \`${t}\` |`), `no row for the tool ${t}`);
    for (const a of ABILITIES) assert.ok(page.includes(`\`${a.id}\``), `no row for the step ${a.id}`);
    for (const n of NOTICES) assert.ok(page.includes(`| \`${n.id}\` |`), `no row for the notification ${n.id}`);
  });

  test("CLAUDE.md says the page is written again when something is added", () => {
    // The one case no test can see is a kind of capability nothing lists.
    // That is a rule for whoever is making the change, and a rule nobody
    // is told is not one.
    const rules = readFileSync(join(ROOT, "CLAUDE.md"), "utf8");
    assert.ok(rules.includes("npm run reference"), "CLAUDE.md no longer names the command that writes the reference");
    assert.ok(rules.includes(ref.REFERENCE_PATH), `CLAUDE.md no longer names ${ref.REFERENCE_PATH}`);
  });
});
