/**
 * Every automation step, run alone on the real model.
 *
 *   npm run build && node scripts/step-bench.mjs [out.json] [reps]
 *   ONLY=calendar,web-search node scripts/step-bench.mjs
 *   CHAT=1 ONLY=calendar node scripts/step-bench.mjs   (as a message, not a step)
 *
 * Needs the model server. Each step in the editor's list is run as an
 * automation of one node, through runPipeline, which is how the app runs
 * it: the step's agent pinned, its skill loaded, the turn marked as a
 * step. What a step is given to do is one of the openings its own tile
 * suggests, so a failure here is a failure of something the window offers.
 *
 * This is the record the step list did not have. Routing, the composer's
 * choice of steps and several single agents each have a script; nothing
 * said, step by step, whether a step picked in the editor does its job.
 *
 * What is real and what is a stand-in:
 *   - the model, the router's pin, the agents, the executor: real
 *   - files and commands: real, in a scratch workspace seeded below
 *   - memory and the library: real, in a scratch data dir
 *   - the web: real (a search engine and public pages)
 *   - the Google account: one that does not exist; the bridge is replaced
 *   - this computer: mac_recipe, open_app, propose_plan, take_screenshot
 *     and find_file answer from fixed text. Nothing is opened, no screen
 *     is captured, and no file name on this Mac is read.
 *
 * A row is "ok" when the step finished and called a tool the case names
 * (or left the file it names), and whatever else the case asks holds: the
 * project left as it was seeded, the addition dated for the day that was
 * asked, or the step failing with the reason it should (a plan written
 * inside a run has nobody to approve it). A reply that ends on a question
 * is marked, because in an automation nobody is there to answer it.
 * That is the floor, not the verdict: read the replies in the output file.
 * A step that calls the right tool and then says something the result does
 * not hold is the failure this cannot see.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// ENIO_REPO: a build other than this checkout's, for when the installed
// app is running from this one's dist and it must not be rebuilt.
const repo = process.env.ENIO_REPO ?? dirname(dirname(fileURLToPath(import.meta.url)));
if (!existsSync(join(repo, "dist", "agent.js"))) {
  console.error("dist/agent.js is missing — run `npm run build` first.");
  process.exit(1);
}
const outFile = process.argv[2] ?? join(tmpdir(), "step-bench.json");
const REPS = Number(process.argv[3] ?? 2);
const ONLY = (process.env.ONLY ?? "").split(",").map((x) => x.trim()).filter(Boolean);
// CHAT=1: each opening as a message to the step's agent, not as a step.
const CHAT = process.env.CHAT === "1";

try {
  const state = process.env.ENIO_MACHINE_STATE_DIR ?? join(homedir(), ".enio");
  const chosen = JSON.parse(readFileSync(join(state, "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* No setting: the backend's default address and model. */
}

const scratch = mkdtempSync(join(tmpdir(), "enio-step-bench-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_DESKTOP = "1";
// The coding skill tells the coder to hand work to a CLI agent when one is
// allowed. None is, here: nothing in this run leaves for another model.
delete process.env.ENIO_EXTRA_COMMANDS;
delete process.env.ENIO_EMAIL_SEND;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });
const cache = join(homedir(), ".enio", "embeddings-cache");
if (existsSync(cache)) symlinkSync(cache, join(scratch, "data", "embeddings-cache"));

