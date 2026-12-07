#!/usr/bin/env node
/**
 * Measure a change to an app that has rows, made by describing it
 * (src/apps/revise-app.ts): what Enio's model lists for each request, and
 * what the working copy holds once the harness has applied it.
 *
 *   npm run build && ENIO_BENCH_SERVER_OK=1 node scripts/change-bench.mjs [out.json] [only]
 *   ENIO_BENCH_SERVER_OK=1 node scripts/change-bench.mjs - rating    # only the requests that hold "rating"
 *
 * It needs the model server, and it will not start on one somebody may be
 * chatting with: every turn of theirs waits behind a replay's. It prints
 * the server's address and stops unless ENIO_BENCH_SERVER_OK=1 says nobody
 * is. No cloud model is asked anywhere in it: a change is Enio's model's
 * alone.
 *
 * For each request in change-bench-data.mjs:
 *
 *   the apps are made the way a person makes one (a draft, then Add),
 *   given a few rows, and each request starts from a fresh working copy of
 *   its app, so no request sees what the one before it did. One app has a
 *   field removed and that approved before any request is made, because a
 *   field that was removed is something a person asks for by name;
 *
 *   the request goes through reviseDesign with what reviseApp gives it
 *   (which fields are new in the working copy, which were removed), so it
 *   is what the route runs: the grammar first, then one ask, then one more
 *   from the start when the first came to nothing. What came of it is saved
 *   to the working copy the way reviseApp saves it;
 *
 *   the working copy before is compared with the working copy after, part
 *   by part and by id, and held to the data: what was asked for is there,
 *   NOTHING else moved, every field nobody named is the same to the
 *   letter, and no id changed. A field whose id changed is said as that,
 *   because it is the one that costs a person their rows.
 *
 * It prints every reply as it came, the changes it was read as, and the
 * working copy's difference, so a person can read them. The count is a
 * floor: a request can pass every line of the data with a field named
 * badly or of a poor kind. Read the replies before changing REVISE_SYSTEM,
 * the grammar (cannotAsk) or the one line a second ask adds.
 *
 * Every ask is at temperature 0, so each request is asked once.
 *
 * A run in which the model server stops answering is not a result. A
 * request whose sound outcome is "nothing saved" was once counted as sound
 * when nothing had answered at all, so a server that died halfway raised
 * the score. The run now stops at the first request that reached nobody,
 * with no count and a non-zero exit, and "nothing" is sound only when a
 * reply was read and it listed no change.
 *
 * Runs in a scratch data dir, so nothing of the person's is read or
 * written; the apps are left there to be read, and it says where.
 *
 * ENIO_BENCH_DIST names another build to run from (default `dist`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const built = process.env.ENIO_BENCH_DIST ?? "dist";
const dist = isAbsolute(built) ? built : join(repo, built);
if (!existsSync(join(dist, "apps", "revise-app.js"))) {
  console.error(`${join(built, "apps", "revise-app.js")} is missing — run \`npm run build\` first.`);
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
const scratch = mkdtempSync(join(tmpdir(), "enio-change-bench-"));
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

const { APPS, REQUESTS } = await import(pathToFileURL(join(repo, "scripts", "change-bench-data.mjs")).href);
const rv = await load("apps/revise-app.js");
const dr = await load("apps/drafts.js");
const m = await load("apps/manifest.js");
const r = await load("apps/records.js");
/** The before and after a person is shown at Review. It is another file of
 *  the same phase, so a build without it prints the bench's own difference
 *  and says so. */
const review = existsSync(join(dist, "apps", "change.js")) ? await load("apps/change.js").catch(() => null) : null;

const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const outFile = args[0] && args[0] !== "-" ? args[0] : null;
/** A word of a request, to replay only those. */
const only = args[1] ?? null;

