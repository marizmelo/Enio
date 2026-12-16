process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Plan first: what Enio would do to the machine is shown before it is
 * done. An app the person did not ask to have opened is proposed, not
 * opened; a proposed plan ends the turn; a plan can be set aside and
 * written again; a saved script comes back for the same request without a
 * model; and what a run did is said in the thread.
 *
 * Nothing here may open an app or drive one. `open`, `pgrep` and
 * `osascript` are stand-ins first on PATH: `open` writes down what it was
 * asked to open, and `pgrep` answers from a file this test controls.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-plan-first-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
// Automatic running is the stored switch here, which a test sets: the
// variable would win over it.
delete process.env.ENIO_AUTO_RUN;
delete process.env.MAPLE_AUTO_RUN;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
const bin = join(scratch, "bin");
mkdirSync(bin);
const openedLog = join(scratch, "opened.log");
const runningFlag = join(scratch, "running");
const script = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
// Opening makes THAT app "run", as the real one would: the list holds one
// app's name per line, and pgrep answers for the app it is asked about.
// One flag for every app made "Chess is already open" true the moment
// Calculator was opened, and hid a fallback that would have fired.
script("open", `echo "$@" >> "${openedLog}"\necho "$2" >> "${runningFlag}"`);
script("pgrep", `name=$(printf '%s' "$3" | sed -E 's#^/(.*)\\\\\\.app/Contents/MacOS/$#\\1#')\ngrep -qx "$name" "${runningFlag}" 2>/dev/null && exit 0\nexit 1`);
// The system's default browser is Safari here (asked of NSWorkspace);
// every other script answers with nothing, so nothing is "running".
// The reminders reading answers with whatever rows a test has written
// down, and with nothing when none has.
const remindersRows = join(scratch, "reminders-rows");
script("osascript", `case "$*" in *NSWorkspace*) echo "/Applications/Safari.app";; *"due date of (reminders"*) cat "${remindersRows}" 2>/dev/null || true;; *) echo "";; esac`);
process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;

const notMac = process.platform !== "darwin";
const plans = await import("./plans.js");
const store = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { runTurn, openAsked, openOnlyName, goToRequest, promisesActionWithoutActing, asksToAct } = await import("./agent.js");
const { buildDesktopTools, setPlanSession, planReply, pageGoneTo, saysPlanWaits, siteAddress } = await import("./tools/desktop.js");
const { resolveApp } = await import("./tools/ax.js");
// What the reminders reading says above its rows is the Reminders pack's.
const REMINDERS_NOTE = (await import("./packs.js")).loadPacks().packs.find((p) => p.id === "reminders")!.actions.find((a) => a.name === "open_reminders")!.note!;
const { SPECIALISTS } = await import("./specialists.js");
const automation = await import("./automation.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const opened = () => (existsSync(openedLog) ? readFileSync(openedLog, "utf8").trim().split("\n").filter(Boolean) : []);
const machine = (running: boolean) => {
  rmSync(openedLog, { force: true });
  if (running) writeFileSync(runningFlag, "Chess\nCalculator\n");
  else rmSync(runningFlag, { force: true });
};

type Call = { name: string; args: unknown };
type Reply = { content?: string; tool?: Call };
// A reply may carry both: the model narrating beside its call.
const realFetch = globalThis.fetch;
/** A scripted model: each request takes the next reply. */
function scripted(replies: Reply[]) {
  const queue = [...replies];
  const asked: string[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (/huggingface/.test(String(url))) throw new Error("no network in tests");
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role: string; content: unknown }> };
    asked.push(String([...(body.messages ?? [])].reverse().find((m) => m.role === "user")?.content ?? ""));
    const next = queue.shift() ?? { content: "(done)" };
    const delta = next.tool
      ? { ...(next.content ? { content: next.content } : {}), tool_calls: [{ index: 0, id: "call_0", function: { name: next.tool.name, arguments: JSON.stringify(next.tool.args) } }] }
      : { content: next.content };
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
  return asked;
}

const tools = notMac ? [] : buildDesktopTools();
const registry = { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] };

