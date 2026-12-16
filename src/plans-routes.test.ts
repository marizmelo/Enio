import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The plan routes through a real server. Approving is the one request
 * that runs scripts on the machine, and until these routes had a module
 * of their own none of their refusals had been exercised by a request:
 * desktop control off, the one plan that runs anyway, an edit that must
 * not be stored when the save is refused, two runs at once.
 *
 * Desktop control is switched by the stored consent (the launcher's
 * button), so the environment variable is cleared: set, it would win.
 * `osascript` is a stand-in that writes down what it was asked to run, so
 * the "open an app" plan opens nothing here.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-plans-routes-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_DESKTOP;
delete process.env.MAPLE_DESKTOP;
// Automatic running too: a greenlight turns the stored switch on, and the
// variable would stand in front of it.
delete process.env.ENIO_AUTO_RUN;
delete process.env.MAPLE_AUTO_RUN;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
const bin = join(scratch, "bin");
mkdirSync(bin);
const osaLog = join(scratch, "osascript.log");
writeFileSync(join(bin, "osascript"), `#!/bin/sh\necho "$@" >> "${osaLog}"\necho "stand-in ran"\n`);
chmodSync(join(bin, "osascript"), 0o755);
process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;

const notMac = process.platform !== "darwin";
const plans = await import("./plans.js");
const store = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { setDesktopControl, autoRunEnabled, setAutoRun } = await import("./automation.js");
const { handle } = await import("./routes/plans-routes.js");

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!(await handle(req, res, url))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const shell = (summary: string, script: string) => ({ summary, script, kind: "shell" as const });
const OPEN = 'do shell script "open -a " & quoted form of "Chess"';
const osascriptRuns = () => (existsSync(osaLog) ? readFileSync(osaLog, "utf8").trim().split("\n").filter(Boolean) : []);
const thread = (session: string) =>
  getDb().prepare(`SELECT role, content FROM messages WHERE session_id = ? ORDER BY id`).all(session) as Array<{ role: string; content: string }>;
function proposed(steps: Array<{ summary: string; script: string; kind?: "applescript" | "shell" | "python" }>, over: { request?: string | null; source?: string | null; summary?: string } = {}) {
  const sessionId = store.startSession();
  const plan = plans.proposePlan({
    sessionId,
    summary: over.summary ?? "Say hi",
    kind: steps[0]?.kind ?? "applescript",
    steps,
    request: over.request === undefined ? "say hi to the terminal" : over.request,
    source: over.source ?? null,
  });
  return { id: plan.id, sessionId };
}

