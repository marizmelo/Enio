import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The switch a person's Send is held to.
 *
 * What breaks quietly: a switch that sends, a switch a paired phone can
 * turn on, a switch that says yes while the variable decides, and a new
 * caller of setSending that no person pressed. Each would look like the
 * feature working.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-sending-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_EMAIL_ALLOWED_TO = "@example.net";
delete process.env.ENIO_EMAIL_SEND;
delete process.env.MAPLE_EMAIL_SEND;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const acc = await import("./accounts.js");
acc.addScriptAccount({
  email: "enio@example.com",
  url: "https://script.google.com/enio@example.com/exec",
  secret: "s",
  version: 5,
  grants: ["mail.read", "mail.send"],
  owner: "agent",
});
const sending = await import("./sending.js");
const outbox = await import("./outbox.js");
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");
const { handle } = await import("./routes/sending-routes.js");

const realFetch = globalThis.fetch;
const sent: string[] = [];
let server: Server;
let base = "";
before(async () => {
  // Whose key a request showed is the server's to say (auth.ts); here a
  // header stands in for it, and no header is nobody's.
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const who = req.headers["x-who"];
    const caller = who === "main" || who === "device" ? who : undefined;
    if (!(await handle(req, res, url, caller ? { caller } : undefined))) {
      res.writeHead(418);
      res.end("{}");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith(base)) return realFetch(url as string, init);
    if (!/script\.google\.com/.test(String(url))) throw new Error(`unexpected request to ${String(url)}`);
    const body = JSON.parse(String(init?.body ?? "{}")) as { op: string };
    if (body.op === "mail.send") sent.push(String(init?.body));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((r) => server.close(() => r()));
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const ask = async (method: string, who: string | null, body?: unknown) => {
  const res = await fetch(`${base}/sending`, {
    method,
    headers: { ...(who ? { "x-who": who } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as { enabled?: boolean; fromEnv?: boolean; error?: { message: string } } };
};
const FILE = join(process.env.ENIO_MACHINE_STATE_DIR!, "sending.json");
/** A message Enio wrote, waiting in a conversation, as send_email leaves one. */
const written = (sessionId: string, subject: string, body: string) => {
  const out = outbox.writeDraft({ to: "ana@example.net", subject, body });
  if (!out.ok) throw new Error(out.reason);
  outbox.placeDraft(out.draft.id, sessionId, { kind: "chat", key: "", request: "write to Ana" });
  return outbox.getDraft(out.draft.id)!;
};

test("off on a computer where nobody turned it on, and a waiting message says where to", async () => {
  assert.equal(sending.sendingOn(), false);
  assert.equal(sending.sendingSetByEnv(), false);
  assert.deepEqual((await ask("GET", "device")).body, { enabled: false, fromEnv: false });
  const session = store.startSession();
  const made = { draft: written(session, "Late", "Ten minutes late.") };
  const view = outbox.draftView(made.draft);
  assert.equal(view.sendingOn, false);
  assert.equal(view.sendingFromEnv, false);
  const tried = await outbox.sendDraft(made.draft.id);
  assert.ok(!tried.ok && tried.code === "sending_off");
  assert.match(tried.message, /Settings, This computer/);
  assert.doesNotMatch(tried.message, /ENIO_EMAIL_SEND/);
  assert.equal(sent.length, 0);
});

test("only Enio's own key turns it on; anybody turns it off; and turning it on sends nothing", async () => {
  const session = store.startSession();
  const made = { draft: written(session, "Hello", "Hello Ana.") };

  // A paired device, and a caller that did not say whose key it showed.
  for (const who of ["device", null]) {
    const refused = await ask("POST", who, { enabled: true });
    assert.equal(refused.status, 403);
    assert.match(refused.body.error!.message, /not from a paired device/);
    assert.equal(sending.sendingOn(), false);
    assert.equal(existsSync(FILE), false);
  }
  assert.equal((await ask("POST", "main", "{not json")).status, 400);
  // Anything but a true is off.
  assert.deepEqual((await ask("POST", "main", { enabled: "yes" })).body, { enabled: false, fromEnv: false });

  const on = await ask("POST", "main", { enabled: true });
  assert.deepEqual([on.status, on.body], [200, { enabled: true, fromEnv: false }]);
  assert.equal(sending.sendingOn(), true);
  assert.deepEqual(JSON.parse(readFileSync(FILE, "utf8")), { enabled: true });
  // The switch is not a send: the message is as it was, and nothing left.
  assert.equal(sent.length, 0);
  assert.equal(outbox.getDraft(made.draft.id)!.status, "pending");
  assert.equal(outbox.draftView(outbox.getDraft(made.draft.id)!).sendingOn, true);

  // Send is the person's own press, and now it works.
  const went = await outbox.sendDraft(made.draft.id);
  assert.ok(went.ok, JSON.stringify(went));
  assert.equal(sent.length, 1);

  // A device may take the consent back, and Send is then refused again.
  const off = await ask("POST", "device", { enabled: false });
  assert.deepEqual([off.status, off.body], [200, { enabled: false, fromEnv: false }]);
  const again = { draft: written(session, "Again", "Hello again.") };
  const tried = await outbox.sendDraft(again.draft.id);
  assert.ok(!tried.ok && tried.code === "sending_off");
  assert.equal(sent.length, 1);
});

test("the variable decides while it is set, and the switch says so in place of pretending", async () => {
  sending.setSending(true);
  try {
    process.env.ENIO_EMAIL_SEND = "0";
    assert.equal(sending.sendingSetByEnv(), true);
    // Stored on, and off all the same.
    assert.equal(sending.sendingOn(), false);
    assert.deepEqual((await ask("GET", "main")).body, { enabled: false, fromEnv: true });
    for (const enabled of [true, false]) {
      const res = await ask("POST", "main", { enabled });
      assert.equal(res.status, 409);
      assert.match(res.body.error!.message, /ENIO_EMAIL_SEND is set for this run/);
    }
    assert.deepEqual(JSON.parse(readFileSync(FILE, "utf8")), { enabled: true });
    const session = store.startSession();
    const made = { draft: written(session, "Env", "Held by the variable.") };
    assert.equal(outbox.draftView(made.draft).sendingFromEnv, true);
    const tried = await outbox.sendDraft(made.draft.id);
    assert.ok(!tried.ok && /ENIO_EMAIL_SEND is set for this run/.test(tried.message));
  } finally {
    delete process.env.ENIO_EMAIL_SEND;
    sending.setSending(false);
  }
  assert.equal(sending.sendingOn(), false);
  // A file that does not read is off.
  writeFileSync(FILE, "{not json");
  assert.equal(sending.sendingOn(), false);
  writeFileSync(FILE, JSON.stringify({ enabled: "true" }));
  assert.equal(sending.sendingOn(), false);
});

test("nothing a model, a turn, an automation or a schedule reaches turns sending on", () => {
  // `npm test` runs the copy in dist/, and the sources are beside it.
  const here = dirname(fileURLToPath(import.meta.url));
  const src = join(here, "..", "src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(path);
    }
  };
  walk(src);
  // A walk that found nothing would pass everything.
  assert.ok(files.length > 100, `only ${files.length} sources found`);
  const naming = files.filter((f) => /\bsetSending\b/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1)).sort();
  // The switch itself, its route (a person's press in the window) and the
  // terminal's command. Not the turn loop, a tool, the executor or the scheduler.
  assert.deepEqual(naming, ["index.ts", "routes/sending-routes.ts", "sending.ts"]);
  // And the route is the only importer of the route file's module besides the list of routes.
  const routed = files.filter((f) => /sending-routes\.js/.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1));
  assert.deepEqual(routed, ["routes/index.ts"]);
});
