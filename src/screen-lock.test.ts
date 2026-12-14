import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A locked screen, said where it is the thing to know.
 *
 * A plan approved from a phone runs with nobody at the computer. When its
 * step fails on a locked screen the step's own error says "no window", and
 * the person is told Enio got it wrong. What is held: the fact is added to
 * the step that failed and to no other, it is only asked for after a
 * failure, and "cannot tell" never reads as locked.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-screen-lock-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { withLockNote, LOCKED_STEP, screenLocked } = await import("./screen-lock.js");
const plans = await import("./plans.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const shell = (summary: string, script: string) => ({ summary, script, kind: "shell" as const });
const plan = (steps: ReturnType<typeof shell>[]) => plans.proposePlan({ summary: "Try it", kind: "shell", steps });

test("the fact is added only when the screen is known to be locked", () => {
  assert.equal(withLockNote("no window", true), `no window\n${LOCKED_STEP}`);
  assert.equal(withLockNote("no window", false), "no window");
  // Not known is not locked: a wrong "it was locked" sends a person to the
  // computer for a failure that was something else.
  assert.equal(withLockNote("no window", null), "no window");
  assert.equal(withLockNote("", true), LOCKED_STEP);
});

test("with nothing to ask it cannot tell, and says so as null", async () => {
  // The data folder is a scratch one: there is no bridge's Python in it.
  assert.equal(await screenLocked(), null);
});

test("a step that fails on a locked screen says so, under that step and no other", async () => {
  let asked = 0;
  const locked = async () => {
    asked++;
    return true;
  };
  const out = await plans.approvePlan(plan([shell("first", "echo one"), shell("second", "echo two >&2; exit 3"), shell("third", "echo three")]), { locked });
  assert.equal(out.status, "failed");
  assert.equal(out.ranSteps, 2);
  assert.equal(asked, 1, "the question is asked once, for the step that failed");
  assert.equal(out.results[0]!.output.includes(LOCKED_STEP), false);
  assert.ok(out.results[1]!.output.endsWith(LOCKED_STEP), out.results[1]!.output);
  // The step's own account is still there, above it.
  assert.match(out.results[1]!.output, /two/);
  // And it is in what the conversation is told, which is assembled from this.
  assert.ok(out.output.includes(LOCKED_STEP));
});

test("a plan whose steps all ran is never asked about the screen", async () => {
  let asked = 0;
  const out = await plans.approvePlan(plan([shell("first", "echo one"), shell("second", "echo two")]), {
    locked: async () => {
      asked++;
      return true;
    },
  });
  assert.equal(out.status, "approved");
  assert.equal(asked, 0);
  assert.ok(!out.output.includes(LOCKED_STEP));
});

test("a failure with the screen unlocked, or with no answer, reads as it always did", async () => {
  for (const answer of [false, null]) {
    const out = await plans.approvePlan(plan([shell("only", "echo nope >&2; exit 1")]), { locked: async () => answer });
    assert.equal(out.status, "failed");
    assert.ok(!out.output.includes(LOCKED_STEP), String(answer));
  }
  // A question that throws is "cannot tell", never a plan that does not settle.
  const out = await plans.approvePlan(plan([shell("only", "exit 1")]), {
    locked: async () => {
      throw new Error("bridge gone");
    },
  });
  assert.equal(out.status, "failed");
  assert.ok(!out.output.includes(LOCKED_STEP));
});
