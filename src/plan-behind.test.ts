process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * An app a plan opens stays behind the person's windows when they did not
 * ask for it and nothing else in the plan needs it in front, and whether
 * they asked is the harness's, never the model's. Driven through a whole
 * turn with a scripted model, because the decision is in two places: the
 * turn loop writes `opensAsked` over the call (agent.ts, markPlanOpens)
 * and the plan tool applies `openBehind` before the plan is stored
 * (tools/desktop.ts). The rule itself is plan-front.test.ts's.
 *
 * Nothing here opens or drives an app: `open`, `pgrep` and `osascript`
 * are stand-ins first on PATH, and a plan proposed is never run.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-plan-behind-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
const bin = join(scratch, "bin");
mkdirSync(bin);
const standIn = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
standIn("open", "exit 0");
standIn("pgrep", "exit 1");
standIn("osascript", 'echo ""');
process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;

const notMac = process.platform !== "darwin";
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");
const { runTurn } = await import("./agent.js");
const { buildDesktopTools, setPlanSession } = await import("./tools/desktop.js");
const { getPlan, planAsked } = await import("./plans.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
/** A model that answers the first request with one call, then with words. */
function model(call: { name: string; args: unknown }) {
  const queue = [call];
  globalThis.fetch = (async (url: unknown) => {
    if (/huggingface/.test(String(url))) throw new Error("no network in tests");
    const next = queue.shift();
    const delta = next
      ? { tool_calls: [{ index: 0, id: "call_0", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
      : { content: "(done)" };
    return new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
}

const tools = notMac ? [] : buildDesktopTools();
const registry = { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] };

type Step = { summary: string; script: string; kind?: string };
type Said = { role: "user" | "assistant"; content: string };
/** The plan one message proposes, as its card carries it. */
async function proposedPlan(message: string, args: Record<string, unknown>, history: Said[] = []): Promise<{ id: string; steps: Step[] }> {
  const sid = store.startSession();
  const widgets: Array<{ type: string; id?: string; steps?: Step[] }> = [];
  setPlanSession(sid);
  model({ name: "propose_plan", args });
  try {
    await runTurn(message, history as never, registry as never, sid, { onWidget: (w) => widgets.push(w as never) }, { specialist: "operator" });
  } finally {
    globalThis.fetch = realFetch;
  }
  const plan = widgets.find((w) => w.type === "plan");
  assert.ok(plan?.steps && plan.id, `a plan was proposed for "${message}"`);
  return { id: plan.id, steps: plan.steps };
}
/** The steps of the plan one message proposes, as they were stored. */
async function proposed(message: string, args: Record<string, unknown>): Promise<Step[]> {
  return (await proposedPlan(message, args)).steps;
}

// Notes and a shell step: the shell step does not need an app in front,
// so whether Notes comes forward is decided by who asked for it alone.
const notesAndShell = {
  summary: "Open Notes and list the folder",
  steps: [
    { summary: "Open Notes", open: "Notes" },
    { summary: "List the folder", shell: "ls" },
  ],
};

describe("whether an app a plan opens comes to the front", { skip: notMac }, () => {
  test("opened behind when the person did not ask to open it", async () => {
    const steps = await proposed("list the folder and keep my notes handy", notesAndShell);
    assert.match(steps[0]!.script, /^do shell script "open -g -a " & quoted form of "Notes"$/);
    assert.equal(steps[1]!.script, "ls");
  });

  test("in front when the person asked to open it", async () => {
    const steps = await proposed("open Notes and list the folder", notesAndShell);
    assert.match(steps[0]!.script, /^do shell script "open -a " & quoted form of "Notes"$/);
  });

  test("the model saying nobody asked does not move an app the person asked for", async () => {
    const steps = await proposed("open Notes and list the folder", { ...notesAndShell, opensAsked: false });
    assert.match(steps[0]!.script, /"open -a "/);
  });

  test("the model saying the person asked does not bring forward an app they did not", async () => {
    const steps = await proposed("list the folder and keep my notes handy", { ...notesAndShell, opensAsked: true });
    assert.match(steps[0]!.script, /"open -g -a "/);
  });

  test("a step that takes the keyboard keeps the open in front", async () => {
    const steps = await proposed("list the folder and keep my notes handy", {
      summary: "Open Notes and press return",
      steps: [
        { summary: "Open Notes", open: "Notes" },
        { summary: "Press return", script: 'tell application "System Events" to keystroke return' },
      ],
    });
    assert.match(steps[0]!.script, /"open -a "/);
  });
});

// Which apps the person asked to see is kept with the plan, read when it is
// proposed: "ok, open it" asks for the app the reply before named, and when
// the plan is approved later that reply is no longer in view. The hidden
// screen keeps none of these (hidden-screen.ts).
describe("the apps the person asked to see, kept with the plan", { skip: notMac }, () => {
  test("read with the reply before in view", async () => {
    const history: Said[] = [
      { role: "user", content: "can you help with my notes?" },
      { role: "assistant", content: "I can open Notes for you and list the folder." },
    ];
    const plan = await proposedPlan("ok, open it and list the folder", notesAndShell, history);
    assert.deepEqual(planAsked(getPlan(plan.id)!), ["Notes"]);
  });

  test("the harness's reading, written over whatever the model said", async () => {
    const plan = await proposedPlan("list the folder and keep my notes handy", { ...notesAndShell, appsAsked: ["Notes", "Safari"] });
    assert.deepEqual(planAsked(getPlan(plan.id)!), []);
    assert.equal(getPlan(plan.id)!.asked, null);
  });

  test("by the name the step opens, when a shorter one was said", async () => {
    // "QuickTime" is QuickTime Player on every Mac: the step opens that,
    // and that is the name the hidden screen reads off the step. Asked for
    // by "ok, open it" after a reply that named it, which is gone by the
    // time the plan is approved: only what was kept says it was asked for.
    const history: Said[] = [
      { role: "user", content: "can you play my recording?" },
      { role: "assistant", content: "I can open QuickTime for you and list the folder." },
    ];
    const request = "ok, open it and list the folder";
    const plan = await proposedPlan(
      request,
      {
        summary: "Open QuickTime and list the folder",
        steps: [
          { summary: "Open QuickTime", open: "QuickTime" },
          { summary: "List the folder", shell: "ls" },
        ],
      },
      history,
    );
    assert.match(plan.steps[0]!.script, /"QuickTime Player"/);
    const asked = planAsked(getPlan(plan.id)!);
    assert.ok(asked.includes("QuickTime Player"), `kept by the name opened: ${JSON.stringify(asked)}`);
    const { keptFor } = await import("./hidden-screen.js");
    const run = keptFor(plan.steps as never, request, { asked });
    assert.deepEqual(run.asked, ["QuickTime Player"], "approved later, the run keeps nothing the person asked for");
  });

  test("an app a script names is read too", async () => {
    const plan = await proposedPlan("open TextEdit and write hello", {
      summary: "Write hello",
      steps: [{ summary: "Write it", script: 'tell application "TextEdit" to make new document with properties {text:"hello"}' }],
    });
    assert.deepEqual(planAsked(getPlan(plan.id)!), ["TextEdit"]);
  });
});
