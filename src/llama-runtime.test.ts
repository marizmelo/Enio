import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-llama-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
// The cache this suite fills is its own: the real one may or may not hold
// the model, and the answer must not depend on whose machine this is.
process.env.HF_HUB_CACHE = join(scratch, "hub");
delete process.env.HF_HOME;
delete process.env.ENIO_MODEL;
delete process.env.MAPLE_MODEL;
delete process.env.ENIO_BACKEND;
delete process.env.MAPLE_BACKEND;
delete process.env.ENIO_LLAMA_SERVER;

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";

const { ensureDirs } = await import("./config.js");
const settings = await import("./model-settings.js");
const llama = await import("./llama-runtime.js");
const { CATALOGUE, catalogueModel, fitOf, fitFor, recommendUpgrade } = await import("./model-catalogue.js");
const { downloadArgs, DownloadRefused } = await import("./model-download.js");
const { enforcesSchema } = await import("./model.js");
const { switchModel, modelServerCommand } = await import("./runtime.js");

ensureDirs();
after(() => rmSync(scratch, { recursive: true, force: true }));

const GB = 1_000_000_000;
const served = CATALOGUE.filter((m) => m.runtime === "llamacpp");
const QWEN4 = "unsloth/Qwen4-35B-A3B-GGUF";
const qwen4 = catalogueModel(QWEN4)!;

/** Put every file of an entry where the downloader would. */
function land(model: typeof qwen4, upTo = model.files!.length): void {
  for (const file of model.files!.slice(0, upTo)) {
    const at = join(settings.modelFilesDir(model), file);
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, "gguf");
  }
}

describe("a catalogue entry another runtime serves", () => {
  test("there is one, and it is Qwen 4", () => {
    assert.ok(qwen4, "the entry this suite is about is gone");
    assert.deepEqual(served.map((m) => m.id), [QWEN4]);
  });

  test("names its files and the commit they were checked at", () => {
    // A GGUF repo is every quantisation side by side. An entry with no
    // files would be a download of all of them; with no commit, of whatever
    // was last pushed under those names.
    for (const model of served) {
      assert.ok(model.files && model.files.length > 0, `${model.id} names no files`);
      assert.match(model.revision ?? "", /^[0-9a-f]{40}$/, `${model.id} pins no commit`);
      for (const file of model.files) {
        assert.match(file, /^[\w.-]+(\/[\w.-]+)*\.gguf$/, `${file} is not a plain path to a GGUF`);
        assert.ok(!file.split("/").includes(".."), `${file} walks out of the snapshot`);
      }
      assert.ok(model.runtimeAtLeast, `${model.id} does not say which llama.cpp it was run on`);
    }
  });

  test("is judged by what it holds in memory, not by what it downloads", () => {
    // 28.7GB on disk and 17.2GB resident: the token table stays on disk.
    // Judged by the download it is too big for the machine it was measured on.
    assert.ok(qwen4.residentBytes && qwen4.residentBytes < qwen4.bytes);
    // What a "24GB" Mac reports, which is the machine it was run on.
    const GiB = 1024 ** 3;
    assert.equal(fitFor(qwen4.bytes, 24 * GiB), "over");
    assert.equal(fitOf(qwen4, 24 * GiB), "tight");
    assert.equal(fitOf(qwen4, 16 * GiB), "over");
    assert.equal(fitOf(qwen4, 48 * GiB), "fits");
    // An entry that does not say holds all of what it downloads.
    const dense = CATALOGUE.find((m) => !m.residentBytes)!;
    assert.equal(fitOf(dense, 24 * GB), fitFor(dense.bytes, 24 * GB));
  });

  test("is never what Enio suggests as the bigger model", () => {
    // The suggestion stands on "bigger is more capable", which a 3-bit
    // build with its table on disk does not earn by its size.
    for (const memory of [24, 32, 64, 128]) {
      for (const chip of ["Apple M4", "Apple M4 Max", "Apple M2 Ultra"]) {
        const up = recommendUpgrade("mlx-community/Qwen3-4B-Instruct-2507-4bit", memory * GB, chip);
        assert.ok(!up || !catalogueModel(up.id)?.runtime, `suggested ${up?.id} on ${memory}GB ${chip}`);
      }
    }
  });
});

