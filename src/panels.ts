/**
 * Requests to open a part of the app — "open accounts", "let's set up a
 * new email account", "show my automations" — answered by the harness,
 * without the model.
 *
 * Watched happen: asked to set up a new email account, the mail agent
 * replied that it cannot create email accounts and offered to read Enio's.
 * It was right that it holds no such tool; it was wrong that nothing could
 * be done. Opening a settings panel is a user act with no blast radius, so
 * it is the same closed-list move as `open <app>`: a short grammar over a
 * fixed set of panels, resolved before routing, with one sentence back.
 */

export const PANELS = {
  // Connections is three tabs: Integrations (the person's accounts), MCP
  // servers and AI Models. Accounts and models are their own rows because
  // people ask for them by those names; each opens Connections on its tab.
  accounts: { label: "Accounts", path: "Connections → Integrations" },
  connections: { label: "Connections", path: "Connections" },
  models: { label: "Models", path: "Connections → AI Models" },
  memory: { label: "Memory", path: "Memory" },
  agents: { label: "Agents", path: "Agents" },
  skills: { label: "Skills", path: "Skills" },
  automations: { label: "Automations", path: "Automations" },
  projects: { label: "Projects", path: "Projects" },
  notes: { label: "Notes", path: "Notes" },
  history: { label: "History", path: "History" },
  files: { label: "Files", path: "Files" },
  train: { label: "Train my model", path: "Train my model, in the top bar" },
  avatar: { label: "Avatar", path: "the face button in the status bar" },
  settings: { label: "Settings", path: "the gear in the status bar" },
} as const;
export type Panel = keyof typeof PANELS;

export interface PanelRequest {
  panel: Panel;
  /** A view inside the panel: "add" opens the connect flow directly. */
  view?: "add";
  /** The reply: what is opening, and where it lives for a client without a window. */
  reply: string;
}

const ALIASES: Record<string, Panel> = {
  settings: "settings",
  setting: "settings",
  integrations: "connections",
  integration: "connections",
  connections: "connections",
  connection: "connections",
  accounts: "accounts",
  account: "accounts",
  models: "models",
  model: "models",
  memory: "memory",
  agents: "agents",
  agent: "agents",
  skills: "skills",
  skill: "skills",
  automations: "automations",
  automation: "automations",
  projects: "projects",
  project: "projects",
  notes: "notes",
  note: "notes",
  history: "history",
  files: "files",
  file: "files",
  avatar: "avatar",
  face: "avatar",
  train: "train",
  training: "train",
  lessons: "train",
  lesson: "train",
};

/**
 * The views a panel can be opened at. With PANELS this is the whole list of
 * places a link in a reply may lead: a link is only ever a panel and a view
 * from here, written by the harness. The window holds the same list
 * (desktop/renderer/src/lib/panels.js) and draws nothing pressable for a
 * destination outside it, so a link a model or a page wrote to somewhere
 * else stays text; panels.test.ts holds the two lists to each other.
 */
export const PANEL_VIEWS = {
  accounts: ["add"],
  // "add" is the MCP servers tab on its form, "mcp" that tab, "models" the
  // AI Models tab on the models of this computer, "cloud" the same tab on
  // the providers a key is saved for.
  connections: ["add", "cloud", "mcp", "models"],
  settings: ["add"],
} as const satisfies { readonly [P in Panel]?: readonly string[] };
export type PanelView<P extends Panel = Panel> = P extends keyof typeof PANEL_VIEWS ? (typeof PANEL_VIEWS)[P][number] : never;

/** Enio's own apps are the one destination that is not a row: `apps` is the
 *  list of them, and `app/<id>` is one of them, whose id is the person's. */
const APP_ID = /^[a-z][a-z0-9_]*$/;

/** Whether a panel and a view are a place a link may lead. */
export function isDestination(panel: string, view?: string | null): boolean {
  if (panel === "apps") return !view;
  if (panel === "app") return !view || APP_ID.test(view);
  if (!Object.hasOwn(PANELS, panel)) return false;
  if (!view) return true;
  const views: readonly string[] = (PANEL_VIEWS as Partial<Record<string, readonly string[]>>)[panel] ?? [];
  return views.includes(view);
}

