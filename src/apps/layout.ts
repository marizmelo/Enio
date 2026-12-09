import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectionOf, type InstalledApp } from "./manifest.js";
import { defaultColumnIds, runQuery, type Query, type Table } from "./records.js";
import { APP_CAPS, type View } from "./schema/app.js";

/**
 * How a person arranged an app's window: which fields a view shows as
 * columns and in what order, which of them a narrow list says under a
 * row's name, and on a row's page the order of its fields and the ones
 * put out of the way.
 *
 * It is the window's, and it is kept beside the app (`layout.json` in the
 * app's folder) and never in it. Three things follow, and each is why it
 * is not a part of `app.json`:
 *
 * - What the model reads of a view does not move. `show_view` runs the
 *   view as the app declares it; the keeper was measured on those tables,
 *   and a column a person dragged out of sight to tidy a window is not
 *   something they meant to take from an answer.
 * - Nothing the compiler writes for an app already made changes, so
 *   whether an app can be changed (versions.ts, `cannotChange`) is not
 *   touched, and an app that came with Enio can be arranged although it
 *   cannot be changed.
 * - A rearrangement touches no row and no definition, so it needs no
 *   review and keeps no version. It is applied at once and undone by
 *   dragging it back, or by Reset.
 *
 * It names fields and views by id and is read against the app as it is
 * now, every time: an id the app no longer has is passed over, and a field
 * added since takes its place after the ones that were arranged. Nothing
 * here refuses a layout for being out of date, because the app is changed
 * elsewhere and this file is not told.
 *
 * No tool, turn, automation or schedule reads or writes it: the routes
 * that do are a person's presses in the window.
 */
export interface ViewLayout {
  /** The columns of the table, in order. Absent: the view's own. */
  columns?: string[];
  /** What a narrow list says under a row's name, in order. Absent: every
   *  column after the first, as it was before there was a layout. */
  list?: string[];
  /** What the view is drawn as, when not a table. */
  as?: Exclude<ViewKind, "table">;
  /** For a board: the choice field whose options are its columns. */
  by?: string;
}

/**
 * What a view can be drawn as. The app declares every view a table, and
 * that is what a model is shown; this is how the window draws the same
 * rows, in the same order, under the same columns:
 *
 * - `table`: a column each. What there is with nothing picked.
 * - `list`: each row its name with a few fields under it, at any width.
 * - `cards`: a card a row, side by side where there is room.
 * - `board`: a column for each option of one choice field, each row a
 *   card under the option it holds.
 *
 * A closed list, and the window holds it again (lib/app-layout.js): a
 * kind one of them draws and the other does not know is a blank view.
 */
export const VIEW_KINDS = ["table", "list", "cards", "board"] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];
export interface PageLayout {
  /** Fields in the order they are shown; any not named come after. */
  order: string[];
  /** Fields put out of the way: not on the page until asked for. */
  hidden: string[];
}
export interface Layout {
  v: 1;
  views: Record<string, ViewLayout>;
  pages: Record<string, PageLayout>;
}

export const LAYOUT_CAPS = { columns: APP_CAPS.columns, list: 4 } as const;

const fileOf = (app: InstalledApp): string => join(app.dir, "layout.json");
const empty = (): Layout => ({ v: 1, views: {}, pages: {} });
const isEmpty = (layout: Layout): boolean => Object.keys(layout.views).length === 0 && Object.keys(layout.pages).length === 0;

/** What a body holds under a key, when it is a plain object's own. A key
 *  is an id out of the app, and "constructor" is an id nobody has, but a
 *  body is whatever was sent. */
const own = (from: unknown, key: string): unknown => (from && typeof from === "object" && !Array.isArray(from) && Object.hasOwn(from, key) ? (from as Record<string, unknown>)[key] : undefined);

/** The ids in a list that are among `among`, once each, in the order
 *  given. Null when what was sent is not a list at all. */
function idsOf(sent: unknown, among: ReadonlySet<string>, cap: number): string[] | null {
  if (!Array.isArray(sent)) return null;
  const out: string[] = [];
  for (const id of sent) {
    if (typeof id === "string" && among.has(id) && !out.includes(id)) out.push(id);
    if (out.length >= cap) break;
  }
  return out;
}

/** What a view could show as a column: the fields of what it lists that a
 *  window is shown at all, then what the view works out. */
export function columnChoices(app: InstalledApp, view: View): Array<{ id: string; label: string; type: string }> {
  const collection = collectionOf(app, view.collection);
  if (!collection) return [];
  return [
    ...collection.fields.filter((f) => !f.hidden).map((f) => ({ id: f.id, label: f.label, type: f.type as string })),
    ...view.computed.map((c) => ({ id: c.id, label: c.label, type: "computed" })),
  ];
}

/** What a board of this view could be grouped by: the choice fields of
 *  what it lists, each with its options in the app's own order. A choice
 *  of one, because a row under two columns is a row drawn twice. */
export function boardChoices(app: InstalledApp, view: View): Array<{ id: string; label: string; options: string[] }> {
  const collection = collectionOf(app, view.collection);
  if (!collection) return [];
  return collection.fields.flatMap((f) => (f.type === "select" && !f.hidden ? [{ id: f.id, label: f.label, options: f.options.map((o) => o.label) }] : []));
}

