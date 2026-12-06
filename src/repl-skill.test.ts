import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A skill's slash in the terminal chat, through the real program.
 *
 * Every line that began with "/" went to the terminal's own commands and
 * stopped there, so "/commit-message ..." printed "unknown command" under a
 * banner, a /help and a tab completion that all offered it. The parser was
 * right and so was the command list; the fault was the order the loop tried
 * them in, which only running the loop shows.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-repl-skill-"));
mkdirSync(join(scratch, "data", "skills", "check-skill"), { recursive: true });
mkdirSync(join(scratch, "ws"), { recursive: true });
writeFileSync(
  join(scratch, "data", "skills", "check-skill", "SKILL.md"),
  "---\nname: check-skill\ndescription: Made up, to see the terminal run it.\n---\n\nSay hello.\n",
);

/** A model that says one thing: the turn has to finish for the next prompt. */
const model = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "none" }] }));
      return;
    }
    let stream = false;
    try {
      stream = (JSON.parse(body) as { stream?: boolean }).stream === true;
    } catch {
      /* not a chat request */
    }
    if (!stream) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "stub reply" }, finish_reason: "stop" }] }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "stub reply" } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const addr = model.address();
const port = typeof addr === "object" && addr ? addr.port : 0;

after(() => {
  model.close();
  rmSync(scratch, { recursive: true, force: true });
});

test("a skill's slash runs the skill; a slash that is nothing is still unknown; /help still answers", async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, "index.js"), "chat"], {
    env: {
      ...process.env,
      ENIO_DATA_DIR: join(scratch, "data"),
      ENIO_WORKSPACE: join(scratch, "ws"),
      ENIO_MACHINE_STATE_DIR: join(scratch, "machine"),
      ENIO_MCP_CONFIG: join(scratch, "none.json"),
      ENIO_BUILTIN_SKILLS: join(scratch, "builtin"),
      ENIO_BACKEND: "custom",
      ENIO_BASE_URL: `http://127.0.0.1:${port}/v1`,
      ENIO_MODEL: "none",
      ENIO_ROUTING: "0",
      NO_COLOR: "1",
    },
  });
  let out = "";
  child.stdout.on("data", (c) => (out += String(c)));
  child.stderr.on("data", (c) => (out += String(c)));
  // eslint-disable-next-line no-control-regex
  const plain = () => out.replace(/\x1b\[[0-9;]*m/g, "");
  const prompts = () => plain().split("› ").length - 1;
  /** A line is typed only at a prompt: readline drops one that arrives early. */
  const type = async (line: string) => {
    const want = prompts() + 1;
    child.stdin.write(line + "\n");
    for (let waited = 0; prompts() < want && waited < 20_000; waited += 50) await new Promise((r) => setTimeout(r, 50));
  };
  try {
    for (let waited = 0; prompts() < 1 && waited < 20_000; waited += 50) await new Promise((r) => setTimeout(r, 50));
    assert.equal(prompts(), 1, `the chat never came up:\n${plain()}`);

    await type("/nope");
    assert.match(plain(), /unknown command \/nope/);

    await type("/check-skill say hi");
    assert.match(plain(), /using skill: check-skill/, plain());
    assert.match(plain(), /stub reply/, "the turn ran");
    assert.doesNotMatch(plain(), /unknown command \/check-skill/);

    await type("/help");
    assert.match(plain(), /\/quit\s+exit and index/, "the terminal's own commands still win");
  } finally {
    child.kill("SIGKILL");
  }
});
