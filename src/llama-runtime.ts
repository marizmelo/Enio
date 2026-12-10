import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { catalogueModel, type CatalogueModel } from "./model-catalogue.js";
import { LLAMA_ALIAS, modelFilesDir } from "./model-settings.js";

/**
 * The second runtime Enio manages: llama.cpp's server, for the catalogue
 * entries that say so.
 *
 * It exists because of one model and is not written for one. Qwen4-35B-A3B
 * cannot be served by the MLX runtime here (mlx-lm has no such architecture,
 * and the MLX builds hold 32GB and more in memory); llama.cpp leaves its
 * 11.5GB token table on disk, which is what makes it fit in 24GB. But a
 * runtime Enio starts and stops by itself is also the only thing that runs
 * Enio's own server off Apple Silicon, so nothing here names a Mac.
 *
 * Three rules.
 *
 * The binary is found, never fetched. Enio downloads weights from a closed
 * list at a pinned commit; a program that then runs as the person is another
 * kind of download, and the package manager already does it with a
 * signature. With none on the machine the model is still listed, and the
 * reason it cannot be switched to is one sentence with the command in it.
 *
 * What Enio started is told apart by its alias. `llama-server` is as often
 * something the person runs for another tool, and "only stop what we
 * started" has to hold for it: a server is ours when its command line names
 * the alias (LLAMA_ALIAS), and no other llama-server is ever waited for, counted or
 * stopped.
 *
 * The arguments that make a model fit are the entry's, as measured, and not
 * a default here: `--lazy-mode on` is right for a model with a table to
 * leave on disk and is not a thing to pass to every GGUF.
 */

export { LLAMA_ALIAS };

/** Where Homebrew and the usual installers put it, for a process whose PATH
 *  is the desktop app's and not a terminal's. */
const USUAL_PLACES = ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin", "/usr/bin"];

/** The llama-server on this machine, or null. ENIO_LLAMA_SERVER names one
 *  outright and is not second-guessed: a path that is not there is no
 *  server, not a reason to go looking for another. */
export function llamaServerPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const named = env.ENIO_LLAMA_SERVER?.trim();
  if (named) return existsSync(named) ? named : null;
  const dirs = [...(env.PATH ?? "").split(delimiter).filter(Boolean), ...USUAL_PLACES];
  for (const dir of dirs) {
    const candidate = join(dir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const versions = new Map<string, string | null>();

/** The release a binary says it is ("1.1.1"), or null when it will not say.
 *  Asked once per path: it is a process start, and the answer does not
 *  change under a running Enio except by an upgrade, after which a failed
 *  load is still caught by the switch's own revert. */
export function llamaServerVersion(bin: string): string | null {
  if (versions.has(bin)) return versions.get(bin)!;
  let found: string | null = null;
  try {
    const out = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 5000 });
    found = readVersion(`${out.stdout ?? ""}\n${out.stderr ?? ""}`);
  } catch {
    found = null;
  }
  versions.set(bin, found);
  return found;
}

/** "version: 1.1.1 (build 12977, commit 1579b0254)" → "1.1.1". */
export function readVersion(text: string): string | null {
  return /version:\s*v?(\d+(?:\.\d+){1,3})/i.exec(text)?.[1] ?? null;
}

/** Dotted numbers compared part by part. A part that is missing is zero. */
export function versionAtLeast(have: string, want: string): boolean {
  const a = have.split(".").map(Number);
  const b = want.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/**
 * Why this machine cannot serve a model yet, in words for the person, or
 * null when it can. Only ever about the runtime: whether the weights are
 * here is the download's question.
 *
 * Asked before a switch writes anything, for the reason cannotSwitch is
 * (model-settings.ts): a choice that cannot be served must not become what
 * the next launch tries.
 */
export function cannotServe(id: string, found: { bin: string | null; version: string | null } | null = null): string | null {
  const model = catalogueModel(id);
  if (model?.runtime !== "llamacpp") return null;
  const bin = found ? found.bin : llamaServerPath();
  if (!bin) return `${model.label} is served by llama.cpp, which is not installed on this computer. Install it with: brew install llama.cpp`;
  const want = model.runtimeAtLeast;
  if (!want) return null;
  const have = found ? found.version : llamaServerVersion(bin);
  // A build that will not say its version is let through: the switch
  // reverts when a model does not load, and refusing here would be a guess.
  if (have && !versionAtLeast(have, want)) {
    return `${model.label} needs llama.cpp ${want} or later, and this computer has ${have}. Update it with: brew upgrade llama.cpp`;
  }
  return null;
}

/** The file the server is pointed at: the first of the entry's files, in the
 *  snapshot the pinned commit names. */
export function llamaModelFile(model: CatalogueModel): string {
  return join(modelFilesDir(model), model.files![0]!);
}

/** One slot, loopback only, and the alias that marks it as ours. The
 *  entry's own arguments come last so that they are what holds where the
 *  two say the same thing. */
export function llamaServerArgs(model: CatalogueModel, port: string): string[] {
  return [
    "--model", llamaModelFile(model),
    "--alias", LLAMA_ALIAS,
    "--host", "127.0.0.1",
    "--port", port,
    // One conversation at a time is what Enio sends, and each further slot
    // is a share of the window taken from it.
    "-np", "1",
    ...(model.serverArgs ?? []),
  ];
}

/** Whether a command line (as ps prints it) is a llama-server Enio started. */
export function isOwnLlamaServer(commandLine: string): boolean {
  return /(^|[\s/])llama-server(\.exe)?["']?\s/.test(commandLine) && new RegExp(`\\s--alias\\s+${LLAMA_ALIAS}(\\s|$)`).test(commandLine);
}
