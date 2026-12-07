import { hasControlTokens, neutralizeControlTokens } from "../sanitize.js";
import { GUIDE_CAP, RESERVED_APP_IDS, WORD, contractIssues, installedApps, shippedManifests } from "./manifest.js";
import { AppManifest, validateApp, type Collection, type SchemaIssue, type View } from "./schema/app.js";
import { parseExpr, type Expr } from "./schema/compute.js";
import { MODULE_IDS } from "./schema/modules.js";

/**
 * An app checked as a value, before it is a folder.
 *
 * The loader (manifest.ts) checks a folder and stops at its first reason,
 * which is right for a folder somebody copied in: it is refused whole and
 * the reason is shown beside it. An app being made in the editor has no
 * folder yet and a person in front of it, so this says every reason at
 * once, each with where it is, and the editor shows them before Add.
 *
 * It also holds an app to things the loader never looked at, because until
 * now every manifest was written by whoever wrote the code that reads it:
 *
 *   The strings of an app are written into prompts. Its name, description,
 *   labels and views are the keeper's account of the app (describeApp in
 *   src/tools/records.ts), its example is a line of the router's prompt
 *   (specialists.ts), and a form's own account is read BACK off its text
 *   by formsAsCalls. A label typed by a person is therefore a piece of
 *   those formats, and one that breaks a format breaks it with no error.
 *
 *   A formula that names a field that is not there does not fail. It reads
 *   nothing, and the view shows every row or none.
 */

export interface CheckContext {
  /** Manifests of the apps already added (default: installedApps() manifests). */
  installed?: AppManifest[];
  /** Manifests of the apps that ship (default: read from shippedAppsDir()). */
  shipped?: AppManifest[];
  /** The id this manifest already has on disk, when it is a change to an
   *  app that exists (then its own id is not "taken"). */
  existingId?: string | null;
}

export interface Checked {
  ok: boolean;
  /** Parsed, when zod accepted it. */
  manifest: AppManifest | null;
  /** Every issue, not the first. */
  issues: SchemaIssue[];
}

/** A piece of the app quoted in a message: on one line, short, and with
 *  nothing in it that would be a control token where the message is shown. */
const shown = (text: string): string => {
  const flat = neutralizeControlTokens(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 39)}…` : flat;
};

/** Zod says where by position (`collections.0.fields.2`). Every other
 *  check here, and validateApp, says it by id, and a person looking for
 *  the third field counts from one. So a position becomes the id that sits
 *  there when there is one. */
function pathOf(candidate: unknown, path: Array<string | number>): string {
  const out: string[] = [];
  let at: unknown = candidate;
  for (const segment of path) {
    const next: unknown = at !== null && typeof at === "object" ? (at as Record<string | number, unknown>)[segment] : undefined;
    let name: string | null = null;
    if (typeof segment === "number" && next !== null && typeof next === "object") {
      const o = next as Record<string, unknown>;
      const id = [o.id, o.module, o.value].find((v) => typeof v === "string" && v !== "");
      if (typeof id === "string") name = id;
    }
    out.push(name ?? String(segment));
    at = next;
  }
  return out.join(".") || "(top)";
}

/* ──────────────────────────────────────────────────────────────── ids ── */

/** A name as the picker hears it: app-pick.ts takes "Follow-ups", "follow
 *  ups" and "followups" for one name. The underscore is what an id puts
 *  where the name has a space. */
const loose = (name: string): string => name.toLowerCase().replace(/[\s_-]+/g, "");
/** Two names a message cannot tell apart. For whoever brings an app in by
 *  another door than the editor (a removed one put back). */
export const sameAppName = (a: string, b: string): boolean => loose(a) === loose(b);

function idIssues(m: AppManifest, installed: AppManifest[], shipped: AppManifest[], existingId: string | null, nameFree: boolean): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  // The id is the folder's name and what `@` and a route read; the name is
  // what the person sees. An id that is held says nothing against the name,
  // and saying so keeps "Mail" from looking like a name nobody may give
  // their own app. It is left unsaid when the name is another app's as
  // well (nameIssues), where it would be false.
  const rest = (stays: boolean): string => `so this app's id has to be another.${stays ? ` Its name on screen, "${shown(m.name)}", can stay.` : ""}`;
  const staysBeside = (holder: AppManifest): boolean => nameFree && loose(holder.name) !== loose(m.name);
  if (RESERVED_APP_IDS.has(m.id)) issues.push({ path: "id", message: `"${m.id}" is a name Enio uses for something of its own, ${rest(nameFree)}` });
  if ((MODULE_IDS as readonly string[]).includes(m.id) && m.module !== m.id) {
    issues.push({ path: "id", message: `"${m.id}" is kept for the shared ${m.id.charAt(0).toUpperCase()}${m.id.slice(1)} app, ${rest(nameFree)}` });
  }
  if (m.id === existingId) return issues;
  const have = installed.find((a) => a.id === m.id);
  const comes = shipped.find((a) => a.id === m.id);
  if (have) issues.push({ path: "id", message: `"${m.id}" is the id of ${shown(have.name)}, an app you already have, ${rest(staysBeside(have))}` });
  // A shipped app that is not added still owns its id: adding it later
  // copies its folder to that name, and a folder there is never written over.
  else if (comes) issues.push({ path: "id", message: `"${m.id}" is the id of ${shown(comes.name)}, an app that comes with Enio, ${rest(staysBeside(comes))}` });
  return issues;
}

