import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ABILITIES, ABILITY_CATEGORIES, COMPUTER_STEP, HARNESS_STEPS, PORT_TYPES, type Ability } from "./abilities.js";
import { KEEPER, KEEPER_TOOLS } from "./apps/keeper.js";
import { DESIGN_TYPES, DESIGN_TYPE_LABELS, TEMPLATES } from "./apps/design.js";
import { projectRoot } from "./config.js";
import { NOTICES, NOTIFIER } from "./notices.js";
import { loadPacks } from "./packs.js";
import { PANELS, PANEL_VIEWS } from "./panels.js";
import { SPECIALISTS } from "./specialists.js";
import { BUILTIN_TOOL_NAMES, BUILTIN_TRAITS } from "./tool-traits.js";

/**
 * The developer reference (docs/reference.md), written from the code.
 *
 * What Enio is made of was already said, each part in a closed table with
 * a test of its own: the agents, the tools, the steps of an automation, the
 * panels, the kinds of field. What was missing was one place to read them,
 * and a page written by hand beside them would have been a seventh list to
 * drift: the README held four false claims in one session before a test
 * read it against the code. So the page is an output. `npm run reference`
 * writes it, reference.test.ts fails when the file is not what this module
 * returns, and a row added to any of the tables below is a failing test
 * until the page is written again.
 *
 * Three parts cannot be read off a table, because the code has none: what
 * `GET /capabilities` answers, which paths the HTTP server takes, and how a
 * part is added. Each is a list here with a sentence per row, and the test
 * holds it to the sources in both directions: a key or a path with no row
 * fails, and so does a row for something that is gone. That is the rule
 * this module exists to keep: something added to Enio is added here in the
 * same change, or the build says so.
 *
 * What it cannot catch is a KIND of capability nothing lists yet. Then the
 * work is a new table in the code and a new section below, and CLAUDE.md
 * ("Adding a capability") says so, because no test can know what was never
 * written down.
 *
 * Nothing here is read from the machine: no registry is built, no app of
 * the person's is loaded, no switch is looked at. The page must come out
 * the same on every computer, or the test would pass on one and fail on
 * the next.
 */

/** What `GET /capabilities` answers, key by key. Held to src/server.ts. */
export const CAPABILITY_KEYS: Readonly<Record<string, string>> = {
  tools: "Every tool registered right now, built in or from an MCP server. A tool this machine withholds is absent.",
  skills: "The installed skills, by name and description.",
  agents: "The agents a message can go to: the built-in ones, the keeper once an app keeps records, and custom ones.",
  servers: "The MCP servers connected.",
  files: "Files in the workspace an @mention can name.",
  generated: "Which of those the open project made.",
  attachments: "Files attached to conversations, kept apart from the workspace's own.",
  voice: "Whether transcription and speech are available.",
  camera: "Whether a picture from the window's camera can be read, and whether a vision model is on this computer to describe one. Absent on an agent that would drop the picture unread.",
  avatar: "Whether a 3D head is installed and its form, which kind of face is shown (the 3D head or a photo face), and whether the face builder can open.",
  project: "The project open now, or null.",
  computerApps: "The apps on this computer that can open a file.",
  apps: "Enio's own apps that have been added.",
  memory: "Whether recall is searching by meaning or by keyword only.",
  abilityCategories: "The groups the steps of an automation are sorted into.",
  abilities: "Every step kind and launcher tile, each with whether it is available on this machine today.",
};

/** What each group of HTTP paths is for, by first path segment. Held to
 *  src/server.ts and src/routes/. */
