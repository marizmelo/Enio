import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-screen-ask-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });
after(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Where Enio works, asked in words (screen-ask.ts). A request read when it
 * was not one is the costly miss: the harness answers it and the model is
 * never asked, so "send it to me" would be about windows and not mail. A
 * request not read costs a model's answer. So the list of what must not be
 * read is as long as the list of what must, and a new phrasing is added
 * here before the grammar is widened.
 */
const { screenAsk, namesHiddenScreen, screenWordsBesideCanvas } = await import("./screen-ask.js");

describe("what is read", () => {
  const read: Array<[string, unknown]> = [
    ["work on the hidden screen", { kind: "hidden" }],
    ["Hey Enio, work on the hidden screen.", { kind: "hidden" }],
    ["use the hidden screen", { kind: "hidden" }],
    ["turn on the hidden screen", { kind: "hidden" }],
    ["turn the hidden screen on", { kind: "hidden" }],
    ["start working on the hidden screen", { kind: "hidden" }],
    ["switch to the hidden screen", { kind: "hidden" }],
    ["go hidden", { kind: "hidden" }],
    ["do your work on your own screen", { kind: "hidden" }],
    ["work on my screen", { kind: "mine" }],
    ["use my screen", { kind: "mine" }],
    ["go back to my screen", { kind: "mine" }],
    ["stop using the hidden screen", { kind: "mine" }],
    ["turn off the hidden screen", { kind: "mine" }],
    ["turn the hidden screen off", { kind: "mine" }],
    ["work where I can see", { kind: "mine" }],
    ["switch back to my screen", { kind: "mine" }],
    ["use my main screen", { kind: "mine" }],
    ["use my own screen", { kind: "mine" }],
    ["turn off your own screen", { kind: "mine" }],
    ["don't use the hidden screen", { kind: "mine" }],
    // A phone's keyboard writes the apostrophe curly.
    ["Don’t use the hidden screen.", { kind: "mine" }],
    ["enable the hidden screen", { kind: "hidden" }],
    ["move to the hidden screen", { kind: "hidden" }],
    ["stay on my screen", { kind: "mine" }],
    ["what's on the hidden screen?", { kind: "what" }],
    ["where are you working?", { kind: "what" }],
    ["are you working on the hidden screen?", { kind: "what" }],
    ["is the hidden screen on?", { kind: "what" }],
    ["is the hidden screen off?", { kind: "what" }],
    ["what apps are on the hidden screen", { kind: "what" }],
    ["show me the hidden screen", { kind: "bring", app: null }],
    // What is on it, shown, is it brought: as "show me the hidden screen" is.
    ["show me what's on the hidden screen", { kind: "bring", app: null }],
    ["let me see everything on the hidden screen", { kind: "bring", app: null }],
    ["show me what you're doing", { kind: "bring", app: null }],
    ["bring it here", { kind: "bring", app: null }],
    ["Hey Enio, bring it here please.", { kind: "bring", app: null }],
    ["can you bring it here?", { kind: "bring", app: null }],
    ["bring everything back here", { kind: "bring", app: null }],
    ["bring them to me", { kind: "bring", app: null }],
    ["bring the windows here", { kind: "bring", app: null }],
    ["move it to my screen", { kind: "bring", app: null }],
    ["put it on my screen", { kind: "bring", app: null }],
    ["bring TextEdit here", { kind: "bring", app: "TextEdit" }],
    ["bring the TextEdit window here", { kind: "bring", app: "TextEdit" }],
    ["bring Safari's window here", { kind: "bring", app: "Safari" }],
    ["bring back TextEdit", { kind: "bring", app: "TextEdit" }],
    ["bring TextEdit back", { kind: "bring", app: "TextEdit" }],
    ["move TextEdit here", { kind: "bring", app: "TextEdit" }],
    ["bring Visual Studio Code to my screen", { kind: "bring", app: "Visual Studio Code" }],
    // The hidden screen named as what is brought is all of it.
    ["bring the hidden screen here", { kind: "bring", app: null }],
    ["move the hidden screen to my screen", { kind: "bring", app: null }],
    ["bring back the hidden screen", { kind: "bring", app: null }],
    ["bring everything on the hidden screen here", { kind: "bring", app: null }],
    ["bring the windows from the hidden screen to me", { kind: "bring", app: null }],
    // From the hidden screen, with nowhere said: here, as the screen is
    // where it is taken off.
    ["bring everything from the hidden screen", { kind: "bring", app: null }],
    ["bring it off the hidden screen", { kind: "bring", app: null }],
    ["bring Notes from the hidden screen", { kind: "bring", app: "Notes" }],
    ["bring TextEdit back from your own screen", { kind: "bring", app: "TextEdit" }],
    ["get Safari out of the hidden screen", { kind: "bring", app: "Safari" }],
    ["move Notes from the hidden screen to my screen", { kind: "bring", app: "Notes" }],
    // All of a kind is everything, as "them" is.
    ["bring all windows here", { kind: "bring", app: null }],
    ["bring all the apps here", { kind: "bring", app: null }],
    ["bring every window to me", { kind: "bring", app: null }],
    // Said as a thing, only an app by that whole name.
    ["put the code here", { kind: "bring", app: "code", whole: true }],
    ["bring the code window here", { kind: "bring", app: "code" }],
    // The place said before the hidden screen, as it is said aloud.
    ["Bring it here from the hidden screen.", { kind: "bring", app: null }],
    ["bring Notes here from the hidden screen", { kind: "bring", app: "Notes" }],
    ["bring everything over here from the hidden screen", { kind: "bring", app: null }],
    ["move Safari to my screen from the hidden screen", { kind: "bring", app: "Safari" }],
    ["bring Notes back here from the hidden screen", { kind: "bring", app: "Notes" }],
    ["bring me Notes from the hidden screen", { kind: "bring", app: "Notes" }],
    // Two or more apps, each brought.
    ["bring Notes and Safari from the hidden screen", { kind: "bring", app: "Notes and Safari", apps: ["Notes", "Safari"] }],
    ["bring Pages, Numbers and TextEdit here", { kind: "bring", app: "Pages, Numbers and TextEdit", apps: ["Pages", "Numbers", "TextEdit"] }],
    ["bring back Notes and Safari", { kind: "bring", app: "Notes and Safari", apps: ["Notes", "Safari"] }],
    // Everything, said as the person's own.
    ["bring my apps back from the hidden screen", { kind: "bring", app: null }],
    ["move all my windows off the hidden screen", { kind: "bring", app: null }],
    ["move both windows off the hidden screen", { kind: "bring", app: null }],
    ["take everything off the hidden screen", { kind: "bring", app: null }],
    // From the hidden screen, a thing is what is on it.
    ["bring the code from the hidden screen", { kind: "bring", app: "code" }],
    ["bring the Kindle from the hidden screen", { kind: "bring", app: "Kindle" }],
    ["bring VS Code from the hidden screen", { kind: "bring", app: "VS Code" }],
    // One word away from words already read.
    ["which apps are on the hidden screen?", { kind: "what" }],
    ["what windows are open on the hidden screen?", { kind: "what" }],
    ["what's on the hidden screen right now?", { kind: "what" }],
    ["is anything on the hidden screen?", { kind: "what" }],
    ["are you using the hidden screen?", { kind: "what" }],
    ["is the hidden screen turned on?", { kind: "what" }],
    ["is the hidden screen running?", { kind: "what" }],
    ["turn the hidden screen back on", { kind: "hidden" }],
    ["turn back on the hidden screen", { kind: "hidden" }],
    ["use the hidden screen again", { kind: "hidden" }],
    ["work on the hidden screen again", { kind: "hidden" }],
    ["go back to the hidden screen", { kind: "hidden" }],
    ["switch back to the hidden screen", { kind: "hidden" }],
    ["stop working on the hidden screen", { kind: "mine" }],
    ["don't work on the hidden screen", { kind: "mine" }],
    ["turn the hidden screen back off", { kind: "mine" }],
    ["show me the apps on the hidden screen", { kind: "bring", app: null }],
    ["show me all the windows on the hidden screen", { kind: "bring", app: null }],
  ];
  for (const [message, want] of read) {
    test(message, () => assert.deepEqual(screenAsk(message), want));
  }
});

describe("what is left to be routed as before", () => {
  const left = [
    // Mail, files and Spaces have words of their own that sound alike.
    "send it to me",
    "get it back",
    "move it to my desktop",
    "move the file to my documents",
    "switch to the other desktop",
    "use the second display",
    // Opening an app is open_app's.
    "bring it up",
    "bring up Safari",
    "open the hidden screen app",
    // The person's own screen is not where Enio works.
    "what's on my screen?",
    "what's on the screen",
    "take a screenshot of my screen",
    "can you see my screen?",
    "share my screen",
    "turn on screen sharing",
    // More than the request, or something else entirely.
    "bring it here and open it",
    "bring me a coffee",
    // A person is not an app: "me" is the first letters of Microsoft Excel
    // and Microsoft Edge, and "us" a word of zoom.us.
    "bring me back",
    "bring me here",
    "move me here",
    "put me on my screen",
    "get me out of the hidden screen",
    "take me off the hidden screen",
    "get us out of the hidden screen",
    "bring yourself here",
    "bring Notes and me here",
    "show me my calendar",
    // From a screen that is not the hidden one.
    "bring Notes from my screen",
    "get the file from the separate screen",
    "bring it from the second display",
    "work on the report",
    "work on the hidden screen and then open Notes",
    // Said of a file, a line of code, a button or a sum as often: none
    // names a screen, and "back" or "here" alone is not enough.
    "bring it back",
    "bring that back",
    "bring them back",
    "bring everything back",
    "put it here",
    "move this here",
    "bring it to the front",
    "show me your work",
    "let me see your work",
    "show me your windows",
    // "Change" and "switch" with the screen as their object ask for the
    // screen to change, not for Enio to go there.
    "change the background screen",
    "change the virtual display",
    "switch the background display",
    "run the virtual display",
    "move the separate screen",
    "change this screen",
    "change my screen",
    // Screens that are the person's own, or a screen of an app: a virtual
    // display of another tool, a second monitor, the screen being built.
    "use a virtual display",
    "turn off the virtual display",
    "turn on the virtual display",
    "use a separate screen",
    "move to a separate screen",
    "use a separate monitor",
    "show me the separate screen",
    "switch to the background screen",
    "use a private screen",
    "work on the main screen",
    "work on this screen",
    "use this display",
    "switch to the main display",
    "use my monitor",
    "run on the real display",
    "stay on the visible screen",
    "move it to this screen",
    // One window, and which is not said.
    "bring that window here",
    "bring this app here",
    // A list with something in it that is not a name.
    "bring Notes and everything else here",
    "bring it and Notes here",
    "bring Notes, Safari, Pages, Numbers and TextEdit here",
    // "Both" and "my apps" put somewhere that is not a screen.
    "put both here",
    "put my apps here",
  ];
  for (const message of left) {
    test(message, () => assert.equal(screenAsk(message), null));
  }
});

test("naming the hidden screen is told apart from bringing something", () => {
  assert.equal(namesHiddenScreen("show me the hidden screen"), true);
  assert.equal(namesHiddenScreen("bring TextEdit from your own screen"), true);
  assert.deepEqual(screenAsk("bring TextEdit from your own screen"), { kind: "bring", app: "TextEdit" });
  assert.equal(namesHiddenScreen("bring it here"), false);
  // The person's own screen is not Enio's, and neither is a separate one.
  assert.equal(namesHiddenScreen("work on my own screen"), false);
  assert.equal(namesHiddenScreen("use a separate screen"), false);
  assert.equal(namesHiddenScreen("turn off the virtual display"), false);
});

// With a file open beside the thread the window adds "@canvas" to every
// message, spoken ones too; tagged, the turn is the coder's and these
// words would never be read.
test("words about the screen, said with a file open, are read without the tag", () => {
  assert.equal(screenWordsBesideCanvas("bring it here @canvas"), "bring it here");
  assert.equal(screenWordsBesideCanvas("Work on the hidden screen. @canvas"), "Work on the hidden screen.");
  assert.equal(screenWordsBesideCanvas("make the button red @canvas"), null, "about the file");
  assert.equal(screenWordsBesideCanvas("bring it here"), null, "nothing to take off");
});
