/**
 * How a person arranged an app's window, as the window holds it: the
 * columns of a view, what a narrow list says under a row's name, and the
 * order of a row's page with the fields put out of the way.
 *
 * The agent keeps it beside the app and fits it to the app as it is
 * (src/apps/layout.ts); what is here only reads a layout and makes the
 * next one. Every function returns a new layout and changes nothing it was
 * given, because what it was given is what is on screen.
 *
 * A layout is `{ v: 1, views: { [view]: { columns?, list?, as?, by? } },
 * pages: { [thing]: { order, hidden } } }`. A key that is not there means
 * "as the app declares": the view's own columns, every column under the
 * name, a table, the fields in the order the app has them.
 */
export const LAYOUT_CAPS = { columns: 8, list: 4 };

/** What a view can be drawn as, in the order they are offered. The agent
 *  holds the same list (`VIEW_KINDS` in src/apps/layout.ts) and a test
 *  holds the two to each other: a kind kept that nothing here draws would
 *  be a view with nothing in it. `table` is the one with no key kept. */
export const VIEW_KINDS = ["table", "list", "cards", "board"];

const EMPTY = { v: 1, views: {}, pages: {} };
export const emptyLayout = () => ({ v: 1, views: {}, pages: {} });
const whole = (layout) => ({ ...EMPTY, ...(layout ?? {}), views: { ...(layout?.views ?? {}) }, pages: { ...(layout?.pages ?? {}) } });

/** A list with the item at `from` put where `to` is. Out of range, the
 *  list as it was: a drop that lands nowhere moves nothing. */
export function moved(list, from, to) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** The layout with something about one view set. A value of undefined
 *  takes that key away, and a view left with no key is not in it. */
export function withView(layout, viewId, patch) {
  const next = whole(layout);
  const view = { ...(next.views[viewId] ?? {}), ...patch };
  for (const key of Object.keys(view)) if (view[key] === undefined) delete view[key];
  if (Object.keys(view).length > 0) next.views[viewId] = view;
  else delete next.views[viewId];
  return next;
}

/** The layout with a thing's page set. One that orders nothing and hides
 *  nothing is not in it. */
export function withPage(layout, ref, page) {
  const next = whole(layout);
  const order = page?.order ?? [];
  const hidden = page?.hidden ?? [];
  if (order.length > 0 || hidden.length > 0) next.pages[ref] = { order, hidden };
  else delete next.pages[ref];
  return next;
}

/** The layout with nothing arranged for this view or for the page of what
 *  it lists: what Reset comes to. */
export function withoutView(layout, viewId, ref) {
  const next = whole(layout);
  delete next.views[viewId];
  delete next.pages[ref];
  return next;
}

export const isArranged = (layout, viewId, ref) => Boolean(layout?.views?.[viewId] || layout?.pages?.[ref]);

/**
 * The fields of a row's page in the person's order: the ones they placed
 * first, then every other field in the app's own order, so a field added
 * to the app since shows up at the end and is never lost. `tucked` are the
 * ones put out of the way, in the same order; a needed field is never one
 * of them, whatever the layout says, because a form cannot be saved
 * without it.
 */
export function pageFields(fields, page) {
  const order = page?.order ?? [];
  const hidden = new Set(page?.hidden ?? []);
  const at = (id) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length : i;
  };
  const sorted = fields
    .map((field, i) => ({ field, i }))
    .sort((a, b) => at(a.field.id) - at(b.field.id) || a.i - b.i)
    .map((x) => x.field);
  const out = (f) => hidden.has(f.id) && !f.required;
  return { shown: sorted.filter((f) => !out(f)), tucked: sorted.filter(out) };
}

/** What a narrow list says under a row's name: the columns the person
 *  picked for it, or with none picked every column after the first. Each
 *  is `{ id, label }`, found among everything the view can show. */
export function listColumns(table) {
  const columns = table?.columns ?? [];
  if (!table?.list) return columns.slice(1);
  const known = new Map([...(table.choices ?? []), ...columns].map((c) => [c.id, c]));
  return table.list.map((id) => known.get(id)).filter(Boolean);
}

/**
 * A board's columns: one for each option of the field it is grouped by,
 * in the app's own order, each holding the rows whose cell says that
 * option, in the view's order. An option no row holds is still a column:
 * an empty "Done" says something a missing one does not.
 *
 * A row that holds none of the options (nothing picked, or a choice the
 * app no longer lists) goes under a last column named for having none,
 * and that column is there only when it has a row. Left out instead, a
 * board would show fewer rows than its own count says.
 *
 * Each is `{ label, rows, none }`. Read by the cell's text, which is the
 * option's label as the agent wrote it; two options of one label are one
 * column, the first.
 */
export function groupRows(table) {
  const board = table?.board;
  if (!board) return [];
  const groups = [];
  const at = new Map();
  for (const label of board.options ?? []) {
    if (at.has(label)) continue;
    at.set(label, groups.length);
    groups.push({ label, rows: [], none: false });
  }
  const rest = [];
  for (const row of table.rows ?? []) {
    const i = at.get(row.cells?.[board.id]);
    if (i === undefined) rest.push(row);
    else groups[i].rows.push(row);
  }
  if (rest.length > 0) groups.push({ label: `No ${board.label}`, rows: rest, none: true });
  return groups;
}
