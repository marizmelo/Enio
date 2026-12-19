import { config } from "./config.js";
import { desktopEnabled } from "./tools/desktop.js";
import { loadSkills } from "./skills.js";
import { SPECIALISTS } from "./specialists.js";
import { KEEPER } from "./apps/keeper.js";
import { appsThatRun } from "./apps/owner.js";
import type { Registry } from "./tools/index.js";

/**
 * Abilities: the launcher's closed list of things Enio can do, named the way
 * a person thinks of them rather than the way the code is organised.
 *
 * An ability is user-side routing. The router is the harness's guess about
 * what a message wants; a tile the user picks removes the guess entirely --
 * it pins the specialist (and optionally a skill) through the same
 * `/skill @specialist` grammar the composer already parses, and it names the
 * expected outcome before the turn runs. Accuracy comes from the narrowing,
 * exactly as it does everywhere else in this codebase.
 *
 * The list is closed for the same reason every list here is closed: the
 * pipeline composer chooses abilities by id, and a 4B model choosing from a
 * short enum is reliable where a model inventing capabilities is not.
 *
 * Availability is *derived*, never stored. The registry is already the truth
 * about configuration -- an unconfigured mailer withholds `send_email`
 * entirely -- so a tile is "available" exactly when its tools exist. The
 * philosophy for the model is to withhold dead-end tools; the philosophy for
 * the *user* is the opposite: show the tile greyed with the setup path,
 * because a person can act on "configure SMTP" where a model can only fail.
 */

export const PORT_TYPES = [
  "text",
  "file",
  "document",
  "image",
  "email_draft",
  "url",
  "plan",
] as const;
export type PortType = (typeof PORT_TYPES)[number];

export type Availability = "available" | "setup" | "future";

/**
 * What an ability is for, as a person would sort it. The editor's list of
 * steps is grouped by these: flat, it was nineteen rows in the order they
 * happened to be written, and the one wanted was found by reading them all.
 * Closed and ordered, so the window draws the groups without knowing them.
 */
export const ABILITY_CATEGORIES = [
  { id: "think", title: "Think" },
  { id: "find", title: "Find" },
  { id: "make", title: "Make" },
  { id: "mail", title: "Mail and calendar" },
  { id: "computer", title: "This computer" },
  { id: "remember", title: "Remember" },
  { id: "apps", title: "Your apps" },
] as const;
export type AbilityCategory = (typeof ABILITY_CATEGORIES)[number]["id"];

export interface AbilitySetup {
  summary: string;
  steps: string[];
  /** Repo-relative docs path, opened via the docs site / GitHub. */
  docs: string;
}

/**
 * What a step of an ability has to call to have done its work.
 *
 * The executor called a step finished when its turn returned, and a turn
 * returns whatever the agent did. Every step run alone on the model
 * (DECISIONS.md, November 2026): asked to add an event, the calendar step
 * read the calendar and ended on "would you like to confirm?"; the mail
 * step wrote a send out as a sentence; the Code step said it had no access
 * to a project it never opened. Each was a green step. The reply has too
 * many shapes to judge, so the step is judged on the other side, as the
 * operator is in a conversation: these are the tools that are this step's
 * work, and a step that reached none of them did not do it.
 *
 * `when` is a closed name the executor reads off the step's own words
 * (stepWork in pipelines.ts): a calendar step that asks what is on this
 * week is done by a reading, one that says "add lunch with Ana" is not.
 */
export interface StepWork {
  when: "always" | "asked" | "message" | "addition" | "change" | "opening" | "not-opening" | "told" | "not-told";
  tools: string[];
  /** What is true when none of them ran, as the failure says it. */
  undone: string;
}

/**
 * Tools a step of an ability is not given.
 *
 * "Run my project's tests and explain any failure" rewrote package.json and
 * then edited the test until it passed. Nothing in the step asked for a
 * change, and a line in the prompt does not hold at this size, so a step
 * that asks only to be told something is not handed the tools that write.
 */
/**
 * The step that is in one of the person's own apps (apps/). Named here
 * because the executor treats it apart from every other: it is the one
 * step that has a place, the app it is in, and the one step an app's own
 * automation may hold beside a plain instruction (APP_SCOPE in
 * pipelines.ts).
 */
export const APP_STEP = "app";

