#!/usr/bin/env node
/**
 * Write docs/reference.md from the code (src/reference.ts).
 *
 *   npm run reference          # builds, then writes the page
 *
 * Run it after adding or changing a tool, an agent, a step of an
 * automation, a pack, a panel, a kind of field, a notification or an HTTP
 * path. reference.test.ts fails until the page on disk is what the code
 * says, and its message names this command.
 *
 * The environment is pointed at a scratch folder before anything is
 * imported, as the suites do: the page must come out the same on every
 * machine, and nothing here has any business opening the developer's own
 * data folder to write a file of documentation.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const built = join(repo, "dist", "reference.js");
if (!existsSync(built)) {
  console.error("dist/reference.js is missing — run `npm run build` first.");
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), "enio-reference-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-such-mcp.json");
// The packs and the apps that ship are part of the page: these two must
// read the checkout, whatever the shell that runs this has set.
delete process.env.ENIO_BUILTIN_PACKS;
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;

const { renderReference, REFERENCE_PATH } = await import(pathToFileURL(built).href);
const page = renderReference(repo);
const file = join(repo, REFERENCE_PATH);
const before = existsSync(file) ? readFileSync(file, "utf8") : null;
if (before === page) {
  console.log(`${REFERENCE_PATH} is up to date.`);
} else {
  writeFileSync(file, page);
  console.log(`${before === null ? "Wrote" : "Updated"} ${REFERENCE_PATH}.`);
}
