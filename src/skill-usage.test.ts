import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-skill-usage-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MCP_CONFIG = join(scratch, "none.json");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");

const { skillUsage } = await import("./skill-usage.js");
const { builtinSkillsDir, loadSkills, skillsDir } = await import("./skills.js");
const { getDb, closeDb } = await import("./memory/db.js");
const tasksRoutes = await import("./routes/tasks-routes.js");
const skillsRoutes = await import("./routes/skills-routes.js");
const pipelines = await import("./pipelines.js");
const tasks = await import("./tasks.js");

after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

function installSkill(name: string, description = `does ${name}`): void {
  const dir = join(skillsDir(), name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`);
}

/** Inserts one turn and returns its id. */
function turn(startedAt: number): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO turns (session_id, question, started_at) VALUES ('s1', 'q', ?)`,
      )
      .run(startedAt).lastInsertRowid,
  );
}

function step(turnId: number, kind: string, name: string, args: string, output: string): void {
  getDb()
    .prepare(
      `INSERT INTO turn_steps (turn_id, seq, kind, name, args, output) VALUES (?, 0, ?, ?, ?, ?)`,
    )
    .run(turnId, kind, name, args, output);
}

describe("skillUsage", () => {
  test("counts distinct turns, not read_skill rows", () => {
    installSkill("commit-message");
    const t1 = turn(1_000);
    // One turn, three read_skill calls (body + two reference files): one use.
    step(t1, "tool", "read_skill", `{"name":"commit-message"}`, "# Skill: commit-message");
    step(t1, "tool", "read_skill", `{"name":"commit-message","file":"a.md"}`, "ref a");
    step(t1, "tool", "read_skill", `{"name":"commit-message","file":"b.md"}`, "ref b");
    const t2 = turn(2_000);
    step(t2, "tool", "read_skill", `{"name":"commit-message"}`, "# Skill: commit-message");

    const { usage } = skillUsage(loadSkills());
    assert.equal(usage["commit-message"]?.uses, 2);
    assert.equal(usage["commit-message"]?.lastUsedAt, 2_000);
  });

  test("resolves paraphrased names through findSkill's prefix rule", () => {
    installSkill("weekly-report-writer");
    const t = turn(3_000);
    step(t, "tool", "read_skill", `{"name":"weekly-report"}`, "# Skill: weekly-report-writer");
    const { usage } = skillUsage(loadSkills());
    assert.equal(usage["weekly-report-writer"]?.uses, 1, "prefix ask attributes to the real skill");
  });

  test("misses go to unresolved, never to a skill", () => {
    const t = turn(4_000);
    step(t, "tool", "read_skill", `{"name":"no-such-skill"}`, `No skill named "no-such-skill". Available: none installed`);
    step(t, "tool", "read_skill", `{"name":"no-such-skill"}`, `No skill named "no-such-skill". Available: none installed`);
    const { usage, unresolved } = skillUsage(loadSkills());
    assert.equal(usage["no-such-skill"], undefined);
    const miss = unresolved.find((u) => u.name === "no-such-skill");
    assert.ok(miss, "the ask itself is a finding");
    // Turns, not rows: one turn asking twice is one finding, the same
    // unit `suggest` ranks question clusters in.
    assert.equal(miss!.count, 1);
    assert.equal(miss!.lastAt, 4_000);
    const t2 = turn(4_500);
    step(t2, "tool", "read_skill", `{"name":"no-such-skill"}`, `No skill named "no-such-skill". Available: none installed`);
    assert.equal(skillUsage(loadSkills()).unresolved.find((u) => u.name === "no-such-skill")!.count, 2);
  });

  test("harness skill_invoked rows count as uses", () => {
    installSkill("invoked-directly");
    const t = turn(5_000);
    step(t, "harness", "skill_invoked", `{"names":["invoked-directly"]}`, "");
    const { usage } = skillUsage(loadSkills());
    assert.equal(usage["invoked-directly"]?.uses, 1);
    assert.equal(usage["invoked-directly"]?.lastUsedAt, 5_000);
  });

  test("a skill the harness attached by its words is a use of it", () => {
    installSkill("attached-by-words");
    const t = turn(5_500);
    step(t, "harness", "skill_attached", `{"name":"attached-by-words"}`, "");
    const { usage } = skillUsage(loadSkills());
    assert.equal(usage["attached-by-words"]?.uses, 1);
    assert.equal(usage["attached-by-words"]?.lastUsedAt, 5_500);
  });

  test("the same turn reading and being handed a skill is one use", () => {
    installSkill("double-counted");
    const t = turn(6_000);
    step(t, "tool", "read_skill", `{"name":"double-counted"}`, "# Skill: double-counted");
    step(t, "harness", "skill_invoked", `{"names":["double-counted"]}`, "");
    const { usage } = skillUsage(loadSkills());
    assert.equal(usage["double-counted"]?.uses, 1);
  });
});

