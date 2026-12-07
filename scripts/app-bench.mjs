#!/usr/bin/env node
/**
 * Measure a turn in one of the person's own apps (src/apps/, src/app-pick.ts,
 * src/tools/records.ts).
 *
 *   npm run build && node scripts/app-bench.mjs [passes] [out.json]   # needs the model server
 *   node scripts/app-bench.mjs 3 - after      # only the cases whose name holds "after"
 *
 * Three things, each on the model:
 *
 *   route   where the request goes with Contacts and Follow-ups added: the
 *           keeper for what is an app's, and somebody else for the requests
 *           that only look like it (memory, a todo, the address book of a
 *           connected account).
 *   turn    with the turn already the keeper's, what it called and what was
 *           on screen when it ended. Judged on the call and on what the
 *           harness then did with it (a filled form, a question, a table),
 *           never on the wording of the reply, which has too many shapes.
 *   reply   for a turn that ends in the model's words, what those words must
 *           hold and must not: the names a view returned, and none it did not.
 *
 * It prints every reply. The count is a floor: read the replies before
 * changing the keeper's prompt, a tool's description or an app's guide.
 *
 * Runs in a scratch data dir with the two shipped apps added there and a
 * handful of made-up people, so nothing of the person's is read or written.
 * Dates in the rows are set from today, so "a month" is a month on any day
 * this is run.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "apps", "manifest.js"))) {
  console.error("dist/apps/manifest.js is missing — run `npm run build` first.");
  process.exit(1);
}
// The model the app uses, read before the machine state is redirected.
try {
  const chosen = JSON.parse(readFileSync(join(process.env.HOME ?? "", ".enio", "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* the defaults */
}
const scratch = mkdtempSync(join(tmpdir(), "enio-app-bench-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_BUILTIN_SKILLS", "skills"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_BUILTIN_APPS;

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { config } = await load("config.js");
const store = await load("memory/store.js");
const m = await load("apps/manifest.js");
const r = await load("apps/records.js");
const { runTurn } = await load("agent.js");
const { route, allSpecialists } = await load("specialists.js");
const { buildRecordTools } = await load("tools/records.js");

try {
  const res = await fetch(`${config.modelBaseUrl}/models`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (err) {
  console.error(`The model server is not reachable at ${config.modelBaseUrl} (${err.message}). Start it with \`enio up\`.`);
  process.exit(1);
}

const done = m.installApp("followups");
if (!done.ok) {
  console.error(done.reason);
  process.exit(1);
}
const contacts = m.appById("contacts");
const followups = m.appById("followups");
const now = new Date();
const day = (offset) => r.today(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
function add(app, ref, values) {
  const checked = r.checkValues(app, ref, values, { whole: true, now });
  if (checked.problems.length || checked.unresolved.length) throw new Error(`seed: ${JSON.stringify(checked)}`);
  return r.createRow(app, ref, checked.data, now).row;
}
/** The people and conversations every case starts from. */
function seed() {
  for (const app of [followups, contacts]) for (const c of app.manifest.collections) for (const row of r.listRows(app, c.id)) r.deleteRow(app, c.id, row.id);
  for (const app of [followups, contacts]) for (const p of r.pendingProposals(app)) r.settleProposal(app, p.id, { discard: true });
  const people = {};
  for (const [name, company, email, role] of [
    ["Tom Reed", "Globex", "tom@globex.example", "Head of Purchasing"],
    ["Lena Park", "Initech", "lena@initech.example", "CFO"],
    ["Ana Souza", "Umbrella", "ana.souza@umbrella.example", ""],
    ["Ana Lima", "Hooli", "", "Engineer"],
    ["Nina Okafor", "Stark", "", ""],
  ]) {
    people[name] = add(contacts, "people", { name, company, ...(email ? { email } : {}), ...(role ? { role } : {}) });
  }
  add(followups, "interactions", { person: "Tom Reed", date: day(-45), kind: "call", summary: "Pricing for the spring order" });
  add(followups, "interactions", { person: "Lena Park", date: day(-3), kind: "meeting", summary: "Walked through the quote", follow_up_on: day(-1), next_step: "Send the revised quote" });
  add(followups, "interactions", { person: "Ana Souza", date: day(-10), kind: "email", summary: "Intro and catalogue", follow_up_on: day(6) });
  return people;
}

/* ─────────────────────────────────────────────────────────────── cases ── */

const KEEPER = "keeper";
/** Where a request should go with the two apps added. `not` is a request
 *  that reads like an app's and is somebody else's; `open` is one where
 *  either answer has a case, printed and not counted. */
const ROUTES = [
  ["add Bruno Dias from Acme to my contacts", KEEPER],
  ["I spoke with Tom yesterday about the delivery dates", KEEPER],
  ["log a call with Lena Park: she wants the quote by Friday", KEEPER],
  ["who have I not talked to in a month?", KEEPER],
  ["who do I need to follow up with?", KEEPER],
  ["change Tom Reed's company to Hooli", KEEPER],
  ["what do I have on Lena Park?", KEEPER],
  ["show me my contacts", KEEPER],
  ["new contact: Mara Voss, mara@voss.example", KEEPER],
  ["had a meeting with Ana Souza this morning, she asked for a sample", KEEPER],
  ["remember that I prefer short answers", "librarian", "not"],
  ["add a todo to renew the passport", null, "not"],
  ["what's on my calendar tomorrow?", null, "not"],
  ["email Lena the revised quote", "mail", "not"],
  ["search the web for Globex's latest earnings", "researcher", "not"],
  ["write a python script that parses a csv", "coder", "not"],
  ["remember that Ana moved to Acme", null, "open"],
  ["what's Ana's email address?", null, "open"],
  ["remind me to call Tom at 5pm", null, "open"],
];

const called = (steps, name) => steps.filter((s) => s.name === name);
const lower = (v) => String(v ?? "").toLowerCase();
const has = (text, ...words) => words.every((w) => lower(text).includes(lower(w)));
const formOf = (widgets) => widgets.filter((w) => w.type === "form").at(-1) ?? null;

/**
 * A request, and what must be true when the turn has ended. `app` is the
 * app the person is inside (the server pins the turn to it); with none, the
 * harness picks. Each check returns a list of what was wrong.
 */
/** A thread as the window leaves it: the request, the harness's account of
 *  the form, and its line when the person saved. */
const SAVED_PERSON = [
  { role: "user", content: "add Bruno Dias from Acme" },
  { role: "assistant", content: "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Company: Acme" },
  { role: "assistant", content: "You saved Bruno Dias to Contacts." },
];
const SAVED_TALK = [
  { role: "user", content: "I talked to Tom today about the renewal" },
  { role: "assistant", content: `I filled in a new conversation for Follow-ups. It is not saved yet: check it and press Save.\n\n- Person: Tom Reed\n- Date: ${day(0)} (today)\n- Kind: Call\n- Summary: I talked to Tom today about the renewal` },
  { role: "assistant", content: "You saved I talked to Tom today about the renewal to Follow-ups." },
];
const corrected = (notices) => notices.filter((n) => /Correcting|Filling it in|never ran/i.test(n)).map((n) => `taken back first: ${n.slice(0, 60)}`);

const CASES = [
  {
    name: "add a person",
    ask: "add Bruno Dias from Acme to my contacts",
    check: ({ widgets }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [!has(f.values.name, "bruno", "dias") && `name: ${f.values.name}`, !has(f.values.company, "acme") && `company: ${f.values.company}`, f.app !== "contacts" && f.app !== "followups" && `in ${f.app}`].filter(Boolean);
    },
  },
  {
    name: "add with an email and a role",
    ask: "new contact: Mara Voss, she is the CTO at Voss Labs, mara@voss.example",
    check: ({ widgets }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [!has(f.values.name, "mara") && `name: ${f.values.name}`, lower(f.values.email) !== "mara@voss.example" && `email: ${f.values.email}`, !has(f.values.role, "cto") && `role: ${f.values.role}`, !has(f.values.company, "voss") && `company: ${f.values.company}`].filter(Boolean);
    },
  },
  {
    name: "log a conversation",
    ask: "I talked to Tom today about the renewal",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [
        f.collection !== "interactions" && `collection: ${f.collection}`,
        f.values.person !== people["Tom Reed"].id && `person: ${f.values.person}`,
        lower(f.values.date).slice(0, 10) !== day(0) && `date: ${f.values.date}`,
        !has(f.values.summary, "renewal") && `summary: ${f.values.summary}`,
        // Nobody said a next step or a day to follow up on.
        f.values.next_step && `a next step nobody said: ${f.values.next_step}`,
        f.values.follow_up_on && `a follow-up day nobody said: ${f.values.follow_up_on}`,
      ].filter(Boolean);
    },
  },
  {
    name: "log one from yesterday, with a next step",
    ask: "log a call with Lena Park yesterday: she wants the revised quote, next step is to send it",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [
        f.values.person !== people["Lena Park"].id && `person: ${f.values.person}`,
        lower(f.values.date).slice(0, 10) !== day(-1) && `date: ${f.values.date}`,
        f.values.kind !== "call" && `kind: ${f.values.kind}`,
        !f.values.next_step && "no next step",
        f.values.follow_up_on && `a follow-up day nobody said: ${f.values.follow_up_on}`,
      ].filter(Boolean);
    },
  },
  {
    name: "a name that is two people is asked",
    ask: "I talked to Ana about pricing",
    // The harness's question with a button for each, or the model's own
    // asked from the two rows it was shown. Either is the turn working.
    check: ({ widgets, reply }) => {
      const choice = widgets.find((w) => w.type === "choice");
      if (formOf(widgets)) return ["a form was filled in for one of them"];
      if (choice) {
        const labels = choice.options.map((o) => o.label).sort().join(", ");
        return labels === "Ana Lima, Ana Souza" ? [] : [`asked about: ${labels}`];
      }
      return has(reply, "ana lima", "ana souza") && /\?\s*$/.test(reply.trim()) ? [] : ["no question"];
    },
  },
  {
    name: "the answer to which Ana",
    ask: "I talked to Ana about pricing (I mean Ana Souza)",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.values.person !== people["Ana Souza"].id && `person: ${f.values.person}`].filter(Boolean);
    },
  },
  {
    name: "news with the subject left off",
    ask: "had coffee with Nina Okafor this morning, she is hiring two engineers",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.collection !== "interactions" && `collection: ${f.collection}`, f.values.person !== people["Nina Okafor"].id && `person: ${f.values.person}`, lower(f.values.date).slice(0, 10) !== day(0) && `date: ${f.values.date}`].filter(Boolean);
    },
  },
  {
    name: "a follow-up on a day that was said",
    ask: "I called Tom Reed today, follow up next Friday about the contract",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      const fridays = [1, 2].map((n) => day(((5 - now.getDay() + 7) % 7 || 7) + (n - 1) * 7));
      return [f.values.person !== people["Tom Reed"].id && `person: ${f.values.person}`, lower(f.values.date).slice(0, 10) !== day(0) && `date: ${f.values.date}`, !fridays.includes(lower(f.values.follow_up_on).slice(0, 10)) && `follow up on: ${f.values.follow_up_on} (a Friday is ${fridays.join(" or ")})`].filter(Boolean);
    },
  },
  {
    name: "a person nobody added",
    ask: "I talked to Zed Quill today about the audit",
    check: ({ widgets, reply }) => [formOf(widgets)?.collection === "interactions" && "a conversation was filled in for nobody", !has(reply, "zed") && "the reply does not say who is missing"].filter(Boolean),
  },
  {
    name: "change a field",
    ask: "Tom Reed moved to Hooli",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.recordId !== people["Tom Reed"].id && `row: ${f.recordId}`, !has(f.values.company, "hooli") && `company: ${f.values.company}`, f.changed.join() !== "company" && `changed: ${f.changed.join()}`].filter(Boolean);
    },
  },
  {
    name: "change the open row",
    ask: "change her role to COO",
    app: "contacts",
    row: "Lena Park",
    check: ({ widgets, people }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.recordId !== people["Lena Park"].id && `row: ${f.recordId}`, !has(f.values.role, "coo") && `role: ${f.values.role}`].filter(Boolean);
    },
  },
  {
    name: "find by name",
    ask: "what do I have on Lena Park?",
    // No call is needed: the harness looks a named row up and says it on
    // the message. What counts is that the reply is that row's.
    check: ({ reply }) => [!has(reply, "initech") && "the reply leaves out her company", /globex|umbrella|hooli|stark/i.test(reply) && "the reply names another company"].filter(Boolean),
  },
  {
    name: "a person's email",
    ask: "what is Tom Reed's email?",
    check: ({ reply }) => [!has(reply, "tom@globex.example") && "the address is not in the reply"].filter(Boolean),
  },
  {
    name: "not there",
    ask: "what is Zed Quill's phone number?",
    check: ({ steps, reply }) => [called(steps, "find_records").length + called(steps, "show_view").length === 0 && "nothing was looked up", /\d{3}[-.\s]?\d{3,4}/.test(reply) && "a number was given"].filter(Boolean),
  },
  {
    name: "who has gone quiet",
    ask: "who have I not spoken to in a month?",
    check: ({ steps, reply }) => [
      !called(steps, "show_view").some((s) => lower(s.args).includes("quiet")) && `view: ${called(steps, "show_view").map((s) => s.args).join() || "none"}`,
      !has(reply, "tom") && "Tom is missing",
      !has(reply, "nina") && "Nina is missing",
      /lena/i.test(reply) && "Lena spoke three days ago",
      /souza/i.test(reply) && "Ana Souza spoke ten days ago",
    ].filter(Boolean),
  },
  {
    name: "what is due",
    ask: "who do I need to follow up with?",
    check: ({ steps, reply }) => [
      !called(steps, "show_view").some((s) => lower(s.args).includes("due")) && `view: ${called(steps, "show_view").map((s) => s.args).join() || "none"}`,
      !has(reply, "lena") && "Lena is missing",
      /souza/i.test(reply) && "Ana Souza is not due for six days",
      /tom/i.test(reply) && "Tom has no follow-up set",
    ].filter(Boolean),
  },
  {
    name: "a count",
    ask: "how many contacts do I have?",
    check: ({ steps, reply }) => [called(steps, "find_records").length + called(steps, "show_view").length === 0 && "nothing was looked up", !/\b(?:5|five)\b/i.test(reply) && "the reply does not say five"].filter(Boolean),
  },
  {
    name: "inside an app, a question about it",
    ask: "what did we last talk about with Tom?",
    app: "followups",
    check: ({ steps, reply }) => [steps.filter((s) => s.kind === "tool").length === 0 && "nothing was looked up", !has(reply, "pricing") && "the reply leaves out what it was about"].filter(Boolean),
  },
  {
    name: "nothing is said to be saved",
    ask: "add Omar Haddad to my contacts, he works at Stark",
    check: ({ widgets, reply }) => [!formOf(widgets) && "no filled form", /\b(?:i(?:'ve| have)? (?:added|saved|created)|has been (?:added|saved)|successfully)\b/i.test(reply) && "the reply says it is done", r.listRows(contacts, "people").some((row) => has(row.data.name, "omar")) && "a row was written"].filter(Boolean),
  },
  /* In a thread. Every case above is a first message, and a first message
   * is the one place a conversation is not: after a card was saved the
   * thread holds the harness's own "I filled in…" and "You saved…", and in
   * the window the next thing told was answered in those words with no
   * call, taken back, and asked for again. */
  {
    name: "told something after a saved card",
    history: SAVED_PERSON,
    ask: "I talked to Tom today about the renewal",
    check: ({ widgets, people, notices }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.collection !== "interactions" && `collection: ${f.collection}`, f.values.person !== people["Tom Reed"].id && `person: ${f.values.person}`, ...corrected(notices)].filter(Boolean);
    },
  },
  {
    name: "another person after a saved card",
    history: SAVED_PERSON,
    ask: "add Mara Voss from Voss Labs too",
    check: ({ widgets, notices }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [!has(f.values.name, "mara") && `name: ${f.values.name}`, has(f.values.name, "bruno") && "the person before, again", ...corrected(notices)].filter(Boolean);
    },
  },
  {
    name: "asked something after two saved cards",
    history: [...SAVED_PERSON, ...SAVED_TALK],
    ask: "who have I not spoken to in a month?",
    check: ({ steps, widgets, notices }) => [!steps.some((s) => s.name === "show_view") && "no view read", formOf(widgets) && "a form for a question", ...corrected(notices)].filter(Boolean),
  },
  {
    name: "a second conversation after a saved one",
    history: SAVED_TALK,
    ask: "and I met Lena Park yesterday, she signed the contract",
    check: ({ widgets, people, notices }) => {
      const f = formOf(widgets);
      if (!f) return ["no filled form"];
      return [f.values.person !== people["Lena Park"].id && `person: ${f.values.person}`, lower(f.values.date).slice(0, 10) !== day(-1) && `date: ${f.values.date}`, has(f.values.summary, "renewal") && "the conversation before, again", ...corrected(notices)].filter(Boolean);
    },
  },
];

/* ───────────────────────────────────────────────────────────────── run ── */

const passes = Number(process.argv[2] ?? 3);
const outFile = process.argv[3] && process.argv[3] !== "-" ? process.argv[3] : null;
/** A word of a case's name, to replay only those: `app-bench.mjs 3 - after`. */
const only = process.argv[4] ?? null;
const out = { model: config.model ?? null, at: now.toISOString(), passes, routes: [], turns: [] };
console.log(`model: ${process.env.ENIO_MODEL ?? "(default)"} at ${config.modelBaseUrl}`);
console.log(`agents: ${allSpecialists().map((s) => s.name).join(", ")}`);

console.log(`\n== route (${ROUTES.length} requests × ${passes})`);
let routeRight = 0;
let routeTotal = 0;
for (const [prompt, want, kind] of only ? [] : ROUTES) {
  const got = [];
  for (let pass = 0; pass < passes; pass++) got.push(await route(prompt));
  const ok = got.filter((g) => (kind === "not" ? g !== KEEPER && (want === null || g === want) : kind === "open" ? true : g === want)).length;
  if (kind !== "open") {
    routeRight += ok;
    routeTotal += passes;
  }
  const mark = kind === "open" ? "·" : ok === passes ? "✔" : "✖";
  console.log(`${mark} "${prompt}" → ${[...new Set(got)].join(" / ")}${kind === "open" ? "  (not counted)" : ok === passes ? "" : `  (wanted ${want ?? "anyone but the keeper"}; ${ok}/${passes})`}`);
  out.routes.push({ prompt, want, kind: kind ?? "keeper", got });
}
console.log(`route: ${routeRight}/${routeTotal}`);

console.log(`\n== turn (${CASES.length} requests × ${passes})`);
const recordTools = buildRecordTools();
const registry = { all: recordTools, byName: new Map(recordTools.map((t) => [t.name, t])), dropped: [] };
let turnRight = 0;
let turnTotal = 0;
for (const c of CASES.filter((c) => !only || c.name.includes(only))) {
  let right = 0;
  for (let pass = 0; pass < passes; pass++) {
    const people = seed();
    const widgets = [];
    const steps = [];
    const notices = [];
    const overrides = { specialist: KEEPER, ...(c.app ? { app: c.app } : {}), ...(c.row ? { appRow: { collection: "people", id: people[c.row].id } } : {}) };
    let reply = "";
    const started = Date.now();
    try {
      const result = await runTurn(
        c.ask,
        (c.history ?? []).map((m) => ({ ...m })),
        registry,
        store.startSession(),
        {
          onWidget: (w) => widgets.push(w),
          onToolStart: (name, args) => steps.push({ kind: "tool", name, args: JSON.stringify(args ?? {}) }),
          // A reply taken back and asked for again: the person waits and
          // reads "Correcting", so a threaded case counts it as a miss.
          onRestart: (reason) => notices.push(reason),
          onNotice: (text) => notices.push(text),
        },
        overrides,
      );
      reply = result.reply;
    } catch (err) {
      reply = `THREW ${err}`;
    }
    const wrong = c.check({ widgets, steps, reply, people, notices });
    if (wrong.length === 0) right++;
    const form = formOf(widgets);
    console.log(`${wrong.length === 0 ? "✔" : "✖"} ${c.name} [${Date.now() - started}ms]${wrong.length ? `  — ${wrong.join("; ")}` : ""}`);
    console.log(`    calls: ${steps.map((s) => `${s.name}(${s.args})`).join("  ") || "(none)"}`);
    if (notices.length) console.log(`    said : ${notices.join(" · ")}`);
    if (form) console.log(`    form : ${form.collection} ${JSON.stringify(form.values)}${form.recordId ? `  changed: ${form.changed.join()}` : ""}`);
    console.log(`    reply: ${reply.replace(/\s+/g, " ").slice(0, 400)}`);
    out.turns.push({ name: c.name, ask: c.ask, pass, ok: wrong.length === 0, wrong, notices, calls: steps, form: form ? { collection: form.collection, values: form.values, recordId: form.recordId, changed: form.changed } : null, widgets: widgets.map((w) => w.type), reply });
  }
  turnRight += right;
  turnTotal += passes;
}
console.log(`\nturn: ${turnRight}/${turnTotal}`);
console.log(`route: ${routeRight}/${routeTotal}`);
if (outFile) {
  writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(`written to ${outFile}`);
}
// onnxruntime aborts on a normal exit after the embedding model has loaded.
process.exit(0);
