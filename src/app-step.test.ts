import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The two kinds of automation, and the step that is in an app.
 *
 * What breaks quietly here: an app's automation that reaches the web or
 * another automation through one step; a step that reads another app than
 * the one it was set to, or the app of the turn before; a row written
 * with something in it that nobody said, because a run has no card and
 * nobody to read one; a step that ends green on a form nobody saved, or
 * on a question nobody can answer; a form filled in by a run and left
 * waiting where no window shows it.
 *
 * The model is a script. Nothing here reaches a model server.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-app-step-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_ROUTING;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const t = await import("./tools/records.js");
const p = await import("./pipelines.js");
const { ABILITIES, APP_STEP, APP_VIEW, APP_FIND, APP_ADD, APP_CHANGE, APP_DELETE, APP_RUN, COMPUTER_STEP, IN_APP_STEPS, APP_NAMING_STEPS, HARNESS_STEPS, composableAbilityIds, getAbility } = await import("./abilities.js");
const { KEEPER, KEEPER_TOOLS } = await import("./apps/keeper.js");
const { SPECIALISTS } = await import("./specialists.js");
const { aboutItsRows } = await import("./apps/automation.js");
const w = await import("./apps/step-write.js");
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

assert.ok(m.installApp("followups").ok, "Follow-ups, and Contacts with it");
const NOW = new Date(2026, 10, 28, 14, 30);
function add(appId: string, ref: string, values: Record<string, unknown>) {
  const app = m.appById(appId)!;
  const checked = r.checkValues(app, ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []]);
  assert.ok(r.createRow(app, ref, checked.data, NOW).ok);
}
add("contacts", "people", { name: "Ana Lima", company: "Acme" });

/* ─────────────────────────────────────────────────────────── the model ── */

type Reply = { content?: string; tool?: { name: string; args: unknown } };
const realFetch = globalThis.fetch;
function scripted(replies: Reply[]) {
  const queue = [...replies];
  const asked: Array<{ system: string; last: string; tools: string[] }> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!/chat\/completions/.test(String(url))) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    const messages = body.messages ?? [];
    asked.push({
      system: String(messages.find((msg) => msg.role === "system")?.content ?? ""),
      last: String(messages.filter((msg) => msg.role === "user").at(-1)?.content ?? ""),
      tools: (body.tools ?? []).map((tool) => tool.function.name),
    });
    const next = queue.shift() ?? { content: "(exhausted)" };
    const delta = next.tool
      ? { tool_calls: [{ index: 0, id: "call_0", function: { name: next.tool.name, arguments: JSON.stringify(next.tool.args) } }] }
      : { content: next.content };
    return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
  }) as typeof fetch;
  return asked;
}

/** The record tools as they are, and stand-ins for what the generalist
 *  holds, so that what a plain step is NOT handed can be read off the
 *  request. */
const standIn = (name: string) => ({ name, origin: "builtin" as const, description: name, parameters: { type: "object", properties: {} }, run: async () => "ok" });
const registry = () => {
  const all = [...t.buildRecordTools(), ...SPECIALISTS.find((s) => s.name === "generalist")!.tools.map(standIn)];
  return { all, byName: new Map(all.map((tool) => [tool.name, tool])), dropped: [] } as never;
};

