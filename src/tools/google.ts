import { agentOnlyAccount, anyAccountWith, pinnedAccountNow, connectedAccountWith, type PickedAccount } from "../accounts.js";
import { callAccount } from "../account-call.js";
import type { Operation } from "../appsscript.js";
import { clockText, dayLabel, instantText } from "../day-check.js";
import type { BuiltinTool } from "../types.js";

/**
 * The connected account's life beyond mail: calendar, todos, contacts.
 *
 * These belong to the planner specialist, not to mail — the mail agent had
 * only two free slots and calendar-plus-todos-plus-contacts needs four, and
 * "what's on today" is not a mail question however the plumbing overlaps.
 *
 * Same rules as the mail wiring, because they are the same rules everywhere:
 * the credential is attached here, harness-side, and the model sees results
 * only; reading is offered with any connected account, while the tools that
 * CHANGE the account's state exist only when their grant was ticked —
 * withheld, not offered-and-refused.
 */

/**
 * Whose account a call uses: the person's when one is connected, else Enio's
 * own, named as such. Unlike mail, where reading Enio's inbox as "your
 * mail" was the live confusion and the tool refuses, a calendar grant given
 * to Enio's account in Settings is something the person set up on purpose,
 * and a grant the panel shows that nothing honours reads as broken -- which
 * is how it was reported. So the fallback reads, every result says whose it
 * was, and the notice carries the way to connect one of the person's.
 */
function accountFor(grant: Parameters<typeof agentOnlyAccount>[0], op: Operation): { account: PickedAccount; fallback: boolean } | null {
  // The operation is named because an account connected by Google sign-in
  // can do only some of them (google-api.ts): one that cannot is not picked.
  const own = connectedAccountWith(grant, op);
  if (own) return { account: own, fallback: false };
  const agent = agentOnlyAccount(grant, op);
  return agent ? { account: agent, fallback: true } : null;
}
/**
 * What a tool says when it has no account to use. In a step set to one
 * account the reason is that account, not that nothing is connected: the
 * step uses it or nothing, and Enio's own does not stand in for it.
 */
const noAccount = (usual: string): string =>
  pinnedAccountNow()
    ? "This step is set to an account that cannot do that, so nothing was done. Choose another account for the step."
    : usual;
/** The notice's tail when Enio's own account stood in for the person's. */
const standIn = (fallback: boolean) =>
  fallback ? " Nothing of yours is connected; connect yours in [Connections](enio://panel/accounts/add)." : "";

const readCalendarTool: BuiltinTool = {
  name: "read_calendar",
  description:
    "Upcoming events from the connected calendar: title, time, location, and the Meet link when there is one.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      days: { type: "number", description: "How many days ahead to look. Default 7." },
    },
    required: [],
  },
  async run(args) {
    const pick = accountFor("calendar.read", "calendar.upcoming");
    if (!pick) return noAccount("No connected account can read a calendar.");
    const { account, fallback } = pick;
    const result = await callAccount(account, "calendar.upcoming", {
      days: Math.min(60, Math.max(1, Number(args.days ?? 7) || 7)),
    });
    if (!result.ok) return `Could not read the calendar: ${result.error}`;
    const events = (result.result as Array<Record<string, string>>) ?? [];
    // Whose calendar, in the result and the notice: the reply has nowhere
    // else to learn it, and "your calendar" about Enio's was the failure.
    const notice = `Read the calendar of ${account.described}: ${events.length} event${events.length === 1 ? "" : "s"}.${standIn(fallback)}`;
    if (events.length === 0) return { text: `Nothing on the calendar of ${account.spoken} in that window.`, notice };
    // The weekday is written here, not left to the reply (dayLabel).
    const now = new Date();
    const lines = events.map((e) => {
      // On this computer's clock, not Greenwich's (clockText).
      const start = clockText(String(e.start ?? ""));
      const end = clockText(String(e.end ?? "")).slice(11, 16);
      const when = start.length >= 10 ? `${dayLabel(start, now)}${start.slice(10)}` : start;
      // Only the sign-in route marks an event as having no time; printed
      // with a dash and nothing after it, it read as an event cut short.
      const span = String(e.allDay) === "true" ? `${when} (all day)` : `${when}–${end}`;
      return `${span}  ${e.title || "(untitled)"}${e.location ? ` — ${e.location}` : ""}`;
    });
    return { text: `${events.length} event(s) on the calendar of ${account.spoken}:\n${lines.join("\n")}`, notice };
  },
};

