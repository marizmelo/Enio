import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Where the agent is, is said in one file of the window (lib/host.js).
 *
 * It was a constant written into thirty-three, and the window worked: the
 * agent it talks to is always the one beside it. Off the Mac (the phone
 * app, a browser) the address is a pairing's, and a file that writes the
 * loopback address out again goes on working in the Mac app and reaches
 * nothing anywhere else, with no error on the machine anybody tests on.
 */
// The tests run from dist/, and the window's sources are not copied there.
const RENDERER = fileURLToPath(new URL("../desktop/renderer/src", import.meta.url));
const HOST = "../desktop/renderer/src/lib/host.js";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.jsx?$/.test(name) ? [full] : [];
  });
}

const rel = (file: string): string => file.slice(RENDERER.length + 1);

test("no file of the window but host.js says where the agent is, or reads its key off the bridge", () => {
  const files = sources(RENDERER);
  // An empty folder would pass, and has before (CLAUDE.md, the instant).
  assert.ok(files.length > 50, `found only ${files.length} window sources under ${RENDERER}`);
  const host = files.find((file) => rel(file) === join("lib", "host.js"));
  assert.ok(host, "lib/host.js is gone");
  assert.match(readFileSync(host, "utf8"), /127\.0\.0\.1:8787/, "host.js no longer names the loopback address: the scan below is looking for the wrong thing");

  const elsewhere = files.filter((file) => file !== host);
  const named = elsewhere.filter((file) => /127\.0\.0\.1:8787|localhost:8787/.test(readFileSync(file, "utf8")));
  assert.deepEqual(named.map(rel), [], "these write the agent's address out; take it from agentBase() in lib/host.js");
  // The key is the other half: read off the bridge directly, a request
  // from the phone goes out with none and is refused.
  const keyed = elsewhere.filter((file) => /maple\??\.getToken/.test(readFileSync(file, "utf8")));
  assert.deepEqual(keyed.map(rel), [], "these read the key off the bridge; take it from agentToken() in lib/host.js");
  // And the scan sees the clients at all.
  const asking = elsewhere.filter((file) => /\bagentBase\(\)/.test(readFileSync(file, "utf8")));
  assert.ok(asking.length > 25, `only ${asking.length} files ask host.js for the address: the pattern no longer matches the sources`);
});

