import { z } from "zod";
import { Field } from "./fields.js";
import { ModuleId, parseCollectionRef } from "./modules.js";
import { CollectionRef, Formula, Slug, Where } from "./primitives.js";

/**
 * What an app is, as its `app.json` says it.
 *
 * The data half is betalaunch's (shared/schema/app.ts) unchanged: closed
 * field types, collections, references, `uses`. So a collection written
 * for one reads in the other.
 *
 * The other half is not. A betalaunch app draws itself from free-form
 * pages, a tree of components a large cloud model authors. Nothing here
 * can author that, and a model this size cannot be asked to. So an Enio
 * app has VIEWS: each one is a single data component's binding (which
 * collection, which rows, in what order) and the harness draws it. The
 * form and the detail of a record are not declared at all: they are
 * generated from the collection, the way every such product does it.
 *
 * And three things an Enio app says that a betalaunch one has no use for:
 * the words that mean a message is about it, an example for the router,
 * and (beside this file, as SKILL.md) how it is meant to be used.
 */

/** How much of an app a turn is shown. The model sees every collection,
 *  field and view of the app it is working in on every turn there, so these
 *  are refusals at load and never a truncation (CLAUDE.md, the project
 *  fields rule). Sized so the whole description stays near a quarter of the
 *  smallest context budget. */
export const APP_CAPS = { collections: 6, fields: 16, views: 8, columns: 8, computed: 4, words: 12, options: 12 } as const;

export const Collection = z.object({
  id: Slug,
  label: z.string().min(1).max(120),
  /** Used in generated copy: "New person", "3 people". */
  singular: z.string().min(1).max(60),
  plural: z.string().min(1).max(60),
  icon: z.string().optional(),
  description: z.string().max(500).optional(),
  fields: z.array(Field).max(APP_CAPS.fields).default([]),
  /** Field shown when a record is referenced from elsewhere. */
  titleField: Slug.optional(),
});
export type Collection = z.infer<typeof Collection>;

/**
 * A view: rows of one collection, chosen and ordered. A closed set of
 * types, one today, because a view is something the model selects by name
 * and the harness draws, never something either of them composes.
 *
 * `computed` and `keep` are where arithmetic lives. "Last spoke" is a
 * formula over another collection, worked out when the view is drawn and
 * never stored; "not spoken to in a month" is a view whose `keep` holds
 * that comparison. A question about dates is then a choice of view, which
 * this model does well, and not a sum, which it does not do at all.
 */
export const View = z.object({
  id: Slug,
  label: z.string().min(1).max(60),
  /** For the model: when this view is the answer, in a line. */
  description: z.string().max(160).optional(),
  type: z.enum(["table"]).default("table"),
  collection: CollectionRef,
  /** Field ids, or ids of `computed`. Empty means the collection's first fields. */
  columns: z.array(Slug).max(APP_CAPS.columns).default([]),
  computed: z
    .array(z.object({ id: Slug, label: z.string().min(1).max(60), expr: Formula }))
    .max(APP_CAPS.computed)
    .default([]),
  where: Where.default([]),
  /** A formula over `record`, `computed`, `records` and `today`; a row is shown when it is true. */
  keep: Formula.optional(),
  orderBy: z.object({ field: Slug, direction: z.enum(["asc", "desc"]).default("asc") }).optional(),
  limit: z.number().int().positive().max(500).optional(),
});
export type View = z.infer<typeof View>;

export const Uses = z.object({
  module: ModuleId,
  /** `read` means this app only shows the module's records. Enforced by
   *  the store on every write, not only declared. */
  access: z.enum(["read", "readwrite"]).default("readwrite"),
  /** Why this app needs it, said where the app is added. */
  reason: z.string().max(200).optional(),
});
export type Uses = z.infer<typeof Uses>;

export const AppManifest = z.object({
  id: Slug,
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(""),
  icon: z.string().default("sparkles"),
  version: z.number().int().nonnegative().default(0),
  /** Set on a standard module's own app: which module this is. */
  module: ModuleId.optional(),
  collections: z.array(Collection).max(APP_CAPS.collections).default([]),
  uses: z.array(Uses).default([]),
  views: z.array(View).max(APP_CAPS.views).default([]),
  /** Whole words that say a message is about this app, as a pack's do. */
  words: z.array(z.string().min(2).max(40)).max(APP_CAPS.words).default([]),
  /** One request this app is the answer to, in the person's words: the
   *  router matches examples far more than descriptions, and an agent with
   *  none is unreachable for anything ambiguous. */
  example: z.string().min(4).max(120).optional(),
});
export type AppManifest = z.infer<typeof AppManifest>;