function conversation() {
  const sid = store.startSession();
  let history: Parameters<typeof runTurn>[1] = [];
  const turn = async (text: string, replies: Reply[], overrides: Record<string, unknown> = { specialist: "operator" }) => {
    const asked = scripted(replies);
    const widgets: Array<{ type: string; id?: string; source?: string | null; request?: string | null }> = [];
    setPlanSession(sid);
    try {
      const result = await runTurn(text, history, registry as never, sid, { onWidget: (w) => widgets.push(w as never) }, overrides);
      history = result.messages;
      return { reply: result.reply, asked, widgets };
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const waiting = () => plans.listPendingPlans().filter((p) => p.sessionId === sid);
  const thread = () =>
    (getDb().prepare(`SELECT role, content FROM messages WHERE session_id = ? ORDER BY id`).all(sid) as Array<{ role: string; content: string }>);
  return Object.assign(turn, { sid, waiting, thread });
}

describe("whether the person asked for an app to be opened", () => {
  test("a word for opening, and the app by name", () => {
    const asked: Array<[string, string]> = [
      ["open chrome", "Google Chrome"],
      ["Open Chrome and check my mail", "Google Chrome"],
      ["launch spotify please", "Spotify"],
      ["can you start the Notes app", "Notes"],
      ["switch to Visual Studio Code", "Visual Studio Code"],
      ["bring up the calendar", "Calendar"],
      ["open my browser", "Safari"],
      ["open the browser and go to the news", "Google Chrome"],
      ["go to System Settings", "System Settings"],
      // A name with no long word, and a long name the way it is typed.
      ["open TV and play the next episode", "TV"],
      ["open vscode and show me the diff", "Visual Studio Code"],
      ["launch visualstudiocode", "Visual Studio Code"],
    ];
    for (const [message, app] of asked) assert.equal(openAsked(message, app), true, `${message} / ${app}`);

    const unasked: Array<[string, string]> = [
      ["check browser for my email and give me a summary", "Safari"],
      ["check browser for my email and give me a summary", "Google Chrome"],
      ["what's on my calendar today", "Calendar"],
      ["write a note with my grocery list", "Notes"],
      ["play some jazz", "Music"],
      // A word for opening, about something else.
      ["open the pod bay doors", "Terminal"],
      ["start a timer for ten minutes", "Clock"],
      ["run the numbers on this", "Numbers"],
      // The app named before the word, about something else.
      ["is Chrome the reason my laptop won't start", "Google Chrome"],
      // The maker's name is not the app.
      ["open google", "Google Chrome"],
      ["open the browser", "Notes"],
      ["what is on tv tonight", "TV"],
      ["", "Notes"],
    ];
    for (const [message, app] of unasked) assert.equal(openAsked(message, app), false, `${message} / ${app}`);
  });

  test('"open it" is asked only when the reply before named the app', () => {
    assert.equal(openAsked("yes, open it", "Notes", "To do that I would open Notes. It is not open."), true);
    assert.equal(openAsked("yes, open it", "Notes", "Here is the weather."), false);
    assert.equal(openAsked("yes, open it", "Notes"), false);
    assert.equal(openAsked("go on", "Notes", "To do that I would open Notes."), false);
  });
});

describe("a request only to open an app is opened, with no model", () => {
  test("the name is read off the words, punctuated as speech is", () => {
    const named: Array<[string, string]> = [
      ["open safari", "safari"],
      // A transcript always ends in a stop: this one was the owner's, said
      // aloud, and the name was read as "Safari." and resolved to nothing.
      ["Open Safari.", "Safari"],
      ["Open Safari!", "Safari"],
      ["open safari?", "safari"],
      ["Launch the Calculator app.", "Calculator"],
      ["please open Notes", "Notes"],
      ["Can you open Safari?", "Safari"],
      ["Could you please open Chess?", "Chess"],
      ["  start Xcode  ", "Xcode"],
      // The owner's second try, spoken: "for me" left a name nobody has.
      ["Can you open Safari for me?", "Safari"],
      ["Hey Enio, can you open up Safari for me, please?", "Safari"],
      ["Enio, open Notes now.", "Notes"],
      ["Go ahead and launch Calculator.", "Calculator"],
      ["Would you open Safari, thanks", "Safari"],
      // The owner's retry, typed: what follows the preface is the request.
      ["lets try this again, open safari", "safari"],
      ["Let's try that again: open Notes.", "Notes"],
    ];
    for (const [message, name] of named) assert.equal(openOnlyName(message), name, message);

    // More than opening is a plan, and a question about an app is not a
    // request to open it. What is read here is resolved against what is
    // installed, and none of it is an app, so it goes to the model as
    // before. So does "my", which the grammar for Enio's own apps takes
    // and this one does not.
    const installed = ["Safari", "Calendar", "Chess", "Notes", "Calculator"];
    const notOnly: Array<[string, string | null]> = [
      ["open Safari and go to apple.com", "Safari and go to apple.com"],
      ["Open Safari, then search for cats.", "Safari, then search for cats"],
      ["open my calendar", "my calendar"],
      ["Can you open Safari for me and find the news?", "Safari for me and find the news"],
      ["how do I open Safari?", null],
      ["is Safari open?", null],
      ["why won't Safari open", null],
      ["open", null],
      ["Open.", null],
      // Alone it is a retry, which is read elsewhere (asksAgain).
      ["let's try this again", null],
    ];
    for (const [message, read] of notOnly) {
      assert.equal(openOnlyName(message), read, message);
      if (read) assert.equal(resolveApp(read, installed, "installed").ok, false, message);
    }
  });

  test('a spoken "Open Chess." opens Chess and asks no model', { skip: notMac }, async () => {
    for (const said of ["Open Chess.", "Can you please open Chess?", "please open chess!", "Can you open Chess for me?"]) {
      machine(false);
      const chat = conversation();
      const out = await chat(said, [{ content: "Opening Chess." }]);
      assert.equal(out.asked.length, 0, `${said}: no model was asked`);
      assert.deepEqual(opened(), ["-a Chess"], said);
      assert.match(out.reply, /^Opened Chess — running\.$/, said);
      assert.equal(chat.waiting().length, 0, said);
    }
  });

  test("a plan that only opens an app the person named opens it, and waits for nobody", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const out = await chat("open chess so I can play", [
      { tool: { name: "propose_plan", args: { summary: "Open Chess", steps: [{ summary: "Open Chess", open: "Chess" }] } } },
      { content: "Chess is open." },
    ]);
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(chat.waiting().length, 0, "no card to approve");
    assert.deepEqual(out.widgets, []);
    assert.equal(out.asked.length, 1, "the turn ends on what opened, as a plan's card ends it");
    assert.equal(out.reply, "Opened Chess — running.");

    // The bare shape the plan tool reads as an open step is the same.
    machine(false);
    const bare = conversation();
    await bare("open chess so I can play", [
      { tool: { name: "propose_plan", args: { summary: "Open Chess", steps: [{ summary: "Open Chess", app: "Chess" }] } } },
      { content: "Chess is open." },
    ]);
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(bare.waiting().length, 0);
  });

  test("the plan written out as text, after a reply that only said it was opening, opens the app", { skip: notMac }, async () => {
    // The owner's turn: said, "Opening Safari."; sent back, the plan's
    // call written out under its name with nothing called. Recovered, it
    // is a plan that only opens what was asked for, so it opens.
    machine(false);
    const chat = conversation();
    const out = await chat("open chess so I can play", [
      { content: "Opening Chess." },
      { content: 'propose_plan:  \n{"summary": "Open Chess", "app": "Chess", "steps": [{"summary": "Open Chess", "open": "Chess"}]}' },
      { content: "Chess is now open." },
    ]);
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(chat.waiting().length, 0);
    assert.equal(out.reply, "Opened Chess — running.");
    assert.equal(out.asked.length, 2);
  });

  test("a step inside the app, or an app nobody named, keeps the whole plan for approval", { skip: notMac }, async () => {
    // Opened, then something done in it: the plan, and nothing runs.
    machine(false);
    const inside = conversation();
    const planned = await inside("can you open chess for me and start a new game", [
      { tool: { name: "propose_plan", args: { summary: "New game", steps: [{ summary: "Open Chess", open: "Chess" }, { summary: "New game", menu: "Game > New Game", app: "Chess" }] } } },
    ]);
    assert.deepEqual(opened(), []);
    assert.equal(inside.waiting().length, 1);
    assert.match(planned.reply, /^Here is what I would do\./);

    // Two apps, one of them not asked for.
    machine(false);
    const other = conversation();
    await other("open chess so I can play", [
      { tool: { name: "propose_plan", args: { summary: "Open apps", steps: [{ summary: "Open Chess", open: "Chess" }, { summary: "Open Calculator", open: "Calculator" }] } } },
    ]);
    assert.deepEqual(opened(), []);
    assert.equal(other.waiting().length, 1);

    // The model cannot say it was asked, here as on open_app.
    machine(false);
    const claimed = conversation();
    await claimed("what does the chess board look like right now", [
      { tool: { name: "propose_plan", args: { summary: "Open Chess", asked: true, steps: [{ summary: "Open Chess", open: "Chess" }] } } },
    ]);
    assert.deepEqual(opened(), []);
    assert.equal(claimed.waiting().length, 1);

    // Nor in a step of an automation, where nobody named an app.
    machine(false);
    const step = conversation();
    await step("what does the chess board look like right now", [
      { tool: { name: "propose_plan", args: { summary: "Open Chess", asked: true, steps: [{ summary: "Open Chess", open: "Chess" }] } } },
    ], { specialist: "operator", assembled: true });
    assert.deepEqual(opened(), []);
  });
});

describe("the same request again finds the script saved for it", () => {
  const recipe = (name: string, request: string | null) => ({ name, summary: name, script: "true", kind: "shell" as const, safe: false, request });
  const saved = [
    recipe("morning_music", "play my morning playlist in Music"),
    recipe("alarm_7", "set an alarm for 7 tomorrow morning"),
    recipe("note_groceries", 'make a note called "Groceries" with milk and eggs'),
    recipe("by_hand", null),
  ];
  test("the same words that matter in the same order, and every number and quoted phrase the same", () => {
    const hit = (request: string) => plans.matchSavedRecipe(request, saved)?.name ?? null;
    assert.equal(hit("play my morning playlist in Music"), "morning_music");
    // Only the dressing differs: politeness, an article, a plural, case.
    assert.equal(hit("Please play the morning playlist in music"), "morning_music");
    assert.equal(hit("can you play morning playlists in Music?"), "morning_music");
    assert.equal(hit("set an alarm for 7 tomorrow morning"), "alarm_7");
    assert.equal(hit('make a note called "Groceries" with milk and eggs'), "note_groceries");
    assert.equal(hit('Make a note called “groceries” with milk and eggs'), "note_groceries");

    // A different number or a different quoted phrase is a different request.
    assert.equal(hit("set an alarm for 8 tomorrow morning"), null);
    assert.equal(hit("set an alarm tomorrow morning"), null);
    assert.equal(hit('make a note called "Hardware" with milk and eggs'), null);
    // One word changed, added or left out is a different request.
    assert.equal(hit("play my evening playlist in Music"), null);
    assert.equal(hit("play my morning jazz playlist in Music"), null);
    assert.equal(hit("play my playlist in Music"), null);
    assert.equal(hit("play my morning playlist in Music on repeat"), null);
    assert.equal(hit("stop the music"), null);
    assert.equal(hit("what is my morning playlist"), null);
    // Too short to mean one thing.
    assert.equal(hit("music"), null);
    assert.equal(hit(""), null);
  });

  test("a request turned around is not the same request", () => {
    // Each pair shares every word but the one that reverses it, or shares
    // them all in another order. The first version of this match offered
    // the script saved for the first to someone asking for the second.
    const pairs: Array<[string, string]> = [
      ["turn on dark mode in system settings", "turn off dark mode in system settings"],
      ["turn the volume up on my mac speakers", "turn the volume down on my mac speakers"],
      ["export the keynote deck with speaker notes as pdf", "export the keynote deck without speaker notes as pdf"],
      ["move the report from Desktop to Documents", "move the report from Documents to Desktop"],
      ["zoom in on the map", "zoom out on the map"],
      ["do not disturb me after ten", "disturb me after ten"],
      ["rename report to summary", "rename summary to report"],
    ];
    for (const [savedFor, asked] of pairs) {
      const one = [recipe("the_first", savedFor)];
      assert.equal(plans.matchSavedRecipe(savedFor, one)?.name, "the_first", savedFor);
      assert.equal(plans.matchSavedRecipe(asked, one), null, `${savedFor} / ${asked}`);
    }
  });

  test("accents and capitals are not differences, and a request is kept as it was typed", () => {
    const typed = 'Crie uma nota chamada "Relatório São Paulo" para a Reunião';
    const one = [recipe("nota", typed)];
    assert.equal(plans.matchSavedRecipe('crie uma nota chamada "relatorio sao paulo" para a reuniao', one)?.name, "nota");
    assert.equal(plans.matchSavedRecipe('Crie uma nota chamada "Relatório Rio" para a Reunião', one), null);
    // The plan row holds the person's own words, which is what Try again asks again.
    const sid = store.startSession();
    const plan = plans.proposePlan({ sessionId: sid, summary: "Nota", kind: "shell", steps: [{ summary: "x", script: "true", kind: "shell" }], request: typed });
    assert.deepEqual(plans.retryPlan(plan.id), { ok: true, request: typed });
  });

  test("a script written by hand is never matched, and two that fit equally are no match", () => {
    assert.equal(plans.matchSavedRecipe("by hand", saved), null);
    // One word is not a request, even when a script was saved for exactly it.
    assert.equal(plans.matchSavedRecipe("music", [recipe("just_music", "music")]), null);
    assert.equal(plans.matchSavedRecipe("play music", [recipe("play_music", "play music")])?.name, "play_music");
    const twins = [recipe("one", "play my morning playlist in Music"), recipe("two", "play the morning playlist in music")];
    assert.equal(plans.matchSavedRecipe("play my morning playlist in Music", twins), null);
  });
});

describe("try again, and what a run did", () => {
  test("a plan set aside is found for the same request in the same conversation only", () => {
    const sid = store.startSession();
    const other = store.startSession();
    const steps = [{ summary: "say hi", script: "echo hi", kind: "shell" as const }];
    const plan = plans.proposePlan({ sessionId: sid, summary: "Say hi", kind: "shell", steps, request: "say hi to the terminal" });
    assert.deepEqual(plans.plansSetAside(sid, "say hi to the terminal"), []);

    assert.deepEqual(plans.retryPlan(plan.id), { ok: true, request: "say hi to the terminal" });
    assert.equal(plans.getPlan(plan.id)!.status, "declined");
    assert.deepEqual(plans.plansSetAside(sid, "say hi to the terminal").map((p) => p.id), [plan.id]);
    assert.deepEqual(plans.plansSetAside(other, "say hi to the terminal"), []);
    assert.deepEqual(plans.plansSetAside(sid, "say something else"), []);
    assert.deepEqual(plans.plansSetAside(sid, ""), []);

    // Once only, and only what can be asked again.
    assert.deepEqual(plans.retryPlan(plan.id), { ok: false, reason: "This plan was already declined." });
    assert.equal(plans.retryPlan("00000000-0000-4000-8000-000000000000").ok, false);
    const unrecorded = plans.proposePlan({ sessionId: sid, summary: "No request", kind: "shell", steps });
    const refused = plans.retryPlan(unrecorded.id);
    assert.ok(!refused.ok && /does not record what was asked/.test(refused.reason));
    assert.equal(plans.getPlan(unrecorded.id)!.status, "pending", "a plan that cannot be retried is left waiting");
    // A plan discarded outright is not one set aside.
    const discarded = plans.proposePlan({ sessionId: sid, summary: "x", kind: "shell", steps, request: "discard me" });
    plans.settlePlan(discarded.id, "declined");
    assert.deepEqual(plans.plansSetAside(sid, "discard me"), []);
  });

  test("the outcome is written into the conversation from the steps' own results", async () => {
    const sid = store.startSession();
    const steps = [
      { summary: "say hi", script: "echo hello from step one", kind: "shell" as const },
      { summary: "count", script: "echo 42", kind: "shell" as const },
    ];
    const plan = plans.proposePlan({ sessionId: sid, summary: "Say hi and count", kind: "shell", steps, request: "say hi and count" });
    const outcome = await plans.approvePlan(plan);
    const reply = plans.recordPlanOutcome(plan, outcome);
    assert.equal(reply, "You ran the plan: Say hi and count\n\n1. say hi — done\n   hello from step one\n2. count — done\n   42");
    const thread = getDb().prepare(`SELECT role, content FROM messages WHERE session_id = ? ORDER BY id`).all(sid) as Array<{ role: string; content: string }>;
    assert.deepEqual(thread.at(-1), { role: "assistant", content: reply });
    const turn = getDb().prepare(`SELECT specialist, system_prompt AS prompt FROM turns WHERE session_id = ?`).get(sid) as { specialist: string; prompt: string };
    assert.deepEqual(turn, { specialist: "operator", prompt: "(harness: plan_run)" });
  });

  test("a plan that stops says where, what already ran and what did not", async () => {
    const sid = store.startSession();
    const steps = [
      { summary: "first", script: "echo one", kind: "shell" as const },
      { summary: "second", script: "echo broke >&2; exit 3", kind: "shell" as const },
      { summary: "third", script: "echo never", kind: "shell" as const },
    ];
    const plan = plans.proposePlan({ sessionId: sid, summary: "Three steps", kind: "shell", steps, request: "do three things" });
    const outcome = await plans.approvePlan(plan);
    const reply = plans.planOutcomeReply(plan, outcome);
    assert.match(reply, /^The plan stopped at step 2 of 3: Three steps\n\n1\. first — done\n {3}one\n2\. second — failed\n/);
    assert.match(reply, /The steps before it already ran\. The step after it did not run\.$/);
    assert.doesNotMatch(reply, /never/);
  });

  test("an opened app says the rest is still owed; a saved one says how it comes back", () => {
    const results = [{ step: 1, summary: "Open Chess", output: "", ok: true }];
    const openStep = JSON.stringify([{ summary: "Open Chess", script: 'do shell script "open -a " & quoted form of "Chess"' }]);
    const base = { id: "p", sessionId: "s", summary: "Open Chess", kind: "applescript" as const, payload: openStep, status: "approved" as const, result: null, createdAt: 0 };
    const ran = { status: "approved" as const, savedAs: null, results, ranSteps: 1, totalSteps: 1, output: "" };
    assert.match(plans.planOutcomeReply({ ...base, source: "open", request: "check the board" }, ran), /That was the first step of what you asked\. Say "go on" and I will carry on with it\.$/);
    assert.doesNotMatch(plans.planOutcomeReply({ ...base, source: null, request: "open chess" }, ran), /go on/);
    // Changed in the editor into the whole job, it is not a first step any
    // more: "go on" would ask for the rest a second time.
    const whole = JSON.stringify([...JSON.parse(openStep), { summary: "Make the note", script: "echo note", kind: "shell" }]);
    assert.doesNotMatch(plans.planOutcomeReply({ ...base, payload: whole, source: "open", request: "check the board" }, { ...ran, ranSteps: 2, totalSteps: 2 }), /go on/);
    // "Ask again and it is offered" only when it will be: the script kept
    // a request, and one long enough to be matched.
    const saved = { ...ran, status: "saved" as const, savedAs: "open_chess" };
    assert.match(plans.planOutcomeReply({ ...base, request: "open chess for me" }, saved), /Saved as the script "open_chess"\. Ask for the same thing again and it is offered/);
    assert.match(plans.planOutcomeReply(base, saved), /Saved as the script "open_chess"\.$/);
    assert.match(plans.planOutcomeReply({ ...base, request: "mute" }, saved), /Saved as the script "open_chess"\.$/);
    assert.match(plans.planOutcomeReply({ ...base, source: "open", request: "check the chess board" }, saved), /Saved as the script "open_chess"\.\n\nThat was the first step/);
  });

  test("a script saved from a plan keeps what the plan was asked for, and an edit does not forget it", async () => {
    const sid = store.startSession();
    const plan = plans.proposePlan({ sessionId: sid, summary: "Count", kind: "shell", steps: [{ summary: "count", script: "echo 1", kind: "shell" }], request: "count to one for me" });
    await plans.approvePlan(plan, { saveAs: "count_one" });
    assert.equal(plans.listSavedRecipes().find((r) => r.name === "count_one")!.request, "count to one for me");
    plans.saveRecipe({ name: "count_one", summary: "Count", script: "echo 1 # edited", kind: "shell" });
    const after = plans.listSavedRecipes().find((r) => r.name === "count_one")!;
    assert.deepEqual({ script: after.script, request: after.request }, { script: "echo 1 # edited", request: "count to one for me" });
    plans.forgetRecipe("count_one");

    // An app Enio went to open is a first step, not the answer: saved, it
    // does not keep the request, or the same question would be answered
    // from then on by an offer to open the app.
    const first = plans.proposePlan({ sessionId: sid, summary: "Say one", kind: "shell", steps: [{ summary: "one", script: "echo 1", kind: "shell" }], request: "what does the chess board look like", source: "open" });
    await plans.approvePlan(first, { saveAs: "say_one" });
    assert.equal(plans.listSavedRecipes().find((r) => r.name === "say_one")!.request ?? null, null);
    assert.equal(plans.matchSavedRecipe("what does the chess board look like"), null);
    plans.forgetRecipe("say_one");
  });

  test("the plan that runs with desktop control off is exactly an app being opened", () => {
    const sid = store.startSession();
    const open = 'do shell script "open -a " & quoted form of "Chess"';
    const make = (steps: Array<{ summary: string; script: string; kind?: "applescript" | "shell" | "python" }>, source: string | null) =>
      plans.proposePlan({ sessionId: sid, summary: "Open Chess", kind: "applescript", steps, source });
    assert.equal(plans.opensAnAppOnly(make([{ summary: "Open Chess", script: open }], "open")), true);
    // The label alone is not enough.
    assert.equal(plans.opensAnAppOnly(make([{ summary: "Open Chess", script: open }], null)), false);
    assert.equal(plans.opensAnAppOnly(make([{ summary: "Open Chess", script: open }], "saved:open_chess")), false);
    // Nor is the label with other text under it: the steps of a pending
    // plan can be replaced, and the label stays.
    const edited = make([{ summary: "Open Chess", script: open }], "open");
    plans.replacePlanSteps(edited.id, [{ summary: "Open Chess", script: `${open}\ndo shell script "rm -rf ~/x"` }]);
    assert.equal(plans.opensAnAppOnly(plans.getPlan(edited.id)!), false);
    assert.equal(plans.opensAnAppOnly(make([{ summary: "x", script: "open -a Chess", kind: "shell" }], "open")), false);
    assert.equal(plans.opensAnAppOnly(make([{ summary: "x", script: 'do shell script "open -a " & quoted form of "Chess" & "; rm -rf ~"' }], "open")), false);
    assert.equal(plans.opensAnAppOnly(make([{ summary: "a", script: open }, { summary: "b", script: open }], "open")), false);
  });
});

describe("a turn ends on the plan, and an unasked open is one", () => {
  test("the operator's prompt says what open_app does when the open was not asked for", () => {
    const operator = SPECIALISTS.find((s) => s.name === "operator")!;
    assert.match(operator.systemPrompt, /open_app opens an app the user asked to open\./);
    assert.doesNotMatch(operator.systemPrompt, /that alone needs no plan/);
  });

  test("a closed app nobody asked for: the model is asked for one plan that opens it and does the rest", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const steps = [
      { summary: "Open Chess", open: "Chess" },
      { summary: "Show the board", shell: "echo board" },
    ];
    const out = await chat("what does the chess board look like right now", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "propose_plan", args: { summary: "Show the chess board", steps } } },
      { content: "Done." },
    ]);
    assert.deepEqual(opened(), [], "nothing was opened");
    assert.equal(out.asked.length, 2, "the open is declined, the plan is proposed, and the turn ends there");
    assert.match(out.reply, /^Here is what I would do\. Nothing has run yet\.\n\nShow the chess board\n1\. Open Chess\n2\. Show the board/);
    // One plan, one approval: the open is its first step.
    const waiting = chat.waiting();
    assert.equal(waiting.length, 1);
    assert.deepEqual({ source: waiting[0]!.source, steps: waiting[0]!.steps.length }, { source: null, steps: 2 });
    // Nobody asked for Chess and the other step does not need it in front,
    // so it opens behind the person's windows (plan-front.ts).
    assert.match(waiting[0]!.steps[0]!.script, /open -g -a " & quoted form of "Chess"/);
    assert.deepEqual(out.widgets.map((w) => w.type), ["plan"]);
  });

  test("it comes back with words and no plan: the open is proposed by itself", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const out = await chat("what does the chess board look like right now", [{ tool: { name: "open_app", args: { app: "Chess" } } }, { content: "I would need to open Chess first. Shall I?" }]);
    assert.deepEqual(opened(), [], "nothing was opened");
    assert.equal(out.asked.length, 2);
    assert.match(out.reply, /^To do that I would open Chess\. It is not open, and you did not ask me to open it, so nothing has run/);
    const [plan] = chat.waiting();
    assert.deepEqual(
      { summary: plan!.summary, source: plan!.source, request: plan!.request, steps: plan!.steps.length },
      { summary: "Open Chess", source: "open", request: "what does the chess board look like right now", steps: 1 },
    );
    assert.match(plan!.steps[0]!.script, /open -a " & quoted form of "Chess"/);
    assert.deepEqual(out.widgets.map((w) => [w.type, w.id, w.source]), [["plan", plan!.id, "open"]]);
    // The reply that stands in the thread is the harness's, once.
    assert.deepEqual(chat.thread().at(-1), { role: "assistant", content: out.reply });
    assert.equal(chat.thread().filter((m) => /Shall I\?/.test(m.content)).length, 0);

    // It goes back to open_app instead: proposed by itself at once.
    machine(false);
    const again = conversation();
    const twice = await again("what does the chess board look like right now", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { content: "Opened." },
    ]);
    assert.deepEqual(opened(), []);
    assert.equal(twice.asked.length, 2);
    assert.match(twice.reply, /^To do that I would open Chess\./);
    assert.equal(again.waiting().length, 1);

    // A plan it could not get accepted is still no plan.
    machine(false);
    const failed = conversation();
    const bad = await failed("what does the chess board look like right now", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "propose_plan", args: { summary: "Show the board", steps: [{ summary: "Open Chess" }] } } },
      { content: "I could not write the plan." },
    ]);
    assert.match(bad.reply, /^To do that I would open Chess\./);
    assert.equal(failed.waiting().length, 1);
  });

  test("a call that never ran or found nothing is not an answer found another way", { skip: notMac }, async () => {
    // After the open was declined the model called a tool it does not
    // hold, then said it had opened the app. That is no other work: the
    // open is proposed, and the claim does not stand.
    for (const dud of [{ name: "run_applescript_now", args: { script: "x" } }, { name: "mac_recipe", args: { recipe: "no_such_recipe" } }]) {
      machine(false);
      const chat = conversation();
      const out = await chat("what does the chess board look like right now", [
        { tool: { name: "open_app", args: { app: "Chess" } } },
        { tool: dud },
        { content: "I opened Chess and the board is set up for a new game." },
      ]);
      assert.deepEqual(opened(), [], dud.name);
      assert.match(out.reply, /^To do that I would open Chess\./, dud.name);
      assert.equal(chat.waiting().length, 1, dud.name);
    }
  });

  test("an app that WAS asked for and opened in the same turn: its report stands", { skip: notMac }, async () => {
    // "Nothing has run" under an app that had just appeared.
    machine(false);
    const chat = conversation();
    const out = await chat("tell me what the chess board looks like, then open Calculator", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "open_app", args: { app: "Calculator" } } },
      { content: "Calculator is open. Chess is not open, so I cannot describe the board." },
    ]);
    assert.deepEqual(opened(), ["-a Calculator"]);
    assert.equal(out.reply, "Calculator is open. Chess is not open, so I cannot describe the board.");
    assert.equal(chat.waiting().length, 0);
  });

  test("two closed apps nobody asked for: each is asked about, and the first is not dropped", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const out = await chat("compare the chess board with what the calculator shows", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "open_app", args: { app: "Calculator" } } },
      { content: "I would need both apps open." },
    ]);
    assert.deepEqual(opened(), []);
    // The second app is not proposed alone the moment it is named: that
    // ended the turn on a card for it and nothing about the first.
    assert.equal(out.asked.length, 3);
    assert.match(out.reply, /^To do that I would open Chess\./);
    assert.deepEqual(chat.waiting().map((p) => p.summary), ["Open Chess"]);
  });

  test("it goes on to answer another way: that answer stands and nothing is proposed", { skip: notMac }, async () => {
    // Asked for mail "in the browser", the operator went for the browser,
    // was told no, read the Mail app and said so. A plan to open the
    // browser would lead nowhere; the reading is the answer.
    machine(false);
    const chat = conversation();
    const out = await chat("what does the chess board look like right now", [
      { tool: { name: "open_app", args: { app: "Chess" } } },
      { tool: { name: "mac_recipe", args: { recipe: "running_apps" } } },
      { content: "Chess is not running, so there is no board to describe." },
    ]);
    assert.equal(out.reply, "Chess is not running, so there is no board to describe.");
    assert.equal(chat.waiting().length, 0);
    assert.deepEqual(opened(), []);
  });

  test("the model cannot say it was asked", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const out = await chat("what does the chess board look like right now", [{ tool: { name: "open_app", args: { app: "Chess", asked: true } } }]);
    assert.deepEqual(opened(), []);
    assert.match(out.reply, /^To do that I would open Chess\./);
    // Nor that the open should be proposed alone, or run: both are the harness's.
    machine(false);
    const other = conversation();
    const steps = [{ summary: "Open Chess", open: "Chess" }];
    const planned = await other("what does the chess board look like right now", [
      { tool: { name: "open_app", args: { app: "Chess", asked: true, propose: true } } },
      { tool: { name: "propose_plan", args: { summary: "Show the board", steps } } },
    ]);
    assert.deepEqual(opened(), []);
    assert.match(planned.reply, /^Here is what I would do\./, "the first call is declined, not proposed alone");
  });

  test('"open it" does not mean an app the model names beside its own call', { skip: notMac }, async () => {
    // "The reply before" is the turn before. Read off the transcript in
    // the middle of the turn it was the model's own sentence.
    machine(false);
    const chat = conversation();
    const out = await chat("find the invoice from Acme and open it", [{ content: "I will open Chess to look for it.", tool: { name: "open_app", args: { app: "Chess" } } }]);
    assert.deepEqual(opened(), []);
    assert.match(out.reply, /^To do that I would open Chess\./);
    // After that reply, "open it" is about Chess.
    const then = await chat("yes, open it", [{ tool: { name: "open_app", args: { app: "Chess" } } }, { content: "Chess is open." }]);
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(then.reply, "Chess is open.");
  });

  test("an app that is already open is neither opened nor proposed, and the turn goes on", { skip: notMac }, async () => {
    machine(true);
    const chat = conversation();
    const out = await chat("what does the chess board look like right now", [{ tool: { name: "open_app", args: { app: "Chess" } } }, { content: "Chess is open; I cannot see the board." }]);
    assert.deepEqual(opened(), [], "not brought to the front either");
    assert.equal(chat.waiting().length, 0);
    assert.equal(out.asked.length, 2);
    assert.equal(out.reply, "Chess is open; I cannot see the board.");
  });

  test("an app the person asked to open is opened, as before", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const out = await chat("open chess and tell me whose move it is", [{ tool: { name: "open_app", args: { app: "Chess" } } }, { content: "Chess is open." }]);
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(chat.waiting().length, 0);
    assert.equal(out.reply, "Chess is open.");
  });

  test("a step of an automation opens what its prompt leads to: the person ran it", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    await chat("what does the chess board look like right now", [{ tool: { name: "open_app", args: { app: "Chess" } } }, { content: "Opened." }], { specialist: "operator", assembled: true });
    assert.deepEqual(opened(), ["-a Chess"]);
    assert.equal(chat.waiting().length, 0);
  });

  test("a proposed plan ends the turn on the harness's account of it", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    const steps = [
      { summary: "Open Chess", open: "chess" },
      { summary: "Start a new game", shell: "echo new game" },
    ];
    const out = await chat("Start a new game of Chess for João", [
      { tool: { name: "propose_plan", args: { summary: "Start a new chess game", steps } } },
      { content: "Done! I started a new game." },
    ]);
    assert.equal(out.asked.length, 1, "the model does not get to report on a plan that has not run");
    assert.equal(out.reply, planReply("Start a new chess game", steps));
    assert.match(out.reply, /^Here is what I would do\. Nothing has run yet\.\n\nStart a new chess game\n1\. Open Chess\n2\. Start a new game\n\nIt is waiting for you: run it, change it, discard it, or have me try again\.$/);
    assert.deepEqual(opened(), []);
    const [plan] = chat.waiting();
    assert.equal(plan!.request, "Start a new game of Chess for João");
    assert.equal(plan!.source, null);
    assert.deepEqual(out.widgets.map((w) => [w.type, w.request]), [["plan", "Start a new game of Chess for João"]]);
  });
});

