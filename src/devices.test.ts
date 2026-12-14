import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A key per device.
 *
 * What breaks quietly here is all in who is let in: a removed device that
 * still opens the door, a device that can pair another, a file that does
 * not read being taken for a key, and the key itself sitting on disk. Each
 * would look like pairing working.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-devices-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
const FILE = join(process.env.ENIO_DATA_DIR, "devices.json");

const auth = await import("./auth.js");
const { handle } = await import("./routes/devices-routes.js");
const { tailnetAddress } = await import("./tailnet.js");

const MAIN = "m".repeat(43);
const showing = (key: string | null, header: "authorization" | "x-api-key" = "authorization"): IncomingMessage =>
  ({ headers: key === null ? {} : header === "authorization" ? { authorization: `Bearer ${key}` } : { "x-api-key": key } }) as unknown as IncomingMessage;

let server: Server;
let base = "";
before(async () => {
  // The server's own check, as server.ts makes it: who asked is told to
  // the route, and nobody is let through without a key.
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const caller = auth.whoAsks(req, MAIN);
    if (!caller) {
      res.writeHead(401);
      res.end("{}");
      return;
    }
    if (!(await handle(req, res, url, { caller: caller.kind }))) {
      res.writeHead(418);
      res.end("{}");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (key: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

test("a paired device's key opens the door, and what is on disk is not the key", () => {
  const { device, key } = auth.addDevice("  Mariz's\nphone  ");
  assert.equal(device.name, "Mariz's phone");
  assert.match(device.id, /^[a-f0-9]{12}$/);
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(auth.whoAsks(showing(key), MAIN), { kind: "device", id: device.id });
  assert.deepEqual(auth.whoAsks(showing(key, "x-api-key"), MAIN), { kind: "device", id: device.id });
  assert.deepEqual(auth.whoAsks(showing(MAIN), MAIN), { kind: "main" });

  const onDisk = readFileSync(FILE, "utf8");
  assert.ok(!onDisk.includes(key), "the device's key is written in devices.json");
  // Owner-only, as the main key's file is.
  assert.equal(statSync(FILE).mode & 0o777, 0o600);
  // And the list a screen is given holds no hash to try.
  assert.deepEqual(Object.keys(auth.listDevices()[0]!).sort(), ["id", "made", "name", "seen"]);
  auth.removeDevice(device.id);
});

test("nobody is let in by a wrong key of the right length, by the hash, or by no key", () => {
  const { device, key } = auth.addDevice("phone");
  const stored = (JSON.parse(readFileSync(FILE, "utf8")) as { devices: Array<{ hash: string }> }).devices[0]!.hash;
  for (const wrong of [key.slice(0, -1) + (key.endsWith("A") ? "B" : "A"), "x".repeat(key.length), stored, key + "x", key.slice(1), "", " "]) {
    assert.equal(auth.whoAsks(showing(wrong), MAIN), null, `"${wrong.slice(0, 8)}…" was let in`);
  }
  assert.equal(auth.whoAsks(showing(null), MAIN), null);
  // The inspector's check is the main key's alone: a phone has no business there.
  assert.equal(auth.isAuthorized(showing(key), MAIN), false);
  assert.equal(auth.isAuthorized(showing(MAIN), MAIN), true);
  auth.removeDevice(device.id);
});

test("a removed device is refused at once, and the others are not", () => {
  const first = auth.addDevice("first");
  const second = auth.addDevice("second");
  assert.equal(auth.removeDevice(first.device.id), true);
  assert.equal(auth.whoAsks(showing(first.key), MAIN), null);
  assert.deepEqual(auth.whoAsks(showing(second.key), MAIN), { kind: "device", id: second.device.id });
  // Removing what is not there is said, and changes nothing.
  assert.equal(auth.removeDevice(first.device.id), false);
  assert.equal(auth.removeDevice("../../token"), false);
  assert.deepEqual(auth.listDevices().map((d) => d.name), ["second"]);
  auth.removeDevice(second.device.id);
});

test("a file that does not read, or holds something else, is no devices and never a key", () => {
  const hash = "a".repeat(64);
  for (const held of ["", "{", "[]", JSON.stringify({ devices: "all" }), JSON.stringify({ devices: [{ id: "x", name: "n", hash, made: "now", seen: null }] }), JSON.stringify({ devices: [{ id: "abcdefabcdef", name: "n", hash: "short", made: "now", seen: null }] })]) {
    writeFileSync(FILE, held);
    assert.deepEqual(auth.listDevices(), [], held);
    assert.equal(auth.whoAsks(showing("anything-at-all-that-is-long-enough-to-be-a-key"), MAIN), null, held);
  }
  // The main key is not in that file and still works beside a broken one.
  assert.deepEqual(auth.whoAsks(showing(MAIN), MAIN), { kind: "main" });
  rmSync(FILE);
});

test("when a device was last here is written once a minute, not on every request", () => {
  const { device, key } = auth.addDevice("phone", new Date("2026-12-13T09:00:00Z"));
  const at = Date.parse("2026-12-13T10:00:00Z");
  auth.whoAsks(showing(key), MAIN, at);
  assert.equal(auth.listDevices()[0]!.seen, "2026-12-13T10:00:00.000Z");
  auth.whoAsks(showing(key), MAIN, at + 30_000);
  assert.equal(auth.listDevices()[0]!.seen, "2026-12-13T10:00:00.000Z");
  auth.whoAsks(showing(key), MAIN, at + 61_000);
  assert.equal(auth.listDevices()[0]!.seen, "2026-12-13T10:01:01.000Z");
  auth.removeDevice(device.id);
});

test("the address a device is told is an https origin, and nothing else is kept", () => {
  assert.equal(auth.setPairingAddress("https://Mac.Tail1234.ts.net/some/path?x=1"), "https://mac.tail1234.ts.net");
  assert.equal(auth.pairingAddress(), "https://mac.tail1234.ts.net");
  for (const bad of ["http://mac.tail1234.ts.net", "mac.tail1234.ts.net", "https://user:pw@mac.tail1234.ts.net", "ftp://mac", "javascript:alert(1)", "http://127.0.0.1:8787"]) {
    assert.throws(() => auth.setPairingAddress(bad), /https/, bad);
    assert.equal(auth.pairingAddress(), "https://mac.tail1234.ts.net", `${bad} replaced the address`);
  }
  assert.equal(auth.setPairingAddress(""), null);
  assert.equal(auth.pairingAddress(), null);
});

test("over HTTP: the main key pairs and removes, and the pairing is what a phone reads back", async () => {
  // No address yet: no key is made for a device that could not be told where to go.
  const early = await call(MAIN, "POST", "/devices", { name: "phone" });
  assert.equal(early.status, 409);
  assert.deepEqual(auth.listDevices(), []);

  assert.equal((await call(MAIN, "PUT", "/devices/address", { address: "http://not-secure.example.com" })).status, 400);
  assert.equal((await call(MAIN, "PUT", "/devices/address", { address: "https://mac.tail1234.ts.net" })).json.address, "https://mac.tail1234.ts.net");

  const made = await call(MAIN, "POST", "/devices", { name: "phone" });
  assert.equal(made.status, 201);
  assert.deepEqual(Object.keys(made.json.pairing).sort(), ["base", "enio", "key"]);
  assert.equal(made.json.pairing.base, "https://mac.tail1234.ts.net");
  // The window's own reader takes exactly this (lib/host.js).
  const host = (await import("../desktop/renderer/src/lib/host.js" as string)) as { pairingFrom: (v: unknown) => unknown };
  assert.deepEqual(host.pairingFrom(JSON.stringify(made.json.pairing)), { base: "https://mac.tail1234.ts.net", key: made.json.pairing.key });

  const listed = await call(MAIN, "GET", "/devices");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.devices.map((d: { name: string }) => d.name), ["phone"]);
  // The key is in the answer that made it and nowhere after.
  assert.ok(!JSON.stringify(listed.json).includes(made.json.pairing.key));
  // A kept address is the person's answer: nothing is looked up to suggest another.
  assert.equal(listed.json.suggested, null);

  assert.equal((await call(MAIN, "DELETE", `/devices/${made.json.device.id}`)).status, 200);
  assert.equal((await call(MAIN, "DELETE", `/devices/${made.json.device.id}`)).status, 404);
  assert.equal((await call(made.json.pairing.key, "GET", "/devices")).status, 401);
});

test("over HTTP: a device's key is refused on every path here, and can make nothing", async () => {
  const phone = (await call(MAIN, "POST", "/devices", { name: "phone" })).json;
  const key = phone.pairing.key as string;
  const before = readFileSync(FILE, "utf8").replace(/"seen": [^\n]*/g, "");
  for (const [method, path, body] of [
    ["GET", "/devices", undefined],
    ["POST", "/devices", { name: "a second key" }],
    ["PUT", "/devices/address", { address: "https://somewhere-else.example.com" }],
    ["DELETE", `/devices/${phone.device.id}`, undefined],
    ["GET", "/devices/anything", undefined],
  ] as const) {
    const res = await call(key, method, path, body);
    assert.equal(res.status, 403, `${method} ${path} answered ${res.status} to a device`);
    assert.ok(!JSON.stringify(res.json).includes("hash"));
  }
  assert.equal(readFileSync(FILE, "utf8").replace(/"seen": [^\n]*/g, ""), before, "a device changed the devices file");
  // A caller that does not say whose key it was is a device's: refused.
  const direct = await new Promise<number>((done) => {
    const probe = createServer(async (req, res) => {
      await handle(req, res, new URL(req.url ?? "/", "http://127.0.0.1"));
    });
    probe.listen(0, "127.0.0.1", async () => {
      const addr = probe.address();
      const res = await fetch(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/devices`);
      probe.close();
      done(res.status);
    });
  });
  assert.equal(direct, 403);
  auth.removeDevice(phone.device.id);
});

test("the route owns /devices and nothing that only begins like it", async () => {
  assert.equal((await call(MAIN, "GET", "/devicesx")).status, 418);
  assert.equal((await call(MAIN, "GET", "/device")).status, 418);
  assert.equal((await call(MAIN, "PATCH", "/devices")).status, 404);
});

test("a tailnet name is read out of Tailscale's own account, and only a host name is taken", () => {
  assert.equal(tailnetAddress(JSON.stringify({ Self: { DNSName: "Mac-Mini.tail1234.ts.net." } })), "https://mac-mini.tail1234.ts.net");
  for (const printed of ["", "not json", "{}", JSON.stringify({ Self: {} }), JSON.stringify({ Self: { DNSName: "" } }), JSON.stringify({ Self: { DNSName: "mac/../x.ts.net" } }), JSON.stringify({ Self: { DNSName: "mac.ts.net:8787@evil.example.com" } }), JSON.stringify({ Self: { DNSName: "localhost" } }), JSON.stringify({ Self: { DNSName: 7 } })]) {
    assert.equal(tailnetAddress(printed), null, printed);
  }
});

test("a stopped agent is started again a few times, each after a longer wait, and then left", () => {
  const require = createRequire(import.meta.url);
  const { restartDelay, readBackground, writeBackground, MOST, WINDOW_MS } = require("../desktop/background.js") as {
    restartDelay: (recent: number[], now: number) => number | null;
    readBackground: (file: string, fs: unknown) => boolean;
    writeBackground: (file: string, fs: unknown, on: unknown) => boolean;
    MOST: number;
    WINDOW_MS: number;
  };
  const now = 1_000_000_000;
  assert.equal(restartDelay([], now), 2000);
  assert.equal(restartDelay([now - 1000], now), 4000);
  assert.equal(restartDelay([now - 3000, now - 2000, now - 1000], now), 16000);
  // Tries from before the window do not count against this one.
  assert.equal(restartDelay([now - WINDOW_MS - 1, now - WINDOW_MS - 2], now), 2000);
  assert.equal(restartDelay(Array.from({ length: MOST }, (_v, i) => now - i * 1000), now), null);

  // Off unless a person turned it on, whatever the file holds.
  const fs = require("node:fs") as unknown;
  const file = join(scratch, "background.json");
  assert.equal(readBackground(file, fs), false);
  for (const held of ["", "{", JSON.stringify({ keepRunning: "yes" }), JSON.stringify({ keepRunning: 1 }), "true"]) {
    writeFileSync(file, held);
    assert.equal(readBackground(file, fs), false, held);
  }
  assert.equal(writeBackground(file, fs, true), true);
  assert.equal(readBackground(file, fs), true);
  assert.equal(writeBackground(file, fs, "true"), false);
  assert.equal(readBackground(file, fs), false);
});