async function run(pipeline: ReturnType<typeof p.savePipeline>, replies: Reply[]) {
  const asked = scripted(replies);
  const events: Array<{ type: string } & Record<string, unknown>> = [];
  try {
    const done = await p.runPipeline(pipeline, registry(), (e) => void events.push(e as never));
    return { asked, events, status: done.status, results: p.listRuns(pipeline.id, 1)[0]!.nodeResults };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const saved = (name: string, nodes: Array<Record<string, unknown>>) => p.savePipeline({ name, nodes: nodes as never, edges: [] });
const READ: Reply[] = [{ tool: { name: "find_records", args: { collection: "people", query: "Ana" } } }, { content: "Ana Lima is at Acme." }];

/** Makes an app the owner of an automation, as Add does: the file in the
 *  app's folder is the whole of the claim (apps/owner.ts). */
const own = (appId: string, pipelineId: string) => writeFileSync(join(m.appsDir(), appId, "automation.json"), JSON.stringify({ pipeline: pipelineId, cron: "0 8 * * *" }));
const disown = (appId: string) => rmSync(join(m.appsDir(), appId, "automation.json"), { force: true });

/* ──────────────────────────────────────────────────────────── the step ── */

describe("the step that is in an app", () => {
  test("it is the keeper's, and it is handed the tools that look or the tools that fill in, never both", () => {
    const step = getAbility(APP_STEP)!;
    assert.equal(step.specialist, KEEPER);
    for (const tool of [...(step.requiredTools ?? []), ...step.work!.flatMap((x) => x.tools), ...[step.withholds ?? []].flat().flatMap((x) => x.tools)]) {
      assert.ok(KEEPER_TOOLS.includes(tool), `${tool} is not a tool of the keeper`);
    }
    const looks = ["show_view", "find_records"];
    const fills = ["add_record", "change_record"];
    for (const [prompt, work, withheld] of [
      ["Who is Ana?", looks, fills],
      ["Add Tom Reed from Hooli.", fills, looks],
    ] as const) {
      assert.deepEqual(p.stepWork(step, prompt).flatMap((x) => x.tools), work, prompt);
      assert.deepEqual(p.stepWithheld(step, prompt), withheld, prompt);
    }
    assert.equal(step.launcherHidden, true, "in a conversation an app is reached by the harness's lookup, not by a tile");
    // The abilities whose agent is not in the fixed list: the app steps.
    assert.deepEqual(ABILITIES.filter((a) => !SPECIALISTS.some((s) => s.name === a.specialist)).map((a) => a.id), [...APP_NAMING_STEPS]);
  });

  test("an app is set only on that step, and only by its id", () => {
    const ok = (nodes: unknown[]) => p.validatePipeline(nodes as never, []);
    assert.equal(ok([{ id: "a", abilityId: APP_STEP, prompt: "x", app: "contacts" }]).ok, true);
    assert.equal(ok([{ id: "a", abilityId: APP_STEP, prompt: "x" }]).ok, true, "with none, the step's own words name it");
    assert.match(String((ok([{ id: "a", abilityId: "prompt", prompt: "x", app: "contacts" }]) as { reason: string }).reason), /is in none/);
    for (const bad of ["../contacts", "Contacts", "", 7]) {
      assert.equal(ok([{ id: "a", abilityId: APP_STEP, prompt: "x", app: bad }]).ok, false, String(bad));
    }
  });

  test("set to an app, it looks in that app and its reply is the step's", async () => {
    const pipeline = saved("Who is Ana", [{ id: "n1", abilityId: APP_STEP, prompt: "Who is Ana?", app: "contacts" }]);
    const { asked, status, results } = await run(pipeline, READ);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(results[0]!.reply, "Ana Lima is at Acme.");
    assert.match(asked[0]!.system, /Contacts/);
    assert.ok(asked[0]!.tools.includes("find_records") && asked[0]!.tools.includes("show_view"));
    assert.ok(!asked[0]!.tools.includes("add_record") && !asked[0]!.tools.includes("change_record"), "a run has no card to save a form from");
    assert.equal(r.pendingProposals(m.appById("contacts")!).length, 0);
  });

  test("with no app set it is in the app its words name, as a message would be", async () => {
    const pipeline = saved("Named", [{ id: "n1", abilityId: APP_STEP, prompt: "List everyone in Contacts." }]);
    const { asked, status } = await run(pipeline, READ);
    assert.equal(status, "succeeded");
    assert.match(asked[0]!.system, /Contacts/);
    assert.doesNotMatch(asked[0]!.system, /interactions/, "Contacts, not the app that uses it");
  });

  test("a step that looked nowhere did not do its work", async () => {
    const pipeline = saved("Idle", [{ id: "n1", abilityId: APP_STEP, prompt: "Who is Ana?", app: "contacts" }]);
    const { status, results } = await run(pipeline, [{ content: "Ana is a contact." }, { content: "Ana is a contact." }]);
    assert.equal(status, "failed");
    assert.match(results[0]!.error ?? "", /the app was not looked in/);
  });

  test("set to an app that is gone, it says so and reads no other", async () => {
    const pipeline = saved("Gone", [{ id: "n1", abilityId: APP_STEP, prompt: "Who is Ana?", app: "garden" }]);
    const { asked, status, results } = await run(pipeline, READ);
    assert.equal(status, "failed");
    assert.match(results[0]!.error ?? "", /not added any more/);
    assert.equal(asked.length, 0);
  });
});

/* ─────────────────────────────────────────────────────── the two kinds ── */

describe("an app's automation stays in its app", () => {
  const owner = { id: "followups", name: "Follow-ups" };

  test("it holds a plain instruction and a step in that app, and nothing else", () => {
    assert.deepEqual([...p.APP_SCOPE], ["prompt", ...IN_APP_STEPS]);
    assert.equal(p.APP_SCOPE.includes(APP_RUN), false, "an app does not run what an app does: that would be itself, or another app");
    const step = (abilityId: string, more: Record<string, unknown> = {}) => [{ id: "a", abilityId, prompt: "x", ...more }] as never;
    assert.equal(p.scopeIssue(owner, step("prompt")), null);
    assert.equal(p.scopeIssue(owner, step(APP_STEP)), null);
    assert.equal(p.scopeIssue(owner, step(APP_STEP, { app: "followups" })), null);
    assert.match(p.scopeIssue(owner, step(APP_STEP, { app: "contacts" })) ?? "", /not in another app/);
    for (const ability of ABILITIES.filter((a) => !a.future && !p.APP_SCOPE.includes(a.id))) {
      assert.match(p.scopeIssue(owner, step(ability.id)) ?? "", /reaches outside that/, ability.id);
      // And an automation of Enio's may hold any of them.
      assert.equal(p.scopeIssue(null, step(ability.id)), null, ability.id);
    }
  });

  test("every tool of the generalist is one a plain step keeps or one it loses", () => {
    // A tool added to the generalist reaches somewhere. Until it is on
    // one of these two lists, nobody has said whether that is past an app.
    const kept = ["current_time", "read_skill"];
    for (const tool of SPECIALISTS.find((s) => s.name === "generalist")!.tools) {
      assert.ok(kept.includes(tool) !== p.OUTSIDE_AN_APP.includes(tool), `${tool} is on neither list, or on both`);
    }
  });

  test("a step that reaches outside is refused where it is saved and where it runs", async () => {
    const pipeline = saved("Follow-ups digest", [{ id: "n1", abilityId: "prompt", prompt: "Say hello." }]);
    own("followups", pipeline.id);
    try {
      assert.deepEqual(p.automationOwner(pipeline.id), owner);
      assert.throws(() => p.savePipeline({ id: pipeline.id, name: pipeline.name, nodes: [{ id: "n1", abilityId: "web-search", prompt: "news" }], edges: [] }), /belongs to Follow-ups/);
      assert.equal(p.getPipeline(pipeline.id)!.nodes[0]!.abilityId, "prompt", "and it is as it was");
      // Ownership can arrive after the save: the run asks again.
      disown("followups");
      const wide = p.savePipeline({ id: pipeline.id, name: pipeline.name, nodes: [{ id: "n1", abilityId: "web-search", prompt: "news" }], edges: [] });
      own("followups", pipeline.id);
      const asked = scripted([{ content: "news" }]);
      try {
        await assert.rejects(p.runPipeline(wide, registry(), () => {}), /reaches outside that/);
        assert.equal(asked.length, 0);
      } finally {
        globalThis.fetch = realFetch;
      }
    } finally {
      disown("followups");
    }
  });

  test("its plain instruction is not handed a way past the app", async () => {
    const pipeline = saved("Greeting", [{ id: "n1", abilityId: "prompt", prompt: "Say good morning." }]);
    const free = await run(pipeline, [{ content: "Good morning." }]);
    assert.ok(free.asked[0]!.tools.includes("run_pipeline"), "one of Enio's keeps what the generalist holds");
    own("followups", pipeline.id);
    try {
      const { asked, status } = await run(pipeline, [{ content: "Bom dia." }]);
      assert.equal(status, "succeeded");
      for (const tool of p.OUTSIDE_AN_APP) assert.ok(!asked[0]!.tools.includes(tool), tool);
      // The ability's own list is not what was added to.
      assert.deepEqual(p.stepWithheld(getAbility("prompt")!, "Say good morning."), []);
    } finally {
      disown("followups");
    }
  });

  test("its step is in its own app and the data shared with it, whatever the step says", async () => {
    const pipeline = saved("Due today", [{ id: "n1", abilityId: APP_STEP, prompt: "Which conversations are due?" }]);
    own("followups", pipeline.id);
    try {
      const { asked, status, results } = await run(pipeline, [{ tool: { name: "show_view", args: { view: "due" } } }, { content: "Nothing is due." }]);
      assert.equal(status, "succeeded", JSON.stringify(results));
      // Follow-ups, with the people it reaches through Contacts.
      assert.match(asked[0]!.system, /Follow-ups/);
      assert.match(asked[0]!.system, /interactions/);
      assert.match(asked[0]!.system, /people/);
    } finally {
      disown("followups");
    }
  });
});

/* ───────────────────────────────────────────────── a row written by a run ── */

describe("a step that tells an app something writes one row, held to the step's words", () => {
  const contacts = () => m.appById("contacts")!;
  const followups = () => m.appById("followups")!;
  const people = () => r.listRows(contacts(), "people");
  const person = (name: string) => people().find((row) => row.data.name === name) ?? null;
  const noForms = () => assert.deepEqual([r.pendingProposals(contacts()).length, r.pendingProposals(followups()).length], [0, 0], "no form is left waiting where no window shows it");
  const step = (name: string, prompt: string, app = "contacts") => saved(name, [{ id: "n1", abilityId: APP_STEP, prompt, app }]);

  test("which steps tell and which ask, read off how the step opens", () => {
    for (const told of ["Add Tom Reed from Hooli.", "Log a call with Ana today about the renewal.", "Mark Ana Lima as a customer.", "Change Ana Lima's company to Initech.", "Please record that I met Ana yesterday.", "Make a note that Ana called."]) {
      assert.equal(p.stepTellsApp(told), true, told);
    }
    for (const asked of ["Who is Ana?", "Which conversations are due today?", "Tell me who I have not talked to this month.", "List everyone at Acme.", "Make a list of who is due.", "Put together a summary of this week's conversations.", "Summarize the log."]) {
      assert.equal(p.stepTellsApp(asked), false, asked);
    }
  });

  test("a new row is saved by the run, and the account is the row's, not the model's", async () => {
    const before = people().length;
    const { asked, status, results } = await run(step("Add Tom", "Add Tom Reed from Hooli."), [
      { tool: { name: "add_record", args: { collection: "people", values: { name: "Tom Reed", company: "Hooli" } } } },
      { content: "I have added Tom Reed and emailed him a welcome." },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(people().length, before + 1);
    assert.deepEqual([person("Tom Reed")?.data.name, person("Tom Reed")?.data.company], ["Tom Reed", "Hooli"]);
    assert.equal(results[0]!.reply, "Added a person to Contacts:\n- Name: Tom Reed\n- Company: Hooli");
    assert.equal(asked.length, 1, "the turn ends on the form: the model does not get to report on it");
    assert.ok(asked[0]!.tools.includes("add_record") && !asked[0]!.tools.includes("find_records") && !asked[0]!.tools.includes("show_view"));
    noForms();
    // And it is taken back by the row's own Undo, with what the run kept.
    const wrote = results[0]!.wrote!;
    assert.deepEqual([wrote.kind, wrote.title, wrote.app, wrote.home, wrote.undo?.app], ["added", "Tom Reed", "contacts", "contacts", "contacts"]);
    assert.ok(r.undoLast(contacts(), wrote.undo!.seq).ok);
    assert.equal(person("Tom Reed"), null);
  });

  test("what nobody said is not in the row", async () => {
    const { status, results } = await run(step("Add Mara", "Add Mara Voss, mara@voss.example."), [
      { tool: { name: "add_record", args: { collection: "people", values: { name: "Mara Voss", email: "mara@voss.example", phone: "+1 555 0199", company: "Globex", role: "Head of Procurement", birthday: "1990-04-02" } } } },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    const row = person("Mara Voss")!;
    assert.deepEqual(
      Object.fromEntries(Object.entries(row.data).filter(([, v]) => v !== null && v !== "" && v !== undefined)),
      { name: "Mara Voss", email: "mara@voss.example" },
    );
    assert.equal(results[0]!.reply, "Added a person to Contacts:\n- Name: Mara Voss\n- Email: mara@voss.example");
  });

  test("what flowed in from the step before counts as said", async () => {
    const pipeline = p.savePipeline({
      name: "Found then added",
      nodes: [
        { id: "n1", abilityId: "prompt", prompt: "Say who signed up." },
        { id: "n2", abilityId: APP_STEP, prompt: "Add the person above.", app: "contacts" },
      ] as never,
      edges: [{ from: "n1", to: "n2" }],
    });
    const { status, results } = await run(pipeline, [
      { content: "Bruno Dias signed up, bruno@dias.example, from Initech." },
      { tool: { name: "add_record", args: { collection: "people", values: { name: "Bruno Dias", email: "bruno@dias.example", company: "Initech", role: "Engineer" } } } },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    const row = person("Bruno Dias")!;
    assert.deepEqual([row.data.email, row.data.company, row.data.role ?? null], ["bruno@dias.example", "Initech", null]);
  });

  test("a choice has to have been said: nobody reads the card", async () => {
    const log = () => r.listRows(followups(), "interactions");
    const talked = await run(step("Talked", "Log that I talked to Ana Lima today about the renewal.", "followups"), [
      { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Ana Lima", kind: "call", summary: "Talked to Ana Lima about the renewal", next_step: "Send the proposal by Friday", follow_up_on: "2099-01-01" } } } },
    ]);
    assert.equal(talked.status, "succeeded", JSON.stringify(talked.results));
    const first = log().at(-1)!;
    assert.deepEqual([first.data.kind ?? null, first.data.next_step ?? null, first.data.follow_up_on ?? null], [null, null, null], "a reading, a next step and a day nobody gave");
    assert.equal(first.data.date, r.today(new Date()), "today is the day of the run");
    assert.match(talked.results[0]!.reply, /^Added a conversation to Follow-ups:/);
    assert.doesNotMatch(talked.results[0]!.reply, /Kind|Next step/);

    const called = await run(step("Called", "Log a call with Ana Lima today about the invoice.", "followups"), [
      { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Ana Lima", kind: "call", summary: "Call with Ana Lima about the invoice" } } } },
    ]);
    assert.equal(called.status, "succeeded", JSON.stringify(called.results));
    assert.equal(log().at(-1)!.data.kind, "call", "said, so kept");
    noForms();
  });

  test("a change is to the row the step names, and only what it says changes", async () => {
    const { status, results } = await run(step("Moved", "Change Ana Lima's company to Initech."), [
      { tool: { name: "change_record", args: { collection: "people", record: "Ana Lima", values: { company: "Initech", role: "VP Sales", notes: "Left Acme on bad terms" } } } },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(results[0]!.reply, "Changed Ana Lima in Contacts:\n- Company: Acme → Initech");
    assert.deepEqual([person("Ana Lima")!.data.company, person("Ana Lima")!.data.role ?? null, person("Ana Lima")!.data.notes ?? null], ["Initech", null, null]);
    assert.equal(results[0]!.wrote!.kind, "changed");
    noForms();
  });

  test("a row that is there already is the work found done, and nothing is written twice", async () => {
    const before = people().length;
    const { status, results } = await run(step("Again", "Add Ana Lima."), [{ tool: { name: "add_record", args: { collection: "people", values: { name: "Ana Lima" } } } }]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(results[0]!.reply, "Ana Lima is already in Contacts; nothing was added.");
    assert.equal(results[0]!.wrote, undefined);
    assert.equal(people().length, before);
  });

  test("a row that lacks what it needs is not written: nobody is here to fill a form in", async () => {
    const before = people().length;
    const { status, results } = await run(step("Nameless", "Add a person at Acme."), [{ tool: { name: "add_record", args: { collection: "people", values: { company: "Acme" } } } }]);
    assert.equal(status, "failed");
    assert.match(results[0]!.error ?? "", /^Nothing was written\. .*needed.*everything the row needs has to be in the step/);
    assert.equal(people().length, before);
    noForms();
  });

  test("a question has nobody to answer it, so the step fails on it and is not asked twice", async () => {
    add("contacts", "people", { name: "Ana Souza" });
    const log = r.listRows(followups(), "interactions").length;
    const which = await run(step("Which Ana", "Log a call with Ana today.", "followups"), [
      { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Ana Souza", kind: "call", summary: "Call with Ana" } } } },
    ]);
    assert.equal(which.status, "failed");
    assert.match(which.results[0]!.error ?? "", /^Nothing was written\. "ana" is more than one person/i);
    assert.equal(which.asked.length, 1);
    const nobody = await run(step("Nobody", "Log a call with Zed Quill today.", "followups"), [
      { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Zed Quill", kind: "call", summary: "Call with Zed Quill" } } } },
    ]);
    assert.equal(nobody.status, "failed");
    assert.match(nobody.results[0]!.error ?? "", /There is no person called "Zed Quill"/);
    assert.equal(r.listRows(followups(), "interactions").length, log);
    assert.equal(person("Zed Quill"), null, "and nobody was made up to put it against");
    noForms();
  });

  test("a step that filled nothing in is run once more, then fails and says what it said", async () => {
    const before = people().length;
    const { asked, status, results } = await run(step("Idle write", "Add Tom Reed from Hooli."), [{ content: "Sure, Tom Reed from Hooli is noted." }, { content: "Tom Reed is noted." }]);
    assert.equal(status, "failed");
    assert.match(results[0]!.error ?? "", /nothing was filled in/);
    assert.equal(asked.length, 2);
    assert.equal(people().length, before);
  });

  test("an app's own automation writes in the app and in the data shared with it", async () => {
    const pipeline = saved("Follow-ups intake", [{ id: "n1", abilityId: APP_STEP, prompt: "Add Lena Park from Hooli to contacts." }]);
    own("followups", pipeline.id);
    try {
      const { status, results } = await run(pipeline, [{ tool: { name: "add_record", args: { collection: "people", values: { name: "Lena Park", company: "Hooli" } } } }]);
      assert.equal(status, "succeeded", JSON.stringify(results));
      assert.equal(person("Lena Park")?.data.company, "Hooli");
      // In Follow-ups, written to Contacts, and undone where the row lives.
      assert.deepEqual([results[0]!.wrote!.app, results[0]!.wrote!.home, results[0]!.wrote!.undo?.app], ["followups", "contacts", "contacts"]);
    } finally {
      disown("followups");
    }
  });

  test("a form that was held to nothing is never saved, whatever it says", () => {
    const session = store.startSession();
    const before = people().length;
    const form = (request: string | null) => r.propose(contacts(), { ref: "people", recordId: null, values: { name: "Nobody Said" }, sessionId: session, request });
    // No request on it: every check on what was said was skipped.
    form(null);
    assert.match((w.saveStepForm(contacts(), session, "Add Nobody Said.", "") as { reason: string }).reason, /not held to the step's own words/);
    // Somebody else's words.
    form("add Nobody Said");
    assert.equal(w.saveStepForm(contacts(), session, "Add someone.", "").ok, false);
    // Two forms under one step.
    form("Add Nobody Said.");
    form("Add Nobody Said.");
    assert.match((w.saveStepForm(contacts(), session, "Add Nobody Said.", "") as { reason: string }).reason, /more than one form/);
    assert.equal(people().length, before);
    assert.equal(r.pendingProposals(contacts()).length, 0, "and each refusal puts the forms away");
    // With none, it says so and the caller reads what the turn said.
    assert.deepEqual(w.saveStepForm(contacts(), session, "Add Nobody Said.", ""), { ok: false, code: "none", reason: "" });
    // Another session's waiting form is not this run's to save or to put away.
    const theirs = r.propose(contacts(), { ref: "people", recordId: null, values: { name: "Card In A Chat" }, sessionId: store.startSession(), request: "add Card In A Chat" });
    assert.equal(w.saveStepForm(contacts(), session, "add Card In A Chat", "").ok, false);
    assert.equal(w.discardStepForms(contacts(), session), 0);
    assert.equal(r.getProposal(contacts(), theirs.id)?.status, "pending");
    assert.ok(r.settleProposal(contacts(), theirs.id, { discard: true }).ok);
  });

  test("only the executor reaches the code that saves a form with nobody pressing", () => {
    // npm test runs the copy in dist/, and a walk that found nothing would pass.
    const here = new URL(".", import.meta.url).pathname;
    const sources: Array<[string, string]> = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = join(dir, entry.name);
        if (entry.isDirectory()) walk(at);
        else if (/\.js$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) sources.push([at.slice(here.length), readFileSync(at, "utf8")]);
      }
    };
    walk(here);
    assert.ok(sources.length > 100, `walked ${sources.length} sources`);
    const naming = (word: string) => sources.filter(([, text]) => text.includes(word)).map(([name]) => name).sort();
    assert.deepEqual(naming("saveStepForm"), ["apps/step-write.js", "pipelines.js"]);
    // By its import: the comments that point at it name the source file.
    assert.deepEqual(naming('/step-write.js"'), ["pipelines.js"]);
    // And no tool settles a form: the tools fill one in and stop.
    assert.deepEqual(naming("settleProposal").filter((name) => name.startsWith("tools/")), []);
  });
});

describe("what an app does, as its first step", () => {
  test("a step in the app when the instruction says something the app keeps", () => {
    assert.equal(aboutItsRows("followups", "Tell me which conversations are due today."), true);
    assert.equal(aboutItsRows("followups", "Who have I not talked to this month?"), true, "one of the app's own words");
    assert.equal(aboutItsRows("contacts", "List the people at Acme."), true);
    assert.equal(aboutItsRows("followups", "Say good morning in a randomly chosen language."), false);
    assert.equal(aboutItsRows("contacts", "Tell me a peoples' proverb."), false, "a whole word, not a part of one");
    assert.equal(aboutItsRows("garden", "Which plants need water?"), false, "an app that is not there keeps nothing");
  });
});

/* ─────────────────────────────────────────── the steps picked by kind ── */

describe("the app steps a person picks by what they do", () => {
  const contacts = () => m.appById("contacts")!;
  const followups = () => m.appById("followups")!;
  const people = () => r.listRows(contacts(), "people");
  const person = (name: string) => people().find((row) => row.data.name === name) ?? null;
  const one = (abilityId: string, prompt: string, more: Record<string, unknown> = { app: "contacts" }) => saved(`${abilityId} ${Math.random()}`, [{ id: "n1", abilityId, prompt, ...more }]);
  const failure = (results: Array<{ error?: string }>) => String(results[0]!.error ?? "");

  test("the composer is shown one step for an app, and every tool a kind names is the keeper's", () => {
    const offered = composableAbilityIds(registry(), []);
    assert.deepEqual(offered.filter((id) => APP_NAMING_STEPS.includes(id)), [APP_STEP], "six near-identical steps are one a classifier picks among at random");
    for (const id of APP_NAMING_STEPS) {
      const a = getAbility(id)!;
      assert.equal(a.launcherHidden, true, id);
      for (const tool of [...(a.work ?? []).flatMap((w) => w.tools), ...[a.withholds ?? []].flat().flatMap((w) => w.tools)]) assert.ok(KEEPER_TOOLS.includes(tool), `${id}: ${tool}`);
    }
    // The ones no model is asked for hold no work to judge.
    for (const id of HARNESS_STEPS) assert.equal(getAbility(id)!.work, undefined, id);
    assert.deepEqual([...HARNESS_STEPS], [APP_VIEW, APP_DELETE, APP_RUN, COMPUTER_STEP]);
  });

  test("a view is set only on the step that shows one", () => {
    const ok = (nodes: unknown[]) => p.validatePipeline(nodes as never, []);
    assert.equal(ok([{ id: "a", abilityId: APP_VIEW, prompt: "", app: "contacts", view: "everyone" }]).ok, true);
    assert.equal(ok([{ id: "a", abilityId: APP_RUN, prompt: "", app: "followups" }]).ok, true);
    assert.match(String((ok([{ id: "a", abilityId: APP_FIND, prompt: "x", view: "everyone" }]) as { reason: string }).reason), /shows none/);
    for (const bad of ["../x", "Everyone", "", 3]) assert.equal(ok([{ id: "a", abilityId: APP_VIEW, prompt: "", view: bad }]).ok, false, String(bad));
  });

  test("Show a view writes the view out with no model asked", async () => {
    const { asked, status, results } = await run(one(APP_VIEW, "", { app: "contacts", view: "everyone" }), []);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(asked.length, 0, "which view is a menu, and drawing it is a query");
    assert.match(results[0]!.reply, new RegExp(`^Everyone, in Contacts: ${people().length} people\\.\\n1\\. `));
    assert.ok(results[0]!.reply.includes("Ana Lima"));
    assert.ok(!/say so|under your reply/i.test(results[0]!.reply), "the keeper's instructions are not part of a run's output");
    // With nothing picked, or a view the app no longer has, it says which.
    assert.match(failure((await run(one(APP_VIEW, "", { app: "contacts" }), [])).results), /which of Contacts's views to show\. Pick one on the step/);
    assert.match(failure((await run(one(APP_VIEW, "", { app: "contacts", view: "gone" }), [])).results), /no longer has the view/);
    assert.match(failure((await run(one(APP_VIEW, "", { view: "everyone" }), [])).results), /Pick the app on the step/);
  });

  test("Find rows looks, whatever its words say", async () => {
    const { asked, status } = await run(one(APP_FIND, "Add Tom Reed from Hooli."), READ);
    assert.equal(status, "succeeded");
    assert.ok(asked[0]!.tools.includes("find_records") && asked[0]!.tools.includes("show_view"));
    assert.ok(!asked[0]!.tools.includes("add_record") && !asked[0]!.tools.includes("change_record"), "the kind is the person's choice, not a reading of the words");
  });

  test("Add a row is handed the one tool, and saves a new row and nothing else", async () => {
    // Worded as a question, and still an addition: the kind says so.
    const { asked, status, results } = await run(one(APP_ADD, "Is Zed Moss from Initech in here? Put him in."), [
      { tool: { name: "add_record", args: { collection: "people", values: { name: "Zed Moss", company: "Initech" } } } },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.deepEqual(asked[0]!.tools.filter((tool) => KEEPER_TOOLS.includes(tool) && tool !== "read_skill"), ["add_record"]);
    assert.equal(person("Zed Moss")?.data.company, "Initech");
    assert.equal(results[0]!.wrote!.kind, "added");
    // A name already there would be a change to that row, which on a card
    // is read first. Here the step says it adds, so nothing is written.
    const again = await run(one(APP_ADD, "Add Zed Moss from Hooli."), [{ tool: { name: "add_record", args: { collection: "people", values: { name: "Zed Moss", company: "Hooli" } } } }]);
    assert.equal(again.status, "failed");
    assert.match(failure(again.results), /^Nothing was written\. Zed Moss is already in Contacts, and this step adds a row\./);
    assert.equal(person("Zed Moss")?.data.company, "Initech");
    assert.equal(r.pendingProposals(contacts()).length, 0);
  });

  test("Change a row is handed the one tool, and changes only the row it names", async () => {
    const { asked, status, results } = await run(one(APP_CHANGE, "Zed Moss is at Hooli now."), [
      { tool: { name: "change_record", args: { collection: "people", record: "Zed Moss", values: { company: "Hooli" } } } },
    ]);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.deepEqual(asked[0]!.tools.filter((tool) => KEEPER_TOOLS.includes(tool) && tool !== "read_skill"), ["change_record"]);
    assert.equal(results[0]!.reply, "Changed Zed Moss in Contacts:\n- Company: Initech → Hooli");
  });

  test("Delete a row deletes the one row the step writes out, with no model asked, and it can be taken back", async () => {
    const before = people().length;
    const { asked, status, results } = await run(one(APP_DELETE, "Delete Zed Moss."), []);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.equal(asked.length, 0);
    assert.equal(results[0]!.reply, "Deleted a person from Contacts: Zed Moss.");
    assert.equal(person("Zed Moss"), null);
    const wrote = results[0]!.wrote!;
    assert.deepEqual([wrote.kind, wrote.title, wrote.home, wrote.undo?.app], ["removed", "Zed Moss", "contacts", "contacts"]);
    assert.ok(r.undoLast(contacts(), wrote.undo!.seq).ok);
    assert.equal(person("Zed Moss")?.data.company, "Hooli");
    assert.equal(people().length, before);
  });

  test("it deletes nothing on a name it was not given whole, on two names, or on a name that only flowed in", async () => {
    add("contacts", "people", { name: "Zed Park" });
    const before = people().length;
    for (const [prompt, why] of [
      ["Delete the newest contact.", /names none that Contacts holds/],
      ["Delete Zed.", /names none that Contacts holds/],
      ["Delete Zed Moss and Zed Park.", /names more than one row \(Zed Moss, Zed Park\), and a step deletes one/],
    ] as const) {
      const { asked, status, results } = await run(one(APP_DELETE, prompt), []);
      assert.equal(status, "failed", prompt);
      assert.match(failure(results), why, prompt);
      assert.ok(failure(results).startsWith("Nothing was deleted. "), prompt);
      assert.equal(asked.length, 0);
    }
    // A view handed on by the step before names everybody. It is not what
    // chooses a row: a page or an inbox would be read the same way.
    const chained = p.savePipeline({
      name: `chained ${Math.random()}`,
      nodes: [
        { id: "a", abilityId: APP_VIEW, prompt: "", app: "contacts", view: "everyone" },
        { id: "b", abilityId: APP_DELETE, prompt: "Delete this person.", app: "contacts" },
      ] as never,
      edges: [{ from: "a", to: "b" }],
    });
    const { results } = await run(chained, []);
    assert.match(String(results.find((x) => x.nodeId === "b")!.error), /names none that Contacts holds/);
    assert.equal(people().length, before);
  });

  test("a name that is part of a longer one written out is not a second row", async () => {
    add("contacts", "people", { name: "Zed Moss Junior" });
    const { status, results } = await run(one(APP_DELETE, "Delete Zed Moss Junior."), []);
    assert.equal(status, "succeeded", JSON.stringify(results));
    assert.deepEqual([person("Zed Moss Junior"), Boolean(person("Zed Moss"))], [null, true]);
  });

  test("a row that other rows point at is left for the person to delete where they can see them", async () => {
    add("followups", "interactions", { person: "Ana Lima", kind: "call", summary: "Talked about the renewal." });
    // From Contacts, which cannot see the conversation, and from Follow-ups, which can.
    for (const app of ["contacts", "followups"]) {
      const { status, results } = await run(one(APP_DELETE, "Delete Ana Lima.", { app }), []);
      assert.equal(status, "failed", app);
      assert.match(failure(results), /^Nothing was deleted\. \d+ conversations? in Follow-ups points? at Ana Lima\. Delete it in the app/, app);
    }
    assert.ok(person("Ana Lima"));
  });

  test("Run what an app does runs that app's own steps here, each with the reach it has in the app", async () => {
    const does = saved("Follow-ups does", [
      { id: "s1", abilityId: "prompt", prompt: "Say hello." },
      { id: "s2", abilityId: APP_STEP, prompt: "Who is Ana?" },
    ]);
    own("followups", does.id);
    try {
      const outer = one(APP_RUN, "", { app: "followups" });
      const { asked, status, results, events } = await run(outer, [{ content: "Hello." }, ...READ]);
      assert.equal(status, "succeeded", JSON.stringify(results));
      assert.equal(results[0]!.reply, "Ana Lima is at Acme.", "what the app's last step said");
      // Its plain step is the app's: no way past the app from inside this one either.
      for (const tool of p.OUTSIDE_AN_APP) assert.ok(!asked[0]!.tools.includes(tool), tool);
      assert.ok(asked[1]!.system.includes("Follow-ups") && asked[1]!.tools.includes("find_records"));
      // The window is told about the one step it drew.
      assert.deepEqual([...new Set(events.filter((e) => "nodeId" in e).map((e) => e.nodeId))], ["n1"]);
      // A step of the app's that fails is this step failing, by the app's name.
      const failed = await run(one(APP_RUN, "", { app: "followups" }), [{ content: "Hello." }, { content: "I would look." }, { content: "I would look." }]);
      assert.equal(failed.status, "failed");
      assert.match(failure(failed.results), /^Follow-ups did not finish\. The step ended and the app was not looked in\./);
    } finally {
      disown("followups");
    }
  });

  test("it runs only an app that does something, picked on the step, and is no step of an app's own", async () => {
    assert.match(failure((await run(one(APP_RUN, "", {}), [])).results), /does not say which app to run\. Pick one on the step/);
    assert.match(failure((await run(one(APP_RUN, "", { app: "contacts" }), [])).results), /^Contacts does nothing by itself/);
    assert.match(failure((await run(one(APP_RUN, "", { app: "garden" }), [])).results), /not added any more/);
    // What an app does cannot hold the step, so running one never goes deeper.
    const loop = saved(`loop ${Math.random()}`, [{ id: "n1", abilityId: APP_RUN, prompt: "", app: "followups" }]);
    own("followups", loop.id);
    try {
      assert.match(p.scopeIssue({ id: "followups", name: "Follow-ups" }, loop.nodes) ?? "", /reaches outside that/);
      await assert.rejects(() => run(loop, []), /reaches outside that/);
      const outer = one(APP_RUN, "", { app: "followups" });
      const { status, results } = await run(outer, []);
      assert.equal(status, "failed");
      assert.match(failure(results), /reaches outside that/);
    } finally {
      disown("followups");
    }
  });
});

/* ───────────────────────────────── a draft that could never have run ── */

describe("a drafted step that names none of the person's apps", () => {
  // The owner's "open textedit write "hello" and make that document pain
  // text only" was drafted in the conversation as two "Use an app" steps
  // round a Code step, and the card failed on Run: "This step does not
  // say which app it is for". With four apps added no one of them covers
  // the others, which is what a third app stands in for here.
  const flow = import("./flow.js");
  const third = () => {
    const dir = join(m.appsDir(), "greetings");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "app.json"),
      JSON.stringify({
        id: "greetings",
        name: "Greetings",
        icon: "box",
        version: 1,
        description: "Keeps greetings.",
        words: ["a greeting", "greetings"],
        example: "add a greeting in Welsh",
        collections: [{ id: "greetings", label: "Greetings", singular: "a greeting", plural: "greetings", fields: [{ id: "name", label: "Name", type: "text", required: true }] }],
      }),
    );
    m.forgetLoadedApps();
    assert.deepEqual(m.loadApps().problems, []);
  };
  const gone = () => {
    r.closeAppData();
    rmSync(join(m.appsDir(), "greetings"), { recursive: true, force: true });
    m.forgetLoadedApps();
  };
  const SENTENCE = 'open textedit write "hello" and make that document plain text only';
  const DRAFTED = JSON.stringify({
    nodes: [
      { id: "n1", ability: APP_STEP, prompt: "Open TextEdit and check if the document contains only plain text." },
      { id: "n2", ability: "prompt", prompt: "Write hello with no formatting." },
    ],
    edges: [{ from: "n1", to: "n2" }],
  });

  test("is known before anything runs, by the lookup the executor makes", () => {
    third();
    try {
      const step = (abilityId: string, prompt: string) => p.cannotRunAsDrafted({ id: "n1", abilityId, prompt });
      assert.match(step(APP_STEP, "Open TextEdit and check if the document contains only plain text.") ?? "", /does not say which app it is for, and more than one could be meant/);
      assert.match(step(APP_FIND, "the document in TextEdit") ?? "", /does not say which app/);
      // One of the person's apps said, by name or by its words: it would run.
      assert.equal(step(APP_STEP, "Who in Contacts is at Acme?"), null);
      assert.equal(step(APP_STEP, "List the greetings."), null);
      // Not a step in an app: nothing is known about it here.
      assert.equal(step("prompt", "Open TextEdit and write hello."), null);
    } finally {
      gone();
    }
  });

  test("such a draft is not offered, so the message is routed as it always was; asked for with plan: it is shown", async () => {
    third();
    try {
      const { draftFlow } = await flow;
      scripted([{ content: DRAFTED }]);
      assert.equal(await draftFlow(SENTENCE, registry()), null);
      // Asked for by name, the draft is the person's to read and mend.
      scripted([{ content: DRAFTED }]);
      assert.equal((await draftFlow(`plan: ${SENTENCE}`, registry()))?.nodes.length, 2);
      // The same two steps where the app step says whose rows it means.
      scripted([{ content: DRAFTED.replace("Open TextEdit and check if the document contains only plain text.", "Find Ana Lima in Contacts.") }]);
      assert.equal((await draftFlow("find Ana in my contacts and write her a short welcome", registry()))?.nodes.length, 2);
    } finally {
      globalThis.fetch = realFetch;
      gone();
    }
  });
});

