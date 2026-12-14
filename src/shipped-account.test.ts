import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * No account comes with Enio.
 *
 * The address Enio sends from is one each person makes for their own
 * install and connects under Settings; it is kept in the data folder and
 * nowhere else. The owner asked whether theirs shipped. It did not, and
 * nothing said so: an address pasted into an example, a fixture, a page of
 * the docs or a default would have gone out with every copy, and no other
 * test reads for it.
 */

// Before the first import: config reads these at load.
const scratch = mkdtempSync(join(tmpdir(), "enio-shipped-account-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");

const ROOT = join(import.meta.dirname, "..");

/** Folders that are installed, built or fetched, and are nobody's source. */
const SKIPPED = new Set(["node_modules", "dist", "build", "out", "coverage"]);
const TEXT = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".md", ".sh", ".py", ".yml", ".yaml",
  ".html", ".css", ".svg", ".txt", ".plist", ".applescript", ".toml",
]);

function shipped(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || SKIPPED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) shipped(path, out);
    // A test's own made-up people are not what an install is given, and
    // the lock file is other projects' maintainers.
    else if (TEXT.has(extname(entry.name)) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) && entry.name !== "package-lock.json") out.push(path);
  }
  return out;
}

/**
 * A mailbox at a provider where an address is a person's. example.com and
 * a project's own domain are not on it: those are what a page or a fixture
 * should use.
 */
const PERSONAL = /[A-Za-z0-9._%+-]+@(?:gmail|googlemail|outlook|hotmail|live|icloud|me|mac|yahoo|proton|protonmail|pm|fastmail|aol|gmx)\.(?:com|me|net)\b/gi;

describe("no account comes with Enio", () => {
  test("a new install has no account, Enio's or anybody's", async () => {
    const { listAccounts, defaultAccountId } = await import("./accounts.js");
    assert.deepEqual(listAccounts(), []);
    assert.equal(defaultAccountId(), null);
  });

  test("nothing that ships names somebody's mailbox", () => {
    const files = shipped(ROOT);
    // npm test runs the copy in dist/: a walk that came back empty would
    // pass everything.
    assert.ok(files.length > 300, `the walk found ${files.length} files`);
    assert.ok(files.some((f) => f.endsWith(join("src", "accounts.ts"))), "the walk did not reach src/");
    assert.ok(files.some((f) => f.endsWith("install.sh")), "the walk did not reach the installer");
    const found: string[] = [];
    for (const file of files) {
      if (statSync(file).size > 4_000_000) continue;
      for (const hit of readFileSync(file, "utf8").match(PERSONAL) ?? []) found.push(`${relative(ROOT, file)}: ${hit}`);
    }
    assert.deepEqual(found, [], "an address at a personal mail provider is in what ships; use example.com");
  });
});