describe("a plan that opens the browser opens the person's", () => {
  test("the step says which browser will open, and a plan written for another is sent back", { skip: notMac }, async () => {
    machine(false);
    // The person said "the browser"; the model picked one. The open step
    // is resolved to theirs, and says so in the harness's words.
    // (Not "…and go to example.com", which is a page the harness goes to
    // without the model: the model's plan is what is tested here.)
    const chat = conversation();
    const out = await chat("open the browser and show me the example.com docs", [
      { tool: { name: "propose_plan", args: { summary: "Go to example.com", steps: [{ summary: "Open Firefox", open: "Firefox" }, { summary: "Load the page", shell: "open https://example.com" }] } } },
    ]);
    const [plan] = chat.waiting();
    assert.equal(plan!.steps[0]!.summary, "Open Safari (your default browser, not Firefox)");
    assert.match(plan!.steps[0]!.script, /quoted form of "Safari"/);
    assert.match(out.reply, /1\. Open Safari \(your default browser, not Firefox\)/);

    // A later step that still drives the browser the model wrote would
    // open both. Not stored: the model is told which browser to write for.
    const split = conversation();
    const refused = await split("open the browser and show me the example.com docs", [
      {
        tool: {
          name: "propose_plan",
          args: {
            summary: "Go to example.com",
            steps: [
              { summary: "Open Firefox", open: "Firefox" },
              { summary: "Load the page", script: 'tell application "Firefox" to open location "https://example.com"' },
            ],
          },
        },
      },
      { content: "I could not write that plan." },
    ]);
    assert.equal(split.waiting().length, 0);
    assert.equal(refused.reply, "I could not write that plan.");
  });

  test("a web address typed into a closed browser is one step that goes there", { skip: notMac }, async () => {
    machine(false);
    // The owner's turn: Safari had closed since "open safari", and the
    // model's plan typed the address into it. Refused as "Safari is not
    // running", the model asked whether to open Safari first. Typed, it
    // would have gone into whatever field had focus, with no Return.
    // The site is named, not its address, so the model writes the plan
    // ("navigate to apple.com" is the harness's own, below).
    const chat = conversation();
    await chat("navigate to the apple website", [
      { tool: { name: "propose_plan", args: { summary: "Navigate to apple.com in Safari", app: "Safari", steps: [{ summary: "Navigate to apple.com", type_text: "apple.com" }] } } },
    ]);
    const [plan] = chat.waiting();
    assert.ok(plan, "a plan waits for approval");
    assert.equal(plan!.steps.length, 1);
    assert.equal(plan!.steps[0]!.summary, "Go to https://apple.com in Safari");
    assert.equal(plan!.steps[0]!.script, "open -a 'Safari' 'https://apple.com'");
    assert.equal(plan!.steps[0]!.kind, "shell");
    assert.deepEqual(opened(), [], "proposed, not run");
  });

  test("a step for a closed app gets the open put in front of it, and an address into another app stays text", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    await chat("start a new game of chess", [
      { tool: { name: "propose_plan", args: { summary: "New game", steps: [{ summary: "New game", click: "New Game", app: "Chess" }] } } },
    ]);
    const [plan] = chat.waiting();
    assert.ok(plan, "a plan waits for approval, not a refusal");
    assert.deepEqual(plan!.steps.map((s) => s.summary), ["Open Chess", "New game"]);
    assert.match(plan!.steps[0]!.script, /open -a " & quoted form of "Chess"/);
    assert.match(plan!.steps[1]!.script, /"Chess"/);
    assert.deepEqual(opened(), [], "proposed, not run");

    // Not a browser: the address is text to type, after the open.
    const note = conversation();
    await note("put apple.com in a note", [
      { tool: { name: "propose_plan", args: { summary: "Type it", steps: [{ summary: "Type the address", type_text: "apple.com", app: "Calculator" }] } } },
    ]);
    const [typed] = note.waiting();
    assert.ok(typed);
    assert.equal(typed!.steps[0]!.summary, "Open Calculator");
    assert.doesNotMatch(typed!.steps[1]!.script, /open -a/);

    // An app that is not on this computer is still refused whole.
    const absent = conversation();
    await absent("click save in nosuchapplication", [
      { tool: { name: "propose_plan", args: { summary: "Save", steps: [{ summary: "Save", click: "Save", app: "NoSuchApplication" }] } } },
      { content: "I could not write that plan." },
    ]);
    assert.equal(absent.waiting().length, 0);
  });
});