/**
 * The app steps a person picks by what they do, where APP_STEP reads it
 * off the step's words. Each is one thing an app can do: draw one of its
 * views, find rows, add one, change one, delete one, and run what the app
 * does by itself. The kind is the person's choice from a closed list, so
 * nothing about a step of these is guessed from its wording: an Add step
 * is handed the one tool that fills in a new row, and so on.
 *
 * Three ask no model at all (HARNESS_STEPS). Which view to draw is a menu
 * on the step and drawing it is a query the harness runs; which row to
 * delete is a name the step's own words write out; and running what an
 * app does is that automation's steps, run here in order.
 *
 * The composer is offered none of them (composerHidden): to a classifier
 * six near-identical steps are one step it picks among at random, and
 * APP_STEP is the one it is shown.
 */
export const APP_VIEW = "app-view";
export const APP_FIND = "app-find";
export const APP_ADD = "app-add";
export const APP_CHANGE = "app-change";
export const APP_DELETE = "app-delete";
export const APP_RUN = "app-run";

/** The steps that are in an app: each has `app` on its node, and is what
 *  an app's own automation may hold beside a plain instruction. */
export const IN_APP_STEPS: readonly string[] = [APP_STEP, APP_VIEW, APP_FIND, APP_ADD, APP_CHANGE, APP_DELETE];
/** The steps that name an app at all: those, and the one that runs what an
 *  app does, which is not in the app and is no part of an app's own. */
export const APP_NAMING_STEPS: readonly string[] = [...IN_APP_STEPS, APP_RUN];
/**
 * The step in an app on this computer (Notes, Safari, Music): what it
 * runs is a script written for its task in the editor, read and tried
 * there by a person, and run as it is from then on (computer-step.ts).
 * Named here because the executor runs it with no model asked, and the
 * node carries what no other step does: the app by its name on disk and
 * the scripts themselves.
 */
export const COMPUTER_STEP = "computer-app";
/**
 * The one step that reads what memory holds. No other step of an
 * automation is shown memory or handed the tool that searches it (the
 * owner's rule, 19 December 2026, after a daily briefing led with facts
 * kept weeks before), so a flow that wants something remembered says so
 * with this step, whose words are what to look for. The harness does the
 * looking: no model is asked.
 */
export const MEMORY_STEP = "search-memory";

/** The steps the harness does itself, with no model asked. */
export const HARNESS_STEPS: readonly string[] = [APP_VIEW, APP_DELETE, APP_RUN, COMPUTER_STEP];

export interface StepWithholds {
  when: "always" | "no-change-asked" | "no-open-asked" | "told" | "not-told";
  tools: string[];
}

export interface Ability {
  /** Closed-list id; what the pipeline composer's enum is built from. */
  id: string;
  title: string;
  category: AbilityCategory;
  description: string;
  /** A lucide icon name; the client maps names to components statically. */
  icon: string;
  specialist: string;
  /** Skill pinned alongside the specialist, when installed. */
  skill?: string;
  /** Composer prefill; "___" is where the user's own words go. */
  promptTemplate: string;
  /** Three worked openings, shown when the tile is picked. Each fills the
   *  template's slot, so what a click produces is exactly what typing it
   *  would have -- suggestions are slot-fillers, not a second grammar. */
  suggestions?: string[];
  inputs: PortType[];
  outputs: PortType[];
  /** Every one of these must be in the live registry to count as available. */
  requiredTools?: string[];
  requiredFlag?: "browserAct" | "desktopEnabled";
  /** An MCP server name that must be connected (prefix match). */
  requiredServer?: string;
  /** Not buildable yet at all -- the tile is a signpost. */
  future?: boolean;
  /** Real ability, but not a launcher tile -- it exists for the pipeline
   *  canvas and composer (e.g. a bare instruction step). */
  launcherHidden?: boolean;
  /** Not offered to the composer: a step a person picks from the palette
   *  (the app steps, above). */
  composerHidden?: boolean;
  /** Not on the Automations editor's list of steps to add. A step of this
   *  kind already on a canvas is drawn and run as before. */
  paletteHidden?: boolean;
  /** Needs an app that does something by itself (APP_RUN). */
  requiresAppThatRuns?: boolean;
  setup?: AbilitySetup;
  /** As an automation step: what it must call to count as done. Absent for
   *  a step whose reply is its work (a bare prompt, a hand-off the harness
   *  writes from the reply). */
  work?: StepWork[];
  /** As an automation step: tools it is not given. More than one entry
   *  when what is withheld depends on what the step's words ask. */
  withholds?: StepWithholds | StepWithholds[];
}

