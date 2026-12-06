import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Connecting an account gives the mail agent its tools in the same answer.
 *
 * The tools an account brings are chosen when the registry is built, and
 * nothing built it again when an account was connected: the panel said
 * "changes take effect immediately" over a mail agent that had nothing
 * until a restart. Through a real server and the real registry, because
 * the fault was in the join between the two and each half worked alone.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-accounts-routes-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { handle } = await import("./routes/accounts-routes.js");
const { buildRegistry } = await import("./tools/index.js");
const { SCRIPT_VERSION } = await import("./appsscript.js");
const { closeDb } = await import("./memory/db.js");

const MAIL = ["read_email", "search_email", "send_email"];
const realFetch = globalThis.fetch;
let registry = await buildRegistry();
const held = () => registry.all.map((t) => t.name).filter((n) => MAIL.includes(n)).sort();
/** What the window would see if it asked the moment the answer arrived. */
let heldAtAnswer: string[] = [];
let rebuildFails = false;

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.on("finish", () => {
      heldAtAnswer = held();
    });
    const rebuildRegistry = async () => {
      if (rebuildFails) throw new Error("an MCP server would not start");
      registry = await buildRegistry();
    };
    if (!(await handle(req, res, url, { rebuildRegistry }))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  // The person's deployed script, stood in for: it answers the ping.
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith(base)) return realFetch(url as string, init);
    if (!/script\.google\.com/.test(String(url))) throw new Error(`unexpected request to ${String(url)}`);
    return new Response(JSON.stringify({ ok: { email: "sam@example.com", version: SCRIPT_VERSION } }), { status: 200 });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  server.close();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const connect = () =>
  call("POST", "/accounts/script", {
    url: "https://script.google.com/macros/s/abc/exec",
    grants: ["mail.read", "mail.send"],
    owner: "user",
  });

test("with nothing connected the mail tools are withheld", () => {
  assert.deepEqual(held(), []);
});

let id = "";
test("connecting a mail account brings the tools before the answer goes back", async () => {
  const res = await connect();
  assert.equal(res.status, 200, JSON.stringify(res.json));
  id = res.json.account.id;
  assert.deepEqual(heldAtAnswer, MAIL, "the window asks what Enio can do as soon as it has the answer");
});

test("removing it takes them away again", async () => {
  const res = await call("DELETE", `/accounts/${id}`);
  assert.equal(res.status, 200);
  assert.deepEqual(heldAtAnswer, []);
});

test("a rebuild that fails does not undo a connection that worked", async () => {
  rebuildFails = true;
  const res = await connect();
  rebuildFails = false;
  assert.equal(res.status, 200, "the account is connected; a restart retools");
  assert.equal(res.json.account.email, "sam@example.com");
});
