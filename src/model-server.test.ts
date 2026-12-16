import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

// The window works out which model server the agent will use before any
// agent is running (desktop/model-server.js). Written apart from the
// agent's rule, it knew one address, and an Intel Mac, whose agent talks
// to Ollama, waited four minutes on Enio's own port. These hold the copy
// to the agent's own code: its table, its default for each platform, the
// order it reads its settings in, and what it counts as a model server.

const scratch = mkdtempSync(join(tmpdir(), "enio-model-server-"));
const machine = join(scratch, "machine");
mkdirSync(machine, { recursive: true });
// Where `enio up` records a move off a held port; only Enio's own server reads it.
writeFileSync(join(machine, "model.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:8090/v1" }));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = machine;
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
// The agent below is an Intel Mac's, which is the case that failed.
process.env.ENIO_BACKEND = "ollama";
delete process.env.ENIO_MODEL;
delete process.env.ENIO_BASE_URL;

type Server = { id: string; own: boolean; name: string; baseUrl: string; model: string };
const require = createRequire(import.meta.url);
const win = require("../desktop/model-server.js") as {
  BACKENDS: Record<string, { name: string; baseUrl: string; model: string }>;
  defaultBackend(platform: string, arch: string): string;
  modelServer(input: {
    env: NodeJS.ProcessEnv;
    platform: string;
    arch: string;
    home: string;
    read: (file: string) => string;
    exists: (file: string) => boolean;
  }): Server;
  isModelList(body: unknown): boolean;
  reasonFrom(stderr: string): string;
};

const { BACKENDS } = await import("./backends.js");
const { defaultBackendId, detectPlatform } = await import("./platform.js");
const { serverIsUp } = await import("./model.js");
const { ensureBackend } = await import("./runtime.js");

const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
  rmSync(scratch, { recursive: true, force: true });
});

const windowSees = (): Server =>
  win.modelServer({
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    home: homedir(),
    read: (file) => readFileSync(file, "utf8"),
    exists: existsSync,
  });

const SETTINGS = ["BACKEND", "BASE_URL", "MODEL", "MACHINE_STATE_DIR"].flatMap((n) => [`ENIO_${n}`, `MAPLE_${n}`]);

