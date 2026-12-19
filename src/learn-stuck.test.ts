process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Enio stuck, and what is offered then: a plan the harness can tell is
 * wrong before it runs, a cloud model handed the one turn and what is kept
 * of that, and the setting that asks how with no press.
 *
 * What breaks quietly here: a doubt said of a plan that is fine, which is
 * a card crying wolf under every plan; a doubt that is an opinion and not
 * a fact; help offered beside a plan nothing was wrong with; a lesson kept
 * from a cloud model's run that says Enio's own model followed it; the
 * unpressed ask sent with the setting off, sent twice, sent to whoever the
 * caller named, or sent for a reply from before this process started; and
 * the setting surviving its key.
 *
 * Nothing here asks a model. Every request to a provider goes to a
 * scripted answer; one no test scripted throws.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-stuck-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
process.env.ENIO_MODEL = "stand-in";
delete process.env.ENIO_BUILTIN_LESSONS;
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
let answer: (() => Response | Promise<Response>) | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  sent.push({ url: String(url), body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
  if (!answer) throw new Error(`a request no test scripted: ${String(url)}`);
  return answer();
}) as typeof fetch;

const provider = (text: string): Response =>
  new Response(
    [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { status: 200 },
  );

const check = await import("./plan-check.js");
const learn = await import("./learn.js");
const learned = await import("./learn-store.js");
const store = await import("./lesson-store.js");
const lessons = await import("./lessons.js");
const cloud = await import("./cloud.js");
const plans = await import("./plans.js");
const { setPlanSession } = await import("./tools/desktop.js");
const { setTurnMessage } = await import("./accounts.js");
const { recordTurn } = await import("./memory/traces.js");
const { startSession } = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { buildRegistry } = await import("./tools/index.js");
const flowOutcomes = await import("./flow.js");

const registry = await buildRegistry();
const MODEL = "stand-in";
const KEY = "sk-ant-test-not-a-real-key-0123456789";
const REQUEST = "set volume to 45 percent";
const SHELL = "osascript -e 'set volume output volume 45'";
const NO_SUCH = "enio-no-such-command-anywhere";
const ANSWER = JSON.stringify({ tool: "propose_plan", args: { summary: "Set the volume to 45 percent", steps: [{ summary: "Set the output volume", shell: SHELL }] } });
const mac = process.platform === "darwin";

after(() => {
  globalThis.fetch = realFetch;
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const propose = registry.byName.get("propose_plan");
assert.ok(propose, "the plan tool is there with desktop control on");

type Widget = { id: string; doubts?: string[] };
/** The plan tool called as the turn loop calls it, in that conversation. */
async function proposed(sessionId: string, args: Record<string, unknown>): Promise<{ text: string; widget: Widget | null }> {
  setPlanSession(sessionId);
  setTurnMessage(REQUEST);
  const out = (await propose!.run(args)) as unknown as string | { text: string; widget?: Widget };
  return typeof out === "string" ? { text: out, widget: null } : { text: out.text, widget: out.widget ?? null };
}

/** A turn as the loop would have traced it. */
function traced(sessionId: string, opts: { agent?: string; tools?: Array<{ name: string; args: unknown; output: string }>; by?: string; startedAt?: number } = {}): number {
  return recordTurn({
    sessionId,
    question: REQUEST,
    reply: opts.tools?.length ? "Here is what I would do." : "I cannot adjust the volume of the Mac as no tool is available for this task.",
    specialist: opts.agent ?? "operator",
    systemPrompt: "You are Enio.",
    memoryBlock: "",
    startedAt: opts.startedAt ?? Date.now(),
    durationMs: 10,
    iterations: 1,
    model: MODEL,
    steps: [
      ...(opts.tools ?? []).map((t, i) => ({ seq: i, kind: "tool" as const, name: t.name, args: JSON.stringify(t.args), output: t.output, error: null, durationMs: 0 })),
      ...(opts.by ? [{ seq: 90, kind: "harness" as const, name: "answered_by", args: JSON.stringify({ provider: "anthropic", name: opts.by, model: "claude" }), output: "", error: null, durationMs: 0 }] : []),
    ],
  });
}

/** A turn that proposed that plan, with the plan stored as the tool stores it. */
async function turnWithPlan(sessionId: string, args: Record<string, unknown>, opts: { agent?: string; by?: string } = {}): Promise<{ turn: number; widget: Widget }> {
  const out = await proposed(sessionId, args);
  assert.ok(out.widget, out.text);
  const turn = traced(sessionId, { ...opts, tools: [{ name: "propose_plan", args, output: out.text }] });
  return { turn, widget: out.widget };
}

/** A person's approval of the conversation's waiting plan, with the run
 *  left out: what `POST /plans/:id/approve` writes once the steps ran. */
function approve(sessionId: string, opts: { failed?: string; steps?: Array<{ summary: string; script: string; kind: "shell" }> } = {}): void {
  const waiting = plans.listPendingPlans().find((p) => p.sessionId === sessionId);
  assert.ok(waiting, "a plan is waiting in that conversation");
  let held = plans.getPlan(waiting.id)!;
  plans.replacePlanSteps(held.id, opts.steps ?? plans.planSteps(held));
  held = plans.getPlan(held.id)!;
  plans.settlePlan(held.id, opts.failed ? "declined" : "approved", opts.failed ?? "");
  plans.recordPlanOutcome(held, { status: opts.failed ? "failed" : "approved", savedAs: null, results: [], ranSteps: 1, totalSteps: 1, output: opts.failed ?? "" });
}

const state = (sessionId: string) => learn.learnOffer(sessionId, registry, MODEL);
const plan = (shell: string) => ({ summary: "Set the volume", steps: [{ summary: "Set the output volume", shell }] });

describe("what the harness can tell about a plan before it runs", () => {
  test("the commands a shell step runs are read without running it, and only where that is sure", () => {
    assert.deepEqual(check.shellCommands("osascript -e 'set volume 3; beep'"), ["osascript"]);
    assert.deepEqual(check.shellCommands("cd /tmp && ls -la | grep x; echo done"), ["cd", "ls", "grep", "echo"]);
    assert.deepEqual(check.shellCommands("VOLUME=3 setvol"), [], "an assignment is not a command, and what follows it is not read");
    assert.deepEqual(check.shellCommands('"$HOME/bin/x" --go'), [], "an expansion is not a name");
    assert.deepEqual(check.shellCommands("./build.sh && ~/bin/x"), [], "a relative path is looked for somewhere else");
    assert.deepEqual(check.shellCommands("for f in *.txt; do wc -l $f; done"), [], "keywords are passed over, and what follows one is left unread");
    assert.deepEqual(check.shellCommands("setvol() { osascript -e \"set volume $1\"; }; setvol 3"), [], "a function the script defines is not looked up");
    assert.deepEqual(check.shellCommands("function setvol { true; }; setvol 3; ls"), ["ls"]);
    assert.deepEqual(check.shellCommands("python3 - <<'EOF'\nimport os; y = 1\nEOF"), ["python3"], "a here-document's body is another program's text");
    assert.deepEqual(check.shellCommands("echo 'a; rm -rf b' # then; nothing"), ["echo"], "quotes and comments hold no commands");
  });

  test("the apps an AppleScript tells are the names it wrote", () => {
    assert.deepEqual(check.appsTold('tell application "Safari" to activate\ntell application "System Events" to keystroke "a"'), ["Safari", "System Events"]);
    assert.deepEqual(check.appsTold('display dialog "application \\"x\\""'), []);
  });

  test("a doubt is a fact: a step that does not parse, a command this computer does not have", async () => {
    assert.deepEqual(await check.planDoubtsFor([{ n: 1, script: "echo hello && ls", kind: "shell" }]), [], "a plan that is fine is not doubted");
    const missing = await check.planDoubtsFor([{ n: 2, script: `${NO_SUCH} --set 45`, kind: "shell" }]);
    assert.deepEqual(missing, [`Step 2 runs "${NO_SUCH}", which is not a command on this computer.`]);
    const broken = await check.planDoubtsFor([{ n: 1, script: "if then fi", kind: "shell" }]);
    assert.equal(broken.length, 1);
    assert.match(broken[0]!, /^Step 1 is a shell command that does not parse \(.*unexpected.*\)\.$/);
    // Never more than a person will read, in step order.
    const many = await check.planDoubtsFor(Array.from({ length: 7 }, (_, i) => ({ n: 7 - i, script: `${NO_SUCH}${i}`, kind: "shell" as const })));
    assert.equal(many.length, check.DOUBT_LIMIT);
    assert.match(many[0]!, /^Step 1 /);
  });

  test("AppleScript that does not compile, and an app that is not here", { skip: !mac }, async () => {
    const bad = await check.planDoubtsFor([{ n: 1, script: 'tell application "System Events" to set volume too 45 percent of', kind: "applescript" }]);
    assert.equal(bad.length, 1);
    assert.match(bad[0]!, /^Step 1 is AppleScript that does not compile \(.+\)\.$/);
    assert.ok(!/\(-?\d+\)/.test(bad[0]!), "the error's number is not for the card");
    assert.deepEqual(await check.planDoubtsFor([{ n: 1, script: "set volume output volume 45", kind: "applescript" }]), []);
    assert.deepEqual(await check.planDoubtsFor([{ n: 3, script: 'tell application "Enio No Such App" to activate', kind: "applescript" }]), [
      'Step 3 tells an app called "Enio No Such App", and there is none on this computer.',
    ]);
    assert.deepEqual(await check.planDoubtsFor([{ n: 1, script: 'tell application "Finder" to get name of startup disk', kind: "applescript" }]), [], "an app that is here is not doubted, and is not opened to find out");
  });

  test("a name the model was never shown is a guess, and it is the harness that says which", async () => {
    const doubts = await check.planDoubtsFor([], [
      { n: 2, what: "menu", name: "File > New Reminder", app: "Reminders" },
      { n: 3, what: "click", name: "Save", app: "Reminders" },
    ]);
    assert.deepEqual(doubts, [
      'Step 2 picks "File > New Reminder" from the menus in Reminders, and Enio did not read the menus first: the name is a guess.',
      'Step 3 presses "Save" in Reminders, and Enio did not read that window first: the name is a guess.',
    ]);
    // Written by the turn loop from what the model was handed this turn.
    const agent = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "agent.ts"), "utf8");
    assert.ok(agent.includes("JSON.stringify({ ...args, asked, opensAsked, appsAsked, unread })"), "written over whatever the call carried");
    assert.ok(/window_controls\|menu_items/.test(agent));
  });
});

describe("a plan the harness has doubts about", () => {
  test("says so on its card, is stored with them, and a plan with nothing wrong says nothing", async () => {
    const sid = startSession();
    const fine = await proposed(sid, plan("echo 45"));
    assert.ok(fine.widget && !("doubts" in fine.widget), "no doubts, no field: a card from before is the same card");
    assert.deepEqual(plans.planDoubts(plans.getPlan(fine.widget.id)!), []);

    const doubted = await proposed(sid, plan(`${NO_SUCH} 45`));
    assert.deepEqual(doubted.widget?.doubts, [`Step 1 runs "${NO_SUCH}", which is not a command on this computer.`]);
    assert.deepEqual(plans.planDoubts(plans.getPlan(doubted.widget!.id)!), doubted.widget!.doubts);
    assert.deepEqual(plans.listPendingPlans().find((p) => p.id === doubted.widget!.id)?.doubts, doubted.widget!.doubts, "a card drawn again after a restart says the same");
    // It is proposed all the same: the person may know better.
    assert.match(doubted.text, /^Proposed, not run\./);

    // Changed, they are other steps, and nothing has looked at those.
    plans.replacePlanSteps(doubted.widget!.id, plans.planSteps(plans.getPlan(doubted.widget!.id)!));
    assert.equal(plans.planDoubts(plans.getPlan(doubted.widget!.id)!).length, 1, "sent back unchanged, the doubt stands");
    plans.replacePlanSteps(doubted.widget!.id, [{ summary: "Set the output volume", script: SHELL, kind: "shell" }]);
    assert.deepEqual(plans.planDoubts(plans.getPlan(doubted.widget!.id)!), []);
  });

  test("help is offered beside it before anything runs, and not beside a plan nothing is wrong with", async () => {
    cloud.setCloudKey("anthropic", KEY);
    const fine = startSession();
    await turnWithPlan(fine, plan("echo 45"));
    assert.equal(state(fine).state, "none");

    const sid = startSession();
    const { turn, widget } = await turnWithPlan(sid, plan(`${NO_SUCH} 45`));
    const st = state(sid);
    assert.ok(st.state === "ask" && st.why === "guess" && st.turn === turn && st.plan === widget.id && !st.again && !st.ready);
    assert.deepEqual(st.state === "ask" && st.doubts, widget.doubts);
    assert.deepEqual(st.providers?.map((p) => p.id), ["anthropic"]);

    // Asked, the answer is shown beside the plan that still waits.
    answer = () => provider(ANSWER);
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    const answered = state(sid);
    assert.ok(answered.state === "ask" && answered.why === "guess" && answered.ready && answered.plan === widget.id && !answered.follows);
    assert.deepEqual(answered.state === "ask" && answered.answer?.asPlan, [{ summary: "Set the output volume", script: SHELL, kind: "shell" }]);

    // Its steps put on the plan by the person, and run: what ran can be
    // kept, and the count does not say Enio's own model followed it.
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    approve(sid, { steps: [{ summary: "Set the output volume", script: SHELL, kind: "shell" }] });
    const save = state(sid);
    assert.ok(save.state === "save" && save.via === "placed" && save.turn === turn && save.by === "Claude API", JSON.stringify(save));
    assert.equal(save.state === "save" && save.steps[0]?.does, SHELL);
    const kept = learned.saveLearned(sid, registry, MODEL);
    const row = store.lessonRow(kept.lesson, MODEL)!;
    assert.ok(row.shown && row.verdict === "helps");
    assert.deepEqual(row.runs, { without: [0, 1], with: [0, 0] });
    assert.deepEqual(row.lesson.calls[0]!.args, { summary: "Set the volume", steps: [{ summary: "Set the output volume", shell: SHELL }] });
    assert.equal(state(sid).state, "none");
  });

  test("run as it was proposed and it worked, there is nothing to keep; run and failed, it can be asked about", async () => {
    const worked = startSession();
    await turnWithPlan(worked, plan(`${NO_SUCH} 45`));
    approve(worked);
    assert.equal(state(worked).state, "none");

    const failed = startSession();
    await turnWithPlan(failed, plan(`${NO_SUCH} 45`));
    approve(failed, { failed: `bash: ${NO_SUCH}: command not found` });
    const st = state(failed);
    assert.ok(st.state === "ask" && st.why === "failed" && st.tried?.error === `bash: ${NO_SUCH}: command not found`);
  });
});

describe("a cloud model handed the one turn", () => {
  test("is the chat route's to start: Learn how names no provider for a turn and answers none", () => {
    // The card offers it from what GET /cloud says can answer a turn, and
    // sends the request again as the person's message with the provider
    // named on it, which is the arrow under a reply.
    const here = dirname(fileURLToPath(import.meta.url));
    for (const file of ["learn.ts", "learn-store.ts", "routes/learn-routes.ts"]) {
      const text = readFileSync(join(here, "..", "src", file), "utf8");
      assert.ok(!/\brunTurn\b|\bopenChat\b|\bturnProvider\b|cloud-chat/.test(text), file);
    }
    const card = readFileSync(join(here, "..", "desktop", "renderer", "src", "components", "LearnCard.jsx"), "utf8");
    assert.ok(card.includes("cloudOnNextSend(provider.id, st.request);"));
    assert.ok(card.includes('new CustomEvent("enio:resend", { detail: { text: st.request, sessionId } })'));
  });

  test("what it did can be kept once its plan ran, as a lesson Enio's own model has not been seen to follow", async () => {
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    const sid = startSession();
    const first = traced(sid);
    const { turn } = await turnWithPlan(sid, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    assert.equal(state(sid).state, "none", "its plan waits on its own card");
    approve(sid);
    const st = state(sid);
    assert.ok(st.state === "save" && st.via === "cloud" && st.turn === turn && st.by === "Claude API" && st.form === "set volume to … percent", JSON.stringify(st));
    const kept = learned.saveLearned(sid, registry, MODEL);
    assert.equal(kept.lesson, `mine-${turn}`);
    const row = store.lessonRow(kept.lesson, MODEL)!;
    assert.ok(row.shown && row.lesson.owner === "operator" && row.lesson.task === REQUEST);
    assert.deepEqual(row.runs, { without: [0, 1], with: [0, 0] });
    assert.equal(state(sid).state, "none");
    assert.ok(first < turn);
  });

  test("not kept: a plan that failed, a run with no first try by Enio's own model, a reply in words, and a no that is remembered", async () => {
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    const failed = startSession();
    traced(failed);
    await turnWithPlan(failed, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    approve(failed, { failed: "execution error: no" });
    const st = state(failed);
    assert.ok(st.state === "ask" && st.why === "failed");

    // A conversation a cloud model answered from its first message is not
    // one where Enio was stuck: that is Train my model's, with its check.
    const alone = startSession();
    await turnWithPlan(alone, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    approve(alone);
    assert.equal(state(alone).state, "none");

    const words = startSession();
    traced(words);
    traced(words, { agent: store.CLOUD_TURN, by: "Claude API" });
    assert.equal(state(words).state, "none");

    // "Don't save" with nothing ever asked how: there is no example to set
    // aside, and the card must still not come back.
    const no = startSession();
    traced(no);
    await turnWithPlan(no, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    approve(no);
    assert.equal(state(no).state, "save");
    learned.rejectLearned(no);
    assert.equal(state(no).state, "none");
    assert.throws(() => learned.saveLearned(no, registry, MODEL), lessons.LessonRefused);
  });
});

describe("asking by itself when stuck", () => {
  test("off until a person turns it on, only for a provider that holds a key, and gone with the key", () => {
    assert.equal(cloud.askWhenStuck(), null);
    assert.throws(() => cloud.setAskWhenStuck("openai"), /Save a key/);
    assert.throws(() => cloud.setAskWhenStuck("nobody"), /Unknown provider/);
    cloud.setAskWhenStuck("anthropic");
    assert.equal(cloud.askWhenStuck()?.id, "anthropic");
    // Saving a key turns nothing on; taking it away turns this off, and
    // the key coming back does not turn it on again.
    cloud.setCloudKey("anthropic", "");
    assert.equal(cloud.askWhenStuck(), null);
    cloud.setCloudKey("anthropic", KEY);
    assert.equal(cloud.askWhenStuck(), null);
  });

  test("with it off nothing is offered to be sent, and an ask with no press sends nothing", async () => {
    const sid = startSession();
    traced(sid);
    const st = state(sid);
    assert.ok(st.state === "ask" && !("auto" in st));
    const before = sent.length;
    const asked = await learn.askHow({ sessionId: sid, by: "anthropic", auto: true }, registry, MODEL);
    assert.ok(!asked.ok && asked.status === 409 && /Nothing was sent/.test(asked.reason));
    assert.equal(sent.length, before);
  });

  test("with it on: one send, to the provider the setting names, of the request and nothing of the person's line; never a second by itself", async () => {
    cloud.setCloudKey("openai", "sk-test-not-a-real-key-0123456789abcdef");
    cloud.setAskWhenStuck("anthropic");
    const sid = startSession();
    const turn = traced(sid);
    const st = state(sid);
    assert.equal(st.state === "ask" && st.auto?.id, "anthropic");

    const before = sent.length;
    answer = () => provider(ANSWER);
    // The caller names another provider and adds a line: neither counts.
    const asked = await learn.askHow({ sessionId: sid, by: "openai", note: "my address is 12 Elm Street", auto: true }, registry, MODEL);
    assert.ok(asked.ok && asked.turn === turn);
    assert.equal(sent.length, before + 1);
    assert.match(sent.at(-1)!.url, /anthropic/);
    const body = JSON.stringify(sent.at(-1)!.body);
    assert.ok(body.includes(REQUEST) && !body.includes("Elm Street"));
    const answered = state(sid);
    assert.ok(answered.state === "ask" && answered.ready && !("auto" in answered), "the answer is shown, and nothing more is sent by itself");
    assert.equal(answered.state === "ask" && answered.answer?.unpressed, true, "and it is kept that nobody pressed for it");
    // Asked again by a press, the answer in hand is one somebody pressed for.
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    const pressed = state(sid);
    assert.equal(pressed.state === "ask" && pressed.answer?.unpressed, false);
    assert.equal(sent.length, before + 2);
    const afterPress = sent.length;
    const again = await learn.askHow({ sessionId: sid, by: "anthropic", auto: true }, registry, MODEL);
    assert.ok(!again.ok && again.status === 409);
    assert.equal(sent.length, afterPress);
    cloud.setCloudKey("openai", "");
  });

  test("an ask that failed is not made again by itself, and a press still can", async () => {
    const sid = startSession();
    traced(sid);
    const before = sent.length;
    answer = () => new Response("no", { status: 500 });
    const asked = await learn.askHow({ sessionId: sid, by: "", auto: true }, registry, MODEL);
    assert.ok(!asked.ok && asked.status === 502);
    assert.equal(sent.length, before + 1);
    const st = state(sid);
    assert.ok(st.state === "ask" && !st.again && !("auto" in st), "still to be asked, by a press");
    const second = await learn.askHow({ sessionId: sid, by: "", auto: true }, registry, MODEL);
    assert.ok(!second.ok && second.status === 409);
    assert.equal(sent.length, before + 1);
    answer = () => provider(ANSWER);
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
  });

  test("never for a reply from before this process started, and for a guessed plan as for a reply that did nothing", async () => {
    const old = startSession();
    traced(old, { startedAt: Date.now() - 86_400_000 });
    const st = state(old);
    assert.ok(st.state === "ask" && !("auto" in st), "a conversation opened again later sends nothing");
    const before = sent.length;
    assert.equal((await learn.askHow({ sessionId: old, by: "", auto: true }, registry, MODEL)).ok, false);
    assert.equal(sent.length, before);

    const sid = startSession();
    await turnWithPlan(sid, plan(`${NO_SUCH} 45`));
    const guess = state(sid);
    assert.ok(guess.state === "ask" && guess.why === "guess" && guess.auto?.id === "anthropic");
    cloud.setAskWhenStuck(null);
    assert.ok(!("auto" in state(sid)));
  });
});

describe("a run of any kind that did not finish", () => {
  const { recordFlowOutcome } = flowOutcomes;
  const JOINED = 'open textedit write "hello" and make that document plain text only';
  /** A draft of an automation as the turn loop leaves it: the harness's
   *  own turn, with the draft in its one step. */
  function drafted(sessionId: string, request: string): string {
    const id = randomUUID();
    recordTurn({
      sessionId,
      question: request,
      reply: "Here is the plan. Nothing has run yet.",
      specialist: "generalist",
      systemPrompt: "(harness: flow_draft)",
      memoryBlock: "",
      startedAt: Date.now(),
      durationMs: 1,
      iterations: 0,
      model: MODEL,
      steps: [{ seq: 0, kind: "harness", name: "flow_draft", args: JSON.stringify({ id, request, nodes: [], edges: [] }), output: "", error: null, durationMs: 0 }],
    });
    return id;
  }
  const ranFlow = (sessionId: string, flowId: string, status: "succeeded" | "failed" | "cancelled") =>
    recordFlowOutcome({ sessionId, flowId, runId: randomUUID(), nodes: [], edges: [], results: [], status, artifacts: [] });
  /** Somebody's turn with words of its own, for a conversation with more
   *  than one request in it. */
  const said = (sessionId: string, question: string, agent = "generalist") =>
    recordTurn({ sessionId, question, reply: "Sure.", specialist: agent, systemPrompt: "You are Enio.", memoryBlock: "", startedAt: Date.now(), durationMs: 1, iterations: 1, model: MODEL, steps: [] });

  test("an automation drafted in the conversation that failed offers a cloud model for the request, and nobody is asked", () => {
    const sid = startSession();
    const flow = drafted(sid, JOINED);
    assert.equal(state(sid).state, "none", "a draft that has not run is only a draft");
    ranFlow(sid, flow, "failed");
    const before = sent.length;
    const st = state(sid);
    assert.ok(st.state === "do" && st.what === "automation" && st.request === JOINED, JSON.stringify(st));
    assert.equal(sent.length, before, "reading the state sends nothing");
    // It finished, or the person stopped it: not a failure.
    for (const status of ["succeeded", "cancelled"] as const) {
      const other = startSession();
      ranFlow(other, drafted(other, JOINED), status);
      assert.equal(state(other).state, "none", status);
    }
  });

  test("a plan that failed further down a conversation offers the same, for the request the plan was written for", async () => {
    const sid = startSession();
    said(sid, "what can you do on this computer?");
    await turnWithPlan(sid, plan(SHELL));
    assert.equal(state(sid).state, "none", "a conversation, so nobody is asked how");
    approve(sid, { failed: "execution error: not allowed" });
    const st = state(sid);
    assert.ok(st.state === "do" && st.what === "plan" && st.request === REQUEST, JSON.stringify(st));
    // Asking how is not this state's: it has no provider to press.
    assert.equal("providers" in st, false);
    const refused = await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
    assert.equal(refused.ok, false);
  });

  test("not once the person has said something after it, and not where they set the card aside for good", async () => {
    const sid = startSession();
    ranFlow(sid, drafted(sid, JOINED), "failed");
    assert.equal(state(sid).state, "do");
    said(sid, "never mind");
    assert.equal(state(sid).state, "none");

    const aside = startSession();
    said(aside, "hello there");
    await turnWithPlan(aside, plan(SHELL));
    approve(aside, { failed: "nope" });
    assert.equal(state(aside).state, "do");
    learned.rejectLearned(aside);
    assert.equal(state(aside).state, "none");
  });

  test("an app opened and nothing else, for a request that asked for more, is a reply that did nothing", () => {
    cloud.setCloudKey("anthropic", KEY);
    try {
      const turn = (question: string) => {
        const sid = startSession();
        recordTurn({
          sessionId: sid,
          question,
          reply: "TextEdit is now open. What would you like to do next?",
          specialist: "operator",
          systemPrompt: "You are Enio.",
          memoryBlock: "",
          startedAt: Date.now(),
          durationMs: 1,
          iterations: 1,
          model: MODEL,
          steps: [{ seq: 0, kind: "tool", name: "open_app", args: JSON.stringify({ app: "TextEdit" }), output: "Opened TextEdit — running.", error: null, durationMs: 0 }],
        });
        return state(sid);
      };
      const st = turn(JOINED);
      assert.ok(st.state === "ask" && st.why === "nothing" && st.request === JOINED, JSON.stringify(st));
      // Asked only to open it, opening it was the whole of the work.
      assert.equal(turn("Open TextEdit.").state, "none");
    } finally {
      cloud.setCloudKey("anthropic", "");
    }
  });

  test("the first request's own failed plan still gets the whole card: asked how, not only handed over", async () => {
    cloud.setCloudKey("anthropic", KEY);
    try {
      const sid = startSession();
      await turnWithPlan(sid, plan(SHELL));
      approve(sid, { failed: "execution error" });
      const st = state(sid);
      assert.ok(st.state === "ask" && st.why === "failed", JSON.stringify(st));
    } finally {
      cloud.setCloudKey("anthropic", "");
    }
  });

  test("handed to a cloud model after a failed draft, what its plan ran can be kept as a lesson for that sentence", async () => {
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    const sid = startSession();
    ranFlow(sid, drafted(sid, REQUEST), "failed");
    assert.equal(state(sid).state, "do");
    // The request sent again as the person's message, answered by the
    // provider named on it (the chat route's doing, not this file's).
    const { turn } = await turnWithPlan(sid, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    assert.equal(state(sid).state, "none", "its plan waits on its own card");
    approve(sid);
    const st = state(sid);
    assert.ok(st.state === "save" && st.via === "cloud" && st.turn === turn, JSON.stringify(st));
    const keptAs = learned.saveLearned(sid, registry, MODEL);
    const row = store.lessonRow(keptAs.lesson, MODEL)!;
    assert.ok(row.shown && row.lesson.owner === "operator" && row.lesson.task === REQUEST);
    assert.deepEqual(row.runs, { without: [0, 1], with: [0, 0] }, "not seen to be followed by Enio's own model");
    // A draft of another request before it is a conversation, as ever.
    const other = startSession();
    ranFlow(other, drafted(other, JOINED), "failed");
    await turnWithPlan(other, plan(SHELL), { agent: store.CLOUD_TURN, by: "Claude API" });
    approve(other);
    assert.equal(state(other).state, "none");
  });
});

describe("who may read the setting and reach the check", () => {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => relative(SRC, join(SRC, f)).split("\\").join("/")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"));
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");

  test("the setting is read where the one question is asked, set by its route, and named by nothing else", () => {
    assert.ok(files.length > 100, `${files.length} sources`);
    assert.deepEqual(files.filter((f) => /\baskWhenStuck\b/.test(source(f))).sort(), ["cloud.ts", "learn.ts", "routes/cloud-routes.ts"]);
    assert.deepEqual(files.filter((f) => /\bsetAskWhenStuck\b/.test(source(f))).sort(), ["cloud.ts", "routes/cloud-routes.ts"]);
    // What it starts is the one send learn.ts has always had.
    assert.equal([...source("learn.ts").matchAll(/\baskProvider\(/g)].length, 1);
  });

  test("the check runs nothing a plan holds: it compiles, parses and looks names up", () => {
    const text = source("plan-check.ts");
    assert.ok(!/\brunScript\b|\brunAppleScript\b|\bapprovePlan\b/.test(text));
    assert.deepEqual([...text.matchAll(/await check\(([^,]+),/g)].map((m) => m[1]).sort(), ['"/bin/bash"', '"/bin/bash"', '"/usr/bin/osacompile"', '"/usr/bin/osascript"', "pythonPath()"]);
    assert.ok(text.includes('["-n", "-c", step.script]'), "bash reads the step and runs none of it");
    assert.ok(text.includes("'command -v -- \"$1\" >/dev/null', \"check\", word"), "a name is an argument, never text bash reads");
    assert.ok(text.includes('`id of application "${app}"`'), "an app is asked for by name and sent nothing");
  });
});