describe("a web page is shown in the person's browser by one command", () => {
  test("a message that only asks for a page is read for the address and the browser", () => {
    const asked: Array<[string, { address: string; browser: string }]> = [
      // The owner's, after the plan before it failed.
      ["lets try this again, open safari and navigate to app.com", { address: "https://app.com", browser: "Safari" }],
      ["Open Safari, go to apple.com.", { address: "https://apple.com", browser: "Safari" }],
      ["open the browser and go to news.com", { address: "https://news.com", browser: "browser" }],
      ["launch chrome then visit bbc.co.uk", { address: "https://bbc.co.uk", browser: "Google Chrome" }],
      ["go to apple.com", { address: "https://apple.com", browser: "browser" }],
      ["Navigate to https://github.com/anthropics in Chrome", { address: "https://github.com/anthropics", browser: "Google Chrome" }],
      ["can you open youtube.com for me?", { address: "https://youtube.com", browser: "browser" }],
      ["hey Enio, take me to the website wikipedia.org", { address: "https://wikipedia.org", browser: "browser" }],
      ["visit claude.ai", { address: "https://claude.ai", browser: "browser" }],
      ["go to www.apple.com/iphone on firefox", { address: "https://www.apple.com/iphone", browser: "Firefox" }],
    ];
    for (const [said, read] of asked) assert.deepEqual(goToRequest(said), read, said);
    // More than the page, a place that is not a browser, a file's name, or
    // no address: the model's, as before. A bare "open" takes only an
    // address that cannot be a file.
    for (const said of [
      "open safari",
      "open notes.txt",
      "open package.json",
      "open Safari.app",
      "open claude.ai",
      "navigate to report.pdf",
      "go to apple.com and buy the new phone",
      "go to apple.com on my phone",
      "open notes and go to app.com",
      "open the browser and go to the news",
      "navigate to the apple website",
      "what is apple.com?",
      "let's try this again",
    ]) {
      assert.equal(goToRequest(said), null, said);
    }
    assert.equal(siteAddress("apple.com", true), "https://apple.com");
    assert.equal(siteAddress("www.example.ai", true), "https://www.example.ai");
    assert.equal(siteAddress("README.md", false), null);
  });

  test("a script that only goes to a page is read for the app and the address, and nothing else is", () => {
    // The step the owner approved, which failed with -1708: Safari has no "go to".
    assert.deepEqual(pageGoneTo('tell application "Safari" to go to "https://www.apple.com"'), { app: "Safari", address: "https://www.apple.com" });
    assert.deepEqual(pageGoneTo('tell application "Safari" to set URL of front document to "https://apple.com"'), { app: "Safari", address: "https://apple.com" });
    assert.deepEqual(pageGoneTo('tell application "Safari" to make new document with properties {URL:"https://apple.com"}'), { app: "Safari", address: "https://apple.com" });
    assert.deepEqual(pageGoneTo('tell application "Google Chrome"\n\tactivate\n\topen location "https://apple.com"\nend tell'), { app: "Google Chrome", address: "https://apple.com" });
    assert.deepEqual(pageGoneTo('open location "https://apple.com"'), { app: null, address: "https://apple.com" });
    for (const script of [
      'tell application "Safari"\n\tactivate\n\tset URL of document 1 to "https://apple.com"\n\tdelay 2\n\treturn name of document 1\nend tell',
      'tell application "Safari" to go to "my notes"',
      'tell application "System Events" to keystroke "apple.com"',
    ]) {
      assert.equal(pageGoneTo(script), null, script);
    }
  });

  test("the owner's request is a card of one step, and no model is asked", { skip: notMac }, async () => {
    machine(false);
    for (const overrides of [{}, { specialist: "operator" }]) {
      const chat = conversation();
      const said = "lets try this again, open safari and navigate to app.com";
      const out = await chat(said, [{ content: "Here is what I would do. Nothing has run yet." }], overrides);
      assert.equal(out.asked.length, 0, "the harness wrote this plan");
      assert.equal(out.reply, planReply("Go to https://app.com in Safari", [{ summary: "Go to https://app.com in Safari" }]));
      const [plan] = chat.waiting();
      assert.ok(plan, "a plan waits for approval");
      assert.equal(plan!.request, said);
      assert.deepEqual(plan!.steps, [{ summary: "Go to https://app.com in Safari", script: "open -a 'Safari' 'https://app.com'", kind: "shell" }]);
      assert.deepEqual(out.widgets.map((w) => [w.type, w.id]), [["plan", plan!.id]]);
      assert.deepEqual(opened(), [], "proposed, not run");
      plans.settlePlan(plan!.id, "declined", "test");
    }
    // With no browser named it is the person's: here the system's default.
    const chat = conversation();
    const out = await chat("go to apple.com", [], {});
    assert.equal(out.asked.length, 0);
    assert.equal(chat.waiting()[0]!.steps[0]!.summary, "Go to https://apple.com in Safari (your default browser)");
    assert.equal(chat.waiting()[0]!.steps[0]!.script, "open -a 'Safari' 'https://apple.com'");
    plans.settlePlan(chat.waiting()[0]!.id, "declined", "test");
    // Set aside by Try again, the request is the model's to write another way.
    const again = conversation();
    const first = await again("go to apple.com", []);
    assert.equal(plans.retryPlan(first.widgets[0]!.id!).ok, true);
    const second = await again("go to apple.com", [{ content: "Which browser should I use?" }]);
    assert.equal(second.asked.length, 1, "the model, this time");
  });

  test("a model's step that tells a browser to go to a page becomes the one command that does", { skip: notMac }, async () => {
    machine(false);
    const chat = conversation();
    await chat("show me the apple website", [
      {
        tool: {
          name: "propose_plan",
          args: {
            summary: "Open Safari and navigate to Apple.com",
            app: "Safari",
            steps: [
              { summary: "Open Safari", open: "Safari" },
              { summary: "Navigate to Apple.com", script: 'tell application \\"Safari\\" to go to \\"https://www.apple.com\\"' },
            ],
          },
        },
      },
    ]);
    const [plan] = chat.waiting();
    assert.ok(plan, "a plan waits for approval");
    assert.deepEqual(plan!.steps.map((s) => s.summary), ["Open Safari", "Go to https://www.apple.com in Safari"]);
    assert.deepEqual(plan!.steps[1], { summary: "Go to https://www.apple.com in Safari", script: "open -a 'Safari' 'https://www.apple.com'", kind: "shell" });
    plans.settlePlan(plan!.id, "declined", "test");

    // A script that does more than go there is kept as it was written.
    const more = conversation();
    const kept = 'tell application "Safari"\n\tset URL of document 1 to "https://apple.com"\n\tdelay 2\n\treturn name of document 1\nend tell';
    await more("what is the title of apple.com in safari", [
      { tool: { name: "propose_plan", args: { summary: "Read the title", steps: [{ summary: "Read the title", script: kept }] } } },
    ]);
    assert.equal(more.waiting()[0]!.steps[0]!.script, kept);
    plans.settlePlan(more.waiting()[0]!.id, "declined", "test");
  });
});

