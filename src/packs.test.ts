process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * App packs: an app as a folder, and the one that ships.
 *
 * What breaks quietly here: a value the model wrote ending up as script
 * text; a pack that is "off" and still reachable through one of the three
 * ways in (the recipe list, the plan step, the grammar); a pack whose
 * manifest is wrong being loaded anyway, half of it; and the page saying
 * Enio can do something nobody saw work.
 *
 * Nothing here may drive an app. `osascript` is a stand-in first on PATH;
 * `osacompile`, which parses and runs nothing, is the real one.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-packs-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
for (const d of ["data", "ws", "machine", "bin"]) mkdirSync(join(scratch, d), { recursive: true });
writeFileSync(join(scratch, "bin", "osascript"), "#!/bin/sh\necho 'stand-in osascript'\n");
chmodSync(join(scratch, "bin", "osascript"), 0o755);
process.env.PATH = `${join(scratch, "bin")}:${process.env.PATH ?? ""}`;
delete process.env.ENIO_BUILTIN_PACKS;

const packs = await import("./packs.js");
const { buildDesktopTools } = await import("./tools/desktop.js");
const { machineProfile, gatherFacts } = await import("./machine.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const notMac = process.platform !== "darwin";
const shipped = packs.builtinPacksDir();
const NOW = new Date(2026, 10, 28, 14, 30); // Saturday 28 November 2026
const tool = (name: string) => buildDesktopTools().find((t) => t.name === name)!;
const said = async (out: unknown) => (typeof out === "string" ? out : (out as { text: string }).text);

/** A folder of packs made for one test, loaded in place of the shipped ones. */
function withPacks<T>(make: (root: string) => void, then: () => T): T {
  const root = mkdtempSync(join(scratch, "packs-"));
  make(root);
  process.env.ENIO_BUILTIN_PACKS = root;
  try {
    return then();
  } finally {
    delete process.env.ENIO_BUILTIN_PACKS;
  }
}
/** The shipped Reminders pack, copied and changed. */
function changed(edit: (manifest: Record<string, any>, dir: string) => void, folder = "reminders"): string {
  return withPacks(
    (root) => {
      const dir = join(root, folder);
      cpSync(join(shipped, "reminders"), dir, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8"));
      edit(manifest, dir);
      writeFileSync(join(dir, "pack.json"), JSON.stringify(manifest));
    },
    () => {
      const { packs: loaded, problems } = packs.loadPacks();
      assert.equal(loaded.length, 0, "a pack with something wrong in it is not loaded at all");
      return problems.map((p) => p.reason).join(" | ");
    },
  );
}

describe("the packs that ship", () => {
  test("every one loads, and Reminders is a reading and a change", () => {
    const { packs: loaded, problems } = packs.loadPacks();
    assert.deepEqual(problems, []);
    const reminders = loaded.find((p) => p.id === "reminders")!;
    assert.equal(reminders.job, "todos");
    assert.deepEqual(reminders.app, { macos: ["Reminders.app"] });
    assert.deepEqual(reminders.actions.map((a) => [a.name, a.does, a.shape, a.grammar]), [
      ["open_reminders", "reads", "due-by-day", null],
      ["reminder", "changes", null, "reminder"],
    ]);
    // Shortcuts: the names are a reading, and the one a step runs is held to them.
    const shortcuts = loaded.find((p) => p.id === "shortcuts")!;
    assert.equal(shortcuts.job, "shortcuts");
    assert.deepEqual(shortcuts.actions.map((a) => [a.name, a.does, a.args.map((x) => [x.key, x.from])]), [
      ["list_shortcuts", "reads", []],
      ["shortcut", "changes", [["shortcut", "list_shortcuts"]]],
    ]);
    // Free text stays free: nothing of Reminders is held to a list.
    assert.ok(reminders.actions.every((a) => a.args.every((x) => x.from === null)));
  });

  test("a reading changes nothing, and no script reaches a shell", () => {
    for (const pack of packs.loadPacks().packs) {
      for (const action of pack.actions) {
        // A value in a shell command is the one place a quoted string is not enough.
        assert.doesNotMatch(action.script, /do shell script/, `${pack.id}/${action.file}`);
        if (action.does === "reads") {
          assert.doesNotMatch(action.script, /\b(?:make|delete|duplicate|move|set (?:name|completed|due date|remind me date|body|priority) of)\b/, `${pack.id}/${action.file}`);
          assert.doesNotMatch(action.script, /\{\{/, "a reading takes nothing from the model");
        }
      }
    }
  });

  test("every script compiles, a change with its example and with nothing optional", { skip: notMac }, () => {
    // Compiled, never run: osacompile checks the words against the app's
    // own dictionary and touches nothing.
    const compiles = (script: string, label: string) => {
      try {
        execFileSync("/usr/bin/osacompile", ["-o", "/dev/null", "-e", script], { stdio: "pipe" });
      } catch (err) {
        assert.fail(`${label} does not compile: ${(err as { stderr?: Buffer }).stderr?.toString() ?? err}\n${script}`);
      }
    };
    for (const pack of packs.loadPacks().packs) {
      for (const action of pack.actions) {
        if (action.does === "reads") {
          compiles(action.script, `${pack.id}/${action.file}`);
          continue;
        }
        const full = packs.readStep(action, { ...action.example, list: "Errands" }, "example", NOW);
        assert.ok(full.ok, JSON.stringify(full));
        compiles(packs.compileAction(action, full.values).script, `${pack.id}/${action.file} (example)`);
        compiles(packs.compileAction(action, { [action.args[0]!.name]: "Only the text" }).script, `${pack.id}/${action.file} (bare)`);
        compiles(packs.compileAction(action, { [action.args[0]!.name]: "A day", date: { at: new Date(2026, 11, 3), allDay: true } }).script, `${pack.id}/${action.file} (all day)`);
      }
    }
  });

  test("a pack's step keys are none of the plan tool's own", () => {
    const step = (tool("propose_plan").parameters as any).properties.steps.items.properties as Record<string, unknown>;
    const fromPacks = packs.packChanges().flatMap(({ action }) => action.args.map((a) => a.key));
    assert.deepEqual(Object.keys(step).filter((k) => !fromPacks.includes(k)).sort(), [...packs.CORE_STEP_KEYS].sort());
    assert.deepEqual(fromPacks, ["reminder", "when", "list", "shortcut"]);
  });
});

describe("a script is the pack's file with the values put in by the harness", () => {
  const adds = () => packs.loadPacks().packs.find((p) => p.id === "reminders")!.actions.find((a) => a.name === "reminder")!;

  test("only what will run is in it: a section whose value was not given is gone", () => {
    assert.equal(packs.compileAction(adds(), { title: "Buy milk", date: null, list: null }).script, 'tell application "Reminders"\n\tmake new reminder with properties {name:"Buy milk"}\nend tell');
    const timed = packs.compileAction(adds(), { title: "Call Tom", date: { at: new Date(2026, 10, 28, 17, 0), allDay: false }, list: "Work" });
    assert.equal(
      timed.script,
      [
        "set theDate to (current date)",
        "set day of theDate to 1",
        "set year of theDate to 2026",
        "set month of theDate to 11",
        "set day of theDate to 28",
        "set time of theDate to 61200",
        'tell application "Reminders"',
        '\ttell list "Work" to make new reminder with properties {name:"Call Tom", remind me date:theDate}',
        "end tell",
      ].join("\n"),
    );
    assert.equal(timed.summary, "Remind: Call Tom, Sat 28 Nov at 17:00, in the Work list");
    const day = packs.compileAction(adds(), { title: "Pay rent", date: { at: new Date(2026, 10, 29), allDay: true } });
    assert.match(day.script, /set time of theDate to 0\n/);
    assert.match(day.script, /\{name:"Pay rent", allday due date:theDate\}/);
    assert.doesNotMatch(day.script, /remind me date/);
    assert.deepEqual(packs.planFor(adds(), { title: "Pay rent", list: "Bills" }).summary, "Add a reminder to the Bills list in Reminders");
    assert.deepEqual(packs.planFor(adds(), { title: "Pay rent" }).summary, "Add a reminder in Reminders");
  });

  test("text is one quoted string on one line, whatever is in it", () => {
    const hostile = packs.compileAction(adds(), { title: 'x"} \n do shell script "rm -rf ~" --', list: 'a" & (do shell script "id") & "', date: null }).script;
    assert.equal(hostile.split("\n").length, 3);
    assert.match(hostile, /\{name:"x\\"\} +do shell script \\"rm -rf ~\\" --"\}/);
    assert.match(hostile, /tell list "a\\" & \(do shell script \\"id\\"\) & \\"" to make/);
    // A value that looks like a tag is a value: it is put in once, not read again.
    const tagged = packs.compileAction(adds(), { title: "{{list}} {{#date}}x{{/date}}", list: null, date: null }).script;
    assert.match(tagged, /\{name:"\{\{list\}\} \{\{#date\}\}x\{\{\/date\}\}"\}/);
    assert.doesNotMatch(tagged, /tell list/);
  });

  test("a step the model wrote: the time read wherever it put it, a lead-in dropped, and nothing guessed", () => {
    const read = (step: Record<string, unknown>) => {
      const out = packs.readStep(adds(), step, "remind", NOW);
      return out.ok ? packs.compileAction(adds(), out.values).summary : out.reason;
    };
    assert.equal(read({ reminder: "Call Tom", when: "today 5pm" }), "Remind: Call Tom, Sat 28 Nov at 17:00");
    assert.equal(read({ reminder: "call Tom tomorrow at 9am" }), "Remind: Call Tom, Sun 29 Nov at 09:00");
    assert.equal(read({ reminder: "remind me to call Tom", when: "tomorrow 9am" }), "Remind: Call Tom, Sun 29 Nov at 09:00");
    assert.equal(read({ reminder: "Reminder: buy stamps", list: " Errands " }), "Remind: Buy stamps, in the Errands list");
    // A lead-in is the whole word, not the start of a longer one.
    assert.equal(read({ reminder: "reminders app update" }), "Remind: Reminders app update");
    assert.match(read({ reminder: "Call Tom", when: "whenever you can" }), /^Cannot propose "remind": the reminder's time could not be read \("whenever you can"\)\. Write "when" like "today 5pm", "tomorrow 9am" or "friday 10:00", or leave it out for no date\.$/);
    assert.match(read({ reminder: "Stretch", when: "hourly" }), /^Cannot propose "remind": a repeating reminder cannot be made from here, only a single one\./);
    assert.match(read({ reminder: "remind me to" }), /^Cannot propose "remind": the reminder has no text\./);
  });
});

describe("a pack with something wrong in it is refused whole, with the reason", () => {
  test("its id, its job and how its app is found", () => {
    assert.match(changed((m) => (m.pack = 2)), /"pack": 1 is the only format there is/);
    assert.match(changed((m) => (m.id = "other")), /id "other" is not its folder's name, "reminders"/);
    assert.match(changed((m) => (m.job = "music")), /"job" is one of notes, calendar, todos/);
    assert.match(changed((m) => (m.app = {})), /"app" says how the app is found/);
    assert.match(changed((m) => (m.app = { macos: ["../../bin/sh"] })), /"app.macos" is a list of bundle names/);
    assert.match(changed((m) => (m.app = { linux: ["gnome-todo"] })), /scripts are AppleScript, so "app.macos" is needed/);
    assert.match(changed((m) => (m.actions = [])), /between one and 6 actions/);
  });

  test("a script that is not a file of the pack", () => {
    assert.match(changed((m) => (m.actions[0].script = "../reminders/open.applescript")), /"script" names an \.applescript file in the pack's folder/);
    assert.match(changed((m) => (m.actions[0].script = "/etc/passwd")), /"script" names an \.applescript file/);
    assert.match(changed((m) => (m.actions[0].script = "gone.applescript")), /no such file gone\.applescript/);
    assert.match(changed((m, dir) => writeFileSync(join(dir, "open.applescript"), "\n\n")), /open\.applescript is empty/);
  });

  test("a template that names what the action does not have, or does not close", () => {
    const body = (text: string) => changed((m, dir) => writeFileSync(join(dir, "add.applescript"), text));
    assert.match(body("return {{who}}"), /\{\{who\}\} names no argument of this action/);
    assert.match(body("{{#list}}{{#date}}x{{/date}}{{/list}}"), /sections do not nest/);
    assert.match(body("{{#list}}x"), /\{\{#list\}\} is never closed/);
    assert.match(body("x{{/list}}"), /closes a section that is not open/);
    assert.match(body("{{#list.timed}}x{{/list.timed}}"), /is for a date, and "list" is text/);
    assert.match(body("return {{date.timed}}"), /is only for a section/);
    assert.match(changed((m) => (m.actions[1].step = "Remind: {{what}}")), /"step": \{\{what\}\} names no argument/);
  });

  test("what the model would be shown is capped where it is loaded, and never cut", () => {
    assert.match(changed((m) => (m.actions[0].summary = "x".repeat(121))), /"summary" is needed, up to 120 characters/);
    assert.match(changed((m) => (m.actions[0].note = "x".repeat(401))), /"note" is up to 400 characters/);
    assert.match(changed((m) => (m.actions[1].args[0].description = "x".repeat(221))), /"description" is needed, up to 220 characters/);
    assert.match(changed((m) => delete m.actions[0].can), /"can" is needed/);
  });

  test("an argument that is not one of the kinds, takes a step's own key, or is not what the grammar gives", () => {
    assert.match(changed((m) => (m.actions[0].args = [{ name: "count", type: "number", description: "how many" }])), /a reading takes no arguments/);
    assert.match(changed((m) => (m.actions[1].args[0].type = "number")), /a change needs a first argument that is text and not optional/);
    assert.match(changed((m) => (m.actions[1].args[1].type = "regex")), /"type" is text, date or number/);
    assert.match(changed((m) => (m.actions[1].args[2].key = "script")), /a plan step already has a "script"/);
    assert.match(changed((m) => (m.actions[1].args[2].key = "when")), /argument list is there twice/);
    assert.match(changed((m) => m.actions[1].args.push({ name: "body", type: "text", optional: true, description: "more to say" })), /the reminder grammar gives title \(text\), date \(date\), list \(text\), and the action must declare exactly those/);
    assert.match(changed((m) => (m.actions[1].grammar = "anything")), /grammar is one of reminder/);
    assert.match(changed((m) => (m.actions[0].shape = "my-own")), /shape is one of due-by-day/);
    assert.match(changed((m) => (m.actions[1].example = { summary: "x", when: "today" })), /"example" is a step as the model should write it, with "summary" and "reminder"/);
    assert.match(changed((m) => (m.actions[1].example.script = "beep")), /example key "script" is not one of this action's/);
    assert.match(changed((m) => delete m.actions[1].noun), /"noun" says what one of these is called/);
  });

  test("two packs cannot share an action's name or a step key, and one bad pack does not take the others", () => {
    withPacks(
      (root) => {
        cpSync(join(shipped, "reminders"), join(root, "reminders"), { recursive: true });
        // The same pack again under another id: every name and key is taken.
        cpSync(join(shipped, "reminders"), join(root, "tasks"), { recursive: true });
        const m = JSON.parse(readFileSync(join(root, "tasks", "pack.json"), "utf8"));
        m.id = "tasks";
        // Its guide is the other pack's by name; without it, what is left
        // to refuse is the names.
        delete m.words;
        rmSync(join(root, "tasks", "SKILL.md"), { force: true });
        writeFileSync(join(root, "tasks", "pack.json"), JSON.stringify(m));
        mkdirSync(join(root, "empty"));
        writeFileSync(join(root, "a-file"), "not a pack");
      },
      () => {
        const { packs: loaded, problems } = packs.loadPacks();
        assert.deepEqual(loaded.map((p) => p.id), ["reminders"]);
        assert.deepEqual(problems.map((p) => p.reason), ["no pack.json", "another pack already has an action named open_reminders"]);
      },
    );
  });
});

describe("a name of something the app has is one of the app's own list, or nothing is proposed", () => {
  const pack = () => packs.loadPacks().packs.find((p) => p.id === "shortcuts")!;
  const runs = () => pack().actions.find((a) => a.name === "shortcut")!;
  const NAMES = ["Morning Routine", "Dark Mode On", "Dark Mode Off", "Go", "Go!", "Resize “Hero” Images"];
  const has = (names: string[]) => async () => ({ ok: true as const, rows: names.join("\n") });
  const held = async (written: string, read: Parameters<typeof packs.heldToLists>[4] = has(NAMES)) => {
    const step = packs.readStep(runs(), { shortcut: written }, "run it", NOW);
    assert.ok(step.ok, JSON.stringify(step));
    return packs.heldToLists(pack(), runs(), step.values, "run it", read);
  };

  test("the same name, however it was cased, quoted or closed", () => {
    assert.equal(packs.oneOf("Morning Routine", NAMES), "Morning Routine");
    assert.equal(packs.oneOf("morning  routine.", NAMES), "Morning Routine");
    assert.equal(packs.oneOf('"Morning Routine"', NAMES), "Morning Routine");
    assert.equal(packs.oneOf("Resize “Hero” Images", NAMES), "Resize “Hero” Images");
  });

  test("never a near one: this ends in something running", () => {
    // The opposite shortcut is one word away, which is the case that matters.
    assert.equal(packs.oneOf("Dark Mode", NAMES), null);
    assert.equal(packs.oneOf("turn on dark mode", NAMES), null);
    assert.equal(packs.oneOf("the Morning Routine shortcut", NAMES), null);
    assert.equal(packs.oneOf("Morning", NAMES), null);
    assert.equal(packs.oneOf("", NAMES), null);
    assert.equal(packs.oneOf("!", NAMES), null);
  });

  test("two names that differ only in punctuation are two: the one written to the letter, or neither", () => {
    assert.equal(packs.oneOf("Go!", NAMES), "Go!");
    assert.equal(packs.oneOf("Go", NAMES), "Go");
    assert.equal(packs.oneOf("go", NAMES), null);
  });

  test("what goes into the script is the name as the app gave it, quoted by the harness", async () => {
    const out = await held("morning routine");
    assert.ok(out.ok, JSON.stringify(out));
    assert.deepEqual(packs.compileAction(runs(), out.values), {
      summary: "Run the shortcut: Morning Routine",
      script: 'tell application "Shortcuts Events"\n\trun shortcut named "Morning Routine"\nend tell',
      kind: "applescript",
    });
    // A name with quotes in it is still one string of the script.
    const quoted = await held("Evil", has(['Evil" & (do shell script "rm -rf ~") & "', "Evil"]));
    assert.ok(quoted.ok);
    assert.equal(quoted.values.name, "Evil");
    const hostile = await held('Evil" & (do shell script "rm -rf ~") & "', has(['Evil" & (do shell script "rm -rf ~") & "']));
    assert.ok(hostile.ok);
    assert.equal(packs.compileAction(runs(), hostile.values).script.split("\n")[1], '\trun shortcut named "Evil\\" & (do shell script \\"rm -rf ~\\") & \\""');
  });

  test("a name that is none of them is refused with the names to copy from, the likely ones first", async () => {
    const out = await held("Dark Mode");
    assert.ok(!out.ok);
    assert.match(out.reason, /^Cannot propose "run it": there is no shortcut called "Dark Mode" in Shortcuts\. The shortcuts there are:\n- Dark Mode On\n- Dark Mode Off\n- Morning Routine\n/);
    assert.match(out.reason, /write the step again with "shortcut" copied from this list exactly\./);
    assert.match(out.reason, /Do not write a script or click through the app instead\.$/);
    // A long list is cut where a model stops reading one, and says so.
    const many = Array.from({ length: 55 }, (_, i) => `Shortcut number ${i + 1}`);
    const long = await held("Tidy Desktop", has(many));
    assert.ok(!long.ok);
    assert.equal(long.reason.split("\n").filter((l) => l.startsWith("- ")).length, 40);
    assert.match(long.reason, /\(and 15 more\)/);
  });

  test("no shortcuts at all, and a list that could not be read: said, and nothing let through", async () => {
    const none = await held("Morning Routine", has([]));
    assert.deepEqual(none, { ok: false, reason: 'Cannot propose "run it": there are no shortcuts in Shortcuts on this computer. Tell the user that in one sentence. Do not call another tool.' });
    const blocked = await held("Morning Routine", async () => ({ ok: false as const, why: "macOS blocked this app's Automation access." }));
    assert.deepEqual(blocked, {
      ok: false,
      reason: `Cannot propose "run it": the shortcuts in Shortcuts could not be read, so nothing was proposed. macOS blocked this app's Automation access. Tell the user that in one sentence. Do not call another tool.`,
    });
  });

  test("the reading it asks for is its pack's own, and an argument with no list asks for none", async () => {
    const asked: string[] = [];
    await held("Go!", async (script) => (asked.push(script), { ok: true as const, rows: NAMES.join("\n") }));
    assert.deepEqual(asked, [pack().actions.find((a) => a.name === "list_shortcuts")!.script]);
    const reminders = packs.loadPacks().packs.find((p) => p.id === "reminders")!;
    const adds = reminders.actions.find((a) => a.name === "reminder")!;
    const free = await packs.heldToLists(reminders, adds, { title: "Call Tom", date: null, list: "Anything" }, "remind", async () => assert.fail("nothing is read for free text"));
    assert.deepEqual(free, { ok: true, values: { title: "Call Tom", date: null, list: "Anything" } });
  });

  test("through the plan tool: a guess is refused and not stored, and the app's own spelling is what the sheet shows", { skip: notMac }, async () => {
    // The stand-in osascript answers every script with one line, so the
    // only shortcut this Mac has, as far as this test goes, is that line.
    const plans = await import("./plans.js");
    const before = plans.listPendingPlans().length;
    const guess = await said(await tool("propose_plan").run({ summary: "Run it", steps: [{ summary: "run it", shortcut: "Morning Routine" }] } as never));
    assert.match(guess, /^Cannot propose "run it": there is no shortcut called "Morning Routine" in Shortcuts\. The shortcuts there are:\n- stand-in osascript\n/);
    assert.equal(plans.listPendingPlans().length, before);
    await tool("propose_plan").run({ summary: "Run it", steps: [{ summary: "run it", shortcut: "Stand-In OSAScript." }] } as never);
    const pending = plans.listPendingPlans();
    assert.equal(pending.length, before + 1);
    assert.match(JSON.stringify(pending.at(-1)), /run shortcut named \\"stand-in osascript\\"/);
    // The plan says it runs a shortcut, so it is never kept to run
    // without asking (plans.ts, greenlightPlan).
    assert.equal(pending.at(-1)!.source, "shortcut");
  });

  test("a manifest that names no list, a shaped one, or holds a grammar's argument to one", () => {
    const viaShortcuts = (edit: (m: Record<string, any>) => void) =>
      withPacks(
        (root) => {
          cpSync(join(shipped, "shortcuts"), join(root, "shortcuts"), { recursive: true });
          const m = JSON.parse(readFileSync(join(root, "shortcuts", "pack.json"), "utf8"));
          edit(m);
          writeFileSync(join(root, "shortcuts", "pack.json"), JSON.stringify(m));
        },
        () => packs.loadPacks().problems.map((x) => x.reason).join(" | "),
      );
    assert.match(viaShortcuts((m) => (m.actions[1].args[0].from = "nothing_here")), /"from" is "nothing_here", which is not a reading of this pack that returns one name a line/);
    assert.match(viaShortcuts((m) => (m.actions[1].args[0].from = "shortcut")), /"from" is "shortcut", which is not a reading of this pack/);
    assert.match(viaShortcuts((m) => (m.actions[0].shape = "due-by-day")), /"from" is "list_shortcuts", which is not a reading of this pack that returns one name a line/);
    assert.match(viaShortcuts((m) => (m.actions[1].args[0].from = "../list")), /"from" names a reading of this pack/);
    // A grammar proposes with no reading run first, so its name would go unchecked.
    assert.match(changed((m) => (m.actions[1].args[2].from = "open_reminders")), /an action read by a grammar cannot hold an argument to a list/);
    assert.match(changed((m) => (m.actions[1].args[1].from = "open_reminders")), /only text can be held to one/);
  });
});

describe("an alarm is a step of the plan tool's own", () => {
  test("compiled by the harness to one shell step, with the time written out, and refused when the time is not read", { skip: notMac }, async () => {
    const plans = await import("./plans.js");
    const before = plans.listPendingPlans().length;
    const out = await said(await tool("propose_plan").run({ summary: "Wake me", steps: [{ summary: "Set the alarm", alarm: "Wake up", when: "in 10 minutes" }] } as never));
    assert.doesNotMatch(out, /Cannot propose/);
    const plan = plans.listPendingPlans().at(-1)!;
    assert.equal(plans.listPendingPlans().length, before + 1);
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0]!.kind, "shell");
    // Nothing of the model's is script text but the label, and that is quoted.
    assert.match(plan.steps[0]!.script, /^'[^']+' '[^']+index\.js' timer '10 minutes' 'Wake up'$/);
    assert.equal(plan.steps[0]!.summary, "Timer: 10 minutes, Wake up");

    const refused = await said(await tool("propose_plan").run({ summary: "Wake me", steps: [{ summary: "Set the alarm", alarm: "Wake up", when: "every day at 7" }] } as never));
    assert.match(refused, /rings once and cannot repeat/);
    assert.equal(plans.listPendingPlans().length, before + 1, "a refused step stores nothing");

    // A moment, where a length was above: the plan says it holds a date,
    // so a script saved from it is not offered on another day.
    await tool("propose_plan").run({ summary: "Alarm", steps: [{ summary: "Set the alarm", alarm: "Call Ana", when: "tomorrow at 7am" }] } as never);
    const dated = plans.listPendingPlans().at(-1)!;
    assert.match(dated.steps[0]!.script, / alarm add --at '\d{4}-\d\d-\d\dT07:00' --label 'Call Ana'$/);
    assert.equal(dated.source, "alarm");
  });
});

describe("an app turned off is withheld everywhere", () => {
  const off = () => assert.equal(packs.setPackOn("reminders", false), true);
  const on = () => assert.equal(packs.setPackOn("reminders", true), true);

  test("on until the person says otherwise, and a pack that does not exist cannot be switched", () => {
    assert.deepEqual([...packs.packsOff()], []);
    assert.equal(packs.setPackOn("spotify", false), false);
    assert.equal(packs.setPackOn("../../etc", false), false);
    assert.deepEqual([...packs.packsOff()], []);
  });

  test("its reading leaves the list, and asked for by name it is said to be off", { skip: notMac }, async () => {
    assert.match(tool("mac_recipe").description, /open_reminders \(Reminders not yet completed, with the day each is due\)/);
    off();
    try {
      assert.doesNotMatch(tool("mac_recipe").description, /reminder/i);
      const out = await said(await tool("mac_recipe").run({ recipe: "open_reminders" } as never));
      assert.equal(out, "open_reminders reads the Reminders app, and Reminders is turned off on this computer, so nothing was read. Tell the user that in one sentence. Do not look for another way to read it.");
    } finally {
      on();
    }
    assert.match(tool("mac_recipe").description, /open_reminders/);
  });

  test("its step kind leaves the plan tool, and a step written for it is refused and not stored", { skip: notMac }, async () => {
    const plans = await import("./plans.js");
    const step = () => (tool("propose_plan").parameters as any).properties.steps;
    assert.ok("reminder" in step().items.properties);
    off();
    try {
      // Only its own: the Shortcuts pack is still on, and its step kind stays.
      // "when" stays too, as the alarm step's: with Reminders on it is the
      // pack's argument and the alarm step shares it.
      assert.deepEqual(Object.keys(step().items.properties).sort(), [...packs.CORE_STEP_KEYS, "shortcut", "when"].sort());
      assert.doesNotMatch(step().description, /reminder/i);
      const before = plans.listPendingPlans().length;
      const out = await said(await tool("propose_plan").run({ summary: "Remind", steps: [{ summary: "remind", reminder: "Call Tom", when: "today 5pm" }] } as never));
      assert.equal(out, 'Cannot propose "remind": Reminders is turned off on this computer. Tell the user that in one sentence. Do not call another tool.');
      assert.equal(plans.listPendingPlans().length, before);
    } finally {
      on();
    }
  });

  test("its grammar reads nothing, and the page says it is off", { skip: notMac }, () => {
    const ask = "set a reminder to call Tom tomorrow at 9am";
    assert.equal(packs.packRequest(ask, NOW)?.action.name, "reminder");
    const registry = { all: buildDesktopTools(), byName: new Map(), dropped: [] } as never;
    const row = () => machineProfile(gatherFacts(registry)).jobs.find((j) => j.id === "todos")!.homes.find((h) => h.id === "reminders-app")!;
    assert.equal(row().on, true);
    off();
    try {
      assert.equal(packs.packRequest(ask, NOW), null);
      assert.deepEqual([row().found, row().can, row().needs, row().pack, row().on], [true, [], "Turned off: Enio does not read or change it.", "reminders", false]);
    } finally {
      on();
    }
    assert.ok(row().can.length > 0);
  });
});

describe("how to use an app is shown on a turn about it, and on no other", () => {
  const OPERATOR = ["mac_recipe", "open_app", "propose_plan", "take_screenshot"];

  test("the pack's own words in the message decide it, as whole words", () => {
    const guide = packs.loadPacks().packs.find((p) => p.id === "reminders")!.guide!;
    for (const message of ["mark my call Tom reminder as done", "What REMINDERS do I have?", "remind me later", "remind  me to call", "delete that reminder."]) {
      assert.equal(packs.packGuide(message, OPERATOR), guide, message);
    }
    for (const message of ["what is on my calendar today?", "divide and keep the remainder", "open Notes", ""]) {
      assert.equal(packs.packGuide(message, OPERATOR), "", message);
    }
  });

  test("only for an agent that holds the tools it speaks of, and not for an app turned off", () => {
    assert.equal(packs.packGuide("what reminders do I have?", ["read_calendar", "add_todo", "read_skill"]), "");
    assert.notEqual(packs.packGuide("what reminders do I have?", ["mac_recipe"]), "");
    assert.equal(packs.setPackOn("reminders", false), true);
    try {
      assert.equal(packs.packGuide("what reminders do I have?", OPERATOR), "");
    } finally {
      packs.setPackOn("reminders", true);
    }
  });

  test("it is in the prompt whole, so it is capped, named for its pack, and needs the words that call it", () => {
    const skill = (text: string) => (_m: Record<string, any>, dir: string) => writeFileSync(join(dir, "SKILL.md"), text);
    const head = "---\nname: reminders\ndescription: Reminders.\n---\n";
    assert.match(changed(skill(`${head}${"x".repeat(701)}`)), /SKILL\.md's text is needed, up to 700 characters/);
    assert.match(changed(skill(head)), /SKILL\.md's text is needed/);
    assert.match(changed(skill("---\nname: notes\ndescription: Notes.\n---\nUse it.")), /SKILL\.md is named "notes"; a pack's skill has the pack's id, "reminders"/);
    assert.match(changed(skill("no front matter")), /missing YAML frontmatter/);
    assert.match(changed((m) => delete m.words), /a pack with a SKILL\.md needs "words"/);
    assert.match(changed((m) => (m.words = ["Remind Me!"])), /"words" is up to 8 lowercase words or short phrases/);
  });
});

describe("the guide reaches the agent that holds the tools, in its role, for that turn", { skip: notMac }, () => {
  const realFetch = globalThis.fetch;
  /** One turn against a model that only answers, with the prompt it was sent kept. */
  async function systemFor(message: string, specialist: string): Promise<string> {
    const { runTurn } = await import("./agent.js");
    const { startSession } = await import("./memory/store.js");
    let system = "";
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (!/chat\/completions/.test(String(url))) throw new Error("no network in tests");
      const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role: string; content: unknown }> };
      system ||= String(body.messages?.find((m) => m.role === "system")?.content ?? "");
      return new Response(
        new ReadableStream({
          start(c) {
            const enc = new TextEncoder();
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "It cannot be done from here." } }] })}\n\n`));
            c.enqueue(enc.encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    try {
      const tools = buildDesktopTools();
      await runTurn(message, [], { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] } as never, startSession(), {}, { specialist });
    } finally {
      globalThis.fetch = realFetch;
    }
    return system;
  }

  test("a turn about reminders carries it; another turn, and another agent, do not", async () => {
    const guide = packs.loadPacks().packs.find((p) => p.id === "reminders")!.guide!;
    assert.ok((await systemFor("is my dentist reminder still there?", "operator")).includes(guide));
    assert.ok(!(await systemFor("is Notes open?", "operator")).includes(guide));
    assert.ok(!(await systemFor("is my dentist reminder still there?", "generalist")).includes(guide));
  });
});
