import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "enio-list-folder-"));
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
const ws = process.env.ENIO_WORKSPACE;
const put = (rel: string, text = "x") => {
  mkdirSync(join(ws, rel, ".."), { recursive: true });
  writeFileSync(join(ws, rel), text);
};
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const { listFolder } = await import("./tools/fs.js");

test("a folder's listing shows what is in each folder under it, one level down", async () => {
  put("README.md", "# Bakery");
  put("test.js");
  put("src/login.js");
  put("src/total.js");
  put("src/forms/order.js");
  put("node_modules/left-pad/index.js");
  put("node_modules/right-pad/index.js");
  mkdirSync(join(ws, "empty"));
  for (let i = 0; i < 15; i++) put(`many/file-${String(i).padStart(2, "0")}.txt`);

  const text = await listFolder(ws);
  // What the coder was guessing at: src/ is named, and so is what it holds.
  assert.match(text, /\nsrc\/\n  forms\/\n  login\.js\n  total\.js\n/);
  assert.match(text, /\nREADME\.md \(8 bytes\)\n/);
  assert.match(text, /\nempty\/ \(empty\)\n/);
  // Other people's code is a count, never a listing.
  assert.match(text, /\nnode_modules\/ \(2 entries, not listed\)\n/);
  assert.doesNotMatch(text, /left-pad/);
  // A long folder is cut, and says by how much.
  assert.match(text, /\nmany\/\n(?:  file-\d\d\.txt\n){12}  \[\.\.\.3 more\]\n/);
  // One level only: what is inside src/forms is the next reading.
  assert.doesNotMatch(text, /order\.js/);

  // A folder with many entries of its own keeps to its own level.
  for (let i = 0; i < 41; i++) put(`wide/f${i}.txt`);
  put("wide/sub/inner.txt");
  const wide = await listFolder(join(ws, "wide"));
  assert.match(wide, /\nsub\/$/);
  assert.doesNotMatch(wide, /inner\.txt/);
});
