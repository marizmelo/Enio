import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A skill attached by its own words (skills.ts, skillByWords), and a turn
 * that has one. The built-in skills are this suite's own folder, so the
 * prompts it reads hold the skills it made and no others.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-skill-words-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const skill = (name: string, front: string, body: string) => {
  mkdirSync(join(scratch, "skills", name), { recursive: true });
  writeFileSync(join(scratch, "skills", name, "SKILL.md"), `---\nname: ${name}\n${front}\n---\n\n${body}\n`);
};
skill("commit-message", "agents: [coder]\ndescription: Writing a commit message.\nwords: [commit message, commit this]", "COMMIT-BODY: say why, not what.");
skill("commit-squash", "agents: [coder]\ndescription: Squashing commits.\nwords: [commit]", "SQUASH-BODY: one commit per change.");
skill("weekly-review", "agents: [generalist]\ndescription: A weekly review.\nwords: [weekly review]", "REVIEW-BODY: what changed this week.");
skill("by-hand", "agents: [coder]\ndescription: Only by name.\ndisable-model-invocation: true\nwords: [by hand]", "HAND-BODY");
skill("no-words", "agents: [coder]\ndescription: Listed, and the model's to ask for.", "PLAIN-BODY");
skill("tie-a", "agents: [coder]\ndescription: One of two.\nwords: [lint]", "TIE-A-BODY");
skill("tie-b", "agents: [coder]\ndescription: The other.\nwords: [lint]", "TIE-B-BODY");

const { parseSkill, skillByWords, loadSkills } = await import("./skills.js");
const { buildRegistry } = await import("./tools/index.js");
const { runTurn } = await import("./agent.js");
const store = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");

after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

describe("a skill's words", () => {
  const by = (message: string, agent = "coder", max = 10_000) => skillByWords(message, agent, max)?.name ?? null;

  test("are read from its front matter, and a word that could never fire is refused", () => {
    assert.deepEqual(loadSkills().problems, []);
    const front = (words: string) => `---\nname: x\ndescription: d\nwords: ${words}\n---\nbody`;
    assert.deepEqual(parseSkill(front("[commit message, lint]"), "/tmp/x", "x").words, ["commit message", "lint"]);
    assert.deepEqual(parseSkill(`---\nname: x\ndescription: d\n---\nbody`, "/tmp/x", "x").words, []);
    for (const bad of ["[Commit]", "[a]", '["commit, push"]', "commit", "[one, two, three, four, five, six, seven, eight, nine]"]) {
      assert.throws(() => parseSkill(front(bad), "/tmp/x", "x"), /"words" is up to 8 lowercase/, bad);
    }
  });

  test("pick the skill for a message that holds one, as a whole word", () => {
    assert.equal(by("write a commit message for this"), "commit-message");
    assert.equal(by("Commit this, please."), "commit-message");
    assert.equal(by("squash the last commit"), "commit-squash");
    // The longer phrase is the nearer one.
    assert.equal(by("commit this and squash"), "commit-message");
    // Inside another word it is not the word.
    assert.equal(by("the committee met"), null);
    assert.equal(by("what does this function do?"), null);
  });

  test("never choose the agent: a skill another agent holds is not it", () => {
    assert.equal(by("do my weekly review"), null);
    assert.equal(by("do my weekly review", "generalist"), "weekly-review");
    assert.equal(by("write a commit message", "generalist"), null);
  });

  test("not one for explicit use only, not two that tie, and not a body that does not fit", () => {
    assert.equal(by("do it by hand"), null);
    assert.equal(by("lint the project"), null, "two skills, one word: neither");
    assert.equal(by("write a commit message", "coder", 10), null, "whole or not at all");
  });
});

describe("a turn whose message holds a skill's words", () => {
  type Sent = Array<{ role: string; content: unknown }>;
  const realFetch = globalThis.fetch;
  async function turn(request: string, overrides: Record<string, unknown> = {}) {
    const registry = await buildRegistry();
    const sent: Sent[] = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (/huggingface/.test(String(url))) throw new Error("no network in tests");
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Sent; tools?: unknown[] };
      if (body.tools?.length) sent.push(body.messages ?? []);
      const enc = new TextEncoder();
      return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "Here is a message." } }] })}\n\n`)); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { status: 200 });
    }) as typeof fetch;
    const sid = store.startSession();
    try {
      await runTurn(request, [], registry, sid, {}, { specialist: "coder", ...overrides });
      const steps = getDb().prepare(`SELECT s.name, s.args FROM turn_steps s JOIN turns t ON t.id = s.turn_id WHERE t.session_id = ? ORDER BY s.seq`).all(sid) as Array<{ name: string; args: string }>;
      const system = sent.map((m) => String(m.find((x) => x.role === "system")?.content ?? "")).join("\n");
      return { sent, system, attached: steps.filter((s) => s.name === "skill_attached").map((s) => JSON.parse(s.args).name) };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  test("is given the skill whole, with no read_skill round, and the trace says so", async () => {
    const { sent, system, attached } = await turn("write a commit message for what I changed");
    assert.ok(sent.length >= 1);
    assert.match(system, /The "commit-message" skill applies to this request\. Follow these instructions:\n\nCOMMIT-BODY/);
    assert.deepEqual(attached, ["commit-message"]);
    // In place of the menu, as an invoked skill is: nothing left to fetch.
    assert.doesNotMatch(system, /Skills available/);
    assert.doesNotMatch(system, /SQUASH-BODY|PLAIN-BODY/);
  });

  test("a message with none of the words has the menu as before", async () => {
    const { system, attached } = await turn("what does this function do?");
    assert.match(system, /Skills available/);
    assert.match(system, /- no-words: Listed/);
    assert.doesNotMatch(system, /COMMIT-BODY/);
    assert.deepEqual(attached, []);
  });

  test("not in a step of an automation or a run nobody is at, and not over a skill the person invoked", async () => {
    for (const overrides of [{ assembled: true }, { unattended: true }]) {
      const { system, attached } = await turn("write a commit message for what I changed", overrides);
      assert.doesNotMatch(system, /COMMIT-BODY/, JSON.stringify(overrides));
      assert.deepEqual(attached, [], JSON.stringify(overrides));
    }
    const invoked = loadSkills().skills.find((s) => s.name === "no-words")!;
    const { system, attached } = await turn("write a commit message for what I changed", { skills: [invoked] });
    assert.match(system, /The user invoked the "no-words" skill/);
    assert.doesNotMatch(system, /COMMIT-BODY/);
    assert.deepEqual(attached, []);
  });
});