/* ------------------------------------------------------- route harnesses */

function stubReq(method: string, body?: string): never {
  const req = new EventEmitter() as EventEmitter & { method: string };
  req.method = method;
  if (body !== undefined) {
    queueMicrotask(() => {
      req.emit("data", body);
      req.emit("end");
    });
  }
  return req as never;
}

function stubRes(): { res: never; sent: () => { status: number; body: any } } {
  let status = 0;
  let raw = "";
  const res = {
    writeHead(s: number) {
      status = s;
      return res;
    },
    end(chunk: string) {
      raw = chunk;
    },
  };
  return { res: res as never, sent: () => ({ status, body: JSON.parse(raw) }) };
}

const urlFor = (path: string) => new URL(`http://localhost${path}`);

describe("tasks routes", () => {
  test("scheduling an unvouched automation is refused with 409", async () => {
    const p = pipelines.savePipeline({
      name: "route-flow",
      nodes: [{ id: "n1", abilityId: "prompt", prompt: "say hi" }],
      edges: [],
    });
    const { res, sent } = stubRes();
    await tasksRoutes.handle(
      stubReq("POST", JSON.stringify({ pipelineId: p.id, cron: "0 9 * * *" })),
      res,
      urlFor("/tasks/schedule"),
    );
    assert.equal(sent().status, 409);
    assert.match(sent().body.error.message, /Run it successfully once first/);
  });

  test("schedule upsert keeps the task id; clearing removes it", async () => {
    const p = pipelines.savePipeline({
      name: "vouched-flow",
      nodes: [{ id: "n1", abilityId: "prompt", prompt: "say hi" }],
      edges: [],
    });
    getDb()
      .prepare(
        `INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status) VALUES ('vr', ?, 1, 2, 'succeeded')`,
      )
      .run(p.id);

    let { res, sent } = stubRes();
    await tasksRoutes.handle(
      stubReq("POST", JSON.stringify({ pipelineId: p.id, cron: "0 9 * * *" })),
      res,
      urlFor("/tasks/schedule"),
    );
    assert.equal(sent().status, 200);
    const firstId = sent().body.task.id;

    ({ res, sent } = stubRes());
    await tasksRoutes.handle(
      stubReq("POST", JSON.stringify({ pipelineId: p.id, cron: "0 8 * * *" })),
      res,
      urlFor("/tasks/schedule"),
    );
    assert.equal(sent().body.task.id, firstId, "an edit must not orphan run history");
    assert.equal(sent().body.task.schedule, "0 8 * * *");

    ({ res, sent } = stubRes());
    await tasksRoutes.handle(stubReq("GET"), res, urlFor("/tasks"));
    const listed = sent().body.tasks.find((t: { name: string }) => t.name === `auto-${p.id}`);
    assert.ok(listed);
    assert.equal(listed.isAutoSchedule, true);
    assert.ok(listed.nextRun, "an enabled schedule reports when it fires next");

    ({ res, sent } = stubRes());
    await tasksRoutes.handle(stubReq("DELETE"), res, urlFor(`/tasks/schedule/${p.id}`));
    assert.equal(sent().body.removed, true);
    assert.equal(tasks.getTask(`auto-${p.id}`), null);
  });

  test("a user's own auto- prefixed task is not claimed as a schedule chip", async () => {
    tasks.addTask({ name: "auto-daily", prompt: "do the daily thing", schedule: "0 7 * * *" });
    const { res, sent } = stubRes();
    await tasksRoutes.handle(stubReq("GET"), res, urlFor("/tasks"));
    const mine = sent().body.tasks.find((t: { name: string }) => t.name === "auto-daily");
    assert.equal(mine.isAutoSchedule, false);
    tasks.removeTask("auto-daily");
  });

  test("scheduling an unknown automation is 404", async () => {
    const { res, sent } = stubRes();
    await tasksRoutes.handle(
      stubReq("POST", JSON.stringify({ pipelineId: "nope", cron: "0 9 * * *" })),
      res,
      urlFor("/tasks/schedule"),
    );
    assert.equal(sent().status, 404);
  });
});