test("an address is worked out when it is asked for, never when a file is read", () => {
  // A constant built from agentBase() at the top of a file is the loopback
  // address for good on a phone, where the pairing arrives after the bundle.
  const atLoad = sources(RENDERER)
    .filter((file) => rel(file) !== join("lib", "host.js"))
    .filter((file) => /^(export )?const \w+ = [^\n(]*agentBase\(\)/m.test(readFileSync(file, "utf8")));
  assert.deepEqual(atLoad.map(rel), []);
});

type Host = {
  hasBridge: () => boolean;
  agentBase: () => string;
  agentToken: () => Promise<string | null>;
  pairingFrom: (value: unknown) => { base: string; key: string } | null;
  pairedWith: () => { base: string } | null;
  setPairingStore: (store: unknown) => void;
  loadPairing: () => Promise<{ base: string } | null>;
  pair: (value: unknown, fetcher: unknown) => Promise<{ ok: boolean; why?: string }>;
  unpair: () => Promise<void>;
};
const host = (await import(HOST)) as Host;
const KEY = "k".repeat(43);
const g = globalThis as unknown as { window?: unknown };

/** An Enio that answers /ping to anybody and /health to one key. */
const enio = (key: string) => async (url: string, init?: { headers?: Record<string, string> }) => {
  if (url.endsWith("/ping")) return { ok: true, status: 200 };
  const shown = init?.headers?.Authorization;
  return shown === `Bearer ${key}` ? { ok: true, status: 200 } : { ok: false, status: 401 };
};

test("in the Mac app the address is loopback and the key is the bridge's, whatever is paired", async () => {
  const before = g.window;
  g.window = { maple: { getToken: async () => "from-the-bridge" } };
  try {
    assert.equal(host.hasBridge(), true);
    assert.equal(host.agentBase(), "http://127.0.0.1:8787");
    assert.equal(await host.agentToken(), "from-the-bridge");
    // A store is never read there: the window's agent is the one beside it.
    host.setPairingStore({ load: async () => ({ base: "https://elsewhere.example.com", key: KEY }) });
    assert.equal(await host.loadPairing(), null);
    assert.equal(host.agentBase(), "http://127.0.0.1:8787");
  } finally {
    g.window = before;
    host.setPairingStore(null);
  }
});

test("a pairing is an origin over https and a key, and nothing else is taken", () => {
  const ok = host.pairingFrom({ base: "https://mac.tail1234.ts.net", key: KEY });
  assert.deepEqual(ok, { base: "https://mac.tail1234.ts.net", key: KEY });
  // What a QR code holds is the same thing as text.
  assert.deepEqual(host.pairingFrom(JSON.stringify({ enio: 1, base: "https://mac.tail1234.ts.net/", key: KEY })), ok);
  // A path, a query and a trailing slash are not part of where Enio is.
  assert.equal(host.pairingFrom({ base: "https://mac.tail1234.ts.net/v1?x=1", key: KEY })?.base, "https://mac.tail1234.ts.net");
  // Plain http is this same device only: anywhere else the key is readable on the way.
  assert.equal(host.pairingFrom({ base: "http://127.0.0.1:8799", key: KEY })?.base, "http://127.0.0.1:8799");
  assert.equal(host.pairingFrom({ base: "http://192.168.1.20:8787", key: KEY }), null);
  assert.equal(host.pairingFrom({ base: "http://mac.tail1234.ts.net", key: KEY }), null);
  // A name that only begins like loopback is somebody else's machine.
  assert.equal(host.pairingFrom({ base: "http://127.0.0.1.example.com", key: KEY }), null);
  assert.equal(host.pairingFrom({ base: "http://localhost.example.com", key: KEY }), null);
  // An address that carries a sign-in would send it with every request.
  assert.equal(host.pairingFrom({ base: "https://user:pass@mac.tail1234.ts.net", key: KEY }), null);
  for (const base of ["", "mac.tail1234.ts.net", "javascript:alert(1)", "file:///etc/passwd", "ftp://mac"]) {
    assert.equal(host.pairingFrom({ base, key: KEY }), null, base);
  }
  for (const key of ["", "short", "k".repeat(31), "has spaces in it ".repeat(3), "k".repeat(201), 7, null]) {
    assert.equal(host.pairingFrom({ base: "https://mac.tail1234.ts.net", key }), null, String(key));
  }
  for (const value of [null, undefined, 7, "not json", "[]", "\"text\""]) assert.equal(host.pairingFrom(value), null);
});

test("a pairing is kept only when Enio answered to it, and the refusal says which half was wrong", async () => {
  const saved: unknown[] = [];
  host.setPairingStore({ save: async (p: unknown) => void saved.push(p), clear: async () => void saved.push("cleared") });
  try {
    assert.deepEqual(await host.pair({ base: "ftp://mac", key: KEY }, enio(KEY)), { ok: false, why: "shape" });
    const nobody = async () => {
      throw new Error("no route to host");
    };
    assert.deepEqual(await host.pair({ base: "https://mac.tail1234.ts.net", key: KEY }, nobody), { ok: false, why: "address" });
    assert.deepEqual(await host.pair({ base: "https://mac.tail1234.ts.net", key: KEY }, enio("x".repeat(43))), { ok: false, why: "key" });
    assert.equal(host.pairedWith(), null);
    assert.deepEqual(saved, [], "a refused pairing was kept");
    // Not paired, the address is still loopback: the same bundle in a
    // browser beside a scratch agent is how the window is driven.
    assert.equal(host.agentBase(), "http://127.0.0.1:8787");
    assert.equal(await host.agentToken(), null);

    assert.deepEqual(await host.pair({ base: "https://mac.tail1234.ts.net", key: KEY }, enio(KEY)), { ok: true });
    assert.equal(host.agentBase(), "https://mac.tail1234.ts.net");
    assert.equal(await host.agentToken(), KEY);
    // What a screen is given says where, and never holds the key.
    assert.deepEqual(host.pairedWith(), { base: "https://mac.tail1234.ts.net" });
    assert.deepEqual(saved, [{ base: "https://mac.tail1234.ts.net", key: KEY }]);

    await host.unpair();
    assert.equal(host.pairedWith(), null);
    assert.equal(await host.agentToken(), null);
    assert.equal(saved.at(-1), "cleared");
  } finally {
    await host.unpair();
    host.setPairingStore(null);
  }
});

test("what a store holds is read back through the same shape, and anything else is not paired", async () => {
  try {
    host.setPairingStore({ load: async () => JSON.stringify({ base: "https://mac.tail1234.ts.net", key: KEY }) });
    assert.deepEqual(await host.loadPairing(), { base: "https://mac.tail1234.ts.net" });
    for (const held of [null, "", "{", { base: "http://evil.example.com", key: KEY }, { base: "https://mac.tail1234.ts.net" }]) {
      host.setPairingStore({ load: async () => held });
      assert.equal(await host.loadPairing(), null, JSON.stringify(held));
      assert.equal(host.agentBase(), "http://127.0.0.1:8787");
    }
    // A keychain that throws is "not paired", never a page that does not open.
    host.setPairingStore({
      load: async () => {
        throw new Error("keychain locked");
      },
    });
    assert.equal(await host.loadPairing(), null);
  } finally {
    await host.unpair();
    host.setPairingStore(null);
  }
});

test("copying and opening a link go through outside.js, which does them without a bridge", () => {
  // `window.maple?.copyText(…)` with no bridge is a button that ticks and
  // copies nothing. Nothing fails, on the Mac or anywhere.
  const files = sources(RENDERER);
  const outside = join("lib", "outside.js");
  // Drawn only in the Mac app, where the bridge is always there.
  const macOnly = new Set([join("components", "RemoteAccessPanel.jsx"), join("components", "TerminalPanel.jsx")]);
  const direct = files
    .filter((file) => rel(file) !== outside && !macOnly.has(rel(file)))
    .filter((file) => /maple\??\.(copyText|openExternal)/.test(readFileSync(file, "utf8")));
  assert.deepEqual(direct.map(rel), [], "these ask the bridge directly; use copyText and openExternal from lib/outside.js");
  const text = readFileSync(join(RENDERER, outside), "utf8");
  assert.match(text, /clipboard/, "outside.js no longer copies without a bridge");
  assert.match(text, /\.open\(/, "outside.js no longer opens a link without a bridge");
});

test("a window that is not on the agent's computer is not offered its microphone or its face", async () => {
  const { fromAfar } = await import("../desktop/renderer/src/lib/capabilities.js" as string);
  const all = {
    tools: [{ name: "read_file" }],
    agents: ["coder"],
    avatar: { installed: true, kind: "photo" },
    voice: { transcription: true, wake: true, speech: { engine: "kokoro" } },
  };
  const far = fromAfar(all);
  assert.equal(far.avatar, undefined);
  // Read aloud is a clip the agent makes and the page plays.
  assert.deepEqual(far.voice, { speech: { engine: "kokoro" } });
  assert.deepEqual(far.tools, all.tools);
  assert.deepEqual(far.agents, all.agents);
  // What it was given is as it was: the Mac app reads the same object.
  assert.equal(all.voice.transcription, true);
  // No speech, no voice at all: a half-empty object reads as "set up".
  assert.equal(fromAfar({ voice: { transcription: true } }).voice, undefined);
  assert.deepEqual(fromAfar(undefined), {});
});

test("only the installed app registers itself to open at login, and a second launch draws the window", () => {
  // The dev bundle is renamed Enio, so `app.isPackaged` is true in a dev run:
  // turned on there, the switch registered node_modules/electron/dist/Enio.app
  // as a login item. Found by pressing it in the real window.
  const main = readFileSync(fileURLToPath(new URL("../desktop/main.js", import.meta.url)), "utf8");
  assert.match(main, /const INSTALLED = app\.isPackaged && !process\.defaultApp;/);
  const calls = [...main.matchAll(/setLoginItemSettings\(/g)];
  assert.equal(calls.length, 1, "the login item is set in one place");
  const before = main.slice(0, calls[0]!.index).split("\n").slice(-4).join("\n");
  assert.match(before, /if \(!INSTALLED\) return;/);
  assert.doesNotMatch(main, /atLogin: app\.isPackaged/);
  // Kept running with its window closed there is no window to show.
  const second = main.slice(main.indexOf('app.on("second-instance"'));
  assert.match(second.slice(0, 500), /createWindow\(\)/);
});
