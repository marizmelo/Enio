import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Nothing here reads data, but ax.ts loads config, which is read once at
// import: pointed away from the developer's own before the first import.
const scratch = mkdtempSync(join(tmpdir(), "enio-plan-front-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
after(() => rmSync(scratch, { recursive: true, force: true }));

const { takesKeyboard, openBehind } = await import("./plan-front.js");
const { compileAction } = await import("./tools/ax.js");

type Step = { summary?: string; script: string; kind?: "applescript" | "shell" | "python" };
const compiled = (kind: "open" | "click" | "menu" | "type" | "key", app: string, value: string): Step => {
  const out = compileAction(kind, app, value);
  assert.ok(out.ok, `${kind} ${value} compiles`);
  return { summary: `${kind} ${value}`, script: out.script };
};

// The bridge's own commands, in the shape compileAction writes them when
// the bridge is there (the suite does not probe for it here, so these are
// written out): an app's name and the words for it handed over as data.
const bridge = (command: string, app: string, value: string): Step => ({
  summary: `${command} ${value}`,
  script:
    `do shell script quoted form of "/u/.enio/runtime/.venv/bin/python" & " " & ` +
    `quoted form of "/u/enio/scripts/ax_bridge.py" & " ${command} " & quoted form of "${app}" & " " & quoted form of "${value}"`,
});

/** Every case the agent and the window are both held to. */
const CASES: Array<[label: string, step: Step, want: "keys" | "front" | null]> = [
  // What the harness compiles.
  ["a key step", compiled("key", "Notes", "return"), "keys"],
  ["the click fallback", compiled("click", "Notes", "Save"), "front"],
  ["the menu fallback", compiled("menu", "Notes", "File > New Note"), "front"],
  ["the typing fallback", compiled("type", "Notes", "milk"), "keys"],
  ["an open step", compiled("open", "Notes", "Notes"), "front"],
  ["a press through the bridge", bridge("press", "Notes", "Save"), null],
  // The bridge brings the app forward for a menu command: one that acts on
  // the window in front does nothing behind (ax_bridge.py, do_menu).
  ["a menu command through the bridge", bridge("menu", "Notes", "File > New Note"), "front"],
  ["text filled in through the bridge", bridge("settext", "Notes", "milk, eggs"), null],
  // What is filled in is data, whatever it says.
  ["a field filled with words that look like commands", bridge("settext", "Notes", "open the door, then keystroke and activate"), null],
  ["a field filled with the bridge's own words", bridge("settext", "Notes", "ax_bridge.py menu Notes"), null],
  // Written by a model, in AppleScript.
  ["tell … to activate", { script: 'tell application "Notes" to activate' }, "front"],
  ["activate on a line of its own", { script: 'tell application "Notes"\n\tactivate\n\tmake new note\nend tell' }, "front"],
  ["activate application", { script: 'activate application "Notes"' }, "front"],
  ["set frontmost", { script: 'tell application "System Events" to tell process "Notes" to set frontmost to true' }, "front"],
  ["System Events keystroke", { script: 'tell application "System Events" to keystroke "n" using command down' }, "keys"],
  ["a click at a point", { script: 'tell application "System Events" to click at {100, 200}' }, "keys"],
  ["a shell open inside AppleScript", { script: 'do shell script "open https://apple.com"' }, "front"],
  ["a shell open left behind inside AppleScript", { script: 'do shell script "open -g -a Notes"' }, null],
  ["Notes told to make a note", { script: 'tell application "Notes" to make new note with properties {body:"open the door"}' }, null],
  ["JXA", { script: 'Application("Notes").activate()' }, "front"],
  // Shell.
  ["shell open of a page", { script: "open -a 'Safari' 'https://apple.com'", kind: "shell" }, "front"],
  ["shell open behind", { script: "open -g -a 'Safari' 'https://apple.com'", kind: "shell" }, null],
  ["shell open with joined flags", { script: "open -ga Notes", kind: "shell" }, null],
  ["shell open hidden", { script: "open -j -a Notes", kind: "shell" }, null],
  ["shell open after a cd", { script: "cd ~/Desktop && open .", kind: "shell" }, "front"],
  ["a page whose address has -g in it", { script: "open 'https://example.com/a-g'", kind: "shell" }, "front"],
  ["the word open in an echo", { script: 'echo "please open the door"', kind: "shell" }, null],
  ["a virtualenv's activate", { script: "source .venv/bin/activate && python run.py", kind: "shell" }, null],
  ["conda's activate", { script: "conda activate tools", kind: "shell" }, null],
  ["osascript from the shell", { script: `osascript -e 'tell application "Notes" to activate'`, kind: "shell" }, "front"],
  ["a plain shell command", { script: "mdfind -name invoice | head -5", kind: "shell" }, null],
  ["the bridge's menu command from the shell", { script: `"$HOME/.enio/runtime/.venv/bin/python" ~/enio/scripts/ax_bridge.py menu Notes "File > New Note"`, kind: "shell" }, "front"],
  ["the bridge's press from the shell", { script: "python3 scripts/ax_bridge.py press Notes Save", kind: "shell" }, null],
  // Python.
  ["subprocess open", { script: 'import subprocess\nsubprocess.run(["open", "-a", "Notes"])', kind: "python" }, "front"],
  ["subprocess open behind", { script: 'import subprocess\nsubprocess.run(["open", "-g", "-a", "Notes"])', kind: "python" }, null],
  ["os.system open", { script: 'import os\nos.system("open -a Notes")', kind: "python" }, "front"],
  ["Python's own open()", { script: 'with open("notes.txt") as f:\n    print(f.read())', kind: "python" }, null],
  ["pyautogui", { script: 'import pyautogui\npyautogui.press("enter")', kind: "python" }, "keys"],
  ["the bridge's menu command from Python", { script: 'import subprocess\nsubprocess.run([py, "scripts/ax_bridge.py", "menu", "Notes", "File > New Note"])', kind: "python" }, "front"],
];

describe("what takes the person's keyboard", () => {
  for (const [label, step, want] of CASES) {
    test(label, () => assert.equal(takesKeyboard(step), want));
  }
});

describe("an app a plan opens stays behind unless something needs it in front", () => {
  const open = compiled("open", "Notes", "Notes");
  // Told through its dictionary, and typed into through the bridge: both
  // work with the app behind.
  const note = { summary: "Make a note", script: 'tell application "Notes" to make new note with properties {body:"milk"}' };
  const fill = bridge("settext", "Notes", "milk");

  test("a plan that scripts the app and types into it opens the app behind", () => {
    const out = openBehind([open, note, fill], false);
    assert.equal(out[0]!.script, 'do shell script "open -g -a " & quoted form of "Notes"');
    assert.equal(out[0]!.summary, open.summary, "the step says what it said");
    assert.equal(out[1], note);
    assert.equal(out[2], fill);
    assert.equal(takesKeyboard(out[0]!), null);
  });

  test("an app the person asked for comes to them", () => {
    // "Open Notes and add milk": what open_app does for the same words.
    assert.deepEqual(openBehind([open, note, fill], true), [open, note, fill]);
  });

  test("a plan of opens only is left as it is", () => {
    // Approving it is approving that the app opens, and the person is
    // there to see it.
    assert.deepEqual(openBehind([open], false), [open]);
    assert.deepEqual(openBehind([open, compiled("open", "Safari", "Safari")], false).map((s) => s.script), [open.script, compiled("open", "Safari", "Safari").script]);
  });

  test("one step that needs the front keeps every open in front", () => {
    // A key step brings the app forward itself; a model's keystroke that
    // does not relied on the open to have done it, and behind it would
    // land in the person's own window.
    for (const needs of [
      compiled("key", "Notes", "return"),
      { script: 'tell application "System Events" to keystroke "x"' },
      { script: "open -a 'Safari' 'https://apple.com'", kind: "shell" as const },
      bridge("menu", "Notes", "File > New Note"),
    ]) {
      assert.deepEqual(openBehind([open, note, needs], false), [open, note, needs]);
    }
  });

  test("a control pressed in the app keeps the open in front", () => {
    // A press takes no keyboard, but a button whose command goes to the
    // window in front does nothing while its app is behind, and the press
    // is answered as done all the same. In front, as every open was before.
    for (const press of [
      bridge("press", "Notes", "New Note"),
      { script: 'tell application "System Events" to tell process "Notes" to click button "New Note" of window 1' },
      { script: 'tell application "System Events" to tell process "Notes" to perform action "AXPress" of button 1 of window 1' },
    ]) {
      assert.equal(takesKeyboard(press), null, "it takes no keyboard itself");
      assert.deepEqual(openBehind([open, press], false), [open, press]);
    }
  });

  test("only the harness's own open is changed", () => {
    // A model's script is shown on the sheet as it was written; the
    // harness does not rewrite what the person may have read.
    const theirs = { script: 'do shell script "open -a Notes"' };
    assert.deepEqual(openBehind([theirs, note], false), [theirs, note]);
    const tail = { script: `${open.script} & " ; say hi"` };
    assert.deepEqual(openBehind([tail, note], false), [tail, note]);
  });

  test("a plan with no open is given back as it came", () => {
    const steps = [note, fill];
    assert.equal(openBehind(steps, false), steps);
  });
});

// The window's copy, which draws the line under a step on the card.
const LIB = "../desktop/renderer/src/lib/plan-front.js";
const w = (await import(LIB)) as {
  takesKeyboard(step: Step): "keys" | "front" | null;
  frontLine(step: Step): string | null;
};

describe("the window reads a step the way the agent does", () => {
  test("the same answer for every case", () => {
    for (const [label, step] of CASES) assert.equal(w.takesKeyboard(step), takesKeyboard(step), label);
  });

  test("a line for each answer, and one for an open left behind", () => {
    assert.match(String(w.frontLine(compiled("key", "Notes", "return"))), /keyboard/);
    assert.match(String(w.frontLine({ script: 'tell application "Notes" to activate' })), /to the front/);
    const behind = openBehind([compiled("open", "Notes", "Notes"), bridge("settext", "Notes", "milk")], false)[0]!;
    assert.match(String(w.frontLine(behind)), /behind your windows/);
    assert.match(String(w.frontLine(bridge("menu", "Notes", "File > New Note"))), /to the front/);
    assert.equal(w.frontLine(bridge("press", "Notes", "Save")), null);
    assert.equal(w.frontLine({ script: "" }), null);
    assert.equal(w.frontLine({} as Step), null, "a step with nothing in it says nothing");
  });
});