describe("skills route", () => {
  test("lists skills with usage, and broken ones with their reason", async () => {
    installSkill("healthy-skill");
    const broken = join(skillsDir(), "broken-skill");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "SKILL.md"), "no frontmatter at all");

    const { res, sent } = stubRes();
    await skillsRoutes.handle(stubReq("GET"), res, urlFor("/skills"));
    const { skills, unresolved } = sent().body;

    const healthy = skills.find((s: { name: string }) => s.name === "healthy-skill");
    assert.ok(healthy);
    assert.equal(healthy.broken, false);
    assert.equal(healthy.origin, "global");
    assert.equal(healthy.overridesBuiltin, false);
    assert.deepEqual(healthy.usage, { uses: 0, lastUsedAt: null });

    const bad = skills.find((s: { name: string }) => s.name === "broken-skill");
    assert.ok(bad, "a broken skill is a row, not a hidden log line");
    assert.equal(bad.broken, true);
    assert.match(bad.reason, /frontmatter/);

    assert.ok(Array.isArray(unresolved));
  });
});

describe("skill source editing", () => {
  const put = async (name: string, content: string) => {
    const { res, sent } = stubRes();
    await skillsRoutes.handle(
      stubReq("PUT", JSON.stringify({ content })),
      res,
      urlFor(`/skills/${name}/source`),
    );
    return sent();
  };

  test("reads a skill's SKILL.md by name", async () => {
    installSkill("editable-skill", "does editable things");
    const { res, sent } = stubRes();
    await skillsRoutes.handle(stubReq("GET"), res, urlFor("/skills/editable-skill/source"));
    assert.equal(sent().status, 200);
    assert.match(sent().body.content, /name: editable-skill/);
    assert.ok(sent().body.mtime > 0);
  });

  test("saves a valid edit", async () => {
    installSkill("saveable-skill");
    const body = `---\nname: saveable-skill\ndescription: a new description\n---\n\nNew body.\n`;
    assert.equal((await put("saveable-skill", body)).status, 200);
    const set = loadSkills();
    const reloaded = set.skills.find((s) => s.name === "saveable-skill");
    assert.equal(reloaded?.description, "a new description");
  });

  test("refuses a save that would break the frontmatter", async () => {
    installSkill("fragile-skill", "still here");
    // The hazard the gate exists for: an editor makes it trivial to mangle
    // the block the skill's identity lives in, and the damage is invisible --
    // the skill just stops being offered.
    for (const bad of [
      "no frontmatter at all",
      `---\nname: fragile-skill\n---\n\nBody with no description.\n`,
      `---\nname: Not A Valid Name!\ndescription: x\n---\n\nBody.\n`,
    ]) {
      const out = await put("fragile-skill", bad);
      assert.equal(out.status, 422, bad.slice(0, 30));
      assert.match(out.body.error.message, /^Not saved — /);
    }
    // Every refusal left the file as it was.
    const set = loadSkills();
    assert.equal(set.skills.find((s) => s.name === "fragile-skill")?.description, "still here");
  });

  test("a name that is a path is refused, not resolved", async () => {
    for (const name of ["..", "../../etc/passwd", "a/b", ".", "%2e%2e"]) {
      const { res, sent } = stubRes();
      const owned = await skillsRoutes.handle(
        stubReq("GET"),
        res,
        urlFor(`/skills/${encodeURIComponent(name)}/source`),
      );
      // Two safe outcomes, and both count: URL normalises a literal ".."
      // segment away before the route can match at all, and anything that
      // does reach the resolver is refused by name. What must never happen
      // is a 200 — no request may address a file outside a skill root.
      if (owned) assert.equal(sent().status, 404, name);
    }
  });

  test("a broken skill can still be opened — that is what the editor is for", async () => {
    const dir = join(skillsDir(), "unparseable-skill");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "totally broken, no frontmatter");
    const { res, sent } = stubRes();
    await skillsRoutes.handle(stubReq("GET"), res, urlFor("/skills/unparseable-skill/source"));
    assert.equal(sent().status, 200, "findSkill would miss this; the editor must not");
    assert.match(sent().body.content, /totally broken/);

    // And fixing it in place works.
    const fixed = `---\nname: unparseable-skill\ndescription: fixed in the editor\n---\n\nBody.\n`;
    assert.equal((await put("unparseable-skill", fixed)).status, 200);
    assert.ok(loadSkills().skills.some((s) => s.name === "unparseable-skill"));
  });
});