/**
 * The name against the names of the other apps.
 *
 * An id is stepped until it is free (books, books_2) and the name beside
 * it was never looked at, so two apps could both be Books. In a
 * conversation an app is said by its name: "Which app is this for: Books
 * or Books?" has two buttons that each send the request with ", in Books"
 * on its end, which names both again, and the question comes back for as
 * long as it is pressed. No word tells two equal names apart, so the
 * second one is refused here, before it is an app.
 *
 * Equal only, as the picker hears a name. "Work contacts" beside Contacts
 * is two names; telling those apart is the picker's work, not a refusal.
 *
 * The app that has this manifest's id is never the other one. It is this
 * app as it is on disk, or the shipped app checked as itself.
 */
function nameIssues(m: AppManifest, installed: AppManifest[], shipped: AppManifest[], existingId: string | null): SchemaIssue[] {
  // A name is found in a message as whole words. One with no letter or
  // digit has no word in it, and what is left of the pattern matches the
  // full stop at the end of any message.
  if (!/[\p{L}\p{N}]/u.test(m.name)) return [{ path: "name", message: `Give the app a name with letters in it.` }];
  const name = loose(m.name);
  const other = (a: AppManifest): boolean => a.id !== m.id && a.id !== existingId && loose(a.name) === name;
  const have = installed.find(other);
  if (have) return [{ path: "name", message: `You already have an app called ${shown(have.name)}. Give this one another name.` }];
  // Only one that is still to be added: once it is, the name it goes by is
  // the one in the person's folder, and that was looked at above.
  const comes = shipped.find((a) => other(a) && !installed.some((i) => i.id === a.id));
  if (comes) return [{ path: "name", message: `Enio comes with an app called ${shown(comes.name)}. Give this one another name.` }];
  return [];
}

/* ─────────────────────────────────────────────────────────────── text ── */

const LINE_BREAK = /[\n\r\u2028\u2029]/;
/** Control characters other than the line breaks, which get their own sentence. */
const CONTROL = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const OPTION_LABEL_MAX = 60;

/**
 * What a string of the app may not hold, whoever typed it.
 *
 * Each rule is a format one of these strings is written into:
 *
 *   One line, no control character, no control token: all of them are in
 *   the keeper's system message on every turn in the app (describeApp),
 *   one per line, and a line break in a label is a line of the prompt the
 *   person wrote. A control token there is a forged turn boundary
 *   (sanitize.ts), and the chokepoint that defangs tool results does not
 *   see a system message.
 *
 *   No double quote in the name, the singular, the plural or the example:
 *   the name is written as `the user's app "<name>"`, the example as
 *   `"<example>" -> {"specialist": …}` in the router's prompt, and the two
 *   nouns sit in sentences that quote something else beside them
 *   (`"Ana" is more than one <singular> in …`), where a quote of their
 *   own moves where the quoted name ends.
 *
 *   No colon in a field's label, no ", " in an option's: a form's account
 *   is the lines `- <label>: <value>`, with several options joined by ", ",
 *   and callOf in src/tools/records.ts reads those lines back with
 *   /^- ([^:]+): (.*)$/ and a split on ", " to show the keeper its earlier
 *   form as the call it was (formsAsCalls). A label with a colon is a form
 *   that reads back as nothing, and the model is shown the text instead:
 *   the failure that function was written to end.
 *
 *   No two fields of one collection with the same label, and no two
 *   collections with the same singular: the same reading back finds the
 *   field by its label and takes the first that matches, and for a new
 *   row it finds the collection by `a new <singular> for <app>`. A change
 *   says no collection in its first line and is found by the row it
 *   names, which is why one label in two collections is let through.
 *
 *   No " → " in an option's label, no option without a label, and no two
 *   options of a field that read alike: a change is written as the line
 *   `- <label>: <old> → <new>` and callOf takes what follows the last
 *   " → " for the new value, so a change to "Won → Lost" is read back as
 *   a change to "Lost". An option with no label is written "(empty)" and
 *   read back as nothing. And an option is given by its label or by its
 *   stored value, whichever is met first (checkValues in records.ts,
 *   argumentOf in src/tools/records.ts): of two with one label, or of one
 *   whose label is what another is stored as, only the first can be
 *   chosen. The last needs nobody to type a value: a stored value is kept
 *   when its option is renamed (design.ts), so the old name given to a
 *   new option meets it.
 *
 *   A select that starts as something that is none of its options: the
 *   store puts the default into every new row as it is written, unchecked.
 */