export const ROUTE_AREAS: Readonly<Record<string, string>> = {
  ping: "Whether the agent is up. The one path that needs no token, and it says nothing else.",
  health: "Up, and how many tools are registered.",
  v1: "The OpenAI-shaped paths: a turn (/v1/chat/completions), the model list, transcription and speech.",
  capabilities: "The live inventory described above.",
  agents: "The agents, custom agents, and the skills pinned to one.",
  model: "Which model answers: reading it, switching, downloading and deleting one.",
  permissions: "Which macOS grants Enio holds.",
  recipes: "Scripts: the built-in ones and the ones a person saved.",
  machine: "What is on this computer, job by job.",
  packs: "The app packs and each one's switch.",
  alarms: "Enio's own alarms and timers: what is set, one set for a moment or from words, Cancel, and Stop for one that is ringing. The requests and answers are in docs/alarms.md.",
  automation: "Whether scripts marked safe may run without asking.",
  settings: "The desktop control switch.",
  camera: "The agent's part of the window's camera switch: what a picture is read as now, and the vision model started when the camera is turned on and stopped when it is turned off. It takes no picture; the camera is the window's.",
  screen: "Where Enio works: on the person's screen or on a hidden screen of its own, what is on the hidden one, and Bring here.",
  files: "Stored files: a list, a delete, and a picture's bytes for a client with no bridge to the disk.",
  sending: "Whether a person's Send works on this computer: the switch read, and set. Turning it on takes the main key; a device's key is refused. Nothing is sent from here.",
  devices: "Paired devices (a phone): the list, pairing one, removing one, and the address they are told. The main key only; a device's key is refused.",
  conversations: "Past conversations, their messages and attachments, and the account one uses.",
  projects: "Projects: making, changing, opening, attaching folders.",
  project: "The project open now, and closing it.",
  pipelines: "Automations: saving, drafting from words, revising, running, stopping, past runs, and writing and trying the scripts of a step in an app on this computer.",
  tasks: "Schedules, the machinery under an automation's schedule.",
  commands: "Shell commands still running in the background: a list and a stop.",
  mcp: "MCP servers. Every write rebuilds the tool registry.",
  accounts: "Connected accounts.",
  apps: "Enio's own apps: rows, forms waiting to be saved, drafts, changes, versions, what an app does by itself.",
  computer: "The apps on this computer that open a file, and the ones a step of an automation may be in.",
  assets: "What Enio made, each with the request that made it.",
  avatar: "The face: the 3D head's file, the photo faces a person made and their pictures, which one is shown, the face builder's page, and the prompts for a face's pictures with the press that has an image provider make one.",
  data: "A person's own data: what is here by group, an export of the ticked groups to a zip, the review of a zip, and a load from one. The main key only; a device's key is refused.",
  cloud: "Cloud models: whether a key is held (never the key), which model answers, a send a person pressed, and whether one answers the conversation.",
  handoffs: "Hand-offs to a bigger model.",
  teach: "A reply put to a bigger model: writing the file, and reading what the answer says about the turn.",
  lessons: "Train my model: the lessons and what is known of each on the model that is running, a practice conversation, a lesson made from a reply, and the check that asks Enio's own model. Under `/lessons/learn`, Learn how: what to offer under a reply that did nothing, the press that asks a cloud model how, and saving the plan that then ran.",
  library: "The library of the person's own documents.",
  meetings: "Meeting recordings.",
  memory: "What memory holds: facts, preferences, gaps, summaries, the graph.",
  notes: "Enio's notes.",
  outbox: "Messages written and waiting for a person to send.",
  personality: "Enio's manner.",
  plans: "Computer plans: the pending ones, testing a step, revising, approving, saving as a script.",
  skills: "Skills and their source.",
};

/**
 * How a part is added. The files are checked to exist; the sentences are
 * the short form of what CLAUDE.md says at length.
 */