describe("built-in versus user skills", () => {
  const installBuiltin = (name: string, description: string) => {
    const dir = join(builtinSkillsDir(), name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\nShipped body.\n`,
    );
    return dir;
  };

  test("a bundled skill loads without being copied anywhere", () => {
    installBuiltin("shipped-only", "ships with enio");
    const found = loadSkills().skills.find((s) => s.name === "shipped-only");
    assert.ok(found, "bundled skills are read from the checkout");
    assert.equal(found!.origin, "builtin");
    assert.equal(found!.overridesBuiltin, false);
    // The whole point: nothing was written into the user's dir, so an update
    // to the checkout reaches them.
    assert.equal(existsSync(join(skillsDir(), "shipped-only")), false);
  });

  test("a user copy shadows the bundled one and says so", () => {
    installBuiltin("shadowed", "the shipped description");
    installSkill("shadowed", "my own description");
    const found = loadSkills().skills.find((s) => s.name === "shadowed");
    assert.equal(found!.description, "my own description", "the user's copy wins");
    assert.equal(found!.origin, "global");
    assert.equal(found!.overridesBuiltin, true, "and the panel must be able to say so");
  });

  test("editing a built-in writes a copy instead of the checkout", async () => {
    const shippedDir = installBuiltin("forkable", "shipped version");
    const shipped = readFileSync(join(shippedDir, "SKILL.md"), "utf8");

    const { res, sent } = stubRes();
    const edited = `---\nname: forkable\ndescription: my version\n---\n\nMine.\n`;
    await skillsRoutes.handle(
      stubReq("PUT", JSON.stringify({ content: edited })),
      res,
      urlFor("/skills/forkable/source"),
    );
    assert.equal(sent().status, 200);
    assert.equal(sent().body.forked, true, "the save reports that it made a copy");
    // The checkout is untouched: git pull would otherwise clobber the edit,
    // and a dirty repo is its own problem.
    assert.equal(readFileSync(join(shippedDir, "SKILL.md"), "utf8"), shipped);
    assert.equal(
      readFileSync(join(skillsDir(), "forkable", "SKILL.md"), "utf8"),
      edited,
      "the edit lands in the user's dir",
    );
    assert.equal(loadSkills().skills.find((s) => s.name === "forkable")?.description, "my version");
  });

  test("reset removes the copy and the built-in shows through again", async () => {
    installBuiltin("resettable", "shipped version");
    installSkill("resettable", "my version");
    assert.equal(
      loadSkills().skills.find((s) => s.name === "resettable")?.description,
      "my version",
    );

    const { res, sent } = stubRes();
    await skillsRoutes.handle(stubReq("DELETE"), res, urlFor("/skills/resettable/source"));
    assert.equal(sent().status, 200);
    const after = loadSkills().skills.find((s) => s.name === "resettable");
    assert.equal(after?.description, "shipped version");
    assert.equal(after?.origin, "builtin");
  });

  test("reset refuses when there is no built-in to fall back to", async () => {
    installSkill("mine-alone", "only mine");
    const { res, sent } = stubRes();
    await skillsRoutes.handle(stubReq("DELETE"), res, urlFor("/skills/mine-alone/source"));
    assert.equal(sent().status, 409, "this must never delete the only copy of a skill");
    assert.ok(loadSkills().skills.some((s) => s.name === "mine-alone"));
  });
});
