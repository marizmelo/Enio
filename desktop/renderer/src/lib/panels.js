/**
 * The places a link in a reply may open: a panel, and a view of it.
 *
 * A reply is text, and some of it was written by a model or copied off a
 * page. So `enio://panel/…` is not pressable for being shaped like one: it
 * is pressable when its panel and view are a row here, and anything else is
 * drawn as its words. The agent holds the same list and writes its links
 * from it (src/panels.ts); a test there reads this file and fails when the
 * two differ, because a row missing here is a button that silently is not
 * one, and a row missing there is a place nothing can lead to.
 *
 * No imports, so the agent's tests can load this as it is.
 */
export const PANEL_VIEWS = {
  accounts: ["add"],
  connections: ["add", "cloud", "mcp", "models"],
  settings: ["add"],
  models: [],
  memory: [],
  agents: [],
  skills: [],
  automations: [],
  projects: [],
  notes: [],
  history: [],
  files: [],
  avatar: [],
  train: [],
  apps: [],
};

/** Where a link leads, or null when it is not a place the list holds.
 *  `app/<id>` is one of the person's own apps: its id is theirs, so it is
 *  held to an id's shape and the window answers for whether it exists. */
export function panelDestination(href) {
  const m = /^enio:\/\/panel\/([a-z]+)(?:\/([a-z][a-z0-9_]*))?$/i.exec(String(href ?? ""));
  if (!m) return null;
  const panel = m[1].toLowerCase();
  const view = m[2]?.toLowerCase() ?? null;
  if (panel === "app") return { panel, view };
  if (!Object.hasOwn(PANEL_VIEWS, panel)) return null;
  if (view && !PANEL_VIEWS[panel].includes(view)) return null;
  return { panel, view };
}