function textIssues(m: AppManifest): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const held = (path: string, what: string, value: string | undefined, rules: { quote?: boolean } = {}): void => {
    if (!value) return;
    if (LINE_BREAK.test(value)) issues.push({ path, message: `${what} has to be one line.` });
    if (CONTROL.test(value)) issues.push({ path, message: `${what} holds a character that cannot be seen. Type it again.` });
    if (hasControlTokens(value)) issues.push({ path, message: `${what} holds a marker a model reads as the start or end of a turn. Take it out.` });
    if (rules.quote && value.includes('"')) issues.push({ path, message: `${what} cannot hold a double quote.` });
  };

  held("name", "The app's name", m.name, { quote: true });
  held("description", "The app's description", m.description);
  held("example", "The example", m.example, { quote: true });
  for (const use of m.uses) held(`uses.${use.module}.reason`, `The reason for using ${use.module}`, use.reason);

  const singulars = new Map<string, string>();
  for (const c of m.collections) {
    const at = `collections.${c.id}`;
    held(`${at}.label`, `The label "${shown(c.label)}"`, c.label);
    held(`${at}.singular`, `The word for one, "${shown(c.singular)}",`, c.singular, { quote: true });
    held(`${at}.plural`, `The word for many, "${shown(c.plural)}",`, c.plural, { quote: true });
    const singular = c.singular.trim().toLowerCase();
    if (singulars.has(singular)) issues.push({ path: `${at}.singular`, message: `Two things are both called "${shown(c.singular)}". Give one of them another word.` });
    else singulars.set(singular, c.id);

    const labels = new Set<string>();
    for (const f of c.fields) {
      const fieldAt = `${at}.fields.${f.id}`;
      const what = `The field name "${shown(f.label)}"`;
      held(`${fieldAt}.label`, what, f.label);
      if (f.label.includes(":")) issues.push({ path: `${fieldAt}.label`, message: `${what} cannot hold a colon.` });
      const label = f.label.trim().toLowerCase();
      if (labels.has(label)) issues.push({ path: `${fieldAt}.label`, message: `Two fields of ${shown(c.label)} are both called "${shown(f.label)}". Give one of them another name.` });
      labels.add(label);
      if (f.type !== "select" && f.type !== "multiSelect") continue;
      const field = `"${shown(f.label)}"`;
      const values = new Set<string>();
      const optionLabels = new Set<string>();
      f.options.forEach((o, place) => {
        const optionAt = `${fieldAt}.options.${o.value}`;
        if (values.has(o.value)) issues.push({ path: optionAt, message: `Two choices of ${field} are both stored as "${o.value}". Give one of them a value of its own.` });
        values.add(o.value);
        const optionLabel = o.label.trim().toLowerCase();
        if (!optionLabel) {
          // It has no name to be said by, so it is said by where it is.
          issues.push({ path: optionAt, message: `Choice ${place + 1} of ${field} has no name. Give it one or take it out.` });
          return;
        }
        const option = `The choice "${shown(o.label)}"`;
        held(optionAt, option, o.label);
        if (o.label.includes(", ")) issues.push({ path: optionAt, message: `${option} cannot hold a comma followed by a space.` });
        if (o.label.includes(" → ")) issues.push({ path: optionAt, message: `${option} of ${field} cannot hold an arrow with a space on each side.` });
        if (o.label.length > OPTION_LABEL_MAX) issues.push({ path: optionAt, message: `${option} is longer than ${OPTION_LABEL_MAX} characters.` });
        // Not its own value, which is what the label of nearly every option
        // reads as, and not a value it repeats, which was said above.
        const storedAs = f.options.find((x) => x.value !== o.value && x.value === optionLabel);
        if (optionLabels.has(optionLabel)) issues.push({ path: optionAt, message: `Two choices of ${field} are both called "${shown(o.label)}". Give one of them another name.` });
        // Said once: of two with one label the first is as a rule stored
        // as that label, so the second would be told both.
        else if (storedAs) issues.push({ path: optionAt, message: `${option} of ${field} is also what the choice "${shown(storedAs.label) || storedAs.value}" is stored as. Give it another name.` });
        optionLabels.add(optionLabel);
      });
      const starts = f.type === "select" ? (f.defaultValue === undefined ? [] : [f.defaultValue]) : f.defaultValue;
      for (const start of starts) {
        if (!values.has(start)) issues.push({ path: `${fieldAt}.defaultValue`, message: `The field ${field} starts as "${start}", which is not one of its choices.` });
      }
    }
  }

  for (const v of m.views) {
    const at = `views.${v.id}`;
    held(`${at}.label`, `The view's name "${shown(v.label)}"`, v.label);
    held(`${at}.description`, `The description of the view "${shown(v.label)}"`, v.description);
    // A computed column's label heads a column of every result the keeper
    // is shown, like a field's.
    for (const c of v.computed) held(`${at}.computed.${c.id}.label`, `The column name "${shown(c.label)}"`, c.label);
  }
  return issues;
}