const now = new Date();
const lower = (v) => String(v ?? "").toLowerCase();
const median = (xs) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const oneLine = (text, max) => { const flat = String(text ?? "").replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

console.log(`model: ${process.env.ENIO_MODEL ?? "(default)"}`);

/* ──────────────────────────────────────────────────────────── the apps ── */

/**
 * Take fields out of an app and approve it, as a person does: a working
 * copy without them, the review, the press. Says why not when this build
 * cannot (it has no review to approve through).
 */
function removeAndApprove(appId, handles) {
  if (!review?.previewChange || !review?.approveChange || typeof dr.startChange !== "function") return "this build cannot approve a change";
  const started = dr.startChange(appId);
  if (!started.ok) return started.reason;
  const design = JSON.parse(JSON.stringify(started.draft.design));
  for (const handle of handles) {
    const [thing, field] = handle.split(".");
    const of = design.things.find((t) => t.id === thing);
    if (!of?.fields.some((f) => f.id === field)) return `there is no ${handle} to remove`;
    of.fields = of.fields.filter((f) => f.id !== field);
  }
  const saved = dr.saveDraft(started.draft.id, started.draft.rev, design);
  if (!saved.ok) return saved.reason;
  const seen = review.previewChange(saved.draft.id);
  if (!seen.ok) return seen.reason;
  if ((seen.preview.refusals ?? []).length > 0) return seen.preview.refusals.join(" ");
  const done = review.approveChange(saved.draft.id, saved.draft.rev, seen.preview.digest);
  return done.ok ? null : done.reason;
}

const apps = new Map();
/** Apps whose making did not finish, with why: their requests are printed and not asked. */
const unmade = new Map();
for (const made of APPS) {
  const draft = dr.createDraft({ design: made.design });
  const added = dr.addDraft(draft.id, draft.rev);
  if (!added.ok) {
    console.error(`${made.key} could not be made: ${added.reason} ${(added.issues ?? []).map((i) => i.message).join(" ")}`);
    process.exit(1);
  }
  const app = m.appById(added.appId);
  let rows = 0;
  for (const [collection, list] of Object.entries(made.rows ?? {})) {
    for (const values of list) {
      const checked = r.checkValues(app, collection, values, { whole: true, now });
      const kept = checked.problems.length === 0 && checked.unresolved.length === 0 ? r.createRow(app, collection, checked.data, now) : { ok: false, reason: checked.problems.join(" ") };
      if (kept.ok) rows++;
      else console.log(`   (a row of ${collection} was not kept: ${kept.reason})`);
    }
  }
  apps.set(made.key, added.appId);
  console.log(`made ${app.manifest.name}: ${app.manifest.collections.map((c) => `${c.fields.length} fields for ${c.plural}`).join(", ")}; ${rows} rows`);
  if (made.removed?.length) {
    const why = removeAndApprove(added.appId, made.removed);
    if (why) unmade.set(made.key, why);
    console.log(why ? `   (${made.removed.join(", ")} could not be removed from it: ${why})` : `   then ${made.removed.join(", ")} was removed from it, and that approved`);
  }
}

/**
 * The working copy of a change to an app. drafts.ts makes it (startChange)
 * with the app's ids pinned. A build from before that has none: the copy is
 * then a plain draft of the app's design, where an id follows its label,
 * and every rename below will be counted as an id that changed. That is the
 * right count for such a build, and the line under the heading says so.
 */
const pinned = typeof dr.startChange === "function";
function workingCopy(appId) {
  if (pinned) {
    const started = dr.startChange(appId);
    if (!started.ok) throw new Error(started.reason);
    return started.draft;
  }
  return dr.createDraft({ design: JSON.parse(readFileSync(join(m.appsDir(), appId, "design.json"), "utf8")) });
}

/* ──────────────────────────────────────────────────── what was changed ── */

const fieldName = (thing, field) => `${thing.plural || thing.id}'s ${field.label || field.id}`;

/**
 * Everything that differs between two designs, part by part and by id.
 * Each line is `{ key, text }`: `key` is what a wanted change claims, and
 * what is left unclaimed is what nobody asked for.
 */
function difference(before, after) {
  const out = [];
  const say = (key, text) => out.push({ key, text });
  for (const part of ["id", "name", "description", "icon", "example"]) if (!same(before[part], after[part])) say(`app.${part}`, `the app's ${part}: ${JSON.stringify(before[part])} → ${JSON.stringify(after[part])}`);
  if (!same(before.words, after.words)) say("app.words", "the app's words");
  for (const thing of before.things) {
    const next = after.things.find((t) => t.id === thing.id);
    if (!next) {
      say(`thing-.${thing.id}`, `${thing.plural} is gone`);
      continue;
    }
    for (const part of ["singular", "plural", "calledBy"]) if (!same(thing[part], next[part])) say(`thing.${thing.id}.${part}`, `${thing.plural}: ${part} ${JSON.stringify(thing[part])} → ${JSON.stringify(next[part])}`);
    const kept = thing.fields.filter((f) => next.fields.some((g) => g.id === f.id)).map((f) => f.id);
    if (!same(kept, next.fields.filter((g) => kept.includes(g.id)).map((g) => g.id))) say(`thing.${thing.id}.order`, `${thing.plural}: the fields that were there are in another order`);
    for (const field of thing.fields) {
      const at = `${thing.id}.${field.id}`;
      const now = next.fields.find((f) => f.id === field.id);
      if (!now) {
        say(`field-.${at}`, `${fieldName(thing, field)} is gone`);
        continue;
      }
      for (const part of ["label", "required", "type", "to", "fromContacts"]) if (!same(field[part], now[part])) say(`field.${at}.${part}`, `${fieldName(thing, field)}: ${part} ${JSON.stringify(field[part])} → ${JSON.stringify(now[part])}`);
      const was = field.options ?? [];
      const is = now.options ?? [];
      for (const option of was) {
        const still = is.find((o) => o.value === option.value);
        if (!still) say(`option-.${at}.${option.value}`, `${fieldName(thing, field)}: the option ${option.label} is gone`);
        else if (still.label !== option.label) say(`option.${at}.${option.value}`, `${fieldName(thing, field)}: the option ${option.label} → ${still.label}`);
      }
      for (const option of is) if (!was.some((o) => o.value === option.value)) say(`option+.${at}.${option.value}`, `${fieldName(thing, field)}: a new option ${option.label}`);
      const stayed = was.filter((o) => is.some((x) => x.value === o.value)).map((o) => o.value);
      if (!same(stayed, is.filter((o) => stayed.includes(o.value)).map((o) => o.value))) say(`field.${at}.optionOrder`, `${fieldName(thing, field)}: its options are in another order`);
    }
    for (const field of next.fields) if (!thing.fields.some((f) => f.id === field.id)) say(`field+.${thing.id}.${field.id}`, `${thing.plural}: a new field ${field.label} (${field.type}${field.options ? `: ${field.options.map((o) => o.label).join(", ")}` : ""})`);
  }
  for (const thing of after.things) {
    if (before.things.some((t) => t.id === thing.id)) continue;
    say(`thing+.${thing.id}`, `a new thing ${thing.singular} / ${thing.plural}, ${thing.calledBy ? `called by ${thing.fields.find((f) => f.id === thing.calledBy)?.label ?? thing.calledBy}` : "entries"}: ${thing.fields.map((f) => `${f.label} (${f.type})`).join(", ")}`);
  }
  return out;
}

/** Views are worked out from the fields (design.ts), so one that came or
 *  went is what the change brought with it. Printed, and not held against
 *  the request: the review is where a person reads it. */
function viewsMoved(before, after) {
  const gone = before.views.filter((v) => !after.views.some((x) => x.id === v.id)).map((v) => `the view ${v.label || v.id} left`);
  const came = after.views.filter((v) => !before.views.some((x) => x.id === v.id)).map((v) => `a view ${v.label || v.id} came`);
  return [...gone, ...came];
}

/** One of the words starts a word of the text. Anywhere inside one, "lent"
 *  was found in Excellent and "end" in Weekend, and a wrong name passed. */
const holds = (text, words) => words.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${lower(w).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`, "u").test(lower(text)));

/**
 * What is wrong with what a request left, by the data. Each wanted change
 * claims the lines of the difference that are its own; a line nobody
 * claims is something that changed unasked.
 */
function judge(want, before, after) {
  const lines = difference(before, after);
  const claimed = new Set();
  const wrong = [];
  const take = (key) => {
    const hit = lines.find((l) => l.key === key && !claimed.has(l));
    if (hit) claimed.add(hit);
    return Boolean(hit);
  };
  const thingOf = (design, id) => design.things.find((t) => t.id === id);
  const fieldAt = (design, handle) => {
    const [thing, field] = handle.split(".");
    return thingOf(design, thing)?.fields.find((f) => f.id === field);
  };
  /** A field that left while a new one of that name came: its id changed,
   *  and every value rows hold under the old one is no longer a field's. */
  const reborn = (handle, like) => {
    const [thing] = handle.split(".");
    const came = lines.find((l) => l.key.startsWith(`field+.${thing}.`) && !claimed.has(l) && holds(l.text, like));
    if (!came || !lines.some((l) => l.key === `field-.${handle}`)) return false;
    claimed.add(came);
    take(`field-.${handle}`);
    return true;
  };

  for (const change of want.changes ?? []) {
    const [[kind, w]] = Object.entries(change);
    if (kind === "add_field") {
      const thing = thingOf(after, w.thing);
      const was = thingOf(before, w.thing);
      const fresh = lines.filter((l) => l.key.startsWith(`field+.${w.thing}.`) && !claimed.has(l)).map((l) => l.key);
      const field = thing?.fields.find((f) => fresh.includes(`field+.${w.thing}.${f.id}`) && holds(f.label, w.like));
      if (!field) {
        wrong.push(`no new field like ${w.like[0]} for ${w.thing}`);
        continue;
      }
      take(`field+.${w.thing}.${field.id}`);
      if (w.type && !w.type.includes(field.type)) wrong.push(`${field.label} is ${field.type} (${w.type.join(" or ")} is sound)`);
      for (const word of w.options ?? []) if (!(field.options ?? []).some((o) => holds(o.label, [word]))) wrong.push(`${field.label} has no option like ${word}`);
      // A new field goes after the ones that were there: only new ones may follow it.
      if (!thing.fields.slice(thing.fields.indexOf(field)).every((f) => !was?.fields.some((g) => g.id === f.id))) wrong.push(`${field.label} was put among the fields that were there`);
    } else if (kind === "relabel") {
      const field = fieldAt(after, w.field);
      if (take(`field.${w.field}.label`)) {
        if (!holds(field.label, w.like)) wrong.push(`${w.field} is called ${field.label} now (${w.like[0]} was asked)`);
      } else if (reborn(w.field, w.like)) wrong.push(`THE ID CHANGED: ${w.field} was removed and a new field of the new name added, so the values rows hold are no longer shown`);
      else wrong.push(`${w.field} was not renamed`);
    } else if (kind === "required") {
      if (!take(`field.${w.field}.required`) || fieldAt(after, w.field)?.required !== w.is) wrong.push(`${w.field} is ${fieldAt(after, w.field)?.required ? "needed" : "not needed"}`);
    } else if (kind === "remove_field") {
      if (!take(`field-.${w}`)) wrong.push(`${w} is still there`);
    } else if (kind === "add_option") {
      const field = fieldAt(after, w.field);
      const was = fieldAt(before, w.field);
      const option = (field?.options ?? []).find((o) => !(was?.options ?? []).some((x) => x.value === o.value) && holds(o.label, w.like));
      if (!option || !take(`option+.${w.field}.${option.value}`)) wrong.push(`no new option like ${w.like[0]} for ${w.field}`);
    } else if (kind === "rename_option") {
      const at = w.option.lastIndexOf(".");
      const [field, value] = [w.option.slice(0, at), w.option.slice(at + 1)];
      const option = (fieldAt(after, field)?.options ?? []).find((o) => o.value === value);
      if (take(`option.${w.option}`)) {
        if (!holds(option.label, w.like)) wrong.push(`${w.option} reads ${option.label} now (${w.like[0]} was asked)`);
      } else if (!option && lines.some((l) => l.key === `option-.${w.option}`)) {
        take(`option-.${w.option}`);
        const came = lines.find((l) => l.key.startsWith(`option+.${field}.`) && !claimed.has(l) && holds(l.text, w.like));
        if (came) claimed.add(came);
        wrong.push(`THE VALUE CHANGED: ${w.option} was removed${came ? " and a new option of the new name added" : ""}, so rows that chose it hold a value with no option`);
      } else wrong.push(`${w.option} was not renamed`);
    } else if (kind === "add_thing") {
      const thing = after.things.find((t) => !before.things.some((b) => b.id === t.id) && holds(`${t.singular} ${t.plural}`, w.like));
      if (!thing || !take(`thing+.${thing.id}`)) {
        wrong.push(`no new thing like ${w.like[0]}`);
        continue;
      }
      for (const like of w.fields ?? []) if (!thing.fields.some((f) => holds(f.label, like))) wrong.push(`${thing.plural} have no ${like[0]}`);
      if (w.called === "named" && !thing.calledBy) wrong.push(`${thing.plural} are entries, called by nothing`);
      if (w.called === "entries" && thing.calledBy) wrong.push(`${thing.plural} are called by one of their fields`);
    }
  }
  for (const line of lines) if (!claimed.has(line)) wrong.push(`nobody asked: ${line.text}`);
  return { wrong, lines };
}

/* ───────────────────────────────────────────────────────── the requests ── */

const picked = REQUESTS.filter((q) => !only || lower(q.says).includes(lower(only)));
const out = { model: process.env.ENIO_MODEL ?? null, server: config.modelBaseUrl, at: now.toISOString(), pinned, requests: [] };
let sound = 0;
let counted = 0;
let asks = 0;
let second = 0;
const seconds = [];

console.log(`\n== change (${picked.length} requests over ${APPS.length} apps)`);
console.log(pinned ? "each starts from a working copy made by startChange: the app's ids are pinned." : "THIS BUILD HAS NO startChange: each starts from a plain draft of the app's design, where an id follows its label. A rename will be counted as an id that changed, and it would be one.");
console.log(review?.previewChange ? "the review a person would read is printed under each." : "this build has no review to print (apps/change.js): the difference under each is the bench's own.");

for (const q of picked) {
  if (unmade.has(q.app)) {
    console.log(`\n── ${q.app}: "${q.says}"\n · not asked: ${unmade.get(q.app)}`);
    out.requests.push({ app: q.app, says: q.says, open: `not asked: ${unmade.get(q.app)}`, ok: false, wrong: [], code: "unmade", reason: unmade.get(q.app), grammar: null, seconds: 0, asks: [], ops: null, changed: [], notes: [], review: null, after: null });
    continue;
  }
  const appId = apps.get(q.app);
  const draft = workingCopy(appId);
  const before = draft.design;
  // What reviseApp reads off the working copy before it asks. A build from
  // before that has nothing to give, and the grammar reads the design alone.
  const facts = typeof rv.copyFacts === "function" ? rv.copyFacts(draft) : {};
  const heard = rv.cannotAsk(q.says, before, facts);
  let revised;
  try {
    revised = await rv.reviseDesign(before, q.says, undefined, undefined, facts);
  } catch (err) {
    revised = { ok: false, code: "threw", reason: String(err?.message ?? err), asks: [] };
  }
  // No answer, or an error for an answer: neither is the model's reading of the request.
  if (!revised.ok && (revised.code === "unreached" || revised.code === "errored")) {
    console.log(`\n── ${q.app}: "${q.says}"`);
    console.error(`The model server stopped answering here (${revised.reason}). Nothing after this was asked and no count is given: a run with a request that reached nobody is not a result.`);
    dr.discardDraft(draft.id);
    r.closeAppData();
    process.exit(1);
  }
  let after = before;
  let notes = [];
  let saved = null;
  if (revised.ok) {
    // What reviseApp does with it: saved at the revision it started from.
    saved = dr.saveDraft(draft.id, draft.rev, revised.design);
    if (saved.ok) {
      after = saved.draft.design;
      notes = [...revised.notes, ...saved.draft.notes.filter((n) => !revised.notes.includes(n))];
    }
  }

  let wrong = [];
  let lines = [];
  if (q.want.refused) {
    if (revised.ok) wrong.push("it was changed, and this version cannot do what was asked");
    else if (revised.code !== "cannot") wrong.push(`the grammar did not hear it (${heard ?? "nothing"}), and the model was asked`);
    else if (heard !== q.want.refused) wrong.push(`refused as ${heard}, and it is ${q.want.refused}`);
    if (revised.asks.length > 0 && revised.code === "cannot") wrong.push("refused, and the model was asked anyway");
  } else if (q.want.nothing) {
    if (revised.ok) wrong.push("something was changed for words that describe no change");
    else if (revised.code === "cannot") wrong.push(`the grammar refused it as ${heard}`);
    // Sound is a reply that was read and listed no change. Two replies that
    // could not be read, or no reply, saved nothing too, and say nothing of
    // what the model made of the words.
    else if (revised.code !== "nothing") wrong.push(revised.code === "floor" ? "asked twice and could not be read" : `no answer to judge (${revised.code})`);
  } else if (!revised.ok) wrong.push(`no change: ${revised.reason}`);
  else if (!saved.ok) wrong.push(`the change could not be saved: ${saved.reason}`);
  if (revised.ok && saved?.ok) {
    const judged = judge(q.want.changes ? q.want : { changes: [] }, before, after);
    lines = judged.lines;
    if (q.want.changes) wrong.push(...judged.wrong);
    else wrong.push(...judged.lines.map((l) => `changed: ${l.text}`));
  }

  const ok = wrong.length === 0;
  const took = revised.asks.reduce((n, ask) => n + ask.seconds, 0);
  if (!q.open) {
    counted++;
    if (ok) sound++;
  }
  asks += revised.asks.length;
  if (revised.asks.length > 1) second++;
  if (revised.asks.length > 0) seconds.push(took);

  console.log(`\n── ${q.app}: "${q.says}"${q.open ? `  (not counted: ${q.open})` : ""}`);
  console.log(` ${q.open ? "·" : ok ? "✔" : "✖"} [${took.toFixed(1)}s, ${revised.asks.length} ${revised.asks.length === 1 ? "ask" : "asks"}]${wrong.length ? `  — ${wrong.join("; ")}` : ""}`);
  if (!revised.ok) console.log(`     answered: ${revised.reason}  (${revised.code}${heard ? `, the grammar: ${heard}` : ""})`);
  revised.asks.forEach((ask, i) => {
    console.log(`     reply ${i + 1}${ask.truncated ? " (cut off at the ceiling)" : ""}: ${oneLine(ask.raw, 700)}`);
    console.log(ask.ops ? `       read as: ${ask.ops.length ? ask.ops.map((op) => JSON.stringify(op)).join("  ") : "no change"}` : `       not read: ${ask.refused}`);
    if (ask.ops && ask.refused) console.log(`       not applied: ${ask.refused}`);
  });
  for (const line of lines) console.log(`     changed: ${line.text}`);
  if (revised.ok && saved?.ok) for (const moved of viewsMoved(before, after)) console.log(`     with it: ${moved}`);
  for (const note of notes) console.log(`     note: ${note}`);
  let shown = null;
  if (revised.ok && saved?.ok && review?.previewChange) {
    try {
      const preview = review.previewChange(draft.id);
      if (preview.ok) {
        shown = preview.preview;
        for (const row of shown.rows ?? []) {
          console.log(`     review: ${row.status} ${row.kind}: ${row.before ?? "—"} → ${row.after ?? "—"}${row.data ? `  [${row.data}]` : ""}`);
          for (const also of row.also ?? []) console.log(`       also: ${also}`);
        }
        for (const refusal of shown.refusals ?? []) console.log(`     review REFUSES: ${refusal}`);
      } else console.log(`     review: ${preview.reason}`);
    } catch (err) {
      console.log(`     review threw: ${oneLine(err?.message ?? err, 200)}`);
    }
  }
  out.requests.push({ app: q.app, says: q.says, open: q.open ?? null, ok, wrong, code: revised.ok ? "ok" : revised.code, reason: revised.ok ? null : revised.reason, grammar: heard, seconds: took, asks: revised.asks, ops: revised.ok ? revised.ops : null, changed: lines.map((l) => l.text), notes, review: shown, after: revised.ok && saved?.ok ? after : null });
  dr.discardDraft(draft.id);
}

console.log(`\nsound: ${sound}/${counted}`);
console.log(`asks: ${asks}, of which ${second} ${second === 1 ? "request" : "requests"} needed the second; median ${median(seconds).toFixed(1)}s, longest ${Math.max(0, ...seconds).toFixed(1)}s for a request that was asked`);
console.log(`"sound" is: what was asked for is there, nothing else moved, no id changed; for a request this version cannot do, its sentence and no ask; for words that describe no change, a reply that was read and listed none.`);
r.closeAppData();
console.log(`The apps as they were made are under ${join(scratch, "data", "apps")}.`);
if (outFile) {
  writeFileSync(outFile, JSON.stringify(out, null, 2));
  console.log(`written to ${outFile}`);
}
process.exit(0);