export const ADDING: ReadonlyArray<{ what: string; where: string[]; rule: string }> = [
  {
    what: "A tool",
    where: ["src/tools/", "src/tool-traits.ts", "src/tools/index.ts", "src/specialists.ts"],
    rule: "Define it, give it a row of traits (the build fails without one), register it, and give it to exactly one agent, which stays at six tools or fewer. Withhold it when what it needs is not configured.",
  },
  {
    what: "An agent",
    where: ["src/specialists.ts", "src/routing-fast.ts", "docs/agents.md", "docs/images/fits-request.svg"],
    rule: "Six tools at most, and never a tool that reads the web beside one that acts. It needs an example in the router's prompt or it is never reached, a row in the agents page, and a box in the map.",
  },
  {
    what: "A step of an automation",
    where: ["src/abilities.ts", "scripts/step-bench.mjs"],
    rule: "One entry: the agent it runs under, what it takes and gives, and the tools that are its work. Replay the bench and read the replies before changing what counts as done.",
  },
  {
    what: "An app on this computer Enio can act in",
    where: ["packs/", "packs/README.md"],
    rule: "A folder, not a tool: the manifest and one script per action. It adds to what mac_recipe and propose_plan already offer.",
  },
  {
    what: "An app of Enio's own",
    where: ["examples/apps/", "src/apps/design.ts", "src/apps/schema/"],
    rule: "A folder that validates, or a design made in the window. No tool, no agent and no router entry: the keeper serves every app.",
  },
  {
    what: "A kind of field or view for apps",
    where: ["src/apps/design.ts", "src/app-versions.test.ts"],
    rule: "It must leave what the compiler writes for apps already made as it is. The fixture says whether it did.",
  },
  {
    what: "A part of the window a reply may open",
    where: ["src/panels.ts", "desktop/renderer/src/lib/panels.js"],
    rule: "A row in both lists; a test holds them to each other.",
  },
  {
    what: "An HTTP path",
    where: ["src/routes/", "src/routes/index.ts", "src/cors.ts", "docs/remote-access.md"],
    rule: "A file per feature, tried after the token check. A new first path segment needs a row in ROUTE_AREAS in src/reference.ts, and anything that changes who can do what belongs in the remote access page.",
  },
  {
    what: "Something that notifies the person",
    where: ["src/notices.ts", "src/heartbeat.ts"],
    rule: "A row saying when and what it says. No tool raises one and no model decides to.",
  },
  {
    what: "A kind of capability nothing here lists",
    where: ["src/reference.ts", "CLAUDE.md"],
    rule: "Put it in a closed table in the code, add a section to this page that reads the table, and run npm run reference. No test can catch this one, so it is a rule.",
  },
];

/** Said on the page so it does not read as complete. */
export const NOT_HERE: readonly string[] = [
  "The body each HTTP path takes and answers with. The paths are grouped above; their shapes are in the source file named beside each group.",
  "The events of a streamed turn and of an automation run (RunEvent in src/pipelines.ts, Widget in src/types.ts).",
  "The requests the harness reads off the words and answers with no model: opening a part of the window, how to connect something, where a note goes, a reminder, running an app by name. Each is a grammar in a file of its own (src/panels.ts, src/setup-help.ts, src/note-home.ts, src/reminders.ts, src/apps/run-ask.ts) and there is no one list of them.",
  "The `enio` commands of the terminal (src/index.ts; `enio help` lists them).",
  "The cloud providers a hand-off can use, and which of them can answer a conversation (API_TARGETS in src/cloud.ts; src/cloud-chat.ts for the request each is sent).",
  "The models Enio offers to download, and which of its two runtimes serves each (CATALOGUE in src/model-catalogue.ts; src/llama-runtime.ts for the one llama.cpp serves). They are in [Models](models.md), which a test holds to the list.",
  "Environment variables, which are in [Configuration](configuration.md).",
];

/* ---------------------------------------------------------------- sources */

/** The files that answer HTTP requests, from the repo root. */
function routeFiles(root: string): string[] {
  const dir = join(root, "src", "routes");
  return ["src/server.ts", ...readdirSync(dir).filter((f) => f.endsWith("-routes.ts")).sort().map((f) => `src/routes/${f}`)];
}

/**
 * The first segment of every path the server compares a request against,
 * with the files that do. Read from the text of the sources, in the three
 * forms the routes are written in: an equality, a prefix, and a pattern
 * that opens with the path.
 */
