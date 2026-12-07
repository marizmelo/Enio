#!/usr/bin/env node
/**
 * Measure the app Enio's model drafts from a description (src/apps/author.ts),
 * and whether the app it drafted can then be used.
 *
 *   npm run build && node scripts/build-bench.mjs [passes] [out.json] [only]
 *   node scripts/build-bench.mjs 1 - log     # only the descriptions whose name holds "log"
 *   node scripts/build-bench.mjs --drafts-only
 *
 * It needs the model server, and it will not start on one somebody may be
 * chatting with: every turn of theirs waits behind a replay's. Run as
 * above it prints the server's address and stops, before it has asked the
 * server anything. Look at the address, and when nobody is using that
 * server run it again with ENIO_BENCH_SERVER_OK=1 in front. The lines
 * above leave it off on purpose: typed from habit it is no check at all.
 * No cloud model is asked anywhere in it: a draft from a bigger model is a
 * person's press, and nothing here presses.
 *
 * Two halves, each on the model.
 *
 *   draft   every description in build-bench-data.mjs, asked both ways the
 *           author can ask (askEnio): "whole" is the app in one answer,
 *           "things first" is the kinds of thing and then one question per
 *           thing. One attempt each, no second ask and no floor, so the
 *           two are compared on the same footing. For each: the app as it
 *           was read, the notes the reading left, what would stop Add,
 *           the seconds, and what was asked of the server: how many calls
 *           and the most tokens they were allowed to write between them.
 *           "sound" is the loose list in the data: a thing like "book",
 *           called by its name or by nothing, some date, and no
 *           placeholder of the prompt's ("<first option>") left in a name,
 *           a label or an option. Under a draft, "nobody asked for" lists
 *           the labels like nothing the description names. It is printed
 *           and not counted. Then a table by shape, with what a press
 *           costs and how many descriptions that are apps were answered
 *           with no things at all, and every kind of field as the model
 *           wrote it. The kinds kept as text are what TYPE_SYNONYMS is
 *           missing; the ones marked are where it, and not the model,
 *           decided what the form refuses.
 *
 *   in the app   for each description whose draft can be added, in the
 *           shape a person would have got (whole, and things first when
 *           that had nothing in it): the draft is added, then
 *             route  where the example and each told turn goes with the
 *                    app added, by the router as it runs and by the model
 *                    alone;
 *             other  where five requests that are no app's go with the app
 *                    added (OTHERS in the data). One that goes to the
 *                    keeper was taken by this app's example, which is a
 *                    line of the router's prompt from the moment of Add;
 *             told   each told turn through the keeper, judged on the form
 *                    it filled in and never on the reply: the words it
 *                    must hold, the field each belongs in, and the fields
 *                    nobody said anything for;
 *             twice  for a log, the same turn told again after the first
 *                    was saved. It must be a second row: a log called by
 *                    one of its fields makes it a change to the first.
 *
 * It prints every draft and every form. The counts are a floor: a draft
 * can pass every line of the data and still be a poor app, and a form is
 * held to its fields only where the data says which. Read them before
 * changing OUTLINE_SYSTEM, THINGS_SYSTEM, FIELDS_SYSTEM or TYPE_SYNONYMS.
 * The judging is in build-bench-judge.mjs, where src/build-bench.test.ts
 * holds it to drafts and forms written by hand.
 *
 * A draft is asked at temperature 0, so it is asked once whatever
 * `passes` says; `passes` repeats the told turns.
 *
 * Runs in a scratch data dir, so nothing of the person's is read or
 * written; the apps it added are left there to be read, and it says where.
 * The one thing it takes from the real data dir is the embedding model
 * already downloaded there, linked and never fetched: with none, routing
 * is the model's alone and the script says so.
 *
 * ENIO_BENCH_DIST names another build to run from (default `dist`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const built = process.env.ENIO_BENCH_DIST ?? "dist";
const dist = isAbsolute(built) ? built : join(repo, built);
if (!existsSync(join(dist, "apps", "author.js"))) {
  console.error(`${join(built, "apps", "author.js")} is missing — run \`npm run build\` first.`);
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
// Where the embedding model was downloaded to: the real data dir, found
// the way config.ts finds it and before it is redirected.
const realData = process.env.ENIO_DATA_DIR ?? [join(homedir(), ".enio"), join(homedir(), ".maple-agent")].find((dir) => existsSync(dir));
const embeddings = realData && existsSync(join(realData, "embeddings-cache")) ? join(realData, "embeddings-cache") : null;
const scratch = mkdtempSync(join(tmpdir(), "enio-build-bench-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_BUILTIN_SKILLS", "skills"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_BUILTIN_APPS;

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { config } = await load("config.js");

console.log(`model server: ${config.modelBaseUrl}`);
if (process.env.ENIO_BENCH_SERVER_OK !== "1") {
  console.error("Not started: a replay on the model server somebody is chatting with slows every turn of theirs. When nobody is using this one, run it again with ENIO_BENCH_SERVER_OK=1.");
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
try {
  const res = await fetch(`${config.modelBaseUrl}/models`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (err) {
  console.error(`The model server is not reachable at ${config.modelBaseUrl} (${err.message}). Start it with \`enio up\`.`);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}

// A scratch data dir has no embedding model, and the first thing that
// embeds would fetch 130MB into it on every run. The one already on this
// computer is linked in and fetching is switched off, so nothing is
// downloaded and nothing is written through the link. With none, the fast
// tier is absent and the router is the model's alone.
if (embeddings) symlinkSync(embeddings, join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

const { DESCRIPTIONS, OTHERS } = await import(pathToFileURL(join(repo, "scripts", "build-bench-data.mjs")).href);
const { judge, judgeTold, hasField, fieldLabel, placeholders, saidNothingToKeep, kindKey, readKind, kindsWritten, requestMeter, sum } = await import(pathToFileURL(join(repo, "scripts", "build-bench-judge.mjs")).href);
// From here on every chat request is counted with the ceiling it asked
// for. Set after the two checks above, which stay ahead of any request.
const meter = requestMeter(globalThis.fetch, config.modelBaseUrl);
globalThis.fetch = meter.fetch;
const store = await load("memory/store.js");
const a = await load("apps/author.js");
const dr = await load("apps/drafts.js");
const { DESIGN_TYPES, emptyDesign } = await load("apps/design.js");
const { APP_CAPS } = await load("apps/schema/app.js");
const m = await load("apps/manifest.js");
const r = await load("apps/records.js");
const { tellsApp } = await load("app-pick.js");
const { runTurn } = await load("agent.js");
const { route, allSpecialists } = await load("specialists.js");
const { buildRecordTools } = await load("tools/records.js");

const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"));
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const passes = Number(args[0] ?? 1);
const outFile = args[1] && args[1] !== "-" ? args[1] : null;
/** A word of a description's name, to replay only those. */
const only = args[2] ?? null;
const draftsOnly = flags.includes("--drafts-only");

