import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "enio-machine-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
delete process.env.ENIO_DESKTOP;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const { machineProfile, describeMachine, gatherFacts, systemVersion } = await import("./machine.js");
type Facts = import("./machine.js").MachineFacts;
type Job = import("./machine.js").JobStatus;

const NO_EDITOR = { editor: null, choice: "none" as const, editors: [] };
/** The Reminders pack as the facts carry it: made up here, so the page's
 *  wording is tested against a pack and not against the one that ships. */
const REMINDERS = {
  id: "reminders",
  name: "Reminders",
  job: "todos" as const,
  app: { macos: ["Reminders.app"] },
  on: true,
  asks: null,
  actions: [
    { name: "open_reminders", does: "reads" as const, can: "read open reminders, sorted by the day each is due", checked: "run once" },
    { name: "reminder", does: "changes" as const, can: "set a reminder", checked: "run once" },
  ],
};
/** The Shortcuts pack the same way: listing was seen to work, running was not. */
const SHORTCUTS = {
  id: "shortcuts",
  name: "Shortcuts",
  job: "shortcuts" as const,
  app: { macos: ["Shortcuts.app"] },
  on: true,
  asks: null,
  actions: [
    { name: "list_shortcuts", does: "reads" as const, can: "list your shortcuts by name", checked: "run once" },
    { name: "shortcut", does: "changes" as const, can: "run one of your shortcuts by name", checked: null },
  ],
};
const MAC_APPS = ["notes-app", "calendar-app", "reminders-app", "mail-app", "contacts-app", "shortcuts-app", "safari", "chrome"];
/** A Mac with desktop control on and nothing connected. */
const mac = (over: Partial<Facts> = {}): Facts => ({
  platform: "macos-arm64",
  version: "macOS 26.1",
  apps: new Set(MAC_APPS),
  tools: new Set(["mac_recipe", "open_app", "propose_plan", "take_screenshot", "read_file", "write_file", "run_command", "library_search", "find_file", "web_search", "web_fetch", "browse"]),
  desktopControl: true,
  desktopFromEnv: false,
  autoRun: false,
  browserAct: false,
  emailSend: false,
  routing: true,
  imap: false,
  smtp: false,
  accounts: [],
  mailFrom: null,
  editor: NO_EDITOR,
  packs: [REMINDERS, SHORTCUTS],
  ...over,
});
const SAM = { email: "sam@example.com", owner: "user" as const, label: "", grants: ["mail.read", "mail.send", "calendar.read", "calendar.write", "drive.read"] as never };
const ACCOUNT_TOOLS = ["search_email", "read_email", "send_email", "read_calendar", "add_event", "list_todos", "add_todo", "find_contact", "search_drive", "read_drive"];
const job = (p: { jobs: Job[] }, id: string) => p.jobs.find((j) => j.id === id)!;
const home = (j: Job, id: string) => j.homes.find((h) => h.id === id)!;