export function routeAreas(root: string = projectRoot): Array<{ area: string; files: string[] }> {
  const found = new Map<string, Set<string>>();
  for (const file of routeFiles(root)) {
    const text = readFileSync(join(root, file), "utf8");
    const segments = [
      ...text.matchAll(/pathname\s*[!=]==\s*"\/([a-z0-9_-]+)/g),
      ...text.matchAll(/pathname\.startsWith\("\/([a-z0-9_-]+)/g),
      ...text.matchAll(/\/\^\\\/([a-z0-9_-]+)/g),
    ].map((m) => m[1]!);
    for (const s of segments) {
      if (!found.has(s)) found.set(s, new Set());
      found.get(s)!.add(file);
    }
  }
  return [...found.entries()].map(([area, files]) => ({ area, files: [...files].sort() })).sort((a, b) => a.area.localeCompare(b.area));
}

/** The keys of the object `GET /capabilities` sends, read from the source:
 *  the payload is written inline, with one key to a line. */
export function capabilityKeys(root: string = projectRoot): string[] {
  const text = readFileSync(join(root, "src", "server.ts"), "utf8");
  const start = text.indexOf(`url.pathname === "/capabilities"`);
  if (start < 0) return [];
  const block = text.slice(start, text.indexOf("\n  }\n", start));
  return [...block.matchAll(/^ {6}([A-Za-z]+):/gm)].map((m) => m[1]!);
}

/* --------------------------------------------------------------- rendering */

/** One line, safe in a table cell. A doubled brace would be run by Pages. */
const cell = (text: string): string => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").replace(/\{\{/g, "{ {").trim();
const code = (text: string): string => `\`${text}\``;
const codes = (items: readonly string[]): string => (items.length ? items.map(code).join(", ") : "none");

function table(head: string[], rows: string[][]): string {
  return [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

function agentsSection(): string {
  const rows = SPECIALISTS.map((s) => [code(s.name), s.description, codes(s.tools)]);
  rows.push([
    code(KEEPER),
    "The person's own apps and the records in them. Absent until an app that keeps records is added; its description is written from what the apps hold.",
    codes(KEEPER_TOOLS),
  ]);
  return [
    "A message goes to exactly one agent, and no agent hands work to another. The code calls an agent a specialist. Each is the same model with its own prompt and its own tools, six at most.",
    "",
    table(["Agent", "Takes", "Tools"], rows),
    "",
    "A custom agent is one a person made (Agents in the window): a name, a description, a prompt and tools picked from the list below. It is stored in the data folder, not in the code.",
  ].join("\n");
}

function toolsSection(): string {
  const holders = new Map<string, string[]>();
  const note = (tool: string, agent: string): void => {
    holders.set(tool, [...(holders.get(tool) ?? []), agent]);
  };
  for (const s of SPECIALISTS) for (const t of s.tools) note(t, s.name);
  for (const t of KEEPER_TOOLS) note(t, KEEPER);
  const rows = BUILTIN_TOOL_NAMES.map((name) => {
    const t = BUILTIN_TRAITS[name];
    const held = holders.get(name) ?? [];
    return [code(name), held.length ? held.join(", ") : "no agent", t.reads ?? "", t.acts ? "yes" : "", t.makes ?? ""];
  });
  return [
    "Every built-in tool, registered on this machine or not. **Reads** is where its result comes from, **Acts** is whether a call can change something outside the reply, and **Makes** is what a call leaves behind. No agent holds both a tool that reads the web and a tool that acts.",
    "",
    table(["Tool", "Held by", "Reads", "Acts", "Makes"], rows),
    "",
    "A tool held by no agent is not offered on a routed turn. Tools from an MCP server are not in this table; they are named after their server and given to the agents that list it.",
  ].join("\n");
}

/** When a step's words put one of its work entries in force (stepWork in
 *  pipelines.ts reads them by grammar). Every entry in force has to be met. */
const WORK_WHEN: Record<NonNullable<Ability["work"]>[number]["when"], string> = {
  always: "",
  asked: " when it asks for work on the project",
  told: " when it tells the app something",
  "not-told": " when it asks the app something",
  message: " when it asks for a message",
  addition: " when it asks to add something",
  change: " when it asks for a change",
  opening: " when it asks to open an app",
  "not-opening": " when it asks for anything else",
};

function work(ability: Ability): string {
  if (ability.id === COMPUTER_STEP) return "the scripts a person tried, run as they stand";
  if (HARNESS_STEPS.includes(ability.id)) return "done by the harness";
  if (!ability.work?.length) return "its reply";
  return ability.work.map((w) => `${w.tools.length > 1 ? "one of " : ""}${codes(w.tools)}${WORK_WHEN[w.when]}`).join("; and ");
}

function stepNote(a: Ability): string {
  const notes: string[] = [];
  if (a.future) notes.push("not built yet");
  if (a.launcherHidden) notes.push("not a launcher tile");
  if (a.composerHidden) notes.push("picked by a person, never composed");
  if (a.id === COMPUTER_STEP) notes.push(`its scripts written by ${code(a.specialist)} in the editor; runs only while safe scripts may run on their own`);
  if (a.requiredFlag === "desktopEnabled") notes.push("needs desktop control turned on");
  if (a.requiredFlag === "browserAct") notes.push("needs clicking on web pages turned on");
  if (a.requiredServer) notes.push(`needs the ${a.requiredServer} MCP server`);
  return notes.join("; ");
}

function stepsSection(): string {
  const parts = [
    "A step is one agent turn. The code calls a step kind an ability, and an automation a pipeline. The same list is the launcher's tiles. A step is finished when it called the tools that are its work, never because it replied; a step with none is finished by its reply. Four steps ask no agent when they run: the harness shows a view, deletes a named row, runs what an app does, and runs the scripts a person tried for a step in an app on this computer, which the operator wrote in the editor.",
    "",
    `What flows between steps is one of: ${codes(PORT_TYPES)}.`,
  ];
  for (const category of ABILITY_CATEGORIES) {
    const rows = ABILITIES.filter((a) => a.category === category.id).map((a) => [
      a.title,
      code(a.id),
      HARNESS_STEPS.includes(a.id) ? "none" : code(a.specialist),
      a.inputs.join(", "),
      a.outputs.join(", "),
      work(a),
      stepNote(a),
    ]);
    if (!rows.length) continue;
    parts.push("", `### ${category.title}`, "", table(["Step", "Id", "Agent", "Takes", "Gives", "Its work is", "Notes"], rows));
  }
  return parts.join("\n");
}

function noticesSection(): string {
  return [
    `A notification is raised by the harness and by nothing else: no tool raises one and no model decides to. The function is ${code(NOTIFIER.name)} in ${code(NOTIFIER.file)}, on macOS only.`,
    "",
    table(["Id", "When", "What it says", "Raised in"], NOTICES.map((n) => [code(n.id), n.when, n.says, code(n.from)])),
  ].join("\n");
}

function appsSection(): string {
  return [
    "An app of Enio's own is a folder: what it keeps, its views and a guide. It adds no tool and no agent. The harness writes its files from a design a person edits.",
    "",
    "### Kinds of field",
    "",
    table(["Kind", "In the editor"], DESIGN_TYPES.map((t) => [code(t), DESIGN_TYPE_LABELS[t]])),
    "",
    "### Views",
    "",
    `A view is one of ${TEMPLATES.length} templates, written whole by the harness: ${codes(TEMPLATES)}.`,
  ].join("\n");
}

function packsSection(): string {
  const { packs } = loadPacks();
  const rows = packs.flatMap((p) => p.actions.map((a) => [p.name, code(p.id), p.job, code(a.name), a.does, a.checked ? "yes" : "not yet"]));
  return [
    "A pack is a folder for one app on this computer: which app, the job it serves, and a short list of actions, each a script. A reading joins what `mac_recipe` chooses from and a change is a step kind of `propose_plan`, so a pack adds no tool.",
    "",
    table(["App", "Pack", "Job", "Action", "Does", "Seen to work"], rows),
  ].join("\n");
}

function panelsSection(): string {
  const views = PANEL_VIEWS as Partial<Record<string, readonly string[]>>;
  const rows = Object.entries(PANELS).map(([id, p]) => [code(id), p.label, p.path, (views[id] ?? []).map(code).join(", ")]);
  return [
    "The parts of the window a reply may link to. A link is pressable only when its panel and view are on this list. Enio's own apps are two more destinations: `apps`, the list of them, and `app/<id>`, one of them.",
    "",
    table(["Panel", "Called", "Found at", "Views"], rows),
  ].join("\n");
}

function capabilitiesSection(): string {
  return [
    "`GET /capabilities` answers with what this installation has right now. It is what the window draws its menus from, and the place to ask what an installation can do. The tables on the rest of this page are what Enio can be; this is what one machine is.",
    "",
    table(["Key", "What it holds"], Object.entries(CAPABILITY_KEYS).map(([k, v]) => [code(k), v])),
  ].join("\n");
}

function routesSection(root: string): string {
  const rows = routeAreas(root).map((r) => [code(`/${r.area}`), ROUTE_AREAS[r.area] ?? "", r.files.map(code).join(", ")]);
  return [
    "Every path but `/ping` needs the bearer token, on loopback too. The paths are grouped here by their first segment; a group's methods and bodies are in the file beside it.",
    "",
    table(["Paths under", "For", "In"], rows),
  ].join("\n");
}

function addingSection(): string {
  return table(["To add", "Where", "The rule"], ADDING.map((a) => [a.what, a.where.map(code).join(", "), a.rule]));
}

/**
 * The page's sections, in order. `from` is what a section is read from, and
 * is printed under its heading so a reader knows where to change it.
 */
export const SECTIONS: ReadonlyArray<{ title: string; from: string[]; body: (root: string) => string }> = [
  { title: "What one installation has", from: ["src/server.ts"], body: capabilitiesSection },
  { title: "Agents", from: ["src/specialists.ts", "src/apps/keeper.ts"], body: agentsSection },
  { title: "Tools", from: ["src/tool-traits.ts"], body: toolsSection },
  { title: "Steps of an automation", from: ["src/abilities.ts"], body: stepsSection },
  { title: "Notifications", from: ["src/notices.ts"], body: noticesSection },
  { title: "Enio's own apps", from: ["src/apps/design.ts"], body: appsSection },
  { title: "Apps on this computer", from: ["src/packs.ts", "packs/README.md"], body: packsSection },
  { title: "Parts of the window", from: ["src/panels.ts"], body: panelsSection },
  { title: "HTTP paths", from: ["src/server.ts", "src/routes/index.ts"], body: routesSection },
  { title: "Adding something", from: ["CLAUDE.md"], body: addingSection },
];

export const REFERENCE_PATH = "docs/reference.md";

/** The whole page. The same text on every machine, for one checkout. */
export function renderReference(root: string = projectRoot): string {
  const out: string[] = [
    "---",
    "title: Reference for developers",
    "layout: default",
    "nav_order: 23",
    "---",
    "",
    "# Reference for developers",
    "",
    "What Enio is made of, part by part: its agents, their tools, the steps an automation can have, what notifies you, the apps, the window, and the HTTP paths. For how the parts meet on one request, read [How Enio fits together](how-it-fits.md) first.",
    "",
    "This page is written from the code by `npm run reference` and is not edited by hand. A test fails when it is out of step, so a part added to Enio is added here in the same change.",
    "",
    "Words: users see agents, automations and scripts; the code says specialists, pipelines and recipes.",
  ];
  for (const section of SECTIONS) {
    out.push("", `## ${section.title}`, "", `Read from ${section.from.map(code).join(", ")}.`, "", section.body(root));
  }
  out.push("", "## Not on this page yet", "", ...NOT_HERE.map((line) => `- ${line}`), "");
  return out.join("\n");
}