/** Every row, as the window's copy of the list is written: panel → views. */
export function destinations(): Record<string, string[]> {
  const views = PANEL_VIEWS as Partial<Record<string, readonly string[]>>;
  const all: Record<string, string[]> = { apps: [] };
  for (const panel of Object.keys(PANELS)) all[panel] = [...(views[panel] ?? [])];
  return all;
}

/**
 * A link to a part of the app, which the desktop can act on again later:
 * closing a dialog by accident should cost a click, not a second request.
 * Typed by the two tables, so a destination that is not a row does not
 * compile. `says` is what the link reads as; without it, the panel's name.
 */
export const panelLink = <P extends Panel>(panel: P, view?: PanelView<P>, says?: string): string => link(panel, view, says);

const link = (panel: Panel, view?: string, says?: string): string =>
  `[${says ?? PANELS[panel].label}](enio://panel/${panel}${view ? `/${view}` : ""})`;
const linkTo = (panel: Panel, view?: "add"): string => link(panel, view);

const PANEL_LINK = /\[([^\]\n]+)\]\(enio:\/\/panel\/([a-z]+)(?:\/([a-z][a-z0-9_]*))?\)/gi;

/**
 * A reply as a client with no window says it. A link that is a line of its
 * own is the window's button, and here it is the place in words; one inside
 * a sentence is its own text. Without this the terminal printed the markup.
 */
export function inWords(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const alone = new RegExp(`^\\s*${PANEL_LINK.source}\\s*$`, "i").exec(line);
      if (alone) {
        const panel = alone[2]!.toLowerCase();
        return Object.hasOwn(PANELS, panel) ? `In the app: ${PANELS[panel as Panel].path}.` : alone[1]!;
      }
      return line.replace(PANEL_LINK, (_m, says: string) => says);
    })
    .join("\n");
}

const reply = (panel: Panel, view?: "add"): string => {
  const p = PANELS[panel];
  if (panel === "accounts" && view === "add") {
    return `Opening ${linkTo(panel, view)} — your own account connects there; Enio's own account lives under Settings. In the app: ${p.path}.`;
  }
  if (panel === "connections" && view === "add") {
    return `Opening ${linkTo(panel, view)} — add the server there. In the app: ${p.path}.`;
  }
  return `Opening ${linkTo(panel)}. In the app: ${p.path}.`;
};

/** The request, or null. Short messages only: a panel name inside a
 *  paragraph about something else is not a request to open it. */
export function panelRequest(text: string): PanelRequest | null {
  const t = text.trim();
  if (t.length === 0 || t.length > 120) return null;
  const open = /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:open|show|go to|take me to|bring up|launch)\s+(?:the\s+|my\s+|your\s+)?([a-z]+)(?:\s+(?:panel|dialog|page|settings|section))?\s*[.!?]?$/i.exec(t);
  if (open) {
    const panel = ALIASES[open[1]!.toLowerCase()];
    if (panel) return { panel, reply: reply(panel) };
  }
  if (/\b(?:set\s?up|setup|connect|add|link|configure)\b.{0,30}\b(?:e-?mail|mail|gmail|google|work|personal|new)?\s*(?:account|inbox)\b/i.test(t) ||
      // "set up my calendar" is a request to connect one, not to read it:
      // with nothing of the person's connected, the planner read Enio's own
      // calendar and called it "yours". Anchored to the end, so "set up my
      // calendar with a 3pm meeting" still reaches the planner.
      /\b(?:set\s?up|setup|connect|link|configure)\s+(?:my\s+|a\s+|another\s+)?(?:gmail|google|e-?mail|mail|calendar|drive)(?:\s+account)?\s*[.!?]?$/i.test(t)) {
    return { panel: "accounts", view: "add", reply: reply("accounts", "add") };
  }
  if (/\b(?:add|set\s?up|setup|connect|configure)\s+(?:a\s+|an\s+|another\s+)?(?:new\s+)?(?:mcp\s+(?:server|connection|integration)|server|connection)\b/i.test(t)) {
    return { panel: "connections", view: "add", reply: reply("connections", "add") };
  }
  // An integration with nothing else said is an account: the tab of that
  // name holds the person's accounts. It was the MCP form while
  // Connections was one list with the servers at its foot.
  if (/\b(?:add|set\s?up|setup|connect|configure)\s+(?:a\s+|an\s+|another\s+)?(?:new\s+)?integration\b/i.test(t)) {
    return { panel: "accounts", view: "add", reply: reply("accounts", "add") };
  }
  return null;
}