/** Runs `check` with exactly these settings, and HOME when given, then puts the process's back. */
async function withSettings(set: Record<string, string>, check: () => Promise<void>): Promise<void> {
  const kept = Object.fromEntries([...SETTINGS, "HOME"].map((k) => [k, process.env[k]]));
  for (const k of SETTINGS) delete process.env[k];
  process.env.ENIO_MACHINE_STATE_DIR = machine;
  Object.assign(process.env, set);
  try {
    await check();
  } finally {
    for (const [k, v] of Object.entries(kept)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

let fresh = 0;
/** The agent's config read under the settings as they are now: a module of its own each time. */
async function agentSees(): Promise<{ backendId: string; modelBaseUrl: string; modelName: string }> {
  const mod = (await import(`./config.js?case=${fresh++}`)) as typeof import("./config.js");
  return mod.config;
}

describe("the window finds the model server the agent will use", () => {
  test("its table is the agent's: the same backends, each at the same address with the same model", () => {
    assert.deepEqual(Object.keys(win.BACKENDS).sort(), Object.keys(BACKENDS).sort());
    for (const [id, backend] of Object.entries(BACKENDS)) {
      assert.equal(win.BACKENDS[id]?.baseUrl, backend.baseUrl, `${id}'s address`);
      assert.equal(win.BACKENDS[id]?.model, backend.model, `${id}'s model`);
    }
  });

  test("its default is the agent's on every platform: Ollama wherever MLX cannot run", () => {
    const cases: [string, string, Parameters<typeof defaultBackendId>[0]][] = [
      ["darwin", "arm64", "macos-arm64"],
      ["darwin", "x64", "macos-intel"],
      ["linux", "x64", "linux"],
      ["linux", "arm64", "linux"],
      ["win32", "x64", "windows"],
      ["freebsd", "x64", "unknown"],
    ];
    for (const [platform, arch, id] of cases) {
      assert.equal(win.defaultBackend(platform, arch), defaultBackendId(id), `${platform} ${arch}`);
    }
    assert.equal(win.defaultBackend(process.platform, process.arch), defaultBackendId(detectPlatform()), "this machine");
  });

  test("its address and model are the agent's, setting by setting, in the agent's order", async () => {
    const old = join(scratch, "home-old", ".maple-agent");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "model.json"), JSON.stringify({ baseUrl: "http://127.0.0.1:8095/v1" }));
    const cases: Record<string, string>[] = [
      {}, // this machine's default
      { ENIO_BACKEND: "maple" }, // Enio's own, moved off a held port
      { ENIO_BACKEND: "ollama" }, // the move is not Ollama's
      { MAPLE_BACKEND: "ollama" }, // the name before the rename
      { ENIO_BACKEND: "Ollama" }, // the table ignores case...
      { ENIO_BACKEND: "Maple" }, // ...and nothing else does
      { ENIO_BACKEND: "nothing-known" },
      ...Object.keys(BACKENDS).map((id) => ({ ENIO_BACKEND: id })),
      { ENIO_BASE_URL: "http://10.0.0.2:9000/v1/" },
      { MAPLE_BASE_URL: "http://10.0.0.3:9000/v1", ENIO_BACKEND: "ollama" },
      { ENIO_BASE_URL: "", ENIO_BACKEND: "ollama" }, // empty is not set
      { ENIO_BACKEND: "ollama", ENIO_MODEL: "llama3.2" },
      { ENIO_BACKEND: "lmstudio", MAPLE_MODEL: "qwen/qwen3-8b" },
      // No state folder named: the home's, the one from before the rename when it is all there is.
      { ENIO_BACKEND: "maple", ENIO_MACHINE_STATE_DIR: "", HOME: join(scratch, "home-old") },
    ];
    for (const set of cases) {
      await withSettings(set, async () => {
        const agent = await agentSees();
        const seen = windowSees();
        const what = JSON.stringify(set);
        assert.equal(seen.baseUrl, agent.modelBaseUrl.replace(/\/$/, ""), `address for ${what}`);
        assert.equal(seen.model, agent.modelName, `model for ${what}`);
        assert.equal(seen.own, agent.backendId === "maple", `whose server for ${what}`);
      });
    }
  });

  test("a model list is the same thing to both, and an Ollama with nothing pulled is one", async () => {
    const bodies: unknown[] = [
      { object: "list", data: [{ id: "qwen3:8b" }] },
      { object: "list", data: null }, // Ollama with nothing pulled
      { data: [] },
      { data: null },
      { object: "list" },
      {},
      [],
      "hello",
      null,
    ];
    try {
      for (const body of bodies) {
        globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
        assert.equal(win.isModelList(body), await serverIsUp(), JSON.stringify(body));
      }
      assert.equal(win.isModelList({ object: "list", data: null }), true);
      assert.equal(win.isModelList({}), false, "a 200 of something else is not a model server");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("what the window says when `enio up` gives up is up's own reason, without Node's warnings", () => {
    const stderr =
      "(node:4242) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n" +
      "(Use `node --trace-warnings ...` to show where the warning was created)\n" +
      "\nCan't continue without the model.\n  Pull it:      ollama pull qwen3:8b\n" +
      "  Or use one you have:  ENIO_MODEL=<name> enio start\n\n";
    assert.equal(
      win.reasonFrom(stderr),
      "Can't continue without the model.\nPull it:      ollama pull qwen3:8b\nOr use one you have:  ENIO_MODEL=<name> enio start",
    );
    assert.equal(win.reasonFrom(""), "");
  });
});

describe("an Ollama that is already running", () => {
  // The Ollama app keeps a server up whether or not the model is in it.
  // Counted as nothing running, Enio started a second one, which could not
  // bind and was reported as Ollama failing to start.
  const ollamaAnswers = (models: string[]) => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/v1/models")) {
        return new Response(JSON.stringify({ object: "list", data: models.length ? models.map((id) => ({ id })) : null }));
      }
      if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: models.map((name) => ({ name })) }));
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
  };
  // Nothing on PATH, so a regression that went on to start Ollama finds none
  // to start and fails here, rather than starting the developer's own.
  const noPrograms = join(scratch, "no-programs");
  mkdirSync(noPrograms, { recursive: true });
  const asked: string[] = [];
  const opts = { log: () => {}, confirm: async (q: string) => (asked.push(q), false) };

  test("with nothing pulled is asked for the model, and the answer says how to pull it", async () => {
    const path = process.env.PATH;
    process.env.PATH = noPrograms;
    try {
      ollamaAnswers([]);
      await assert.rejects(ensureBackend(opts), /Can't continue without the model[\s\S]*ollama pull qwen3:8b/);
      assert.equal(asked.length, 1, "asked once whether to pull it");
    } finally {
      process.env.PATH = path;
      globalThis.fetch = realFetch;
    }
  });

  test("with the model in it is used as it is", async () => {
    const path = process.env.PATH;
    process.env.PATH = noPrograms;
    asked.length = 0;
    try {
      ollamaAnswers(["qwen3:8b", "llama3.2:latest"]);
      const backend = await ensureBackend(opts);
      backend.stop(); // somebody else's: stopping it is nothing
      assert.deepEqual(asked, []);
    } finally {
      process.env.PATH = path;
      globalThis.fetch = realFetch;
    }
  });
});