/**
 * A layout made to fit the app as it is: only views and things the app
 * has, only fields they have, nothing twice, nothing over a cap. Whatever
 * else was sent is passed over and not refused, for a file and for a
 * request alike: a layout is a convenience, and one that is partly stale
 * is still mostly what the person arranged.
 *
 * A view with no column left has no entry for its columns: the view's own
 * come back, and never a table with nothing in it. A field that is needed
 * is not put out of the way: a new row cannot be saved without it, and a
 * form that asks for a field it does not show is a form nobody can finish.
 * A board with nothing to be grouped by is not a board: the kind is passed
 * over with the field, and the view is the table it was.
 */
export function fitLayout(app: InstalledApp, raw: unknown): Layout {
  const out = empty();
  const views = own(raw, "views");
  for (const view of app.views) {
    const sent = own(views, view.id);
    if (sent === undefined) continue;
    const among = new Set(columnChoices(app, view).map((c) => c.id));
    const columns = idsOf(own(sent, "columns"), among, LAYOUT_CAPS.columns);
    const list = idsOf(own(sent, "list"), among, LAYOUT_CAPS.list);
    const kept: ViewLayout = {};
    if (columns && columns.length > 0) kept.columns = columns;
    if (list) kept.list = list;
    const as = own(sent, "as");
    const by = own(sent, "by");
    if (as === "list" || as === "cards") kept.as = as;
    else if (as === "board" && typeof by === "string" && boardChoices(app, view).some((f) => f.id === by)) {
      kept.as = "board";
      kept.by = by;
    }
    if (kept.columns || kept.list || kept.as) out.views[view.id] = kept;
  }
  const pages = own(raw, "pages");
  for (const collection of app.collections) {
    const sent = own(pages, collection.id);
    if (sent === undefined) continue;
    const shown = collection.fields.filter((f) => !f.hidden);
    const among = new Set(shown.map((f) => f.id));
    const free = new Set(shown.filter((f) => !f.required).map((f) => f.id));
    const order = idsOf(own(sent, "order"), among, APP_CAPS.fields) ?? [];
    const hidden = idsOf(own(sent, "hidden"), free, APP_CAPS.fields) ?? [];
    if (order.length > 0 || hidden.length > 0) out.pages[collection.id] = { order, hidden };
  }
  return out;
}

/** The layout a person gave this app, fitted to the app as it is now. One
 *  that is not there, or cannot be read, is no layout: the window is drawn
 *  as the app declares, and nothing fails. */
export function readLayout(app: InstalledApp): Layout {
  try {
    const file = fileOf(app);
    if (!existsSync(file)) return empty();
    return fitLayout(app, JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return empty();
  }
}

/**
 * Keeps a layout, whole: what was sent takes the place of what was there.
 * Written beside the file and moved over it, so a write cut short leaves
 * the layout that was. One that arranges nothing is no file at all, which
 * is what Reset comes to.
 */
export function writeLayout(app: InstalledApp, raw: unknown): Layout {
  const layout = fitLayout(app, raw);
  const file = fileOf(app);
  if (isEmpty(layout)) {
    rmSync(file, { force: true });
    return layout;
  }
  const beside = `${file}.writing`;
  writeFileSync(beside, `${JSON.stringify(layout, null, 2)}\n`);
  renameSync(beside, file);
  return layout;
}

export interface ArrangedTable {
  table: Table;
  /** The columns a narrow list says under a row's name, or null for every
   *  column after the first. Each has its cell in every row. */
  list: string[] | null;
  /** Everything this view could show as a column. */
  choices: Array<{ id: string; label: string; type: string }>;
  /** Whether a person arranged the columns, or these are the view's own. */
  arranged: boolean;
  /** What the window draws the view as. */
  as: ViewKind;
  /** For a board: the field it is grouped by and its options, in order.
   *  Each row holds that field's cell, whether or not it is a column. */
  board: { id: string; label: string; options: string[] } | null;
  /** What a board of this view could be grouped by; none, and Board is
   *  not on offer. */
  groups: Array<{ id: string; label: string; options: string[] }>;
}

/**
 * The rows of a view as the window draws them: the view's own rows, in
 * its own order, under the columns the person arranged. Only the columns
 * differ from what `runQuery` gives for the view as declared, which is
 * what the model is shown and is not asked for here.
 *
 * A field the narrow list names and the table does not is worked out too,
 * and left out of the table's columns: its cell is in each row for the
 * list to read. The same for the field a board is grouped by. Which rows
 * go under which option is the window's to work out from that cell; the
 * rows are sent once, in the view's order.
 */
export function arrangedTable(app: InstalledApp, view: View, extra: Query = {}, now: Date = new Date(), layout: Layout = readLayout(app)): ArrangedTable {
  const choices = columnChoices(app, view);
  const groups = boardChoices(app, view);
  const mine = layout.views[view.id];
  if (!mine) return { table: runQuery(app, view, extra, now), list: null, choices, arranged: false, as: "table", board: null, groups };
  const columns = mine.columns ?? defaultColumnIds(app, view);
  const board = mine.as === "board" ? (groups.find((f) => f.id === mine.by) ?? null) : null;
  const more = [...(mine.list ?? []), ...(board ? [board.id] : [])].filter((id, i, all) => !columns.includes(id) && all.indexOf(id) === i);
  const all = runQuery(app, { ...view, columns: [...columns, ...more] }, extra, now);
  return {
    table: { ...all, columns: all.columns.filter((c) => columns.includes(c.id)) },
    list: mine.list ?? null,
    choices,
    arranged: Boolean(mine.columns),
    as: mine.as === "board" ? (board ? "board" : "table") : (mine.as ?? "table"),
    board,
    groups,
  };
}