const addEventTool: BuiltinTool = {
  name: "add_event",
  description:
    "Add an event to the connected calendar. Confirm the details with the user before calling this. Set meet true to attach a Google Meet link.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "What the event is." },
      start: { type: "string", description: "Start time, like 2026-08-22 14:00 (24h)." },
      end: { type: "string", description: "End time, same format." },
      location: { type: "string", description: "Optional." },
      description: { type: "string", description: "Optional." },
      meet: { type: "boolean", description: "Optional. true attaches a Google Meet link." },
    },
    required: ["title", "start", "end"],
  },
  async run(args) {
    const pick = accountFor("calendar.write", "calendar.add");
    if (!pick) return noAccount("The connected account was not granted calendar changes.");
    const { account, fallback } = pick;
    const result = await callAccount(account, "calendar.add", {
      title: String(args.title ?? ""),
      // As the instant it is here, not as text for the account's clock to
      // read (instantText).
      start: instantText(String(args.start ?? "")),
      end: instantText(String(args.end ?? "")),
      location: args.location ? String(args.location) : "",
      description: args.description ? String(args.description) : "",
      meet: args.meet === true,
    });
    if (!result.ok) return `Could not add the event: ${result.error}`;
    const made = result.result as Record<string, string>;
    return {
      text: `Added "${made.title}" to the calendar of ${account.spoken}${made.meet ? ` — Meet link: ${made.meet}` : ""}.`,
      notice: `Added an event to the calendar of ${account.described}.${standIn(fallback)}`,
    };
  },
};

const listTodosTool: BuiltinTool = {
  name: "list_todos",
  description: "The connected account's open todos (Google Tasks), grouped by list.",
  origin: "builtin",
  parameters: { type: "object", properties: {}, required: [] },
  async run() {
    const pick = accountFor(null, "tasks.list");
    if (!pick) return noAccount("No connected account can read todos.");
    const { account, fallback } = pick;
    const result = await callAccount(account, "tasks.list", {});
    if (!result.ok) return `Could not read todos: ${result.error}`;
    const lists = (result.result as Array<{ list: string; tasks: Array<Record<string, string>> }>) ?? [];
    const total = lists.reduce((n, l) => n + l.tasks.length, 0);
    const notice = `Read the todos of ${account.described}: ${total} open.${standIn(fallback)}`;
    if (total === 0) return { text: `No open todos for ${account.spoken}.`, notice };
    const text = lists
      .filter((l) => l.tasks.length > 0)
      .map(
        (l) =>
          `${l.list}:\n` +
          l.tasks.map((t) => `  • ${t.title}${t.due ? ` (due ${dayLabel(String(t.due).slice(0, 10), new Date())})` : ""}`).join("\n"),
      )
      .join("\n\n");
    return { text: `Open todos of ${account.spoken}:\n${text}`, notice };
  },
};

const addTodoTool: BuiltinTool = {
  name: "add_todo",
  description: "Add a todo (Google Task) to the connected account.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "The todo, as one line." },
      due: { type: "string", description: "Optional due date, like 2026-08-25." },
      notes: { type: "string", description: "Optional details." },
    },
    required: ["title"],
  },
  async run(args) {
    // calendar.write is the "may change your day" grant: todos have no scope
    // of their own in the grant list, and an account connected read-only must
    // not gain a write path through the side door.
    const pick = accountFor("calendar.write", "tasks.add");
    if (!pick) return noAccount("The connected account was not granted changes.");
    const { account, fallback } = pick;
    const result = await callAccount(account, "tasks.add", {
      title: String(args.title ?? ""),
      due: args.due ? new Date(String(args.due)).toISOString() : undefined,
      notes: args.notes ? String(args.notes) : "",
    });
    if (!result.ok) return `Could not add the todo: ${result.error}`;
    return {
      text: `Added "${(result.result as Record<string, string>).title}" to the todos of ${account.spoken}.`,
      notice: `Added a todo for ${account.described}.${standIn(fallback)}`,
    };
  },
};

