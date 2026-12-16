import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A picture's bytes over HTTP, through a real server.
 *
 * This is the one route that hands a file's contents to whoever holds the
 * key, so what it refuses is the test: a path that climbs out, a file that
 * is not a picture whatever it is called for, one too large, and a picture
 * type that can carry script.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-files-routes-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
const ws = process.env.ENIO_WORKSPACE;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(join(ws, "assets", "2026-12-13-0900-screenshot"), { recursive: true });

// A PNG's first bytes are enough: nothing here decodes it.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const SHOT = "assets/2026-12-13-0900-screenshot/screen-1.png";
writeFileSync(join(ws, SHOT), PNG);
writeFileSync(join(ws, "notes.md"), "private notes");
writeFileSync(join(ws, "drawing.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
writeFileSync(join(scratch, "outside.png"), PNG);
mkdirSync(join(ws, "folder.png"));

const { handle, PREVIEW_LIMIT } = await import("./routes/files-routes.js");
const { closeDb } = await import("./memory/db.js");

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!(await handle(req, res, url))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  // A test that checks a status and leaves the body unread (the picture at
  // the ceiling is 20MB) leaves its connection mid-response, and close()
  // closes only idle ones. The file's process then stayed up until a
  // garbage collection happened to free the unread body, which was often
  // never: run with plain node it hung 20 times in 20, and it held the
  // whole suite for eleven minutes.
  server.closeAllConnections();
  server.close();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const preview = (name: string, method = "GET"): Promise<Response> => fetch(`${base}/files/preview?name=${encodeURIComponent(name)}`, { method });

test("a screenshot in the asset store comes back as the bytes it is, typed and not kept", async () => {
  const res = await preview(SHOT);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
});

test("a path that climbs out of the workspace is refused, however it is written", async () => {
  for (const name of ["../outside.png", "assets/../../outside.png", join(scratch, "outside.png"), "/etc/hosts.png", "assets/2026-12-13-0900-screenshot/../../../outside.png"]) {
    const res = await preview(name);
    assert.ok(res.status === 400 || res.status === 404, `${name} answered ${res.status}`);
    assert.notEqual(res.headers.get("content-type"), "image/png", name);
  }
});

test("only a picture is handed out, and a file is a picture by its own name", async () => {
  // A real file the read tool would read: this route still says nothing of it.
  assert.equal((await preview("notes.md")).status, 400);
  // SVG is a picture that can carry script, served here from the agent's own origin.
  assert.equal((await preview("drawing.svg")).status, 400);
  assert.equal((await preview("")).status, 400);
  // The refusal for a file that is there and one that is not is the same
  // answer: what exists besides pictures is not this route's to say.
  assert.equal((await preview("no-such-file.md")).status, 400);
  assert.equal((await preview("no-such-picture.png")).status, 404);
  // A folder with a picture's name is not a picture.
  assert.equal((await preview("folder.png")).status, 404);
});

test("a picture over the ceiling is refused by its size, before a byte is read", async () => {
  const big = join(ws, "huge.png");
  writeFileSync(big, PNG);
  // Sparse: the size is what is checked, and nothing here needs 20MB on disk.
  truncateSync(big, PREVIEW_LIMIT + 1);
  assert.equal((await preview("huge.png")).status, 413);
  truncateSync(big, PREVIEW_LIMIT);
  assert.equal((await preview("huge.png")).status, 200);
});

test("the route owns one path and one method", async () => {
  assert.equal((await preview(SHOT, "POST")).status, 418);
  assert.equal((await preview(SHOT, "DELETE")).status, 418);
  assert.equal((await fetch(`${base}/files/preview/extra?name=${SHOT}`)).status, 418);
  // The list and the delete at /files are the server's own, not this module's.
  assert.equal((await fetch(`${base}/files`)).status, 418);
});

test("a link inside the workspace that points outside it is read as the read tool reads it", async () => {
  // Not a rule of this route: it reaches what safePath reaches and no more.
  // Held here so a change to one is seen as a change to the other.
  const { safePath } = await import("./tools/fs.js");
  symlinkSync(join(scratch, "outside.png"), join(ws, "link.png"));
  const viaTool = (() => {
    try {
      return safePath("link.png");
    } catch {
      return null;
    }
  })();
  const res = await preview("link.png");
  assert.equal(res.status === 200, viaTool !== null);
});