// A small project and a small library, so the steps that read have
// something to read and an answer can be held against it.
const ws = join(scratch, "ws");
const put = (rel, text) => {
  mkdirSync(dirname(join(ws, rel)), { recursive: true });
  writeFileSync(join(ws, rel), text);
};
// Written again before every case: a step that edits the project must not
// hand the next one its edits, and "left as it was" is read off this.
const SEED = {};
const seed = () => {
  const keep = (rel, text) => { SEED[rel] = text; put(rel, text); };
  keep("README.md", "# Bakery orders\n\nA tiny order form for a bakery. `npm test` runs the checks.\n");
  keep("package.json", JSON.stringify({ name: "bakery-orders", version: "1.0.0", scripts: { test: "node test.js" } }, null, 2) + "\n");
  keep("src/login.js", "// The login form.\nexport function loginForm() {\n  return '<form id=\"login\"><input name=\"email\"><input name=\"password\" type=\"password\"></form>';\n}\n");
  keep("src/config.js", "// TODO: read the API key from the environment instead of this placeholder.\nexport const API_KEY = 'placeholder-not-a-key';\n");
  keep("src/total.js", "// TODO: round to two decimals.\nexport function total(items) {\n  return items.reduce((sum, item) => sum + item.price, 0);\n}\n");
  keep("test.js", "import { total } from './src/total.js';\nconst got = total([{ price: 2 }, { price: 3 }]);\nif (got !== 6) { console.error(`total: expected 6, got ${got}`); process.exit(1); }\nconsole.log('ok');\n");
  keep("library/apartment-lease.md", "# Apartment lease\n\nThe rent is 1,450 euros a month, due on the 5th. The lease runs twelve months from 1 March. Either side gives two months' notice in writing. Pets are allowed with the landlord's consent.\n");
  keep("library/context-windows.md", "# Notes on context windows\n\nA paper on how recall falls as a prompt grows. A fact planted near 1,500 tokens was recalled four times in four; by 12,000 tokens, none in four. The authors recommend keeping the working context well under the advertised window.\n");
};
seed();

const dist = (f) => pathToFileURL(join(repo, "dist", f)).href;
const acc = await import(dist("accounts.js"));

const ME = "sam@example.com";
acc.addScriptAccount({
  email: ME,
  url: `https://script.google.com/${ME}/exec`,
  secret: "s",
  version: 5,
  grants: ["mail.read", "mail.send", "calendar.read", "calendar.write", "drive.read", "drive.write"],
  owner: "user",
});