const findContactTool: BuiltinTool = {
  name: "find_contact",
  description:
    "Look up a person in the connected account's contacts: name, email addresses, phone numbers.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "A name, or part of one." },
    },
    required: ["query"],
  },
  async run(args) {
    const pick = accountFor(null, "contacts.find");
    if (!pick) return noAccount("No connected account can look up contacts.");
    const { account } = pick;
    const result = await callAccount(account, "contacts.find", {
      query: String(args.query ?? ""),
    });
    if (!result.ok) return `Could not search contacts: ${result.error}`;
    const people = (result.result as Array<{ name: string; emails: string[]; phones: string[] }>) ?? [];
    if (people.length === 0) return `Nobody matching "${args.query}" in the contacts of ${account.spoken}.`;
    return people
      .map((p) => `${p.name || "(no name)"}  ${p.emails.join(", ")}${p.phones.length ? `  ${p.phones.join(", ")}` : ""}`)
      .join("\n");
  },
};

const searchDriveTool: BuiltinTool = {
  name: "search_drive",
  description:
    "Find files in the connected Google Drive by name: Docs, Slides, Sheets and uploads. Returns ids for read_drive.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Part of the file's name." },
    },
    required: ["query"],
  },
  async run(args) {
    const pick = accountFor("drive.read", "drive.find");
    if (!pick) return noAccount("The connected account was not granted Drive reading.");
    const { account } = pick;
    const result = await callAccount(account, "drive.find", {
      query: String(args.query ?? ""),
    });
    if (!result.ok) return `Could not search Drive: ${result.error}`;
    const files = (result.result as Array<Record<string, string>>) ?? [];
    if (files.length === 0) return `Nothing named like "${args.query}" in the Drive of ${account.spoken}.`;
    return (
      files.map((f) => `[${f.id}] ${f.name}  (${shortType(f.type)})`).join("\n") +
      "\n\nRead one with read_drive using its [id]."
    );
  },
};

const readDriveTool: BuiltinTool = {
  name: "read_drive",
  description:
    "Read a Drive file as text by the id from search_drive. Docs, Slides and Sheets are exported as text automatically.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "The [id] shown by search_drive." },
    },
    required: ["id"],
  },
  async run(args) {
    const account = connectedAccountWith("drive.read", "drive.read");
    if (!account) return noAccount("The connected account was not granted Drive reading.");
    const result = await callAccount(account, "drive.read", {
      id: String(args.id ?? ""),
    });
    if (!result.ok) return `Could not read the file: ${result.error}`;
    const file = result.result as Record<string, string>;
    if (!file.text) return `${file.name}: ${file.note ?? "nothing readable inside."}`;
    return `${file.name}\n\n${file.text}`;
  },
};

/** "application/vnd.google-apps.presentation" says nothing a person needs;
 *  the last word does. */
function shortType(mime: string | undefined): string {
  const type = String(mime ?? "");
  if (type.endsWith(".document")) return "Doc";
  if (type.endsWith(".presentation")) return "Slides";
  if (type.endsWith(".spreadsheet")) return "Sheet";
  return type.split("/").pop() ?? "file";
}

/**
 * Reads exist with any connected account; writes only with their grant.
 * Load-time like every other config gate — connecting an account shows the
 * tools on restart. In single-agent mode these count toward the 16-tool
 * registry cap, so they are registered near the mail tools rather than at
 * the tail, where the cap silently eats whatever comes last.
 */
export const googleTools: BuiltinTool[] = [];
/** Recomputed whenever the registry is built, so an account connected while
 *  the agent runs shows its tools at the next build rather than the next
 *  restart. The array itself is kept, since callers hold it. */
export function refreshGoogleTools(): BuiltinTool[] {
  googleTools.splice(
    0,
    googleTools.length,
    ...(anyAccountWith("calendar.read", "calendar.upcoming") ? [readCalendarTool] : []),
    ...(anyAccountWith("calendar.write", "calendar.add") ? [addEventTool] : []),
    ...(anyAccountWith("calendar.write", "tasks.add") ? [addTodoTool] : []),
    ...(anyAccountWith("drive.read", "drive.find") ? [searchDriveTool, readDriveTool] : []),
    ...(anyAccountWith(null, "tasks.list") ? [listTodosTool] : []),
    ...(anyAccountWith(null, "contacts.find") ? [findContactTool] : []),
  );
  return googleTools;
}
refreshGoogleTools();