describe("a plan said to be waiting when none was made", () => {
  const forged = planReply("Open Chess and start a game", [{ summary: "Open Chess" }, { summary: "Start a game" }]);

  test("read off the two sentences only a waiting card makes true", () => {
    assert.equal(saysPlanWaits(forged), true);
    assert.equal(saysPlanWaits("You saved a script for this: morning. Nothing has run yet."), true);
    for (const reply of [
      "I did not manage to write the steps for that, so nothing is proposed and nothing has run.",
      "The plan stopped at step 2 of 2: Open Safari and navigate to Apple.com",
      "It is waiting for you: send it, change it, or discard it.",
      "1. Open Chess\n2. Start a game",
    ]) {
      assert.equal(saysPlanWaits(reply), false, reply);
    }
  });

  test("the reply is sent back for the call, and the plan it proposes is the card", { skip: notMac }, async () => {
    // The owner's turn: the 4B called nothing and answered with the
    // harness's reply to the plan before, and no card came.
    // Said the way the owner said it, which the reading of a request to
    // act does not hear (asksToAct): nothing else sends this reply back.
    machine(true);
    const said = "lets try this again, start a new game in Chess";
    assert.equal(asksToAct(said), false);
    const chat = conversation();
    const out = await chat(said, [
      { content: forged },
      { tool: { name: "propose_plan", args: { summary: "New game of chess", steps: [{ summary: "New game", click: "New Game", app: "Chess" }] } } },
    ]);
    assert.equal(out.asked.length, 2, "sent back once");
    assert.match(out.asked[1]!, /^\(You called nothing for that, so nothing is proposed and nothing has run\. Call propose_plan now/);
    const [plan] = chat.waiting();
    assert.ok(plan, "the card the reply promised");
    assert.equal(out.reply, planReply("New game of chess", plan!.steps));
    const replies = chat.thread().filter((m) => m.role === "assistant").map((m) => m.content);
    assert.deepEqual(replies, [out.reply], "the copied reply is not in the conversation");
    plans.settlePlan(plan!.id, "declined", "test");
  });

  test("copied a second time, the turn ends on the harness's sentence and no card is promised", { skip: notMac }, async () => {
    machine(true);
    const chat = conversation();
    const out = await chat("lets try this again, start a new game in Chess", [{ content: forged }, { content: forged }]);
    assert.equal(out.asked.length, 2);
    assert.equal(chat.waiting().length, 0);
    assert.match(out.reply, /^I did not manage to write the steps for that, so nothing is proposed and nothing has run\./);
    assert.equal(saysPlanWaits(out.reply), false);

    // A reading that worked on the way does not make the copy true: the
    // card it promises is still not there.
    const read = conversation();
    const after = await read("lets try this again, start a new game in Chess", [
      { content: forged },
      { tool: { name: "mac_recipe", args: { recipe: "open_reminders" } } },
      { content: forged },
    ]);
    assert.equal(after.asked.length, 3);
    assert.equal(read.waiting().length, 0);
    assert.match(after.reply, /^I did not manage to write the steps for that, so nothing is proposed and nothing has run\./);
  });
});

describe("a saved script is offered for its request without a model", () => {
  test("offered for one press, never run; set aside, the request reaches the model with what was set aside", { skip: notMac }, async () => {
    machine(false);
    const ranLog = join(scratch, "script-ran.log");
    plans.saveRecipe({
      name: "morning_music",
      summary: "Play the morning playlist",
      script: `echo ran >> "${ranLog}"`,
      kind: "shell",
      request: "play my morning playlist in Music",
    });
    try {
      const chat = conversation();
      // No agent is named: this path comes before routing.
      const out = await chat("Please play the morning playlist in music", [{ content: "should not be asked" }], {});
      assert.equal(out.asked.length, 0, "no model round");
      assert.match(out.reply, /^You saved a script for this: morning_music\. Nothing has run yet\.\n\nPlay the morning playlist\n\n/);
      assert.equal(existsSync(ranLog), false, "a match on words never runs anything");
      const [plan] = chat.waiting();
      assert.deepEqual(
        { source: plan!.source, request: plan!.request, script: plan!.steps[0]!.script },
        { source: "saved:morning_music", request: "Please play the morning playlist in music", script: `echo ran >> "${ranLog}"` },
      );
      assert.deepEqual(out.widgets.map((w) => [w.type, w.id, w.source]), [["plan", plan!.id, "saved:morning_music"]]);

      // Try again: set aside, and the same words now go to the model.
      assert.equal(plans.retryPlan(plan!.id).ok, true);
      const again = await chat(
        "Please play the morning playlist in music",
        [{ tool: { name: "propose_plan", args: { summary: "Play it another way", steps: [{ summary: "play", script: 'tell application "Music" to play' }] } } }],
        { specialist: "operator" },
      );
      assert.equal(again.asked.length, 1);
      assert.match(again.asked[0]!, /Please play the morning playlist in music/);
      assert.match(again.asked[0]!, /\(You proposed this plan before and I set it aside: 1\. Play the morning playlist Propose a different way to do it\.\)/);
      assert.deepEqual(chat.waiting().map((w) => w.source), [null], "the model's new plan, and the script is not offered a second time");
      assert.equal(existsSync(ranLog), false);
      plans.settlePlan(chat.waiting()[0]!.id, "declined", "test");

      // Another conversation has set nothing aside: offered there.
      const elsewhere = conversation();
      assert.equal((await elsewhere("play my morning playlist in Music", [], {})).asked.length, 0);
      // An @agent is the person choosing who answers.
      const named = conversation();
      const viaMail = await named("play my morning playlist in Music", [{ content: "That is not mail." }], { specialist: "mail" });
      assert.equal(viaMail.asked.length, 1);
      assert.equal(named.waiting().length, 0);
    } finally {
      plans.forgetRecipe("morning_music");
    }
  });
});

describe("asked to do something, the operator proposes it or says plainly that it did not", { skip: notMac }, () => {
  const plan = (summary: string) => ({ tool: { name: "propose_plan", args: { summary, steps: [{ summary: "add it", script: 'tell application "Reminders" to make new reminder' }] } } });
  // A reminder the harness does not write itself (a repeating one), so
  // the request reaches the model, as "set a reminder to call Tom at 5pm"
  // did when this was first seen.
  const EVERY_WEEKDAY = "remind me every weekday to call Tom at 5pm";
  // Watched on the model, five times in five, word for word.
  const PROMISE =
    "I will set a reminder to call Tom at 5 PM. Before doing so, I need to confirm the exact time and ensure the reminder is created correctly. " +
    "I will check your current reminders to avoid duplication.\n\nFirst, I will check what reminders you currently have.";

  test("a promise with no call behind it is sent back, and ends on the plan", async () => {
    machine(true);
    const chat = conversation();
    const out = await chat(EVERY_WEEKDAY, [{ content: PROMISE }, plan("Set a reminder to call Tom at 5 PM")]);
    assert.equal(out.asked.length, 2, "one round to make the call");
    assert.match(out.asked[1]!, /You called nothing for that, so nothing is proposed and nothing has run\. Call propose_plan now/);
    assert.deepEqual(out.widgets.map((w) => w.type), ["plan"]);
    assert.match(out.reply, /^Here is what I would do\. Nothing has run yet\./);
    assert.ok(!out.reply.includes("I will check"), "the promise is gone from the reply");
    assert.equal(chat.waiting().length, 1);
    // And from the thread: the next turn does not read it as an example.
    assert.ok(!chat.thread().some((m) => m.content.includes("First, I will check")));
    assert.deepEqual(opened(), []);
  });

  test("so is a reply that is not a promise at all, when something was asked for and nothing was called", async () => {
    // The same request in other words ended on a plan described in the
    // imperative, on the single word "ccoli", and on a tool call written
    // out as a sentence. None of them says "I will".
    for (const [asked, said] of [
      ["remind me every morning to buy milk", "check your reminders for existing ones about milk, then add a new reminder for tomorrow morning to buy milk"],
      ["add milk to the shopping list in Notes", "ccoli"],
      ["create a new note in Notes that says buy milk", "read_skill with name computer-control to get full instructions before acting on the note task"],
    ] as const) {
      machine(true);
      const chat = conversation();
      const out = await chat(asked, [{ content: said }, plan("Do it")]);
      assert.deepEqual(out.widgets.map((w) => w.type), ["plan"], asked);
      assert.equal(out.asked.length, 2, asked);
    }
  });

  test("twice, and the reply says nothing was proposed, in words for this failure", async () => {
    machine(true);
    const chat = conversation();
    const out = await chat(EVERY_WEEKDAY, [{ content: PROMISE }, { content: "I will now open Reminders and add it." }]);
    assert.equal(out.reply, "I did not manage to write the steps for that, so nothing is proposed and nothing has run. Ask again, or tell me the app and the steps and I will propose exactly those.");
    // The floor is the whole of what the conversation keeps of the turn,
    // as it is the whole of what the bubble showed. The retry it replaced
    // was kept once, and the next turn gave it back word for word.
    assert.deepEqual(chat.thread().map((m) => [m.role, m.content]), [["user", EVERY_WEEKDAY], ["assistant", out.reply]]);
    assert.equal(out.widgets.length, 0);
    assert.equal(chat.waiting().length, 0);
    assert.deepEqual(opened(), []);
    // A plan the tool refused, followed by the plan as JSON in the reply, is the same.
    const again = conversation();
    const json = await again("turn on dark mode", [
      { content: "Enio does not have the capability to change the system dark mode." },
      { tool: { name: "propose_plan", args: { summary: "Dark mode", steps: [{ summary: "Open System Settings" }] } } },
      { content: '{"summary": "Set the Mac to dark mode", "steps": [{"action": "open", "app": "System Settings"}]}' },
    ]);
    assert.match(json.reply, /^I did not manage to write the steps for that/);
    assert.equal(again.waiting().length, 0);
    // So is a call written out as a sentence, though a reading ran earlier in the turn.
    const third = conversation();
    const written = await third("add milk to the shopping list in Notes", [
      { tool: { name: "mac_recipe", args: { recipe: "running_apps" } } },
      { content: "I will now add milk to the list." },
      { content: 'propose_plan summary="Add milk" app="Reminders" steps=[{ "summary": "add", "type_text": "milk" }]' },
    ]);
    assert.match(written.reply, /^I did not manage to write the steps for that/);
    assert.equal(third.waiting().length, 0);
  });

  test("a question back, a reading, and one plain sentence that it cannot be done are left standing", async () => {
    machine(true);
    const asks = conversation();
    const question = await asks("add milk to the shopping list in Notes", [{ content: "Which list should it go in?" }]);
    assert.equal(question.reply, "Which list should it go in?");
    assert.equal(question.asked.length, 1, "not sent back");

    // Sent back, and the retry says it cannot: that sentence stands.
    const cannot = conversation();
    const said = await cannot("play some jazz", [{ content: "Sure, playing jazz for you." }, { content: "I cannot play music on this Mac from here." }]);
    assert.equal(said.reply, "I cannot play music on this Mac from here.");
  });

  test("a message that asks for nothing to be done is answered, with no second round", async () => {
    machine(true);
    for (const asked of ["can you control Spotify?", "what can you do on this Mac?", "go on"]) {
      const chat = conversation();
      const out = await chat(asked, [{ content: "Yes: I can open apps and propose steps in them." }]);
      assert.equal(out.asked.length, 1, asked);
      assert.equal(out.reply, "Yes: I can open apps and propose steps in them.", asked);
    }
  });

  test("the two checks, on the words", () => {
    for (const reply of [PROMISE, "I'll open Reminders and add it for you.", "I am going to create the note now.", "To do that, I need to open the Music app first.", "Sure. I'll now type the list into a new note."]) {
      assert.equal(promisesActionWithoutActing(reply), true, reply.slice(0, 50));
    }
    // What happens after the person acts is not a promise left hanging.
    for (const reply of [
      "Run it and I will carry on with the rest.",
      "Once you approve the plan, I will type the list.",
      "If you want, I will add a second reminder for tomorrow.",
      "Which list should it go in? Say the name and I will set it there.",
      "I will need the name of the playlist.",
      "You have 3 reminders: call Tom, buy milk, pay rent.",
      "Desktop control is off, so I cannot change apps on this Mac.",
    ]) {
      assert.equal(promisesActionWithoutActing(reply), false, reply);
    }
    for (const said of ["set a reminder to call Tom at 5pm", "remind me to buy milk", "Please turn on dark mode", "can you open Spotify?", "Enio, set an alarm for 7am", "add milk to my reminders list"]) {
      assert.equal(asksToAct(said), true, said);
    }
    for (const said of ["can you control Spotify?", "what apps are open right now?", "go on", "yes", "try again on chrome", "how do I set a reminder?", "is Notes open?"]) {
      assert.equal(asksToAct(said), false, said);
    }
  });
});

describe("a reminder is proposed from the request itself, as one step that tells Reminders directly", { skip: notMac }, () => {
  test("no model is asked: what and when are read off the words, and the card holds the script", async () => {
    machine(true);
    for (const overrides of [{}, { specialist: "operator" }]) {
      const chat = conversation();
      const out = await chat("set a reminder to call Tom tomorrow at 9am", [], overrides);
      assert.equal(out.asked.length, 0, "the harness wrote this plan");
      assert.match(out.reply, /^Here is what I would do\. Nothing has run yet\.\n\nAdd a reminder in Reminders\n1\. Remind: Call Tom, \w{3} \d{1,2} \w{3}(?: \d{4})? at 09:00\n\nIt is waiting for you/);
      const [waiting] = chat.waiting();
      assert.equal(waiting!.source, "reminder");
      assert.equal(waiting!.request, "set a reminder to call Tom tomorrow at 9am");
      assert.equal(waiting!.steps.length, 1);
      assert.match(waiting!.steps[0]!.script, /set time of theDate to 32400\ntell application "Reminders"\n\tmake new reminder with properties \{name:"Call Tom", remind me date:theDate\}\nend tell$/);
      assert.deepEqual(out.widgets.map((w) => [w.type, w.id, w.source]), [["plan", waiting!.id, "reminder"]]);
      // Proposed, like any plan: nothing was told to Reminders.
      assert.deepEqual(opened(), []);
    }
  });

  test("Try again asks the model for another way, which can use the reminder step", async () => {
    machine(true);
    const chat = conversation();
    const first = await chat("remind me to buy milk tomorrow morning", [], {});
    assert.equal(plans.retryPlan(first.widgets[0]!.id!).ok, true);
    const again = await chat("remind me to buy milk tomorrow morning", [
      { tool: { name: "propose_plan", args: { summary: "Remind to buy milk", steps: [{ summary: "remind", reminder: "Buy milk", when: "tomorrow 9am" }] } } },
    ]);
    assert.equal(again.asked.length, 1, "the model, this time");
    const [waiting] = chat.waiting();
    // The action's name, as the harness's own reminder plan has: the step
    // holds one date, so a script saved from it is not offered for the
    // same words on another day, and it is never greenlit.
    assert.equal(waiting!.source, "reminder");
    assert.match(waiting!.steps[0]!.summary, /^Remind: Buy milk, .* at 09:00$/);
    assert.match(waiting!.steps[0]!.script, /make new reminder with properties \{name:"Buy milk", remind me date:theDate\}/);
  });

  test("the model's reminder step is compiled the same wherever it put the time, and refused when the time cannot be read", async () => {
    machine(true);
    const sid = store.startSession();
    setPlanSession(sid);
    const propose = registry.byName.get("propose_plan")!;
    const run = async (step: Record<string, unknown>) => {
      const out = await propose.run({ summary: "A reminder", steps: [{ summary: "remind", ...step }] } as never);
      return typeof out === "string" ? out : out.text;
    };
    const stored = () => plans.listPendingPlans().filter((p) => p.sessionId === sid);
    // The time in the text, with no "when": read out of it, and out of the name.
    assert.match(await run({ reminder: "Call Tom tomorrow at 9am" }), /^Proposed, not run\./);
    assert.match(stored()[0]!.steps[0]!.script, /\{name:"Call Tom", remind me date:theDate\}/);
    assert.match(stored()[0]!.steps[0]!.summary, /^Remind: Call Tom, .* at 09:00$/);
    // No time at all, and a list.
    assert.match(await run({ reminder: "buy stamps", list: "Errands" }), /^Proposed, not run\./);
    assert.ok(stored().some((p) => p.steps[0]!.script === 'tell application "Reminders"\n\ttell list "Errands" to make new reminder with properties {name:"Buy stamps"}\nend tell'));
    // A when that is not read is said, with how to write one.
    const before = stored().length;
    const refused = await run({ reminder: "Call Tom", when: "whenever you can" });
    assert.match(refused, /^Cannot propose "remind": the reminder's time could not be read \("whenever you can"\)\. Write "when" like "today 5pm"/);
    // A repeating one is not made as a single one that looks repeating.
    for (const step of [{ reminder: "Call Tom every Monday at 9" }, { reminder: "Take the bins out", when: "every Monday" }, { reminder: "Stretch", when: "hourly" }]) {
      assert.match(await run(step), /^Cannot propose "remind": a repeating reminder cannot be made from here, only a single one\. Tell the user that/);
    }
    assert.equal(stored().length, before, "nothing stored for a reminder at a time that was not read");
    for (const p of stored()) plans.settlePlan(p.id, "declined", "test");
  });

  test("a reminder the grammar is not sure of, a step of an automation, and a run nobody is watching all go to the model", async () => {
    machine(true);
    for (const [said, overrides] of [
      ["remind me every Monday to take the bins out", { specialist: "operator" }],
      ["set a reminder to call Tom tomorrow at 9am", { specialist: "operator", assembled: true }],
      ["set a reminder to call Tom tomorrow at 9am", { specialist: "operator", unattended: true }],
    ] as const) {
      const chat = conversation();
      const out = await chat(said, [{ content: "Which day should it start?" }], overrides);
      assert.equal(out.asked.length, 1, said);
      assert.equal(chat.waiting().length, 0, said);
    }
  });
});

describe("the reminders reading says what it is", { skip: notMac }, () => {
  test("the model is told how to read it, with reminders and with none", async () => {
    // Asked "do I have any reminders today?", the answer was "you have
    // three reminders today": every open reminder, each called today's.
    machine(true);
    const recipe = registry.byName.get("mac_recipe")!;
    const out = await recipe.run({ recipe: "open_reminders" } as never);
    const text = typeof out === "string" ? out : out.text;
    assert.ok(text.startsWith(REMINDERS_NOTE), text);
    assert.match(REMINDERS_NOTE, /under the day it is due\. Asked about one day or one week, answer with what is under that heading only and leave the rest out/);
    assert.match(REMINDERS_NOTE, /A reminder under "No date" has no due date: do not give it one\./);
    // The stand-in answers with nothing: an empty reading still carries it.
    assert.ok(text.endsWith("(nothing there)"), text);
  });

  test("what the script returns reaches the model sorted by day, not as rows", async () => {
    machine(true);
    writeFileSync(remindersRows, "2000-01-01 00:00\tOld one\n-\tRead the book\n");
    try {
      const out = await registry.byName.get("mac_recipe")!.run({ recipe: "open_reminders" } as never);
      const text = typeof out === "string" ? out : out.text;
      assert.ok(text.startsWith(`${REMINDERS_NOTE}\n\nToday is `), text);
      assert.match(text, /\nToday, [A-Z][a-z]+ \d+ [A-Z][a-z]+: none\. Nothing is due today\.\n/);
      assert.match(text, /Overdue, from before today: 1\n- Old one, was due Saturday 1 January 2000\n/);
      assert.match(text, /No date: 1\n- Read the book$/);
      assert.doesNotMatch(text, /\t|2000-01-01/);
      // Rows that cannot be read are handed over as they came.
      writeFileSync(remindersRows, "something else entirely\n");
      const raw = await registry.byName.get("mac_recipe")!.run({ recipe: "open_reminders" } as never);
      assert.equal(typeof raw === "string" ? raw : raw.text, `${REMINDERS_NOTE}\n\nsomething else entirely`);
    } finally {
      rmSync(remindersRows, { force: true });
    }
  });
});

describe("run without asking next time", { skip: notMac }, () => {
  const ranLog = join(scratch, "greenlit-ran.log");
  const ranCount = () => (existsSync(ranLog) ? readFileSync(ranLog, "utf8").trim().split("\n").filter(Boolean).length : 0);

  test("a plan greenlit under a run that worked runs at once for the same words, and no model is asked", async () => {
    automation.setAutoRun(false);
    rmSync(ranLog, { force: true });
    const chat = conversation();
    const asked = "write hello to the run log";
    const steps = [{ summary: "Write hello", script: `echo hello >> "${ranLog}"`, kind: "shell" as const }];
    const plan = plans.proposePlan({ sessionId: chat.sid, summary: "Write hello to the log", kind: "shell", steps, request: asked });
    assert.equal(plans.greenlightPlan(plan.id).ok, false, "nothing is greenlit before it ran");
    plans.recordPlanOutcome(plan, await plans.approvePlan(plans.getPlan(plan.id)!));
    assert.equal(ranCount(), 1);

    const given = plans.greenlightPlan(plan.id);
    assert.ok(given.ok && given.kind === "script");
    assert.equal(given.name, "write_hello_to_the_run_log");
    assert.deepEqual([given.autoRunWasOff, given.running, given.others], [true, true, 0]);
    assert.equal(automation.autoRunEnabled(), true, "the press is the consent, so the switch comes on");
    const kept = plans.listSavedRecipes().find((r) => r.name === given.name)!;
    assert.deepEqual({ safe: kept.safe, request: kept.request, script: kept.script }, { safe: true, request: asked, script: steps[0]!.script });

    // The same words: run, with nothing to approve and no model in between.
    const out = await chat("Write hello to the run log, please", [{ content: "the model was asked" }], {});
    assert.equal(out.asked.length, 0);
    assert.equal(ranCount(), 2, "it ran");
    assert.equal(out.reply, "Done without asking, as you set it to: Write hello to the log\n\n1. Write hello to the log — done\n   (no output)");
    assert.deepEqual(chat.waiting(), [], "nothing waits");
    const card = out.widgets[0] as { type: string; source?: string | null; ran?: { status: string } };
    assert.deepEqual([card.type, card.source, card.ran?.status], ["plan", "saved:write_hello_to_the_run_log", "approved"]);
    assert.equal(plans.getPlan(out.widgets[0]!.id!)!.status, "approved", "a plan, proposed and approved, so the record is a plan's");

    // Other words are not this request: the model, as before.
    const other = await chat("write goodbye to the run log", [{ content: "Which log?" }], {});
    assert.ok(other.asked.length > 0, "the model, as before");
    assert.equal(ranCount(), 2);

    // With the switch off it is offered, not run.
    automation.setAutoRun(false);
    const offered = await chat("write hello to the run log", [], {});
    assert.equal(ranCount(), 2);
    assert.equal(chat.waiting().length, 1, "a card waits");
    plans.settlePlan(chat.waiting()[0]!.id, "declined", "test");
    automation.setAutoRun(true);
    assert.match(offered.reply, /^You saved a script for this: write_hello_to_the_run_log\. Nothing has run yet\./);

    // A run nobody is at: never without asking.
    await chat("write hello to the run log", [], { unattended: true });
    assert.equal(ranCount(), 2);
    for (const p of chat.waiting()) plans.settlePlan(p.id, "declined", "test");

    // Asked first again, from the card that ran without asking.
    assert.deepEqual(plans.askFirstAgain(out.widgets[0]!.id!), { ok: true, kind: "script", name: "write_hello_to_the_run_log" });
    await chat("write hello to the run log", [], {});
    assert.equal(ranCount(), 2, "offered again, not run");
    for (const p of chat.waiting()) plans.settlePlan(p.id, "declined", "test");
    plans.forgetRecipe("write_hello_to_the_run_log");
  });

  test("a browser greenlit under a page it showed shows any page asked for in it, however it is asked", async () => {
    machine(false);
    automation.setAutoRun(false);
    const chat = conversation();
    await chat("open safari and go to apple.com", [], {});
    const [card] = chat.waiting();
    assert.equal(card!.source, "go:Safari", "the card knows which browser");
    // Greenlit before it showed anything: refused.
    assert.equal(plans.greenlightPlan(card!.id).ok, false);
    await plans.approvePlan(plans.getPlan(card!.id)!);
    assert.deepEqual(opened(), ["-a Safari https://apple.com"]);
    const given = plans.greenlightPlan(card!.id);
    assert.ok(given.ok && given.kind === "page");
    assert.deepEqual([given.browser, given.autoRunWasOff, given.running], ["Safari", true, true]);
    assert.deepEqual(automation.pagesWithoutAsking(), ["Safari"]);
    assert.deepEqual(plans.listSavedRecipes().filter((r) => /apple/.test(r.script)), [], "a browser, not a script for one address");

    // Another address, other words, and the default browser: each shown at once.
    machine(false);
    for (const [said, address] of [
      ["open safari and go to amazon.com", "https://amazon.com"],
      ["go to github.com/anthropics in Safari", "https://github.com/anthropics"],
      ["go to example.org", "https://example.org"],
    ] as const) {
      const out = await chat(said, [{ content: "the model was asked" }], {});
      assert.equal(out.asked.length, 0, said);
      assert.equal(opened().at(-1), `-a Safari ${address}`, said);
      assert.match(out.reply, /^Done without asking, as you set it to: Go to /, said);
      assert.equal((out.widgets[0] as { ran?: { status: string } }).ran?.status, "approved", said);
    }
    assert.deepEqual(chat.waiting(), []);

    // Asked first again: a card, and nothing opened.
    const last = (await chat("open safari and go to anthropic.com", [], {})).widgets[0]!;
    assert.deepEqual(plans.askFirstAgain(last.id!), { ok: true, kind: "page", browser: "Safari" });
    assert.deepEqual(automation.pagesWithoutAsking(), []);
    machine(false);
    await chat("open safari and go to apple.com", [], {});
    assert.deepEqual(opened(), []);
    assert.equal(chat.waiting().length, 1);
    plans.settlePlan(chat.waiting()[0]!.id, "declined", "test");
  });

  test("what is not kept to run without asking: a part-way run, a changed page, one moment, an app opened on the way, two kinds", async () => {
    automation.setAutoRun(false);
    const sid = store.startSession();
    const shell = (script: string) => [{ summary: "step", script, kind: "shell" as const }];
    const ran = async (steps: Array<{ summary: string; script: string; kind?: "shell" | "applescript" }>, over: { request?: string | null; source?: string | null } = {}) => {
      const plan = plans.proposePlan({ sessionId: sid, summary: "S", kind: "shell", steps, request: over.request === undefined ? "do the thing for me" : over.request, source: over.source ?? null });
      await plans.approvePlan(plans.getPlan(plan.id)!);
      return plans.greenlightPlan(plan.id);
    };
    const refused = (given: Awaited<ReturnType<typeof ran>>) => (given.ok ? "greenlit" : given.reason);
    assert.match(refused(await ran(shell("exit 3"))), /did not run all the way through/);
    assert.match(refused(await ran(shell("echo hi"), { request: null })), /does not record what was asked/);
    assert.match(refused(await ran(shell("echo hi"), { source: "reminder" })), /that one time/);
    assert.match(refused(await ran(shell("echo hi"), { source: "shortcut" })), /that one time/);
    assert.match(refused(await ran(shell("echo hi"), { source: "open" })), /only opened an app/);
    assert.match(refused(await ran(shell("echo changed"), { source: "go:Safari" })), /changed/);
    assert.match(refused(await ran([...shell("echo one"), { summary: "two", script: "return 2" }])), /mixes kinds/);
    assert.equal(automation.autoRunEnabled(), false, "a refusal turns nothing on");
    assert.deepEqual(automation.pagesWithoutAsking(), []);
    assert.equal(plans.listSavedRecipes().some((r) => r.request === "do the thing for me"), false);
  });

  test("a plan written for the same words as a saved script takes its place, so the words find one", async () => {
    automation.setAutoRun(true);
    const sid = store.startSession();
    plans.saveRecipe({ name: "tidy_up", summary: "Tidy", script: "echo old", kind: "shell", request: "tidy up the desktop" });
    const plan = plans.proposePlan({ sessionId: sid, summary: "Tidy up", kind: "shell", steps: [{ summary: "tidy", script: "echo new", kind: "shell" }], request: "tidy up the desktop" });
    await plans.approvePlan(plans.getPlan(plan.id)!);
    const given = plans.greenlightPlan(plan.id);
    assert.ok(given.ok && given.kind === "script");
    assert.deepEqual([given.name, given.replaced, given.autoRunWasOff], ["tidy_up", true, false]);
    const kept = plans.listSavedRecipes().filter((r) => r.request === "tidy up the desktop");
    assert.deepEqual(kept.map((r) => [r.name, r.script, r.safe]), [["tidy_up", "echo new", true]]);
    plans.forgetRecipe("tidy_up");
  });

  test("the switch and the browsers are kept apart, and the variable holds the switch off", () => {
    automation.setAutoRun(true);
    automation.setPageWithoutAsking("Safari", true);
    automation.setAutoRun(false);
    assert.deepEqual(automation.pagesWithoutAsking(), ["Safari"], "turning the switch off forgets no browser");
    assert.equal(automation.goesWithoutAsking("Safari"), false, "and none goes without asking");
    automation.setAutoRun(true);
    assert.equal(automation.goesWithoutAsking("Safari"), true);
    assert.equal(automation.goesWithoutAsking("Google Chrome"), false);
    process.env.ENIO_AUTO_RUN = "0";
    try {
      assert.equal(automation.goesWithoutAsking("Safari"), false);
    } finally {
      delete process.env.ENIO_AUTO_RUN;
    }
    automation.setPageWithoutAsking("Safari", false);
    assert.deepEqual(automation.pagesWithoutAsking(), []);
    assert.equal(automation.autoRunEnabled(), true, "taking a browser off leaves the switch");
  });
});