describe("what the download script is told", () => {
  test("a whole repo for an MLX model, and only the named files at the pinned commit for the other kind", () => {
    const mlx = CATALOGUE.find((m) => !m.files)!;
    assert.deepEqual(downloadArgs(mlx), [mlx.id]);
    assert.deepEqual(downloadArgs(qwen4), [QWEN4, "--revision", qwen4.revision!, ...qwen4.files!]);
  });

  test("files with no commit are refused, not fetched from whatever is newest", () => {
    assert.throws(() => downloadArgs({ id: "org/repo", files: ["a.gguf"] }), DownloadRefused);
  });
});

describe("whether the model is on this machine", () => {
  test("not with the repo's folder alone, and not with half of its files", () => {
    settings.setModelId(settings.DEFAULT_MODEL);
    mkdirSync(join(settings.hubDir(), "models--unsloth--Qwen4-35B-A3B-GGUF", "snapshots", "0".repeat(40)), { recursive: true });
    assert.equal(settings.modelIsCached(QWEN4), false);
    assert.ok(!settings.availableModels().includes(QWEN4));

    // The first of two parts is a server that exits while loading.
    land(qwen4, 1);
    assert.equal(settings.modelIsCached(QWEN4), false);
    assert.ok(!settings.availableModels().includes(QWEN4));
  });

  test("with files missing there is no command to start, and the reason is a sentence", () => {
    // llama-server would exit on the missing path and say so only in a log.
    const bin = join(scratch, "llama-server");
    writeFileSync(bin, "");
    process.env.ENIO_LLAMA_SERVER = bin;
    try {
      assert.throws(() => modelServerCommand(QWEN4), /files are not on this computer/);
      land(qwen4);
      const command = modelServerCommand(QWEN4);
      assert.equal(command.bin, bin);
      assert.ok(command.args.includes(llama.LLAMA_ALIAS));
      // A first load reads 17GB; ninety seconds is the MLX number.
      assert.ok(command.seconds >= 180);
      process.env.ENIO_LLAMA_SERVER = join(scratch, "not-installed");
      assert.throws(() => modelServerCommand(QWEN4), /not installed on this computer/);
    } finally {
      delete process.env.ENIO_LLAMA_SERVER;
    }
  });

  test("listed once every file is in the pinned snapshot", () => {
    land(qwen4);
    assert.equal(settings.modelIsCached(QWEN4), true);
    assert.equal(settings.availableModels().filter((id) => id === QWEN4).length, 1);
  });
});