export type SchemaIssue = { path: string; message: string };

/**
 * Whole-app validation. Zod checks each entity alone; this pass checks what
 * only makes sense across them: ids are unique, every reference and every
 * view names something that exists. `reachable` is the collections the app
 * sees through its `uses`, already carrying their `module.collection` ids,
 * so this file needs to know nothing about what is installed.
 */
export function validateApp(app: AppManifest, reachable: Collection[] = []): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const dupes = (ids: string[], where: string) => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) issues.push({ path: where, message: `Duplicate id "${id}".` });
      seen.add(id);
    }
  };

  dupes(app.collections.map((c) => c.id), "collections");
  dupes(app.views.map((v) => v.id), "views");
  dupes(app.uses.map((u) => u.module), "uses");

  const all = [...app.collections, ...reachable];
  const byId = new Map(all.map((c) => [c.id, c]));
  const used = new Set(app.uses.map((u) => u.module));

  const unknownCollection = (ref: string, path: string) => {
    const parsed = parseCollectionRef(ref);
    issues.push({
      path,
      message:
        parsed && !used.has(parsed.module)
          ? `Collection "${ref}" is the ${parsed.module} module's: add ${parsed.module} to the app's uses first.`
          : `Unknown collection "${ref}".`,
    });
  };

  for (const collection of app.collections) {
    const at = `collections.${collection.id}`;
    dupes(collection.fields.map((f) => f.id), `${at}.fields`);
    // `id` is the record's own, and a field of that name would be written
    // over it in every row.
    if (collection.fields.some((f) => f.id === "id")) issues.push({ path: `${at}.fields`, message: `A field cannot be called "id".` });
    for (const field of collection.fields) {
      if (field.type === "reference" && !byId.has(field.collection)) unknownCollection(field.collection, `${at}.fields.${field.id}`);
      if ((field.type === "select" || field.type === "multiSelect") && field.options.length > APP_CAPS.options) {
        issues.push({ path: `${at}.fields.${field.id}`, message: `At most ${APP_CAPS.options} options.` });
      }
      if (field.showWhen && !collection.fields.some((f) => f.id === field.showWhen!.field)) {
        issues.push({ path: `${at}.fields.${field.id}.showWhen`, message: `Unknown field "${field.showWhen.field}".` });
      }
    }
    if (collection.titleField && !collection.fields.some((f) => f.id === collection.titleField)) {
      issues.push({ path: `${at}.titleField`, message: `Unknown field "${collection.titleField}".` });
    }
  }

  for (const view of app.views) {
    const at = `views.${view.id}`;
    const collection = byId.get(view.collection);
    if (!collection) {
      unknownCollection(view.collection, `${at}.collection`);
      continue;
    }
    dupes(view.computed.map((c) => c.id), `${at}.computed`);
    const fields = new Set(collection.fields.map((f) => f.id));
    const computed = new Set(view.computed.map((c) => c.id));
    for (const c of view.computed) {
      if (fields.has(c.id)) issues.push({ path: `${at}.computed.${c.id}`, message: `"${c.id}" is already a field of ${collection.id}.` });
    }
    for (const column of view.columns) {
      if (!fields.has(column) && !computed.has(column)) issues.push({ path: `${at}.columns`, message: `Unknown column "${column}".` });
    }
    for (const w of view.where) {
      if (!fields.has(w.field)) issues.push({ path: `${at}.where`, message: `Unknown field "${w.field}".` });
      if ((w.equals === undefined) === (w.startsWith === undefined)) {
        issues.push({ path: `${at}.where`, message: `A filter on "${w.field}" takes equals or startsWith, one of them.` });
      }
    }
    if (view.orderBy && !fields.has(view.orderBy.field) && !computed.has(view.orderBy.field)) {
      issues.push({ path: `${at}.orderBy`, message: `Unknown field "${view.orderBy.field}".` });
    }
  }

  return issues;
}