export const ABILITIES: Ability[] = [
  {
    // A pipeline step that is nothing but an instruction: shape, summarize
    // or decide from what flowed in. Hidden from the launcher (there it
    // would just be Chat again) but first-class on the canvas -- it is what
    // lets a flow say "and now do THIS with the results" between two
    // tool-bearing steps.
    // "Summarize" since December 2026, when the step got a setting for
    // which model does it (PipelineNode.model). The id and the description
    // are as they were: the id is in every saved automation, and the
    // description is the line the composer reads beside it, which nobody
    // has replayed with other words.
    id: "prompt",
    title: "Summarize",
    category: "think",
    description: "A plain instruction — shape, summarize or decide from what the previous steps produced.",
    icon: "pencil-line",
    specialist: "generalist",
    promptTemplate: "___",
    inputs: ["text", "document", "image"],
    outputs: ["text"],
    launcherHidden: true,
  },
  {
    id: "chat",
    title: "Chat",
    category: "think",
    description: "Talk it through — questions, reasoning, writing.",
    icon: "message-circle",
    specialist: "generalist",
    promptTemplate: "___",
    suggestions: [
      "What tools do you have available right now?",
      "Summarise what you know about me so far.",
      "Help me think through a decision I'm weighing.",
    ],
    inputs: ["text"],
    outputs: ["text"],
  },
  {
    id: "web-search",
    title: "Web search",
    category: "find",
    description: "Search the web and read pages for current answers.",
    icon: "globe",
    specialist: "researcher",
    promptTemplate: "@researcher Search the web for ___",
    suggestions: [
      "the latest news about AI models that run locally",
      "what changed in the newest macOS update",
      "reviews before I buy a standing desk",
    ],
    inputs: ["text"],
    outputs: ["text", "url"],
    requiredTools: ["web_search"],
    work: [{ when: "always", tools: ["web_search", "web_fetch", "web_fetch_rendered", "browse"], undone: "nothing was looked up" }],
    setup: {
      summary: "Web search needs a search backend.",
      steps: ["Check docs/browsing.md for the search configuration."],
      docs: "docs/browsing.md",
    },
  },
  {
    id: "develop-app",
    // "Code" is the word people arrive with; "Develop an app" described one
    // errand this tile does and undersold the rest of it -- reading a repo,
    // fixing a file, running the tests, serving a page to look at. The id
    // stays: saved pipelines reference abilities by id, and renaming one
    // would break every graph that used it.
    title: "Code",
    category: "make",
    description: "Read, write, run and test code in your project folders.",
    icon: "code",
    specialist: "coder",
    skill: "delegate-coding",
    promptTemplate: "@coder ___",
    suggestions: [
      "Read my project and describe how it is structured",
      "Run my project's tests and explain any failure",
      "Serve this page locally so I can look at it",
    ],
    inputs: ["text", "file"],
    outputs: ["file", "text"],
    requiredTools: ["run_command"],
    // "asked", not "always": a Code step may be handed the step before it
    // and asked what it means, which needs no file.
    work: [
      {
        when: "asked",
        tools: ["read_file", "search_code", "run_command", "write_file", "edit_file"],
        undone: "nothing in the project was read, written or run",
      },
      // "Fix the failing test in my project" searched for the words
      // "failing test", found none, and asked which test was meant.
      { when: "change", tools: ["write_file", "edit_file"], undone: "nothing in the project was changed" },
    ],
    withholds: { when: "no-change-asked", tools: ["write_file", "edit_file"] },
  },
  {
    // The id stays "control-mac" -- saved pipelines and composer examples
    // store ability ids, so renaming it would orphan them. The title is what
    // people read, and the capability is about the computer, not the brand.
    id: "control-mac",
    title: "Control my computer",
    category: "computer",
    description: "Propose app automations you approve before anything runs.",
    icon: "app-window",
    specialist: "operator",
    promptTemplate: "@operator ___",
    // Each of these is something this agent was seen to do. The two they
    // replace were not: "Add lunch with Ana to my calendar" was a guess at
    // the Calendar window ("click Create Event") that failed when run, and
    // "this week" is a reading the recipe does not have -- it reads today.
    suggestions: [
      "Create a note with my grocery list",
      "Set a reminder to call Tom at 5pm",
      "What is on my calendar today?",
    ],
    inputs: ["text"],
    outputs: ["plan", "text"],
    requiredTools: ["propose_plan"],
    // Opening an app is this step's work only when the step asks for one
    // to be opened. "Create a note with my grocery list" opened Notes and
    // ended on "I did not manage to write the steps": a green step, and an
    // app on screen nobody asked for. So it is not handed open_app either.
    work: [
      { when: "opening", tools: ["open_app"], undone: "no app was opened" },
      {
        when: "not-opening",
        tools: ["mac_recipe", "propose_plan", "take_screenshot"],
        undone: "nothing on this computer was read, and no saved script was run",
      },
    ],
    withholds: { when: "no-open-asked", tools: ["open_app"] },
    requiredFlag: "desktopEnabled",
    setup: {
      summary: "Desktop control is off until you opt in.",
      steps: [
        "Click Enable desktop control below (or set ENIO_DESKTOP=1).",
        "macOS will still ask for Automation access per app.",
      ],
      docs: "docs/mac-control.md",
    },
  },
  {
    // An app on this computer, picked from what is installed, and a task in
    // it. Its agent writes a script for the task in the editor, where the
    // person reads it, can change it, and tries it; a run then runs that
    // script as it stands, with no model asked, and only once it has run
    // all the way through when tried (computer-step.ts). A plan the model
    // composes during a run would have nobody to approve it, which is why
    // "Control my computer" fails a step that writes one; here the writing
    // happens where somebody is. The owner chose this over a run that
    // waits for an approval (December 2026, DECISIONS.md).
    // Not a launcher tile (in a conversation the operator does this) and
    // not offered to the composer, which writes words and never a script.
    id: COMPUTER_STEP,
    title: "Use a computer app",
    category: "computer",
    description: "Pick an app on this computer and say what to do in it. Enio writes the script, you try it once, and every run does exactly that.",
    icon: "mouse-pointer-click",
    specialist: "operator",
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["propose_plan"],
    requiredFlag: "desktopEnabled",
    launcherHidden: true,
    composerHidden: true,
    setup: {
      summary: "Desktop control is off until you opt in.",
      steps: [
        "Click Enable desktop control below (or set ENIO_DESKTOP=1).",
        "macOS will still ask for Automation access per app.",
      ],
      docs: "docs/mac-control.md",
    },
  },
  {
    id: "file-search",
    // Three tiles say "find" and the old titles did not say what separates
    // them, which is the only thing a person needs at the moment of choosing:
    // WHERE each looks and WHAT it matches. This one looks inside the files
    // enio has been given, and matches their text. Its old suggestions made
    // it worse -- they promised personal documents ("where my resume drafts
    // are saved") from a tool that searches project folders, so the tile
    // failed exactly the people its name attracted.
    title: "Search my project",
    category: "find",
    description: "Look inside the files in your project folders — by exact text or file name.",
    icon: "file-search",
    specialist: "coder",
    promptTemplate: "@coder Search my files for ___",
    suggestions: [
      "every file that mentions the API key",
      "where the login form is defined",
      "the TODO comments left in this project",
    ],
    inputs: ["text"],
    outputs: ["text", "file"],
    requiredTools: ["search_code"],
    work: [{ when: "always", tools: ["search_code", "read_file", "run_command"], undone: "the project's files were not searched" }],
    // A search is a reading whatever its words are.
    withholds: { when: "always", tools: ["write_file", "edit_file"] },
  },
  {
    // Whole-computer by NAME, where file-search is workspace by content —
    // different question, different specialist, different blast radius
    // (the librarian has no web and no shell beside a found filename).
    id: "find-file",
    // The widest reach and the shallowest read: anywhere on the Mac, by name
    // only. Named for the matching rule rather than the place, because
    // "on my computer" was true of every other tile here too.
    title: "Find a file by name",
    category: "find",
    description: "Locate any file or folder on this Mac with Spotlight. Paths only — nothing is read.",
    icon: "file-search",
    specialist: "librarian",
    promptTemplate: "@librarian Where is ___ on my computer?",
    suggestions: [
      "my tax return pdf",
      "the presentation from March",
      "a folder called invoices",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_file"],
    work: [{ when: "always", tools: ["find_file"], undone: "no file was looked for" }],
  },
  {
    id: "library",
    title: "My library",
    category: "find",
    // The third "find": saved documents, matched by MEANING rather than by
    // text or name. Left titled for the place because that is what
    // distinguishes it -- the library is a collection you put things into.
    description:
      "Ask your saved documents — and what enio wrote for you — by meaning, cited by file.",
    icon: "library",
    specialist: "librarian",
    promptTemplate: "@librarian Search my library for ___",
    suggestions: [
      "the paper about context windows",
      "my apartment lease terms",
      "notes from the January planning doc",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["library_search"],
    work: [{ when: "always", tools: ["library_search"], undone: "the library was not searched" }],
  },
  {
    id: "create-document",
    title: "Create document",
    category: "make",
    description: "Write a document and save it as a markdown file.",
    icon: "file-pen",
    specialist: "coder",
    promptTemplate: "@coder Write a document about ___ and save it as a markdown file.",
    suggestions: [
      "this week's project status, one page",
      "a checklist for onboarding someone new",
      "a meeting-notes template with action items",
    ],
    inputs: ["text", "document"],
    outputs: ["document", "file"],
    requiredTools: ["write_file"],
    work: [{ when: "always", tools: ["write_file", "edit_file"], undone: "no document was saved" }],
  },
  {
    // The id and skill keep the old name -- saved pipelines store ids, and
    // the skill folder is on users' disks. The title says "cloud" because
    // once a LOCAL upgrade is also on offer (the escalation menu under
    // replies), "bigger model" stopped naming which direction the data goes
    // -- and that direction is the fact that matters.
    id: "ask-bigger-model",
    title: "Ask a cloud AI",
    category: "think",
    description:
      "Package a complete prompt for Claude, ChatGPT, Codex or Gemini. Nothing leaves until you paste it.",
    // The honest half of running a small model: the long tail it cannot do
    // is real, and the graceful answer is packaging, not pretending. The
    // handoff file carries everything the frontier model cannot see from
    // here -- and nothing calls any cloud API; pasting is the user's act,
    // which is the whole privacy story.
    icon: "arrow-up-right",
    specialist: "coder",
    skill: "ask-bigger-model",
    promptTemplate: "/ask-bigger-model @coder ___",
    suggestions: [
      "write a 5,000-word strategy memo from my notes",
      "design the architecture for my app idea in depth",
      "rework my resume with detailed feedback on every section",
    ],
    inputs: ["text", "document"],
    outputs: ["document"],
    requiredTools: ["write_file"],
    // Off the editor's list of steps since Summarize can be answered by a
    // cloud model itself: two steps that both said "a bigger model" were
    // one too many there. Still a tile in a conversation, still a step of
    // the automations that hold it, and still what the composer may draft.
    paletteHidden: true,
  },
  {
    // One tile for the whole capability. Read and Send were separate tiles,
    // which made mail read as two half-features needing two setups -- when
    // the person's question is just "can Enio do my email". The id stays
    // read-email: saved pipelines reference ability ids.
    id: "read-email",
    title: "Email",
    category: "mail",
    description: "Read, search and send mail.",
    icon: "inbox",
    specialist: "mail",
    promptTemplate: "@mail ___",
    suggestions: [
      "Did anything important arrive today?",
      "Find the last email from my accountant",
      "Send Ana a note that the draft is ready",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["search_email"],
    // The narrower one first: the first that is not done is what the step
    // is told on its second run, and what its failure says.
    work: [
      { when: "message", tools: ["send_email"], undone: "no message was written" },
      {
        when: "always",
        tools: ["search_email", "read_email", "send_email", "search_drive", "read_drive"],
        undone: "the mailbox was not read",
      },
    ],
    setup: {
      summary: "Email works through any one of three routes.",
      steps: [
        "Google account: connect one in Connections (the plug in the status bar) — the script route needs no Google Cloud setup.",
        "Mail app on this computer: nothing to set up. Ask in chat and Enio reads what Mail shows, through the app itself; macOS asks for permission the first time.",
        "Any provider by hand: set ENIO_IMAP_* to read and ENIO_SMTP_* to send, then restart.",
      ],
      docs: "docs/accounts.md",
    },
  },
  {
    id: "calendar",
    title: "Calendar",
    category: "mail",
    description: "What's coming up, new events with Meet links, todos, contacts.",
    icon: "calendar",
    specialist: "planner",
    promptTemplate: "@planner ___",
    suggestions: [
      "What's on my calendar this week?",
      "Add lunch with Ana on Friday at noon, with a Meet link",
      "Add finish the deck to my todos for tomorrow",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["read_calendar"],
    work: [
      { when: "addition", tools: ["add_event", "add_todo"], undone: "nothing was added" },
      {
        when: "always",
        tools: ["read_calendar", "list_todos", "find_contact", "add_event", "add_todo"],
        undone: "the calendar and the todos were not read",
      },
    ],
    setup: {
      summary: "Calendar and todos come through a connected Google account.",
      steps: [
        "Connect a Google account in Connections (the plug in the status bar).",
        "Tick the calendar grants — reading, and changes if you want it adding things.",
        "The planner agent is always there; its calendar and todo tools arrive with the account, with no restart.",
      ],
      docs: "docs/accounts.md",
    },
  },
  {
    id: "send-email",
    // Folded into the Email tile above; kept as an ability because pipelines
    // pick abilities by id, and a graph that sends mail still needs this one.
    launcherHidden: true,
    title: "Send email",
    category: "mail",
    description: "Write an email for you to send.",
    icon: "send",
    specialist: "mail",
    promptTemplate: "@mail Send an email to ___",
    suggestions: [
      "my accountant asking for the Q3 documents",
      "the team with a summary of today's progress",
      "myself with a reminder about tomorrow's deadline",
    ],
    inputs: ["text", "document"],
    outputs: ["email_draft"],
    requiredTools: ["send_email"],
    work: [{ when: "always", tools: ["send_email"], undone: "no message was written" }],
    setup: {
      summary: "Sending mail needs SMTP configured.",
      steps: [
        "Set ENIO_SMTP_HOST, ENIO_SMTP_USER, ENIO_SMTP_PASS and ENIO_EMAIL_FROM.",
        "Enio writes the message and you send it. Sending works once it is turned on under Settings, This computer.",
      ],
      docs: "docs/configuration.md",
    },
  },
  {
    id: "screenshot",
    title: "Screenshot",
    category: "computer",
    description: "Capture the screen and read what's on it.",
    icon: "camera",
    specialist: "operator",
    promptTemplate: "@operator Take a screenshot ___",
    suggestions: [
      "of the whole screen and describe what's on it",
      "and read the error message in it",
      "and save it with today's date in the name",
    ],
    inputs: ["text"],
    outputs: ["image", "file"],
    requiredTools: ["take_screenshot"],
    work: [{ when: "always", tools: ["take_screenshot"], undone: "no screenshot was taken" }],
    requiredFlag: "desktopEnabled",
    setup: {
      summary: "Screenshots ride the desktop-control opt-in.",
      steps: [
        "Click Enable desktop control below (or set ENIO_DESKTOP=1).",
        "Grant Screen Recording when macOS asks.",
      ],
      docs: "docs/mac-control.md",
    },
  },
  {
    id: MEMORY_STEP,
    title: "Search memory",
    category: "remember",
    description: "Look in what Enio remembers for what the step says, and hand on what is found.",
    icon: "search",
    specialist: "librarian",
    promptTemplate: "@librarian Search memory for ___",
    suggestions: ["what I said about the offsite", "my sister's birthday", "the facts I kept about the lease"],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["recall"],
    // Not a tile: in a conversation memory is already beside the message.
    // Not the composer's: one more near neighbour of "My library" in a
    // list it was measured on, and nobody has measured it with this in.
    launcherHidden: true,
    composerHidden: true,
  },
  {
    id: "remember",
    title: "Remember",
    category: "remember",
    description: "Pin a fact so every future conversation knows it.",
    icon: "brain",
    specialist: "librarian",
    promptTemplate: "@librarian Remember that ___",
    suggestions: [
      "I prefer short, direct answers",
      "my team demo is every Thursday",
      "I'm preparing for a job change this year",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["remember"],
    work: [{ when: "always", tools: ["remember", "set_preference"], undone: "nothing was saved" }],
  },
  {
    id: "automate-house",
    title: "Automate my house",
    category: "computer",
    description: "Lights, scenes and sensors through Home Assistant.",
    icon: "house",
    specialist: "operator",
    promptTemplate: "@operator ___",
    suggestions: [
      "Turn off every light downstairs",
      "Set the living room to movie mode",
      "Which doors are open right now?",
    ],
    inputs: ["text"],
    outputs: ["text"],
    requiredServer: "home",
    setup: {
      summary: "Home automation arrives as a Home Assistant MCP server.",
      steps: [
        "Add a Home Assistant MCP server to ~/.enio/mcp.json (enio mcp-init writes a starter).",
        "Restart Enio; its tools attach to the operator.",
      ],
      docs: "docs/mcp.md",
    },
  },
  {
    id: "shopping",
    title: "Shopping",
    category: "find",
    description: "Research products and prices; act on sites you've logged into.",
    icon: "shopping-cart",
    specialist: "researcher",
    promptTemplate: "@researcher ___",
    suggestions: [
      "Find the best current price for AirPods Pro",
      "Compare robot vacuums under $400",
      "Is the Kindle Paperwhite cheaper anywhere this week?",
    ],
    inputs: ["text"],
    outputs: ["text", "url"],
    requiredTools: ["browse"],
    requiredFlag: "browserAct",
    setup: {
      summary: "Acting on shop pages is off until you opt in.",
      steps: [
        "Set ENIO_BROWSER_ACT=1 to allow clicking and typing on pages.",
        "Log in to shops with: enio login <url> — the password never passes through Enio.",
      ],
      docs: "docs/browsing.md",
    },
  },
  {
    // A step in one of the person's own apps. Its agent is the keeper,
    // rebuilt for the turn around the one app the step is in, so the step
    // reaches that app's things and what the app shares through `uses`,
    // and nothing else (pipelines.ts, "the two kinds of automation").
    // It is one of two steps, read off its own words (stepTellsApp): one
    // that asks the app something looks and is not handed what fills a
    // form in; one that tells it something fills a form in and is not
    // handed what looks, as in a conversation ("Told something, the keeper
    // cannot read"). The form a telling step fills in is saved by the
    // executor, which is the only thing that may (apps/step-write.ts).
    // Not a launcher tile: in a conversation an app is reached by the
    // harness's own lookup (app-pick.ts), and a tile would be a second way.
    id: APP_STEP,
    title: "Use an app",
    category: "apps",
    description: "Look in one of your own apps and say what is there, or add or change one row in it.",
    icon: "layout-grid",
    specialist: KEEPER,
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    work: [
      { when: "told", tools: ["add_record", "change_record"], undone: "nothing was filled in" },
      { when: "not-told", tools: ["show_view", "find_records"], undone: "the app was not looked in" },
    ],
    withholds: [
      { when: "told", tools: ["show_view", "find_records"] },
      { when: "not-told", tools: ["add_record", "change_record"] },
    ],
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    // The view is a menu on the step, and drawing it is the harness's:
    // the same query the app's own page runs, written out row by row. No
    // model is asked, so the step cannot open another view than the one
    // picked, or say what the view does not hold.
    id: APP_VIEW,
    title: "Show a view",
    category: "apps",
    description: "One of an app's views, as it is right now: the rows it lists, written out.",
    icon: "table",
    specialist: KEEPER,
    promptTemplate: "",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    composerHidden: true,
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    id: APP_FIND,
    title: "Find rows",
    category: "apps",
    description: "Look in an app for the rows the step describes, and say what is there.",
    icon: "search",
    specialist: KEEPER,
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    composerHidden: true,
    work: [{ when: "always", tools: ["show_view", "find_records"], undone: "the app was not looked in" }],
    withholds: { when: "always", tools: ["add_record", "change_record"] },
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    // The form the step fills in is saved by the executor, held to the
    // step's own words (apps/step-write.ts), and only a new row: one that
    // would change a row already there is a Change step's.
    id: APP_ADD,
    title: "Add a row",
    category: "apps",
    description: "Add one row to an app, from what the step says.",
    icon: "plus",
    specialist: KEEPER,
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    composerHidden: true,
    work: [{ when: "always", tools: ["add_record"], undone: "nothing was filled in" }],
    withholds: { when: "always", tools: ["show_view", "find_records", "change_record"] },
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    id: APP_CHANGE,
    title: "Change a row",
    category: "apps",
    description: "Change one row of an app that the step names, and only what the step says.",
    icon: "pencil",
    specialist: KEEPER,
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    composerHidden: true,
    work: [{ when: "always", tools: ["change_record"], undone: "nothing was filled in" }],
    withholds: { when: "always", tools: ["show_view", "find_records", "add_record"] },
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    // No model, and no tool: which row goes is the one whose name the
    // step's own words write out, looked up by the harness (pipelines.ts,
    // deleteNamedRow). A model shown two Anas picked one.
    id: APP_DELETE,
    title: "Delete a row",
    category: "apps",
    description: "Delete the one row of an app that the step names in full.",
    icon: "trash",
    specialist: KEEPER,
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["text"],
    requiredTools: ["find_records"],
    launcherHidden: true,
    composerHidden: true,
    setup: {
      summary: "Needs an app of your own that keeps something.",
      steps: ["Open Apps and add one that comes with Enio, or make one with New app.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    // What an app does by itself, run as a step of one of Enio's
    // automations: that automation's own steps, run here in order, each
    // with the reach it has in the app. Not a run started from a run
    // (inPipelineRun in pipelines.ts): nothing is handed from one model to
    // another, and what an app's automation may hold cannot hold this.
    id: APP_RUN,
    title: "Run an app",
    category: "apps",
    description: "Run the automation one of your apps owns, now, as a step of this one.",
    icon: "play",
    specialist: KEEPER,
    promptTemplate: "",
    inputs: ["text"],
    outputs: ["text"],
    launcherHidden: true,
    composerHidden: true,
    requiresAppThatRuns: true,
    setup: {
      summary: "Needs an app that does something by itself.",
      steps: ["Open Apps and make one with New app, saying what it should do and when.", "The step arrives with the app, with no restart."],
      docs: "docs/apps.md",
    },
  },
  {
    id: "create-image",
    title: "Create image",
    category: "make",
    description: "Generate images locally. Not built yet.",
    icon: "image",
    specialist: "generalist",
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["image"],
    future: true,
    setup: {
      summary: "Local image generation is on the roadmap, not in the build.",
      steps: ["Follow the repository for when a local MLX image model lands."],
      docs: "docs/README.md",
    },
  },
  {
    id: "create-video",
    title: "Create video",
    category: "make",
    description: "Generate video. Not built yet.",
    icon: "clapperboard",
    specialist: "generalist",
    promptTemplate: "___",
    inputs: ["text"],
    outputs: ["file"],
    future: true,
    setup: {
      summary: "Local video generation is beyond what this hardware class can do today.",
      steps: ["Follow the repository; this tile exists so the answer is honest."],
      docs: "docs/README.md",
    },
  },
];

export function getAbility(id: string): Ability | null {
  return ABILITIES.find((a) => a.id === id) ?? null;
}

/** Availability, derived per request against the live registry -- cheap, and
 *  it cannot go stale the way a stored flag would. */
export function abilityAvailability(
  ability: Ability,
  registry: Registry,
  servers: string[],
): Availability {
  if (ability.future) return "future";
  if (ability.requiredTools?.some((t) => !registry.byName.has(t))) return "setup";
  if (ability.requiredFlag === "browserAct" && !config.browserAct) return "setup";
  if (ability.requiredFlag === "desktopEnabled" && !desktopEnabled()) return "setup";
  if (
    ability.requiredServer &&
    !servers.some((s) => s.toLowerCase().startsWith(ability.requiredServer!))
  ) {
    return "setup";
  }
  if (ability.requiresAppThatRuns && appsThatRun().length === 0) return "setup";
  return "available";
}

/** The ability's skill, when it is actually installed -- pinning a missing
 *  skill would put an unresolvable /name into the composer. */
export function abilitySkill(ability: Ability): string | null {
  if (!ability.skill) return null;
  const { skills } = loadSkills();
  return skills.some((s) => s.name === ability.skill) ? ability.skill : null;
}

/** Ability ids the pipeline composer may choose from: available only. */
export function composableAbilityIds(registry: Registry, servers: string[]): string[] {
  return ABILITIES.filter(
    (a) => a.id !== "chat" && !a.composerHidden && abilityAvailability(a, registry, servers) === "available",
  ).map((a) => a.id);
}