describe("the llama.cpp server", () => {
  test("is found where ENIO_LLAMA_SERVER says, and nowhere else when that is wrong", () => {
    const bin = join(scratch, "llama-server");
    writeFileSync(bin, "");
    assert.equal(llama.llamaServerPath({ ENIO_LLAMA_SERVER: bin, PATH: "" }), bin);
    // A path that is not there is no server. Falling back to another one
    // would run a program the person did not name.
    assert.equal(llama.llamaServerPath({ ENIO_LLAMA_SERVER: join(scratch, "gone"), PATH: scratch }), null);
    assert.equal(llama.llamaServerPath({ PATH: scratch }), bin);
  });

  test("its version is read from what it prints, and compared by number", () => {
    assert.equal(llama.readVersion("version: 1.1.1 (build 12977, commit 1579b0254)\nbuilt with Apple clang"), "1.1.1");
    assert.equal(llama.readVersion("llama-server: unknown option"), null);
    assert.equal(llama.versionAtLeast("1.1.1", "1.1.1"), true);
    assert.equal(llama.versionAtLeast("1.2", "1.1.9"), true);
    // As text, "1.10.0" sorts before "1.9.0".
    assert.equal(llama.versionAtLeast("1.10.0", "1.9.0"), true);
    assert.equal(llama.versionAtLeast("1.0.9", "1.1.1"), false);
  });

  test("a model it serves is refused in a sentence when it is missing or too old, and only then", () => {
    const none = llama.cannotServe(QWEN4, { bin: null, version: null });
    assert.match(none ?? "", /llama\.cpp, which is not installed/);
    assert.match(none ?? "", /brew install llama\.cpp/);

    const old = llama.cannotServe(QWEN4, { bin: "/x/llama-server", version: "1.0.3" });
    assert.match(old ?? "", new RegExp(`needs llama\\.cpp ${qwen4.runtimeAtLeast!.replace(/\./g, "\\.")} or later, and this computer has 1\\.0\\.3`));

    assert.equal(llama.cannotServe(QWEN4, { bin: "/x/llama-server", version: qwen4.runtimeAtLeast! }), null);
    // A build that will not say what it is: let through, because the switch
    // reverts on a failed load and a refusal here would be a guess.
    assert.equal(llama.cannotServe(QWEN4, { bin: "/x/llama-server", version: null }), null);
    // An MLX model has nothing to do with any of this.
    assert.equal(llama.cannotServe(settings.DEFAULT_MODEL, { bin: null, version: null }), null);
    assert.equal(llama.cannotServe("org/not-in-the-catalogue", { bin: null, version: null }), null);
  });

  test("is started on the first file in the pinned snapshot, on loopback, with the entry's own arguments", () => {
    const args = llama.llamaServerArgs(qwen4, "8090");
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    assert.equal(after("--model"), join(settings.hubDir(), "models--unsloth--Qwen4-35B-A3B-GGUF", "snapshots", qwen4.revision!, qwen4.files![0]!));
    assert.equal(after("--host"), "127.0.0.1");
    assert.equal(after("--port"), "8090");
    assert.equal(after("--alias"), llama.LLAMA_ALIAS);
    // What makes it fit in 24GB: the table left on disk. Dropped, the same
    // command loads 28GB and the machine swaps.
    assert.equal(after("--lazy-mode"), "on");
    assert.equal(after("-ot"), "per_layer_token_embd=CPU");
    assert.deepEqual(args.slice(-qwen4.serverArgs!.length), qwen4.serverArgs);
  });

  test("only one Enio started is taken for Enio's", () => {
    const ours = `/opt/homebrew/bin/llama-server ${llama.llamaServerArgs(qwen4, "8090").join(" ")}`;
    assert.equal(llama.isOwnLlamaServer(ours), true);
    // Somebody's own server, for another tool: never waited for, never stopped.
    assert.equal(llama.isOwnLlamaServer("/opt/homebrew/bin/llama-server -m /models/x.gguf --port 8081"), false);
    assert.equal(llama.isOwnLlamaServer("llama-server --alias other -m x.gguf"), false);
    // A shell line that only mentions it, which is what a person debugging this runs.
    assert.equal(llama.isOwnLlamaServer(`grep --alias ${llama.LLAMA_ALIAS} server.log`), false);
    assert.equal(llama.isOwnLlamaServer(`tail -f llama-server.log --alias ${llama.LLAMA_ALIAS}`), false);
  });
});

describe("a model llama.cpp serves, once it is the chosen one", () => {
  test("is asked for by the alias, never by a repo id another server would go and fetch", () => {
    settings.setModelId(QWEN4);
    try {
      assert.equal(settings.requestModelName(), llama.LLAMA_ALIAS);
    } finally {
      settings.setModelId(settings.DEFAULT_MODEL);
    }
    assert.equal(settings.requestModelName(), settings.DEFAULT_MODEL);
  });

  test("has its free-form arguments sent open, because that server enforces the schema", () => {
    // tools-for-backend.test.ts holds what "open" means. This is only that
    // the managed backend stops being the exception when llama.cpp is what
    // it is managing.
    assert.equal(enforcesSchema(), false);
    settings.setModelId(QWEN4);
    try {
      assert.equal(enforcesSchema(), true);
    } finally {
      settings.setModelId(settings.DEFAULT_MODEL);
    }
  });

  test("a switch to it with no llama.cpp on the machine writes nothing", async () => {
    // Points at a path that is not there, which is "no server" whatever
    // this machine has installed.
    process.env.ENIO_LLAMA_SERVER = join(scratch, "not-installed");
    const before = settings.currentModelId();
    try {
      await assert.rejects(
        switchModel(QWEN4, { log: () => {}, confirm: async () => false }),
        (err: Error) => err instanceof settings.SwitchRefused && /not installed/.test(err.message),
      );
    } finally {
      delete process.env.ENIO_LLAMA_SERVER;
    }
    assert.equal(settings.currentModelId(), before);
  });
});