/* ─────────────────────────────────────────────────────────── formulas ── */

/** The functions whose second argument names a field of the rows in their first. */
const FIELD_NAMING = new Set(["filter", "latest", "earliest", "sum", "avg", "pluck", "sortBy"]);

/**
 * A view's formulas against what they can read (runQuery's scope in
 * records.ts): `today`, a field of the row, a computed column of the view,
 * the rows of a collection the app reaches. Anything else evaluates to
 * null and nothing says so: `record.done` on a collection whose field is
 * `followed_up` is a "due" view that never hides a row.
 *
 * Only what can be told without running anything. A list reached through
 * `get`, `at` or a ternary is left alone.
 */
function formulaIssues(m: AppManifest, reachable: Collection[]): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const collections = new Map<string, Collection>([...m.collections, ...reachable].map((c) => [c.id, c]));
  // A row is handed to a formula as its fields and its own id.
  const has = (c: Collection, field: string): boolean => field === "id" || c.fields.some((f) => f.id === field);

  const check = (source: string, path: string, view: View, collection: Collection, computedSoFar: Set<string>): void => {
    let tree: Expr;
    try {
      tree = parseExpr(source);
    } catch {
      // Zod refused it already, with the parser's own reason.
      return;
    }
    const said = new Set<string>();
    const issue = (message: string): void => {
      if (said.has(message)) return;
      said.add(message);
      issues.push({ path, message });
    };

    const ref = (parts: string[]): void => {
      const [head, ...rest] = parts;
      const written = parts.join(".");
      if (head === "today") {
        if (rest.length > 0) issue(`"${written}" is not a value: today is a day and has no parts.`);
        return;
      }
      if (head === "record") {
        if (rest.length === 0) issue(`"record" alone is not a value: name one of its fields, as in record.id.`);
        // The scope reads one name after `record` and ignores the rest, so
        // record.person.name would quietly be record.person.
        else if (rest.length > 1) issue(`"${written}" reaches inside a field, which a formula cannot do.`);
        else if (!has(collection, rest[0]!)) issue(`"${written}" names a field that ${shown(collection.label)} does not have.`);
        return;
      }
      if (head === "computed") {
        const id = rest[0] ?? "";
        if (rest.length !== 1 || !view.computed.some((c) => c.id === id)) issue(`"${written}" is not a computed column of this view.`);
        // Computed columns are worked out in the order they are written.
        else if (!computedSoFar.has(id)) issue(`"${written}" is worked out after this column, so it would be empty here.`);
        return;
      }
      if (head === "records") {
        if (rest.length === 0) issue(`"records" alone is not a list: name a collection after it.`);
        else if (!collections.has(rest.join("."))) issue(`"${written}" names a collection this app cannot reach.`);
        return;
      }
      issue(`"${written}" is not something a formula can read. It reads today, record.<field>, computed.<column> and records.<collection>.`);
    };

    /** The collection whose rows a list is, when the formula says so outright. */
    const rowsOf = (expr: Expr): Collection | null => {
      if (expr.kind === "ref" && expr.path[0] === "records") return collections.get(expr.path.slice(1).join(".")) ?? null;
      if (expr.kind === "call" && expr.name === "filter" && expr.args[0]) return rowsOf(expr.args[0]);
      return null;
    };

    const walk = (expr: Expr): void => {
      switch (expr.kind) {
        case "ref":
          ref(expr.path);
          return;
        case "unary":
          walk(expr.operand);
          return;
        case "binary":
          walk(expr.left);
          walk(expr.right);
          return;
        case "ternary":
          walk(expr.test);
          walk(expr.then);
          walk(expr.otherwise);
          return;
        case "call": {
          const [list, field] = expr.args;
          if (FIELD_NAMING.has(expr.name) && list && field?.kind === "str") {
            const rows = rowsOf(list);
            if (rows && !has(rows, field.value)) issue(`${expr.name}(…, '${shown(field.value)}') names a field that ${shown(rows.label)} does not have.`);
          }
          expr.args.forEach(walk);
          return;
        }
        default:
          return;
      }
    };
    walk(tree);
  };

  for (const view of m.views) {
    const collection = collections.get(view.collection);
    // validateApp has said the view's collection is not there.
    if (!collection) continue;
    const at = `views.${view.id}`;
    const soFar = new Set<string>();
    for (const c of view.computed) {
      check(c.expr, `${at}.computed.${c.id}`, view, collection, soFar);
      soFar.add(c.id);
    }
    // `keep` is tested after every computed column of the row is worked out.
    if (view.keep) check(view.keep, `${at}.keep`, view, collection, soFar);
  }
  return issues;
}