const now = new Date();
const day = (offset) => r.today(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
const median = (xs) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const oneLine = (text, max) => { const flat = String(text ?? "").replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };
const KEEPER = "keeper";
const SHAPES = [["whole", "whole"], ["things_first", "things first"]];

console.log(`model: ${process.env.ENIO_MODEL ?? "(default)"}`);
console.log(`embedding model: ${embeddings ? `linked from ${embeddings}` : "none on this computer, so the router's fast tier is off"}`);

/* ────────────────────────────────────────────────────────── the draft ── */

/** A draft as the editor would show it, in a few lines. */
function shown(view) {
  const design = view.design;
  const lines = [`${design.name || "(no name)"}`];
  for (const t of design.things) {
    lines.push(`  ${t.singular || "?"} / ${t.plural || "?"}, ${t.calledBy ? `called by ${fieldLabel(t, t.calledBy)}` : "entries"}`);
    const fields = t.fields.map((f) => {
      const to = f.type === "belongs_to" ? ` → ${design.things.find((o) => o.id === f.to)?.singular ?? "?"}` : "";
      const options = f.options ? `: ${f.options.map((o) => o.label).join(", ")}` : "";
      return `${f.label} (${f.type}${to}${options})`;
    });
    lines.push(`    ${fields.join(" · ") || "(nothing to fill in)"}`);
  }
  const views = (view.compiled.manifest.views ?? []).map((v) => v.label);
  if (views.length) lines.push(`  views: ${views.join(", ")}`);
  return lines;
}

/** One ask in one shape, and the draft it comes to: made on a draft the
 *  way a run makes it (work in author.ts), so what stops Add is what the
 *  editor would list. */
async function draftOf(d, shape) {
  let asked;
  meter.take();
  try {
    asked = await a.askEnio(d.says, shape);
  } catch (err) {
    return { shape, threw: String(err?.message ?? err), result: { ok: false, reason: "the model server did not answer" }, raw: [], seconds: 0, truncated: false, ceilings: meter.take(), nothing: false, left: 0, draft: null, view: null, notes: [], issues: [], wrong: ["the model server did not answer"], unasked: [] };
  }
  const { result, raw, seconds, truncated } = asked;
  // What the calls were allowed to write between them, whatever they wrote.
  const ceilings = meter.take();
  let draft = null;
  let view = null;
  let refused = null;
  if (result.ok) {
    // The example is the person's to write and no model's: the data's own
    // stands in for it, so its absence is never counted against a draft.
    const fresh = dr.createDraft({ design: { ...emptyDesign(), example: d.example ?? "" } });
    const made = a.designFromOutline(result.outline, fresh.design);
    const saved = dr.applyAuthored(fresh.id, fresh.rev, { design: made.design, by: "enio", description: d.says, notes: [...result.notes, ...made.notes.filter((n) => !result.notes.includes(n))] });
    if (saved.ok) {
      draft = saved.draft;
      view = dr.viewDraft(draft);
    } else refused = saved.reason;
  }
  const notes = draft?.notes ?? (result.ok ? result.notes : []);
  const issues = refused ? [{ path: "(draft)", message: refused }] : (view?.issues ?? []).filter((i) => d.example || i.path !== "example");
  // The first answer is the whole app, or the kinds of thing: `{"things": []}` there is the model saying there is nothing to keep.
  const nothing = saidNothingToKeep(raw[0]);
  const left = view ? placeholders(view.design).length : 0;
  return { shape, result, raw, seconds, truncated, ceilings, nothing, left, draft, view, notes, issues, ...judge(d, result, view, notes, APP_CAPS) };
}

/* Every kind of field as the model wrote it, how it was read, and the
 * labels it was written on. kindKey is the same folding as in author.ts,
 * written again in build-bench-judge.mjs because it is private there. If
 * the two drift apart, a kind is listed here as kept as text and no draft
 * above has the note that says so. */
const LISTED = new Set([...a.OUTLINE_TYPES, ...DESIGN_TYPES].map(kindKey));
const ALSO = new Map(Object.entries(a.TYPE_SYNONYMS).map(([word, type]) => [kindKey(word), type]));
const kinds = new Map();
function countKinds(raw) {
  for (const reply of raw) {
    for (const { written, label } of kindsWritten(reply)) {
      const row = kinds.get(written) ?? { ...readKind(written, LISTED, ALSO), n: 0, labels: [] };
      row.n++;
      if (label && !row.labels.includes(label)) row.labels.push(label);
      kinds.set(written, row);
    }
  }
}

const picked = DESCRIPTIONS.filter((d) => !only || d.name.includes(only));
const out = { model: process.env.ENIO_MODEL ?? null, server: config.modelBaseUrl, at: now.toISOString(), passes, drafts: [], shapes: [], kinds: [], others: null, apps: [] };
const drafted = [];

console.log(`\n== draft (${picked.length} descriptions × ${SHAPES.length} shapes)`);
for (const d of picked) {
  console.log(`\n── ${d.name}${d.open ? `  (not counted: ${d.open})` : ""}`);
  console.log(`   "${d.says}"`);
  const byShape = {};
  for (const [shape, label] of SHAPES) {
    const one = await draftOf(d, shape);
    byShape[shape] = one;
    countKinds(one.raw);
    const wantsDraft = !d.want?.none;
    const ok = one.wrong.length === 0 && (!wantsDraft || (one.view && one.issues.length === 0));
    const mark = d.open ? "·" : ok ? "✔" : "✖";
    console.log(` ${mark} ${label.padEnd(12)} [${one.seconds.toFixed(1)}s, ${one.ceilings.length} ${one.ceilings.length === 1 ? "call" : "calls"}, ${sum(one.ceilings)} tokens asked${one.truncated ? ", cut off at the ceiling" : ""}]${one.wrong.length ? `  — ${one.wrong.join("; ")}` : ""}`);
    if (one.threw) console.log(`     threw: ${oneLine(one.threw, 300)}`);
    // Which way no draft came of it: said to be nothing to keep, or not read.
    if (!one.result.ok && d.want?.none) console.log(`     no draft: ${one.result.reason}`);
    if (one.view) for (const line of shown(one.view)) console.log(`     ${line}`);
    // Printed, not counted: the data's list is loose, so this is where to look and not a verdict.
    for (const line of one.unasked) console.log(`     nobody asked for: ${line}`);
    if (one.nothing && wantsDraft) console.log(`     answered with no things at all, for a description that is an app`);
    for (const note of one.notes) console.log(`     note: ${note}`);
    for (const issue of one.issues) console.log(`     stops Add: ${issue.message}  (${issue.path})`);
    // An answer that was not read, or was cut, is shown as it came: what
    // went wrong is in it and nowhere else.
    if (!one.result.ok || one.truncated) one.raw.forEach((reply, i) => console.log(`     reply ${i + 1}: ${oneLine(reply, 600)}`));
    out.drafts.push({ name: d.name, says: d.says, shape, ok, wrong: one.wrong, unasked: one.unasked, placeholders: one.left, nothing: one.nothing, seconds: one.seconds, calls: one.ceilings.length, tokensAsked: sum(one.ceilings), truncated: one.truncated, read: one.result.ok, outline: one.result.ok ? one.result.outline : null, reason: one.result.ok ? null : one.result.reason, design: one.view?.design ?? null, notes: one.notes, issues: one.issues, raw: one.raw });
  }
  drafted.push({ d, byShape });
}

/** The draft a person would have got: the whole answer, and the other
 *  way of asking only when that one had nothing in it (fromEnio). */
const got = ({ byShape }) => {
  const whole = byShape.whole;
  if (whole.result.ok && hasField(whole.result.outline)) return whole;
  const next = byShape.things_first;
  // Both were asked, and the person waited for both. The press ends on
  // nothing to keep only when both answers said so.
  return { ...next, seconds: whole.seconds + next.seconds, raw: [...whole.raw, ...next.raw], ceilings: [...whole.ceilings, ...next.ceilings], truncated: whole.truncated || next.truncated, nothing: whole.nothing && next.nothing };
};
const addable = (g) => Boolean(g.view) && g.issues.length === 0;

console.log(`\n== by shape`);
const counted = drafted.filter(({ d }) => !d.open);
const wanting = counted.filter(({ d }) => !d.want?.none);
const of = (n, all) => `${n}/${all}`;
/* One column each: its heading, and what it says of a shape. `all` is
 * every counted description in that shape and `apps` the ones that are
 * apps; both are lists of { d, g }. */
const COLUMNS = [
  ["sound", ({ all }) => of(all.filter(({ g }) => g.wrong.length === 0).length, all.length)],
  ["read", ({ apps }) => of(apps.filter(({ g }) => g.result.ok).length, apps.length)],
  ["can be added", ({ apps }) => of(apps.filter(({ g }) => addable(g)).length, apps.length)],
  ["cut off", ({ all }) => all.filter(({ g }) => g.truncated).length],
  ['"<" kept', ({ all }) => sum(all.map(({ g }) => g.left))],
  ["no things", ({ apps }) => of(apps.filter(({ g }) => g.nothing).length, apps.length)],
  ["calls", ({ all }) => sum(all.map(({ g }) => g.ceilings.length))],
  ["most calls", ({ all }) => Math.max(0, ...all.map(({ g }) => g.ceilings.length))],
  ["most tokens asked", ({ all }) => Math.max(0, ...all.map(({ g }) => sum(g.ceilings)))],
  ["median s", ({ all }) => median(all.map(({ g }) => g.seconds)).toFixed(1)],
  ["longest s", ({ all }) => Math.max(0, ...all.map(({ g }) => g.seconds)).toFixed(1)],
  ["notes", ({ all }) => sum(all.map(({ g }) => g.notes.length))],
];
const SHAPE_WIDTH = 24;
console.log(`${"shape".padEnd(SHAPE_WIDTH)} ${COLUMNS.map(([heading]) => heading.padEnd(heading.length + 3)).join("")}`.trimEnd());
const byShapeRows = [];
const row = (label, pick) => {
  const all = counted.map((x) => ({ d: x.d, g: pick(x) }));
  const apps = all.filter(({ d }) => !d.want?.none);
  const cells = COLUMNS.map(([heading, cell]) => [heading, cell({ all, apps })]);
  console.log(`${label.padEnd(SHAPE_WIDTH)} ${cells.map(([heading, value]) => String(value).padEnd(heading.length + 3)).join("")}`.trimEnd());
  byShapeRows.push({ shape: label, ...Object.fromEntries(cells), nothing: apps.filter(({ g }) => g.nothing).map(({ d }) => d.name), longest: all.reduce((most, x) => (sum(x.g.ceilings) > sum(most?.g.ceilings ?? []) ? x : most), null) });
};
for (const [shape, label] of SHAPES) row(label, (x) => x.byShape[shape]);
row("whole, then things first", got);
console.log(`"sound" counts a description that is not an app as sound when no draft came of it. "read", "can be added" and "no things" are of the ${wanting.length} that are apps.`);
console.log(`'"<" kept' is how many names, labels and options held a "<": the prompt's own placeholder given back. It should be 0.`);
console.log(`"no things" is how many descriptions that are apps were answered {"things": []}, which the prompt offers for what is not an app.`);
for (const r of byShapeRows) if (r.nothing.length) console.log(`  ${r.shape}: ${r.nothing.join(", ")}`);
console.log(`"whole, then things first" is one press of Draft. "most tokens asked" is the most its calls were allowed to write between them: what the press can cost the server, not what it wrote.`);
const press = byShapeRows.at(-1).longest;
if (press) console.log(`  the most a press asked for: ${press.g.ceilings.length} calls, ${press.g.ceilings.join(" + ")} tokens (${press.d.name})`);
out.shapes = byShapeRows.map(({ longest, ...rest }) => ({ ...rest, mostAsked: longest ? { name: longest.d.name, ceilings: longest.g.ceilings } : null }));

console.log(`\n== kinds of field, as the model wrote them`);
const kindRows = [...kinds.entries()].sort((x, y) => y[1].n - x[1].n);
const quoted = (xs) => xs.map((x) => JSON.stringify(x)).join(", ");
// The labels are shown for a kind that is not on the list: they are what
// says whether the reading of it was right.
for (const [written, k] of kindRows) {
  const on = k.how !== "on the list" && k.labels.length ? `  on ${k.labels.slice(0, 4).join(", ")}${k.labels.length > 4 ? ", …" : ""}` : "";
  console.log(`${String(k.n).padStart(4)}  ${JSON.stringify(written).padEnd(22)} ${k.how}${k.moved ? `  ◀ the table made it ${k.moved}` : ""}${on}`);
}
if (kindRows.length === 0) console.log("(none)");
const fell = kindRows.filter(([, k]) => k.how === "kept as text");
console.log(fell.length ? `kept as text, and so what TYPE_SYNONYMS is missing or the prompt lets through: ${quoted(fell.map(([w]) => w))}` : "none was kept as text.");
// As loud as the line above. A word off the list is text when left alone,
// and text takes anything: where the table made it something else, the
// table decided what the form refuses. "time" as a date and time refused
// a run's "25:30".
const movedRows = kindRows.filter(([, k]) => k.moved);
console.log(movedRows.length ? `◀ made another kind by TYPE_SYNONYMS, where the model's word alone is text. Check each against the labels beside it: ${movedRows.map(([w, k]) => `${JSON.stringify(w)} → ${k.how.replace("read as ", "")}`).join(", ")}` : "TYPE_SYNONYMS made no kind something other than text.");
out.kinds = kindRows.map(([written, k]) => ({ written, ...k }));

/* ───────────────────────────────────────────────────────── in the app ── */

async function tell(registry, say, history = [], sessionId = store.startSession()) {
  const widgets = [];
  const steps = [];
  const notices = [];
  let reply = "";
  const started = Date.now();
  try {
    const result = await runTurn(
      say,
      history.map((x) => ({ ...x })),
      registry,
      sessionId,
      {
        onWidget: (w) => widgets.push(w),
        onToolStart: (name, toolArgs) => steps.push({ name, args: JSON.stringify(toolArgs ?? {}) }),
        onRestart: (reason) => notices.push(reason),
        onNotice: (text) => notices.push(text),
      },
      // The turn is already the keeper's, as in app-bench: where it is
      // routed is the half above. Which app is the harness's pick.
      { specialist: KEEPER },
    );
    reply = result.reply;
  } catch (err) {
    reply = `THREW ${err}`;
  }
  return { widgets, steps, notices, reply, sessionId, ms: Date.now() - started, form: widgets.filter((w) => w.type === "form").at(-1) ?? null };
}

function printTurn(turn) {
  console.log(`      calls: ${turn.steps.map((s) => `${s.name}(${s.args})`).join("  ") || "(none)"}`);
  if (turn.notices.length) console.log(`      said : ${turn.notices.join(" · ")}`);
  if (turn.form) {
    // A row it points at is stored by id; its name is what a reader checks.
    const points = Object.values(turn.form.titles ?? {});
    console.log(`      form : ${turn.form.collection} ${JSON.stringify(turn.form.values)}${points.length ? `  points at: ${points.join(", ")}` : ""}${turn.form.recordId ? `  changed: ${turn.form.changed.join()}` : ""}`);
  }
  console.log(`      reply: ${oneLine(turn.reply, 400)}`);
}

/** Save a filled form the way the card's button does (the save route
 *  calls this and nothing else writes a row). */
function save(form) {
  const app = m.appById(form.app);
  return app ? r.settleProposal(app, form.id, { save: form.values }) : { ok: false, reason: "the app is gone" };
}

/**
 * The line the window leaves under a saved card. recordOutcome in
 * src/routes/apps-routes.ts writes it and is not exported, so these are
 * its words again. They are read back by the harness on the next turn
 * (formsAsCalls), so a change to that wording is a change here.
 */
function savedLine(form, done) {
  const app = m.appById(form.app);
  const collection = m.collectionOf(app, done.proposal.ref);
  const title = r.titleOf(collection, done.row);
  const prose = collection.fields.find((f) => f.id === collection.titleField)?.type === "longText";
  return `You saved ${prose ? `the ${collection.singular} "${title.length > 60 ? `${title.slice(0, 60)}…` : title}"` : title} to ${m.homeName(app, done.proposal.ref)}.`;
}

/** An app with nothing in it and no form waiting, as it is when just added. */
function empty(app) {
  for (const p of r.pendingProposals(app)) r.settleProposal(app, p.id, { discard: true });
  for (const c of app.manifest.collections) for (const existing of r.listRows(app, c.id)) r.deleteRow(app, c.id, existing.id);
}

let routeRight = 0;
let routeTotal = 0;
let toldRight = 0;
let toldTotal = 0;
let twiceRight = 0;
let twiceTotal = 0;
let othersTaken = 0;
let othersTakenAlone = 0;
let othersTotal = 0;
let added = 0;

const usable = drafted.filter(({ d }) => d.example && d.told?.length);
/** With no embedding model the router is the model already, and asking
 *  it a second time with the fast tier off would be the same question. */
const fastTier = config.fastRoute && Boolean(embeddings);
/** Where a message goes: by the router as it runs, and by the model alone
 *  when there is a fast tier to switch off for the one call (route-bench). */
async function whereTo(text) {
  const combined = await route(text);
  let alone = null;
  if (fastTier) {
    config.fastRoute = false;
    try {
      alone = await route(text);
    } finally {
      config.fastRoute = true;
    }
  }
  return { combined, alone };
}
if (!draftsOnly) {
  console.log(`\n== in the app (${usable.length} descriptions with an example and told turns; told × ${passes})`);
  console.log(`agents with no app added: ${allSpecialists().map((s) => s.name).join(", ")}`);
  console.log(fastTier ? "route is the router as it runs; the model alone is named beside it where the two differ." : "route is the model's: the fast tier is off.");
  // Before any app is added there is no keeper to take them. Where each
  // goes now is what "taken" below is a change from.
  console.log(`requests that are no app's, with no app added:`);
  out.others = [];
  for (const o of OTHERS) {
    const { combined, alone } = await whereTo(o.say);
    console.log(`   ${o.what.padEnd(10)} "${o.say}" → ${combined}${alone && alone !== combined ? `  (the model alone: ${alone})` : ""}${combined === o.to ? "" : `  (route-bench gives ${o.to})`}`);
    out.others.push({ ...o, combined, alone });
  }
}
for (const entry of draftsOnly ? [] : usable) {
  const { d } = entry;
  const g = got(entry);
  const shapeLabel = SHAPES.find(([shape]) => shape === g.shape)[1];
  if (!addable(g)) {
    console.log(`\n── ${d.name}: not added. ${g.view ? `Add is stopped: ${g.issues.map((i) => i.message).join(" ")}` : `No draft (${shapeLabel}).`}`);
    out.apps.push({ name: d.name, shape: g.shape, added: false, why: g.view ? g.issues : g.result.reason ?? null });
    continue;
  }
  const done = dr.addDraft(g.draft.id, g.draft.rev);
  if (!done.ok) {
    console.log(`\n── ${d.name}: not added. ${done.reason}${done.issues ? ` ${done.issues.map((i) => i.message).join(" ")}` : ""}`);
    out.apps.push({ name: d.name, shape: g.shape, added: false, why: done.reason });
    continue;
  }
  added++;
  const app = m.appById(done.appId);
  const tools = buildRecordTools();
  const registry = { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] };
  console.log(`\n── ${d.name}: added as ${app.manifest.name} (${shapeLabel})${done.added.length > 1 ? `, with ${done.added.slice(0, -1).join(", ")}` : ""}`);
  for (const flag of g.view.flags) console.log(`   the editor says: ${flag.message}`);
  const record = { name: d.name, shape: g.shape, added: true, app: app.id, routes: [], others: [], told: [], twice: null };

  // Where each goes with this one app added. The example is a line of the
  // router's prompt once the app is added, so it is the easy one.
  const asked = [...new Set([d.example, ...d.told.map((t) => t.say)])];
  for (const text of asked) {
    const { combined, alone } = await whereTo(text);
    const ok = combined === KEEPER;
    if (!d.routeOpen) {
      routeTotal++;
      if (ok) routeRight++;
    }
    console.log(`   route ${d.routeOpen ? "·" : ok ? "✔" : "✖"} "${text}" → ${combined}${alone && alone !== combined ? `  (the model alone: ${alone})` : ""}${d.routeOpen ? `  (not counted: ${d.routeOpen})` : ""}`);
    record.routes.push({ text, combined, alone });
  }

  // The other way round: what this app's example took that was never its
  // own. The router's examples are judged by the cases they were not
  // written for, and the app's own requests are the ones it was.
  for (const o of OTHERS) {
    const { combined, alone } = await whereTo(o.say);
    const taken = combined === KEEPER;
    othersTotal++;
    if (taken) othersTaken++;
    // The fast tier can keep a request where it was while the model, with
    // this app's example in its prompt, would have given it away.
    if (alone === KEEPER) othersTakenAlone++;
    console.log(`   other ${taken ? "✖" : "✔"} ${o.what}: "${o.say}" → ${combined}${taken ? `, taken from ${o.to}` : ""}${alone && alone !== combined ? `  (the model alone: ${alone})` : ""}`);
    record.others.push({ ...o, combined, alone, taken });
  }

  for (let pass = 0; pass < passes; pass++) {
    empty(app);
    for (const t of d.told) {
      const turn = await tell(registry, t.say);
      const wrong = judgeTold(t, turn, day);
      if (!d.toldOpen) {
        toldTotal++;
        if (wrong.length === 0) toldRight++;
      }
      // Whether the grammar heard it as something told (tellsApp): a turn
      // it did not hear keeps the tools that read, and may search instead.
      const heard = tellsApp(t.say) ? "" : ", not heard as told";
      console.log(`   told  ${d.toldOpen ? "·" : wrong.length === 0 ? "✔" : "✖"} "${t.say}" [${turn.ms}ms${heard}]${wrong.length ? `  — ${wrong.join("; ")}` : ""}${d.toldOpen ? `  (not counted: ${d.toldOpen})` : ""}`);
      printTurn(turn);
      let kept = null;
      if (t.save && turn.form) {
        kept = save(turn.form);
        console.log(`      ${kept.ok ? "saved, for the next turn to name" : `could not be saved: ${kept.reason}`}`);
      }
      for (const p of r.pendingProposals(app)) r.settleProposal(app, p.id, { discard: true });
      record.told.push({ say: t.say, pass, ok: wrong.length === 0, wrong, heard: !heard, ms: turn.ms, calls: turn.steps, notices: turn.notices, form: turn.form ? { collection: turn.form.collection, values: turn.form.values, recordId: turn.form.recordId } : null, saved: kept ? kept.ok : null, reply: turn.reply });
    }
  }

  if (d.twice) {
    empty(app);
    twiceTotal++;
    const first = await tell(registry, d.twice);
    let verdict = "";
    let second = null;
    const kept = first.form && !first.form.recordId ? save(first.form) : null;
    if (!first.form) verdict = "the first was not filled in";
    else if (first.form.recordId) verdict = "the first was a change to a row in an empty app";
    else if (!kept.ok) verdict = `the first could not be saved: ${kept.reason}`;
    else {
      // The thread as the window leaves it: the request, the harness's
      // account of the form, and its line when the person saved.
      const thread = [
        { role: "user", content: d.twice },
        { role: "assistant", content: first.reply },
        { role: "assistant", content: savedLine(first.form, kept) },
      ];
      second = await tell(registry, d.twice, thread, first.sessionId);
      if (!second.form) verdict = `the second is not a new row: ${oneLine(second.reply, 80)}`;
      else if (second.form.recordId) verdict = `the second is a change to ${second.form.title ?? "the first"}, not a new row`;
    }
    if (!verdict) twiceRight++;
    // Not heard as told, the second telling keeps the tools that read: a miss here may then be a search and not a change.
    console.log(`   twice ${verdict ? "✖" : "✔"} "${d.twice}"${tellsApp(d.twice) ? "" : " [not heard as told]"}${verdict ? `  — ${verdict}` : "  (a second row)"}`);
    console.log(`     first:`);
    printTurn(first);
    if (second) {
      console.log(`     again:`);
      printTurn(second);
    }
    record.twice = { say: d.twice, ok: !verdict, verdict, first: { form: first.form?.values ?? null, reply: first.reply }, second: second ? { form: second.form?.values ?? null, recordId: second.form?.recordId ?? null, reply: second.reply } : null };
  }

  // One app at a time: with twenty added, which app a turn is in would be
  // a question about the bench's apps and not about this one.
  r.closeAppData();
  for (const id of [...done.added].reverse()) {
    const gone = m.removeApp(id);
    if (!gone.ok) console.log(`   (${id} could not be taken away again: ${gone.reason})`);
  }
  out.apps.push(record);
}

if (!draftsOnly) {
  console.log(`\nadded: ${added}/${usable.length}`);
  console.log(`route: ${routeRight}/${routeTotal}`);
  console.log(`others taken by the keeper: ${othersTaken}/${othersTotal}  (0 is sound: none of them is any app's)`);
  if (fastTier) console.log(`  and by the model alone, with the fast tier off: ${othersTakenAlone}/${othersTotal}`);
  console.log(`told: ${toldRight}/${toldTotal}`);
  console.log(`twice: ${twiceRight}/${twiceTotal}`);
  console.log(`The apps as they were added are under ${join(scratch, "data", "apps", ".removed")}.`);
}
if (outFile) {
  writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(`written to ${outFile}`);
}
// onnxruntime aborts on a normal exit after the embedding model has loaded.
process.exit(0);