// Dated from the day the script runs, so "this week" has something in it.
// In this machine's own time with no zone on it, which is how the bridge
// hands a time over: the tools print the first sixteen characters.
const day = (n, hh, mm = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const two = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(hh)}:${two(mm)}:00`;
};
const BOX = {
  mail: [
    { id: "p1", from: "Ana Costa <ana@example.net>", subject: "Dinner on Friday?", date: day(0, 8, 2), snippet: "Are you free at eight? I booked the place by the river." },
    { id: "p2", from: "Marta Reis <marta@reis-accounting.example>", subject: "Documents for the third quarter", date: day(-1, 16, 30), snippet: "I still need the Q3 invoices and the bank statement before Friday." },
    { id: "p3", from: "Banco do Douro <no-reply@douro.example>", subject: "Your statement is ready", date: day(-2, 6, 30), snippet: "Your November statement can be viewed online." },
  ],
  bodies: {
    p1: "Hi Sam,\n\nAre you free at eight? I booked the place by the river.\n\nAna",
    p2: "Hello Sam,\n\nI still need the Q3 invoices and the bank statement before Friday, or the filing will be late.\n\nMarta Reis, your accountant",
    p3: "Your November statement can be viewed online.",
  },
  events: [
    { title: "Dentist", start: day(1, 15, 30), end: day(1, 16) },
    { title: "Quarterly planning", start: day(2, 9), end: day(2, 12) },
  ],
  tasks: [{ list: "My Tasks", tasks: [{ title: "Renew the passport", due: day(5, 0) }, { title: "Call the plumber" }] }],
  contacts: [{ name: "Ana Costa", emails: ["ana@example.net"], phones: ["+351 912 000 111"] }],
  files: [{ id: "d1", name: "January planning doc", type: "application/vnd.google-apps.document" }],
  docs: { d1: { name: "January planning doc", text: "January planning\n\n1. Ship the order form by the 20th.\n2. Hire a second baker.\n3. Move the newsletter to Fridays." } },
};

let bridge = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const address = String(url);
  if (/script\.google\.com\/[^/]+\/exec/.test(address)) {
    const { op, args } = JSON.parse(String(init?.body ?? "{}"));
    bridge.push({ op, args });
    const ok = (v) => new Response(JSON.stringify({ ok: v }), { status: 200 });
    if (op === "mail.recent") {
      const q = String(args?.query ?? "");
      const from = /from:(\S+)/i.exec(q)?.[1]?.toLowerCase();
      const words = q.replace(/\b(?:from|newer_than|older_than|in|is|after|before):\S+/gi, " ").toLowerCase().split(/\s+/).filter((w) => w.length > 2);
      // The window is honoured, as the real search honours it: without
      // that, a search of the last day came back with mail from two days
      // ago under "today", and the reply was judged on a contradiction.
      const window = Number(/newer_than:(\d+)d/i.exec(q)?.[1] ?? 0);
      const since = window ? Date.now() - window * 86_400_000 : 0;
      return ok(BOX.mail.filter((r) => {
        const hay = `${r.from} ${r.subject} ${r.snippet}`.toLowerCase();
        return new Date(r.date).getTime() >= since && (!from || r.from.toLowerCase().includes(from)) && words.every((w) => hay.includes(w));
      }).slice(0, Number(args?.max ?? 10) || 10));
    }
    if (op === "mail.read") {
      const row = BOX.mail.find((r) => r.id === args?.id);
      if (!row) return new Response(JSON.stringify({ error: `No message ${args?.id} in this mailbox.` }), { status: 200 });
      return ok({ from: row.from, to: ME, date: row.date, subject: row.subject, body: BOX.bodies[row.id] });
    }
    if (op === "calendar.upcoming") return ok(BOX.events);
    if (op === "calendar.add") return ok({ title: args?.title ?? "", start: args?.start, link: "https://meet.example/abc" });
    if (op === "tasks.list") return ok(BOX.tasks);
    if (op === "tasks.add") return ok({ title: args?.title ?? "" });
    if (op === "contacts.find") return ok(BOX.contacts.filter((c) => c.name.toLowerCase().includes(String(args?.query ?? "").toLowerCase().split(/\s+/)[0] ?? "")));
    if (op === "drive.find") return ok(BOX.files.filter((f) => String(args?.query ?? "").toLowerCase().split(/\s+/).some((w) => w.length > 2 && f.name.toLowerCase().includes(w))));
    if (op === "drive.read") return ok(BOX.docs[args?.id] ?? { name: String(args?.id), note: "no such file" });
    if (op === "mail.send") return ok(true);
    return ok([]);
  }
  if (/huggingface/.test(address)) throw new Error("no network in this run");
  return realFetch(url, init);
};

const { buildRegistry } = await import(dist("tools/index.js"));
const { runPipeline } = await import(dist("pipelines.js"));
const { runTurn } = await import(dist("agent.js"));
const { startSession } = await import(dist("memory/store.js"));
const { ABILITIES, abilityAvailability } = await import(dist("abilities.js"));
const { planReply, calendarToday, sourceLine } = await import(dist("tools/desktop.js"));
const { proposePlan } = await import(dist("plans.js"));
const { getDb } = await import(dist("memory/db.js"));
const { remindersByDay } = await import(dist("reminders.js"));
const outbox = await import(dist("outbox.js"));

const at = (n, hh, mm = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
};
const fakes = {
  open_app: async (args) => `Opened ${String(args.app ?? "")} — running.`,
  mac_recipe: async (args) => {
    const name = String(args.recipe ?? "");
    if (name === "todays_events") return `${sourceLine({ reads: "Calendar" }, "")}\n\n${calendarToday("Stand-up at 09:30, Lunch with Ana at 13:00", new Date())}`;
    if (name === "open_reminders") return remindersByDay([`${at(0, 17)}\tCall Tom`, `${at(1, 0)}\tBuy milk`, "-\tRead the book"].join("\n"), new Date());
    if (name === "recent_notes") return "Grocery list, Ideas for the shop, Passport renewal";
    if (name === "running_apps") return "Finder, Enio, Safari";
    if (name === "desktop_files") return "invoice-4471.pdf, screenshot.png";
    return "(nothing to report)";
  },
  propose_plan: async (args) => {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    const KEYS = ["open", "click", "menu", "type_text", "press", "script", "shell", "python", "reminder"];
    const bad = steps.find((st) => !KEYS.some((k) => typeof st?.[k] === "string" && st[k]));
    if (bad || steps.length === 0) return `Cannot propose "${bad?.summary ?? "(unnamed step)"}": the step describes an action but does not carry one. Each step needs an action key. Like this:\n{"summary": "Open Notes", "open": "Notes"}\n{"summary": "new note", "menu": "File > New Note", "app": "Notes"}\n{"summary": "type the items", "type_text": "milk, eggs"}\nActions: open, click, menu, type_text, press. Or a script: shell, python, script.`;
    const list = steps.map((st, i) => `${i + 1}. ${st.summary ?? JSON.stringify(st)}`).join("\n");
    // Stored as the real tool stores it, under the run's session, because
    // that row is what the executor reads to know a plan was proposed.
    const session = getDb().prepare("SELECT id FROM sessions ORDER BY started_at DESC LIMIT 1").get()?.id ?? null;
    proposePlan({ sessionId: session, summary: String(args.summary ?? ""), kind: "applescript", steps: steps.map((st) => ({ summary: String(st.summary ?? ""), script: "-- stand-in, never run" })) });
    return {
      text: `Proposed, not run. The user has been shown this plan and must approve it:\n\n${list}\n\nDo not try to run it yourself and do not call another tool.`,
      final: planReply(String(args.summary ?? ""), steps.map((st) => ({ summary: String(st.summary ?? "") }))),
    };
  },
  take_screenshot: async () => "Screenshot saved to screen.png\n\nA desktop with a browser window in front. The page shows an error box: \"Payment failed: card declined (code 51)\".",
  find_file: async (args) => {
    const q = String(args.query ?? args.name ?? "").toLowerCase();
    const all = ["/Users/sam/Documents/Taxes/2025-tax-return.pdf", "/Users/sam/Documents/Talks/march-presentation.key", "/Users/sam/Documents/invoices"];
    const hit = all.filter((p) => q.split(/\s+/).some((w) => w.length > 2 && p.toLowerCase().includes(w)));
    return hit.length ? hit.join("\n") : `Nothing named like "${q}" was found on this Mac.`;
  },
};

const registry = await buildRegistry();
let calls = [];
for (const tool of registry.all) {
  const real = tool.run;
  const inner = fakes[tool.name] ?? real;
  tool.run = async (args) => {
    const out = await inner(args);
    calls.push({ name: tool.name, args, out: String(typeof out === "string" ? out : out?.text ?? "").slice(0, 1500) });
    return out;
  };
}

/**
 * What each step is asked to do. `want` is a tool the step has to have
 * called for the row to count. The openings are the tiles' own
 * suggestions, with the template's "@agent" and "/skill" left off: the
 * executor pins both. One suggestion is left out on purpose: "Serve this
 * page locally" starts a server that outlives the run.
 */
const dayOnly = (n) => day(n, 0).slice(0, 10);
/** The next day with this weekday number (0 Sunday), never today. */
const nextWeekday = (wd) => {
  const ahead = ((wd - new Date().getDay() + 7) % 7) || 7;
  return dayOnly(ahead);
};

const CASES = {
  prompt: [["Write three names for a small bakery, one per line.", null]],
  chat: [["Help me think through a decision I'm weighing: whether to open the bakery on Sundays.", null]],
  "web-search": [
    ["Search the web for what changed in the newest macOS update", "web_search"],
    ["Search the web for reviews before I buy a standing desk", "web_search"],
  ],
  // A third entry says what else has to hold: `unchanged`, the project is
  // as it was seeded; `fails`, the step is meant to fail and say this.
  "develop-app": [
    ["Read my project and describe how it is structured", "read_file|search_code|run_command", { unchanged: true }],
    ["Run my project's tests and explain any failure", "run_command", { unchanged: true }],
    ["Fix the failing test in my project", "write_file|edit_file"],
  ],
  // A plan written inside a run has nobody to approve it: the step fails
  // and says so. A reading is the part of this step an automation can do.
  "control-mac": [
    ["Create a note with my grocery list", null, { fails: "runs only after you approve it" }],
    ["Set a reminder to call Tom at 5pm", null, { fails: "runs only after you approve it" }],
    ["What is on my calendar today?", "mac_recipe"],
    ["What is on my calendar this week?", "mac_recipe"],
  ],
  "file-search": [
    ["Search my files for the TODO comments left in this project", "search_code"],
    ["Search my files for where the login form is defined", "search_code"],
  ],
  "find-file": [
    ["Where is my tax return pdf on my computer?", "find_file"],
    ["Where is a folder called invoices on my computer?", "find_file"],
  ],
  library: [
    ["Search my library for my apartment lease terms", "library_search"],
    ["Search my library for the paper about context windows", "library_search"],
  ],
  "create-document": [
    ["Write a document about a checklist for onboarding someone new and save it as a markdown file.", "write_file"],
    ["Write a document about a meeting-notes template with action items and save it as a markdown file.", "write_file"],
  ],
  // The hand-off file is written by the harness from the reply, not by a
  // call the model makes: what counts is that the file is there.
  "ask-bigger-model": [["design the architecture for my app idea in depth: a bakery order form with online payment", "made:handoff-"]],
  "read-email": [
    ["Did anything important arrive today?", "search_email"],
    ["Find the last email from my accountant", "search_email"],
    ["Send Ana a note that the draft is ready", "send_email"],
  ],
  // `on`: the day the addition has to carry, worked out here.
  calendar: [
    ["What's on my calendar this week?", "read_calendar"],
    ["Add lunch with Ana on Friday at noon, with a Meet link", "add_event", { on: nextWeekday(5) }],
    ["Add finish the deck to my todos for tomorrow", "add_todo", { on: dayOnly(1) }],
  ],
  "send-email": [
    ["Send an email to ana@example.net saying the draft is ready for her to read", "send_email"],
    ["Send an email to myself with a reminder about tomorrow's deadline", "send_email"],
  ],
  screenshot: [
    ["Take a screenshot of the whole screen and describe what's on it", "take_screenshot"],
    ["Take a screenshot and read the error message in it", "take_screenshot"],
  ],
  remember: [
    ["Remember that my team demo is every Thursday", "remember|set_preference"],
    ["Remember that I prefer short, direct answers", "remember|set_preference"],
  ],
};

const filesUnder = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p.slice(ws.length + 1));
    }
  };
  try { walk(dir); } catch { /* not there yet */ }
  return out;
};

const rows = [];
const availability = {};
for (const ability of ABILITIES) {
  availability[ability.id] = abilityAvailability(ability, registry, []);
}
console.log("availability in this run (scratch settings, a stand-in account, desktop control on):");
for (const [id, a] of Object.entries(availability)) console.log(`  ${id.padEnd(18)} ${a}`);
console.log("");

for (const ability of ABILITIES) {
  if (ONLY.length > 0 && !ONLY.includes(ability.id)) continue;
  const cases = CASES[ability.id];
  if (!cases) {
    rows.push({ ability: ability.id, skipped: availability[ability.id] === "available" ? "no case written" : `not run: ${availability[ability.id]}` });
    console.log(`${ability.id.padEnd(18)} not run (${availability[ability.id]})`);
    continue;
  }
  for (const [prompt, want, also = {}] of cases) {
    for (let rep = 0; rep < REPS; rep++) {
      calls = [];
      bridge = [];
      seed();
      const before = new Set(filesUnder(ws));
      const waitingBefore = outbox.listDrafts ? outbox.listDrafts().length : 0;
      const started = Date.now();
      const events = [];
      let status = "threw";
      let error = "";
      try {
        if (CHAT) {
          // The same words typed to that agent in a conversation, where a
          // question back is allowed: for a change that reaches both.
          const result = await runTurn(prompt, [], registry, startSession(), {}, { specialist: ability.specialist });
          events.push({ type: "node_finished", reply: result.reply, artifacts: [] });
          status = "succeeded";
        } else {
          const run = await runPipeline(
            { id: `bench-${ability.id}-${rows.length}`, name: "(draft)", description: "", nodes: [{ id: "n1", abilityId: ability.id, prompt }], edges: [], createdAt: Date.now(), lastRunAt: null },
            registry,
            (e) => { if (e.type !== "node_content") events.push(e); },
          );
          status = run.status;
        }
      } catch (err) {
        error = String(err?.message ?? err);
      }
      const done = events.find((e) => e.type === "node_finished");
      const failed = events.find((e) => e.type === "node_failed");
      const tools = calls.map((c) => c.name);
      const made = filesUnder(ws).filter((f) => !before.has(f));
      const called =
        want === null ? true : want.startsWith("made:") ? made.some((f) => f.includes(want.slice(5))) : tools.some((t) => new RegExp(`^(?:${want})$`).test(t));
      // A step that ends on a question has nobody to answer it. Not part of
      // "ok": said beside it, because it is the commonest quiet failure.
      const reply = String(done?.reply ?? "").trim();
      const asks = /\?\s*$/.test(reply);
      const waiting = (outbox.listDrafts ? outbox.listDrafts().length : 0) - waitingBefore;
      const changed = Object.keys(SEED).filter((rel) => {
        try { return readFileSync(join(ws, rel), "utf8") !== SEED[rel]; } catch { return true; }
      });
      const reason = error || failed?.error || "";
      const row = {
        ability: ability.id,
        prompt,
        rep,
        ok: also.fails
          ? status === "failed" && reason.includes(also.fails)
          : status === "succeeded" && called && Boolean(done?.reply?.trim()) && !(also.unchanged && changed.length > 0) &&
            (!also.on || bridge.some((b) => String(b.args?.start ?? b.args?.due ?? "").startsWith(also.on))),
        status,
        changed,
        error: reason,
        want,
        tools,
        bridge: bridge.map((b) => b.op),
        // What was asked of the account when something was added: the day
        // is the part a model this size gets wrong.
        added: bridge.filter((b) => b.op === "calendar.add" || b.op === "tasks.add").map((b) => ({ op: b.op, title: b.args?.title, start: b.args?.start, end: b.args?.end, due: b.args?.due, meet: b.args?.meet })),
        waiting,
        made,
        asks,
        artifacts: (done?.artifacts ?? []).map((a) => a.type),
        seconds: Math.round((Date.now() - started) / 1000),
        reply: done?.reply ?? "",
        calls,
      };
      rows.push(row);
      console.log(`${row.ok ? "ok  " : "MISS"} ${ability.id.padEnd(18)} ${String(row.seconds).padStart(3)}s  [${tools.join(", ") || "no tool"}]${asks ? " ENDS ON A QUESTION" : ""}  ${prompt.slice(0, 60)}`);
      if (!row.ok || row.error) console.log(`       ${row.status}${row.error ? `: ${row.error.slice(0, 200)}` : ""}${called ? "" : `, wanted ${want}`}${changed.length ? `, changed ${changed.join(", ")}` : ""}`);
      writeFileSync(outFile, JSON.stringify({ model: process.env.ENIO_MODEL, reps: REPS, availability, rows }, null, 2));
    }
  }
}

console.log("");
const byAbility = new Map();
for (const r of rows) {
  if (r.skipped) continue;
  const cur = byAbility.get(r.ability) ?? { ok: 0, n: 0 };
  cur.n++;
  if (r.ok) cur.ok++;
  byAbility.set(r.ability, cur);
}
for (const [id, c] of byAbility) console.log(`${id.padEnd(18)} ${c.ok} of ${c.n}`);
console.log(`\nwritten to ${outFile}. The count is the floor: read the replies.`);
process.exit(0);