/* ────────────────────────────────────────────────────────────── whole ── */

const sentence = (reason: string): string => `${reason.charAt(0).toUpperCase()}${reason.slice(1)}${/[.!?]$/.test(reason) ? "" : "."}`;

/**
 * Everything the loader would refuse, and what it does not look at, for a
 * manifest held as a value. In the loader's own order, so the first issue
 * here is the reason the folder would have been refused for: zod, the id,
 * the words, a module's contract, what it uses, the whole app
 * (validateApp), then the four the loader has no pass for: the name beside
 * the other apps' names, text, formulas and the guide.
 *
 * `guide` is the body of SKILL.md, or null when the app has none.
 */
export function checkManifest(candidate: unknown, guide: string | null, ctx: CheckContext = {}): Checked {
  const parsed = AppManifest.safeParse(candidate);
  if (!parsed.success) {
    // Nothing past this can be asked of something that is not a manifest,
    // but every way it is not one is said: the loader's "first issue" sends
    // a person round once per mistake.
    return { ok: false, manifest: null, issues: parsed.error.issues.map((i) => ({ path: pathOf(candidate, i.path), message: i.message })) };
  }
  const m = parsed.data;
  const installed = ctx.installed ?? installedApps().map((a) => a.manifest);
  const shipped = ctx.shipped ?? shippedManifests();
  const existingId = ctx.existingId ?? null;
  const named = nameIssues(m, installed, shipped, existingId);
  const issues: SchemaIssue[] = [...idIssues(m, installed, shipped, existingId, named.length === 0)];

  for (const word of m.words) {
    if (!WORD.test(word)) issues.push({ path: "words", message: `"${shown(word)}" cannot be one of the words: they are lowercase words or short phrases, plain letters only.` });
  }

  for (const reason of contractIssues(m)) issues.push({ path: "module", message: sentence(reason) });

  // What it uses may be added already or may come with Enio: adding the app
  // adds a shipped one first, so either is where its collections are read from.
  const reachable: Collection[] = [];
  for (const use of m.uses) {
    const module = installed.find((a) => a.module === use.module) ?? shipped.find((a) => a.module === use.module);
    if (!module) {
      issues.push({ path: `uses.${use.module}`, message: `It uses ${use.module}, which is not added and does not come with Enio yet.` });
      continue;
    }
    for (const c of module.collections) reachable.push({ ...c, id: `${use.module}.${c.id}` });
  }

  issues.push(...validateApp(m, reachable), ...named, ...textIssues(m), ...formulaIssues(m, reachable));

  if (guide !== null) {
    if (!guide.trim()) issues.push({ path: "guide", message: `The guide has no text.` });
    if (guide.length > GUIDE_CAP) issues.push({ path: "guide", message: `The guide is ${guide.length} characters and ${GUIDE_CAP} is the most: it is read whole on every message in the app.` });
    if (hasControlTokens(guide)) issues.push({ path: "guide", message: `The guide holds a marker a model reads as the start or end of a turn. Take it out.` });
  }

  return { ok: issues.length === 0, manifest: m, issues };
}
