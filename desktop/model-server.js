/**
 * Which model server the agent will talk to, worked out here the way the
 * agent works it out: `modelBaseUrl` and `modelName` in src/config.ts, the
 * table in src/backends.ts, `defaultBackendId` in src/platform.ts.
 *
 * The window used to know one address: Enio's own server on 8080, or
 * wherever model.json had moved it. On an Intel Mac the agent talks to
 * Ollama on 11434 (it is the default there, and the installer writes
 * ENIO_BACKEND=ollama besides), so the window polled a port nothing was
 * asked to serve, started `enio up` for a runtime that cannot exist on that
 * Mac, and said four minutes later that the model server did not respond.
 *
 * The rule is the agent's, written a second time because the window looks
 * for the model before any agent is running to ask. model-server.test.ts
 * holds the table and the order to the agent's: change one, change both.
 */

const path = require("path");

// Each backend's address and default model, as in src/backends.ts. The name
// is the window's own, for what it says when something does not answer.
const BACKENDS = {
  maple: { name: "Enio's own model server", baseUrl: "http://127.0.0.1:8080/v1", model: "maple-2bit-mlx" },
  apple: { name: "Apple Intelligence", baseUrl: "http://127.0.0.1:8085/v1", model: "apple-foundation" },
  ollama: { name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:8b" },
  lmstudio: { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model" },
  llamacpp: { name: "The llama.cpp server", baseUrl: "http://127.0.0.1:8081/v1", model: "local" },
  custom: { name: "The model server", baseUrl: "http://127.0.0.1:8000/v1", model: "local" },
};

/** ENIO_<name>, else the MAPLE_<name> read before the project was renamed. */
function setting(env, name) {
  return env[`ENIO_${name}`] ?? env[`MAPLE_${name}`];
}

/** MLX needs Apple Silicon; everywhere else Ollama is the likely local server. */
function defaultBackend(platform, arch) {
  return platform === "darwin" && arch === "arm64" ? "maple" : "ollama";
}

function machineStateDir(env, home, exists) {
  const explicit = setting(env, "MACHINE_STATE_DIR");
  if (explicit) return explicit;
  const preferred = path.join(home, ".enio");
  if (exists(preferred)) return preferred;
  const previous = path.join(home, ".maple-agent");
  if (exists(previous)) return previous;
  return preferred;
}

/** Where Enio's own server moved when its port was held (Docker Desktop on 8080). */
function movedBaseUrl(dir, read) {
  try {
    const parsed = JSON.parse(read(path.join(dir, "model.json")));
    return typeof parsed.baseUrl === "string" && /^https?:\/\//.test(parsed.baseUrl) ? parsed.baseUrl : null;
  } catch {
    return null; // no file, or no move recorded
  }
}

/**
 * The model server the agent will use, given the settings it will be
 * started with. `own` is Enio's own server, which `enio up` starts and
 * which can move; `id` is the row of the table the rest came from.
 */
function modelServer({ env, platform, arch, home, read, exists }) {
  const backend = setting(env, "BACKEND") ?? defaultBackend(platform, arch);
  // The agent looks the id up in its table without regard to case, and
  // compares it as written everywhere else ("maple" is its own server).
  const id = Object.hasOwn(BACKENDS, backend.toLowerCase()) ? backend.toLowerCase() : "maple";
  const entry = BACKENDS[id];
  const own = backend === "maple";
  let baseUrl = setting(env, "BASE_URL");
  if (!baseUrl && own) baseUrl = movedBaseUrl(machineStateDir(env, home, exists), read);
  if (!baseUrl) baseUrl = entry.baseUrl;
  return {
    id,
    own,
    name: entry.name,
    baseUrl: baseUrl.replace(/\/$/, ""),
    model: setting(env, "MODEL") ?? entry.model,
  };
}

/**
 * Whether a /v1/models answer is a model server's. A 200 alone is not:
 * Docker Desktop held 127.0.0.1:8080 and answered every probe with one.
 * Ollama with nothing pulled answers {"object":"list","data":null}, which
 * is a server with no models: up, so that what is missing is said as the
 * model and not as a server nobody can start a second copy of. Written
 * again in `serverIsUp` (src/model.ts); the test holds the two together.
 */
function isModelList(body) {
  return body != null && (Array.isArray(body.data) || (body.object === "list" && body.data === null));
}

/**
 * Why `enio up` gave up, from what it wrote to stderr: its own message,
 * without Node's warnings, which arrive on the same stream and say nothing
 * about the model.
 */
function reasonFrom(stderr) {
  const lines = String(stderr)
    .split("\n")
    .filter((line) => !/^\(node:\d+\)|^\(Use `node --trace-/.test(line.trim()))
    .map((line) => line.trim());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines.slice(-8).join("\n").replace(/\n{2,}/g, "\n");
}

module.exports = { BACKENDS, defaultBackend, modelServer, isModelList, reasonFrom };