test("a Mac with nothing connected: the apps are found, and what Enio can do with each is what was seen to work", () => {
  const p = machineProfile(mac());
  assert.deepEqual(p.system, { platform: "macos-arm64", label: "macOS (Apple Silicon)", version: "macOS 26.1" });
  assert.deepEqual(p.jobs.map((j) => j.id), ["notes", "calendar", "todos", "alarms", "mail", "contacts", "files", "browser", "editor", "screen", "shortcuts"]);

  // Shortcuts is read from its pack: what was seen to work is said plainly,
  // and running one, which nobody has seen, says so.
  assert.deepEqual(home(job(p, "shortcuts"), "shortcuts-app").can, [
    "list your shortcuts by name",
    "run one of your shortcuts by name, as a plan you approve (not yet checked to work)",
  ]);
  assert.equal(home(job(p, "shortcuts"), "shortcuts-app").pack, "shortcuts");
  // With no pack for it there is no row, and nothing is claimed.
  assert.ok(!machineProfile(mac({ packs: [REMINDERS] })).jobs.some((j) => j.id === "shortcuts"));

  // Two homes for a note, and the question that follows from there being two.
  const notes = job(p, "notes");
  assert.deepEqual(notes.homes.map((h) => [h.id, h.found]), [["enio-notes", true], ["notes-app", true]]);
  assert.match(home(notes, "notes-app").can.join("|"), /^read the titles of recent notes\|write a note, as a plan you approve \(the model writes the steps by guessing/);
  assert.equal(notes.unsaid, "Asked for a note with no place said, Enio asks which: its own notes or the Notes app.");

  // The Calendar app is read for today only, and the page says so.
  const calendar = job(p, "calendar");
  assert.equal(home(calendar, "calendar-app").can[0], "read today's events, from the first calendar only");
  assert.match(home(calendar, "calendar-app").can[1]!, /^add an event, as a plan you approve \(the model writes the steps by guessing at the window, and they often fail\)$/);
  // The account that is not there is said, with where to add it.
  assert.deepEqual(home(calendar, "account-calendar reading"), {
    id: "account-calendar reading",
    name: "A connected Google account",
    kind: "account",
    found: false,
    can: [],
    needs: "None is connected. Connect one under Connections.",
  });
  assert.equal(calendar.unsaid, "A change with no place said becomes a plan in the Calendar app.");

  // A reminder is compiled by Enio, so it is not called a guess.
  assert.deepEqual(home(job(p, "todos"), "reminders-app").can, ["read open reminders, sorted by the day each is due", "set a reminder, as a plan you approve"]);
  // Found, and nothing Enio can do with it: said, not left out.
  assert.deepEqual(home(job(p, "contacts"), "contacts-app"), { id: "contacts-app", name: "Contacts app", kind: "app", found: true, can: [], needs: "Enio cannot use it yet." });
  // The person's browsers are opened and never read.
  const browser = job(p, "browser");
  assert.deepEqual(browser.homes.map((h) => h.id), ["enio-browser", "safari", "chrome"]);
  assert.deepEqual(home(browser, "safari").can, ["open it"]);
  assert.equal(home(browser, "safari").needs, "Enio never reads your own browser or its logins.");
  assert.equal(home(browser, "enio-browser").needs, "Clicking and typing on pages is off (ENIO_BROWSER_ACT).");
  assert.equal(job(p, "mail").unsaid, "Enio writes a message and you send it. Sending is switched off on this computer.");
});

test("desktop control off: the apps are read, nothing is proposed, and a note has one home", () => {
  const p = machineProfile(mac({ desktopControl: false, tools: new Set(["mac_recipe", "open_app", "read_file", "web_fetch"]) }));
  assert.equal(p.desktopControl, false);
  const notes = job(p, "notes");
  assert.deepEqual(home(notes, "notes-app").can, ["read the titles of recent notes"]);
  assert.equal(home(notes, "notes-app").needs, "Desktop control is off, so Enio cannot propose changes here.");
  assert.equal(notes.unsaid, "A note with no place said goes to Enio's own notes.");
  assert.equal(job(p, "calendar").unsaid, "Nothing here can change a calendar.");
  assert.equal(home(job(p, "screen"), "screen").needs, "Desktop control is off, so Enio cannot look at the screen.");
  // Listing is a reading and stays; running one is a plan, and is gone.
  assert.deepEqual(home(job(p, "shortcuts"), "shortcuts-app").can, ["list your shortcuts by name"]);
  assert.equal(home(job(p, "shortcuts"), "shortcuts-app").needs, "Desktop control is off, so Enio cannot propose changes here.");
  // No page-driving browser: said, with what is still done.
  assert.equal(home(job(p, "browser"), "enio-browser").needs, "The page-driving browser is not installed, so pages are fetched and read only.");
});

test("an account connected by Google sign-in: every line says it is unchecked, and contacts are not claimed", () => {
  // Nothing on this route has been run against Google, and a `can` is
  // worded for what was measured. Contacts are not done by sign-in at all.
  const tools = new Set([...mac().tools, ...ACCOUNT_TOOLS.filter((t) => t !== "find_contact")]);
  const p = machineProfile(mac({ accounts: [{ ...SAM, signIn: { todos: true, addTodo: true } }], tools }));
  const unchecked = " (not yet checked to work)";
  assert.deepEqual(home(job(p, "calendar"), "account-sam@example.com").can, [`read the days ahead${unchecked}`, `add an event, with a Meet link when asked${unchecked}`]);
  assert.deepEqual(home(job(p, "mail"), "account-sam@example.com").can, [`read and search mail${unchecked}`, `write a message for you to send${unchecked}`]);
  assert.deepEqual(home(job(p, "todos"), "account-sam@example.com").can, [`read open todos (Google Tasks)${unchecked}`, `add a todo${unchecked}`]);
  assert.deepEqual(home(job(p, "contacts"), "account-sam@example.com"), {
    id: "account-sam@example.com",
    name: "Your account (sam@example.com)",
    kind: "account",
    found: true,
    can: [],
    needs: "Contacts are not read through a Google sign-in. An account connected with the script can.",
  });
  // A sign-in from before the calendar tick asked for todos.
  const older = machineProfile(mac({ accounts: [{ ...SAM, signIn: { todos: false, addTodo: false } }], tools }));
  assert.deepEqual(home(job(older, "todos"), "account-sam@example.com").can, []);
  assert.equal(home(job(older, "todos"), "account-sam@example.com").needs, "Signed in without permission for todos. Connect it again in Connections with the calendar ticked.");
  // Reading without adding: the permission to read was given, to add was not.
  const reads = machineProfile(mac({ accounts: [{ ...SAM, signIn: { todos: true, addTodo: false } }], tools }));
  assert.deepEqual(home(job(reads, "todos"), "account-sam@example.com").can, [`read open todos (Google Tasks)${unchecked}`]);
  assert.equal(home(job(reads, "todos"), "account-sam@example.com").needs, "Connected without calendar changes: it cannot add todos.");
});

test("a connected account: each row says what its grants allow, and where a change goes", () => {
  const p = machineProfile(mac({ accounts: [SAM], tools: new Set([...mac().tools, ...ACCOUNT_TOOLS]), mailFrom: "your account (sam@example.com)", emailSend: true }));
  const calendar = job(p, "calendar");
  assert.deepEqual(home(calendar, "account-sam@example.com"), {
    id: "account-sam@example.com",
    name: "Your account (sam@example.com)",
    kind: "account",
    found: true,
    can: ["read the days ahead", "add an event, with a Meet link when asked"],
    needs: null,
  });
  // The account comes first and is where a change goes; the app is still there.
  assert.deepEqual(calendar.homes.map((h) => h.id), ["account-sam@example.com", "calendar-app"]);
  assert.equal(calendar.unsaid, "A change with no place said goes to Your account (sam@example.com).");
  assert.deepEqual(home(job(p, "todos"), "account-sam@example.com").can, ["read open todos (Google Tasks)", "add a todo"]);
  assert.deepEqual(home(job(p, "mail"), "account-sam@example.com").can, ["read and search mail", "write a message for you to send"]);
  assert.equal(job(p, "mail").unsaid, "Mail is read from your account (sam@example.com) unless you name another. Enio writes a message and you send it. Sending is switched on on this computer.");
  assert.deepEqual(home(job(p, "contacts"), "account-sam@example.com").can, ["look up a person's address or number"]);
  assert.deepEqual(home(job(p, "files"), "account-sam@example.com").can, ["find and read Docs, Slides and Sheets in Drive"]);

  // Read-only, Enio's own, and one with a label: named as they are spoken of.
  const mixed = machineProfile(
    mac({
      accounts: [
        { email: "ro@example.com", owner: "user", label: "work", grants: ["mail.read", "calendar.read"] as never },
        { email: "enio@example.com", owner: "agent", label: "", grants: ["mail.read"] as never },
      ],
      tools: new Set([...mac().tools, ...ACCOUNT_TOOLS]),
    }),
  );
  const work = home(job(mixed, "calendar"), "account-ro@example.com");
  assert.equal(work.name, "Your account work (ro@example.com)");
  assert.deepEqual(work.can, ["read the days ahead"]);
  assert.equal(work.needs, "Connected to read only: it cannot add events.");
  assert.equal(home(job(mixed, "mail"), "account-enio@example.com").name, "Enio's own account (enio@example.com)");
  assert.equal(home(job(mixed, "mail"), "account-ro@example.com").needs, "Connected to read only: no message can be sent from it.");
  // An account that reads mail and was given no calendar is not a calendar home.
  assert.ok(!job(mixed, "calendar").homes.some((h) => h.id === "account-enio@example.com"));
  // With read-only accounts a change still has only the app to go to.
  assert.equal(job(mixed, "calendar").unsaid, "A change with no place said becomes a plan in the Calendar app.");
  // Drive was given to neither: one row saying what to change.
  assert.equal(home(job(mixed, "files"), "account-Drive reading").needs, "No connected account was given Drive reading. Change what it allows under Connections.");

  // Connected after the agent started: the tools are not there yet.
  const fresh = machineProfile(mac({ accounts: [SAM] }));
  assert.deepEqual(home(job(fresh, "calendar"), "account-sam@example.com").can, []);
  assert.equal(home(job(fresh, "calendar"), "account-sam@example.com").needs, "Connected since Enio started: restart Enio to use it.");
});

test("Linux: the same jobs with its own apps, and no claim Enio can use them", () => {
  const p = machineProfile(
    mac({ platform: "linux", version: "Ubuntu 24.04.1 LTS", apps: new Set(["mail-app", "firefox"]), desktopControl: false, tools: new Set(["read_file", "write_file", "run_command", "web_search", "web_fetch", "library_search"]) }),
  );
  assert.deepEqual(p.system, { platform: "linux", label: "Linux", version: "Ubuntu 24.04.1 LTS" });
  // No Shortcuts, no Spotlight, no Notes or Reminders app: those are not Linux things.
  assert.ok(!p.jobs.some((j) => j.id === "shortcuts"));
  assert.deepEqual(job(p, "notes").homes.map((h) => h.id), ["enio-notes"]);
  assert.ok(!job(p, "files").homes.some((h) => h.id === "spotlight"));
  assert.deepEqual(home(job(p, "mail"), "mail-app"), { id: "mail-app", name: "Mail app", kind: "app", found: true, can: [], needs: "Enio cannot use it yet." });
  // Looked for and not there.
  assert.deepEqual(home(job(p, "calendar"), "calendar-app"), { id: "calendar-app", name: "Calendar app", kind: "app", found: false, can: [], needs: null });
  assert.deepEqual(job(p, "browser").homes.map((h) => [h.id, h.can.join()]), [["enio-browser", "search the web,open and read pages"], ["firefox", ""]]);
  assert.equal(home(job(p, "screen"), "screen").needs, "Enio cannot use it yet.");
  // What works anywhere still works.
  assert.deepEqual(home(job(p, "files"), "project-folders").can, ["read and search files", "write and change files", "run commands in them"]);
});

test("the facts are read from files and folders, with nothing started and nothing asked of the system", () => {
  const plist = `<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>26.1</string>\n</dict>`;
  const none = { appDirs: [], pathDirs: [], exists: () => false, read: () => null };
  assert.equal(systemVersion("macos-arm64", { ...none, read: (p) => (p.endsWith("SystemVersion.plist") ? plist : null) }), "macOS 26.1");
  assert.equal(systemVersion("linux", { ...none, read: (p) => (p === "/etc/os-release" ? 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n' : null) }), "Ubuntu 24.04.1 LTS");
  assert.equal(systemVersion("macos-arm64", none), null);
  assert.equal(systemVersion("windows", none), null);

  // Apps are bundles in the three folders macOS keeps them in.
  const seen: string[] = [];
  const facts = gatherFacts(
    { all: [{ name: "read_file" }], byName: new Map(), dropped: [] } as never,
    {
      appDirs: ["/System/Applications", "/Applications"],
      pathDirs: ["/usr/bin"],
      exists: (p) => {
        seen.push(p);
        return p === "/System/Applications/Notes.app" || p === "/Applications/Firefox.app" || p === "/usr/bin/thunderbird";
      },
      read: () => null,
    },
  );
  if (process.platform === "darwin") {
    assert.deepEqual([...facts.apps].sort(), ["firefox", "notes-app"]);
    assert.ok(seen.every((p) => p.endsWith(".app")), "on a Mac only bundles are looked for");
  } else if (process.platform === "linux") {
    assert.deepEqual([...facts.apps], ["mail-app"]);
  }
  assert.deepEqual([...facts.tools], ["read_file"]);
  assert.equal(facts.desktopControl, false);
});

test("the profile reads the same in a terminal", () => {
  const text = describeMachine(machineProfile(mac()));
  const lines = text.split("\n");
  assert.equal(lines[0], "macOS 26.1 · macOS (Apple Silicon)");
  assert.equal(lines[1], "Desktop control is on. Saved scripts always ask before they run.");
  assert.match(text, /\nCalendar\n  A connected Google account: not here\n    None is connected\. Connect one under Connections\.\n  Calendar app: read today's events, from the first calendar only; add an event, as a plan you approve/);
  assert.match(text, /\n  Contacts app: found\n    Enio cannot use it yet\.\n/);
  assert.match(text, /\nCode editor\n  nothing found\n  No code editor was found\. Files open with the system's default app\.\n/);
  // No permission was checked, and the page does not pretend one was.
  assert.equal(lines.at(-1), "Enio has not checked whether the system lets it into these apps: the first use of each one asks.");
});