describe("the plan routes", { skip: notMac }, () => {
  test("what is waiting is listed with what it was asked for and where it came from", async () => {
    const { id, sessionId } = proposed([shell("say hi", "echo hi")], { source: "saved:say_hi" });
    const mine = (await call("GET", "/plans/pending")).json.plans.find((p: { id: string }) => p.id === id);
    assert.deepEqual(
      { sessionId: mine.sessionId, summary: mine.summary, request: mine.request, source: mine.source, steps: mine.steps },
      { sessionId, summary: "Say hi", request: "say hi to the terminal", source: "saved:say_hi", steps: [shell("say hi", "echo hi")] },
    );
    plans.settlePlan(id, "declined");
    assert.equal((await call("GET", "/plans/pending")).json.plans.some((p: { id: string }) => p.id === id), false);
  });

  test("with desktop control off a plan does not run, and stays waiting", async () => {
    setDesktopControl(false);
    const marker = join(scratch, "ran-while-off");
    const { id } = proposed([shell("mark", `touch "${marker}"`)]);
    for (const action of ["approve", "save"]) {
      const out = await call("POST", `/plans/${id}/${action}`, { name: "mark_it" });
      assert.equal(out.status, 409, action);
      assert.match(out.json.error.message, /^Desktop control is switched off, so this plan cannot run\./);
    }
    assert.equal((await call("POST", `/plans/${id}/test`, { index: 0 })).status, 409);
    assert.equal(existsSync(marker), false);
    assert.equal(plans.getPlan(id)!.status, "pending", "switching it back on revives the plan");
    // Declining needs no switch: it runs nothing.
    assert.deepEqual((await call("POST", `/plans/${id}/decline`)).json, { status: "declined" });
  });

  test("approving runs the steps once and says what ran in the conversation", async () => {
    setDesktopControl(true);
    const { id, sessionId } = proposed([shell("say hi", "echo hello from the plan"), shell("count", "echo 42")], { summary: "Say hi and count" });
    const out = await call("POST", `/plans/${id}/approve`);
    assert.equal(out.status, 200);
    assert.deepEqual(
      { status: out.json.status, ran: out.json.ranSteps, of: out.json.totalSteps, sessionId: out.json.sessionId },
      { status: "approved", ran: 2, of: 2, sessionId },
    );
    assert.equal(out.json.reply, "You ran the plan: Say hi and count\n\n1. say hi — done\n   hello from the plan\n2. count — done\n   42");
    assert.deepEqual(thread(sessionId).at(-1), { role: "assistant", content: out.json.reply });
    // One-shot: a settled plan is not run again.
    const again = await call("POST", `/plans/${id}/approve`);
    assert.equal(again.status, 409);
    assert.match(again.json.error.message, /already approved/);
    assert.equal(thread(sessionId).filter((m) => m.content.startsWith("You ran the plan")).length, 1);
    assert.equal((await call("POST", "/plans/00000000-0000-4000-8000-000000000000/approve")).status, 404);
  });

  test("a plan that stops says where, in the response and in the conversation", async () => {
    setDesktopControl(true);
    const { id, sessionId } = proposed([shell("first", "echo one"), shell("second", "echo broke >&2; exit 3"), shell("third", "echo never")], { summary: "Three steps" });
    const out = await call("POST", `/plans/${id}/approve`);
    assert.equal(out.status, 200);
    assert.deepEqual({ status: out.json.status, ran: out.json.ranSteps }, { status: "failed", ran: 2 });
    assert.match(out.json.reply, /^The plan stopped at step 2 of 3: Three steps/);
    assert.match(out.json.reply, /The step after it did not run\.$/);
    assert.equal(thread(sessionId).at(-1)!.content, out.json.reply);
  });

  test("what is on screen is what runs: edited steps are stored, then run", async () => {
    setDesktopControl(true);
    const { id } = proposed([shell("say hi", "echo proposed")]);
    const out = await call("POST", `/plans/${id}/approve`, { steps: [shell("say hi", "echo edited")] });
    assert.equal(out.json.results[0].output, "edited");
    assert.equal(plans.planSteps(plans.getPlan(id)!)[0]!.script, "echo edited");
    // Emptied steps are refused whole and nothing runs.
    const other = proposed([shell("say hi", "echo proposed")]);
    const emptied = await call("POST", `/plans/${other.id}/approve`, { steps: [shell("say hi", "   ")] });
    assert.equal(emptied.status, 400);
    assert.equal(plans.getPlan(other.id)!.status, "pending");
  });

  test("a save refused for its name stores nothing: the plan is as it was", async () => {
    setDesktopControl(true);
    const marker = join(scratch, "ran-before-name-check");
    const { id } = proposed([shell("say hi", "echo proposed")]);
    const out = await call("POST", `/plans/${id}/save`, { name: "ok", steps: [shell("say hi", `touch "${marker}"`)] });
    assert.equal(out.status, 400);
    assert.match(out.json.error.message, /Name is too short/);
    assert.equal(existsSync(marker), false, "nothing ran");
    const now = plans.getPlan(id)!;
    assert.equal(now.status, "pending");
    assert.equal(plans.planSteps(now)[0]!.script, "echo proposed", "the edit was not stored under a plan nobody ran");
    // With a name that holds, it runs, is saved, and keeps what it was asked for.
    const saved = await call("POST", `/plans/${id}/save`, { name: "Say Hi!", safe: true });
    assert.deepEqual({ status: saved.json.status, savedAs: saved.json.savedAs }, { status: "saved", savedAs: "say_hi" });
    const recipe = plans.listSavedRecipes().find((r) => r.name === "say_hi")!;
    assert.deepEqual({ script: recipe.script, safe: recipe.safe, request: recipe.request }, { script: "echo proposed", safe: true, request: "say hi to the terminal" });
    assert.match(saved.json.reply, /Saved as the script "say_hi"\. Ask for the same thing again/);
    plans.forgetRecipe("say_hi");
  });

  test("the one plan that runs with desktop control off is an app being opened, exactly as stored", async () => {
    setDesktopControl(false);
    rmSync(osaLog, { force: true });
    // As written when the model went to open an app nobody asked for.
    const open = proposed([{ summary: "Open Chess", script: OPEN }], { source: "open", summary: "Open Chess", request: "what does the board look like" });
    // Edited in the request: refused, and nothing runs.
    const edited = await call("POST", `/plans/${open.id}/approve`, { steps: [{ summary: "Open Chess", script: `${OPEN}\ndo shell script "true"` }] });
    assert.equal(edited.status, 409);
    assert.match(edited.json.error.message, /can only run as it was written/);
    assert.deepEqual(osascriptRuns(), []);
    assert.equal(plans.planSteps(plans.getPlan(open.id)!)[0]!.script, OPEN);
    // The same text sent back is not an edit.
    const same = await call("POST", `/plans/${open.id}/approve`, { steps: [{ summary: "Open Chess", script: OPEN }] });
    assert.equal(same.status, 200);
    assert.equal(osascriptRuns().length, 1);
    assert.match(osascriptRuns()[0]!, /open -a " & quoted form of "Chess"/);
    assert.match(same.json.reply, /That was the first step of what you asked\. Say "go on"/);

    // The label alone does not carry it: stored steps that are no longer
    // an app-open are held to the switch like any other plan.
    const relabelled = proposed([{ summary: "Open Chess", script: OPEN }], { source: "open" });
    plans.replacePlanSteps(relabelled.id, [shell("Open Chess", `touch "${join(scratch, "relabelled")}"`)]);
    const refused = await call("POST", `/plans/${relabelled.id}/approve`);
    assert.equal(refused.status, 409);
    assert.match(refused.json.error.message, /^Desktop control is switched off/);
    assert.equal(existsSync(join(scratch, "relabelled")), false);
    // Nor does any other plan that happens to open an app.
    const unlabelled = proposed([{ summary: "Open Chess", script: OPEN }]);
    assert.equal((await call("POST", `/plans/${unlabelled.id}/approve`)).status, 409);
    assert.equal(osascriptRuns().length, 1);
  });

  test("a plan is run by one request at a time", async () => {
    setDesktopControl(true);
    const log = join(scratch, "once.log");
    const { id } = proposed([shell("slow", `sleep 0.4; echo ran >> "${log}"`)]);
    const [a, b] = await Promise.all([call("POST", `/plans/${id}/approve`), call("POST", `/plans/${id}/approve`)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const refused = a.status === 409 ? a : b;
    assert.match(refused.json.error.message, /already running|already approved/);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1, "the steps ran once");
  });

  test("while a plan runs it cannot be rewritten, discarded or set aside by another request", async () => {
    setDesktopControl(true);
    const log = join(scratch, "during.log");
    const { id } = proposed([shell("slow", `sleep 0.5; echo ran >> "${log}"`)]);
    const first = call("POST", `/plans/${id}/approve`);
    await new Promise((r) => setTimeout(r, 150));
    // A second approve carrying other steps: refused, and the steps that
    // are running are still the ones stored.
    const other = await call("POST", `/plans/${id}/approve`, { steps: [shell("other", `echo other >> "${log}"`)] });
    assert.equal(other.status, 409);
    assert.match(other.json.error.message, /already running/);
    assert.match(plans.planSteps(plans.getPlan(id)!)[0]!.script, /^sleep 0\.5; echo ran/);
    for (const action of ["decline", "retry"]) {
      const out = await call("POST", `/plans/${id}/${action}`);
      assert.equal(out.status, 409, action);
      assert.match(out.json.error.message, /already running/, action);
    }
    // Nor greenlit, since what it did is not known yet.
    const early = await call("POST", `/plans/${id}/greenlight`);
    assert.deepEqual([early.status, early.json.error.message], [409, "This plan is still running."]);
    assert.equal((await first).status, 200);
    assert.equal(plans.getPlan(id)!.status, "approved");
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["ran"]);
  });

  test("a step can be tested alone, with the text in the editor, and the plan stays waiting", async () => {
    setDesktopControl(true);
    const { id } = proposed([shell("say hi", "echo stored"), shell("count", "echo 42")]);
    assert.deepEqual((await call("POST", `/plans/${id}/test`, { index: 1 })).json, { ok: true, output: "42" });
    assert.deepEqual((await call("POST", `/plans/${id}/test`, { index: 0, script: "echo typed", kind: "shell" })).json, { ok: true, output: "typed" });
    assert.equal((await call("POST", `/plans/${id}/test`, { index: 5 })).status, 400);
    // A step added in the editor is not stored yet: it is tested from its text.
    assert.deepEqual((await call("POST", `/plans/${id}/test`, { index: 2, script: "echo added", kind: "shell" })).json, { ok: true, output: "added" });
    const now = plans.getPlan(id)!;
    assert.equal(now.status, "pending");
    assert.equal(plans.planSteps(now)[0]!.script, "echo stored", "testing stores nothing");
  });

  test("run again is a new plan with the steps that ran, approved on its own", async () => {
    setDesktopControl(true);
    // The owner's case: a plan ran, one step was wrong, and the card had
    // nothing left to press. The steps that ran (an edit included) come
    // back as a new plan, waiting; the one that ran stays settled.
    const { id, sessionId } = proposed([shell("first", "echo one"), shell("second", "echo broke >&2; exit 3")], { summary: "Two steps", request: "do the two things", source: "saved:two" });
    assert.equal((await call("POST", `/plans/${id}/again`)).status, 409, "a plan that has not run is changed where it is");
    await call("POST", `/plans/${id}/approve`, { steps: [shell("first", "echo one, edited"), shell("second", "echo broke >&2; exit 3")] });
    const out = await call("POST", `/plans/${id}/again`);
    assert.equal(out.status, 200);
    assert.notEqual(out.json.id, id);
    assert.deepEqual(
      { summary: out.json.summary, steps: out.json.steps, request: out.json.request, source: out.json.source, sessionId: out.json.sessionId },
      { summary: "Two steps", steps: [shell("first", "echo one, edited"), shell("second", "echo broke >&2; exit 3")], request: "do the two things", source: "saved:two", sessionId },
    );
    assert.equal(plans.getPlan(out.json.id)!.status, "pending");
    assert.equal(plans.getPlan(id)!.status, "approved", "the plan that ran is not reopened");
    assert.equal((await call("POST", `/plans/${id}/approve`)).status, 409, "nor run a second time");
    // The copy runs, changed, by its own approval.
    const ran = await call("POST", `/plans/${out.json.id}/approve`, { steps: [shell("second", "echo fixed")] });
    assert.deepEqual({ status: ran.json.status, output: ran.json.results[0].output }, { status: "approved", output: "fixed" });
    // What was not run has nothing to run again.
    const discarded = proposed([shell("say hi", "echo hi")]);
    await call("POST", `/plans/${discarded.id}/decline`);
    assert.equal((await call("POST", `/plans/${discarded.id}/again`)).status, 409);
    assert.equal((await call("POST", "/plans/00000000-0000-4000-8000-000000000000/again")).status, 404);
  });

  test("try again sets the plan aside and hands back the request, once", async () => {
    const { id, sessionId } = proposed([shell("say hi", "echo hi")], { request: 'Say "Olá" to João' });
    const out = await call("POST", `/plans/${id}/retry`);
    assert.deepEqual({ status: out.status, json: out.json }, { status: 200, json: { status: "declined", request: 'Say "Olá" to João' } });
    assert.deepEqual(plans.plansSetAside(sessionId, 'Say "Olá" to João').map((p) => p.id), [id]);
    assert.equal((await call("POST", `/plans/${id}/retry`)).status, 409);
    assert.equal((await call("POST", `/plans/${id}/approve`)).status, 409, "a plan set aside is not run");
    assert.equal((await call("POST", "/plans/00000000-0000-4000-8000-000000000000/retry")).status, 404);
    // A plan that does not record what was asked cannot be asked again,
    // and is left waiting.
    const old = proposed([shell("say hi", "echo hi")], { request: null });
    const refused = await call("POST", `/plans/${old.id}/retry`);
    assert.equal(refused.status, 409);
    assert.match(refused.json.error.message, /does not record what was asked/);
    assert.equal(plans.getPlan(old.id)!.status, "pending");
  });

  test("a plan that ran is greenlit by one press, which turns automatic running on, and taken back by another", async () => {
    setDesktopControl(true);
    setAutoRun(false);
    const { id } = proposed([shell("say hi", "echo hi")], { request: "say hi to the terminal please" });
    const before = await call("POST", `/plans/${id}/greenlight`);
    assert.equal(before.status, 409);
    assert.match(before.json.error.message, /has not run yet/);
    await call("POST", `/plans/${id}/approve`);
    const out = await call("POST", `/plans/${id}/greenlight`);
    assert.equal(out.status, 200);
    assert.deepEqual(
      { ok: out.json.ok, kind: out.json.kind, autoRunWasOff: out.json.autoRunWasOff, running: out.json.running, others: out.json.others },
      { ok: true, kind: "script", autoRunWasOff: true, running: true, others: 0 },
    );
    assert.equal(out.json.name, "say_hi_to_the_terminal", "named for what was asked, without the please");
    assert.equal(autoRunEnabled(), true);
    const kept = () => plans.listSavedRecipes().find((r) => r.name === out.json.name);
    assert.deepEqual({ safe: kept()?.safe, request: kept()?.request }, { safe: true, request: "say hi to the terminal please" });

    const back = await call("POST", `/plans/${id}/ask-first`);
    assert.deepEqual({ status: back.status, json: back.json }, { status: 200, json: { ok: true, kind: "script", name: out.json.name } });
    assert.equal(kept()?.safe, false, "kept, and asks first");
    assert.equal(autoRunEnabled(), true, "the switch is left as it is: other things may be greenlit");

    // Refused: a plan that stopped part-way, and plans that are not there.
    const broke = proposed([shell("broke", "exit 3")], { request: "break the terminal please" });
    await call("POST", `/plans/${broke.id}/approve`);
    const refused = await call("POST", `/plans/${broke.id}/greenlight`);
    assert.equal(refused.status, 409);
    assert.match(refused.json.error.message, /did not run all the way through/);
    for (const action of ["greenlight", "ask-first"]) {
      assert.equal((await call("POST", `/plans/00000000-0000-4000-8000-000000000000/${action}`)).status, 404, action);
    }
    plans.forgetRecipe(out.json.name);
  });
});
