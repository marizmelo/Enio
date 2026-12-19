import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { connectedAccountById, listAccounts, connectedMailAccount, type Account } from "./accounts.js";
import { appsStatus, type AppsStatus } from "./computer-apps.js";
import { autoRunEnabled } from "./automation.js";
import { config } from "./config.js";
import { sendingOn, sendingSetByEnv } from "./sending.js";
import { smtpConfigured } from "./outbox.js";
import { packStatus, type PackStatus } from "./packs.js";
import { detectPlatform, platformLabel, type PlatformId } from "./platform.js";
import { desktopEnabled, desktopSetByEnv } from "./tools/desktop.js";
import type { Registry } from "./tools/index.js";
import { mailConfigured } from "./tools/mail.js";

/**
 * What is on this computer, job by job, and what Enio can do with each
 * thing today.
 *
 * Enio did not know where it was running. Each feature found its own home
 * when it was used -- a note asks "Enio or the Notes app?", a calendar
 * change goes to whichever agent holds a tool for it, mail prefers a
 * connected account -- and nothing said, in one place, what is here. The
 * owner's question was whether Enio "understands the system it is running
 * in and creates a setup for it". It did not. This is the first half:
 * understanding, read-only. Choosing comes after it and is the person's.
 *
 * Three rules it is built on.
 *
 *   Looked up, never asked of the model. Every row comes from a closed
 *   table (JOBS below) or an app pack (packs.ts), and a fact the harness
 *   holds: a bundle on disk, a tool in the live registry, a grant on a
 *   connected account, a switch. The model is not shown this and cannot
 *   change it.
 *
 *   An app that has a pack is not typed in here. Its row is read from the
 *   pack: how the app is found, what each of its actions lets Enio do, and
 *   whether each was seen to work. Reminders is the first; the rest of
 *   APPS is what has not been moved yet.
 *
 *   What Enio can do is what was seen to work. Each `can` line is a tool
 *   that exists right now, worded for what it was measured to do
 *   (DECISIONS.md, "Every automation step, run alone"): the Calendar app
 *   is read for today only and says so, a plan Enio writes for a window
 *   is called a plan you approve and not a thing it does.
 *
 *   Nothing is probed. Whether macOS will let Enio into an app is not
 *   known until the app is used, and asking at launch would be a
 *   permission prompt nobody chose. The page says the first use asks.
 *
 * Pure in the middle: `machineProfile(facts)` is a function of what
 * `gatherFacts` saw, so the tests describe a Mac with two accounts, a Mac
 * with none and a Linux box without owning any of them. Linux gets the
 * same jobs with its own apps (`on.linux`); what Enio can do with those is
 * nothing yet, and the row says that instead of leaving them out.
 */

export type JobId = "notes" | "calendar" | "todos" | "alarms" | "mail" | "contacts" | "files" | "browser" | "editor" | "screen" | "shortcuts";

/** Where a thing lives: in Enio itself, in an app on this computer, in an
 *  account connected to Enio, or in the system. */
export type HomeKind = "enio" | "app" | "account" | "system";

export interface HomeStatus {
  id: string;
  name: string;
  kind: HomeKind;
  /** On this computer, or connected. A home that is not is still listed
   *  when it is one Enio knows how to use: it is what could be added. */
  found: boolean;
  /** What Enio can do there now, each a short phrase. Empty when nothing. */
  can: string[];
  /** What stands between Enio and more, when something does. */
  needs: string | null;
  /** The app pack this row is read from, and whether it is turned on. */
  pack?: string;
  on?: boolean;
}

export interface JobStatus {
  id: JobId;
  title: string;
  homes: HomeStatus[];
  /** What happens when a request does not say where, when a rule of the
   *  harness decides it. Null when the router's reading of the words does. */
  unsaid: string | null;
}

export interface MachineProfile {
  system: { platform: PlatformId; label: string; version: string | null };
  /** The two switches that decide whether anything here can change the
   *  computer, and whether a saved script may do so unasked. */
  desktopControl: boolean;
  /** ENIO_DESKTOP is set for this run and wins over the switch. */
  desktopFromEnv: boolean;
  autoRun: boolean;
  /** Whether a person's Send works here (sending.ts), and whether
   *  ENIO_EMAIL_SEND is set for this run and wins over the switch. */
  sending: boolean;
  sendingFromEnv: boolean;
  jobs: JobStatus[];
}

/** An app Enio looks for: a bundle on macOS, a command on Linux. */
interface AppDef {
  id: string;
  name: string;
  on: { macos?: string[]; linux?: string[] };
}

const APPS: Record<string, AppDef> = {
  notes: { id: "notes-app", name: "Notes", on: { macos: ["Notes.app"] } },
  calendar: { id: "calendar-app", name: "Calendar", on: { macos: ["Calendar.app"], linux: ["gnome-calendar", "korganizer"] } },
  mail: { id: "mail-app", name: "Mail", on: { macos: ["Mail.app"], linux: ["thunderbird", "evolution", "geary"] } },
  contacts: { id: "contacts-app", name: "Contacts", on: { macos: ["Contacts.app"], linux: ["gnome-contacts"] } },
  clock: { id: "clock-app", name: "Clock", on: { macos: ["Clock.app"], linux: ["gnome-clocks", "kclock"] } },
};

/** Browsers, by the name people call them. Enio opens these and never
 *  reads them: its own browser is a separate one (CLAUDE.md). */
const BROWSERS: AppDef[] = [
  { id: "safari", name: "Safari", on: { macos: ["Safari.app"] } },
  { id: "chrome", name: "Google Chrome", on: { macos: ["Google Chrome.app"], linux: ["google-chrome", "google-chrome-stable"] } },
  { id: "firefox", name: "Firefox", on: { macos: ["Firefox.app"], linux: ["firefox"] } },
  { id: "arc", name: "Arc", on: { macos: ["Arc.app"] } },
  { id: "brave", name: "Brave", on: { macos: ["Brave Browser.app"], linux: ["brave-browser", "brave"] } },
  { id: "edge", name: "Microsoft Edge", on: { macos: ["Microsoft Edge.app"], linux: ["microsoft-edge"] } },
  { id: "chromium", name: "Chromium", on: { macos: ["Chromium.app"], linux: ["chromium", "chromium-browser"] } },
];

/* ------------------------------------------------------------------ facts */

export interface MachineFacts {
  platform: PlatformId;
  version: string | null;
  /** Ids from APPS and BROWSERS that were found. */
  apps: Set<string>;
  /** Names of the tools in the running agent's registry. */
  tools: Set<string>;
  desktopControl: boolean;
  desktopFromEnv: boolean;
  autoRun: boolean;
  browserAct: boolean;
  emailSend: boolean;
  sendingFromEnv?: boolean;
  routing: boolean;
  imap: boolean;
  smtp: boolean;
  accounts: Array<
    Pick<Account, "email" | "owner" | "label" | "grants"> & {
      /** Set for an account connected by Google sign-in and not by the
       *  script: what of the todos it can do. Such an account does what its
       *  permissions allow, and nothing on that route has been run against
       *  Google, so each of its lines says so. */
      signIn?: { todos: boolean; addTodo: boolean };
    }
  >;
  /** The account mail is read from when none is named, as it is described. */
  mailFrom: string | null;
  editor: AppsStatus;
  /** The app packs that loaded, on or off. */
  packs: PackStatus[];
}

/** What the probe reads; injectable so no test depends on this machine. */
export interface MachineProbe {
  appDirs: string[];
  pathDirs: string[];
  exists: (p: string) => boolean;
  read: (p: string) => string | null;
}

export function defaultMachineProbe(): MachineProbe {
  return {
    // /System/Applications is where the apps that ship with macOS live.
    appDirs: process.platform === "darwin" ? ["/System/Applications", "/Applications", join(homedir(), "Applications")] : [],
    pathDirs: (process.env.PATH ?? "").split(delimiter).filter(Boolean),
    exists: (p) => existsSync(p),
    read: (p) => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
  };
}

/**
 * The system's own name for its version, read from the file that holds it.
 * No process is started: `sw_vers` would be one at every opening of a page.
 */
export function systemVersion(platform: PlatformId, probe: MachineProbe): string | null {
  if (platform.startsWith("macos")) {
    const plist = probe.read("/System/Library/CoreServices/SystemVersion.plist");
    const v = plist ? /<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] : null;
    return v ? `macOS ${v.trim()}` : null;
  }
  if (platform === "linux") {
    const release = probe.read("/etc/os-release");
    const pretty = release ? /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(release)?.[1] : null;
    return pretty ? pretty.trim() : null;
  }
  return null;
}

function appFound(def: AppDef, platform: PlatformId, probe: MachineProbe): boolean {
  if (platform.startsWith("macos")) {
    return (def.on.macos ?? []).some((bundle) => probe.appDirs.some((d) => probe.exists(join(d, bundle))));
  }
  if (platform === "linux") {
    return (def.on.linux ?? []).some((cmd) => probe.pathDirs.some((d) => probe.exists(join(d, cmd))));
  }
  return false;
}

/** A pack's app, as the table's rows are: the same id the page keys on. */
const packApp = (p: PackStatus): AppDef => ({ id: `${p.id}-app`, name: p.name, on: p.app });

export function gatherFacts(registry: Registry, probe: MachineProbe = defaultMachineProbe()): MachineFacts {
  const platform = detectPlatform();
  const apps = new Set<string>();
  const packs = packStatus().packs;
  for (const def of [...Object.values(APPS), ...BROWSERS, ...packs.map(packApp)]) if (appFound(def, platform, probe)) apps.add(def.id);
  return {
    platform,
    version: systemVersion(platform, probe),
    apps,
    tools: new Set(registry.all.map((t) => t.name)),
    desktopControl: desktopEnabled(),
    desktopFromEnv: desktopSetByEnv(),
    autoRun: autoRunEnabled(),
    browserAct: config.browserAct,
    emailSend: sendingOn(),
    sendingFromEnv: sendingSetByEnv(),
    routing: config.routingEnabled,
    imap: mailConfigured(),
    smtp: smtpConfigured(),
    accounts: listAccounts().map((a) => ({
      email: a.email,
      owner: a.owner,
      label: a.label,
      grants: a.grants,
      ...(a.provider === "google"
        ? { signIn: { todos: Boolean(connectedAccountById(a.id, null, "tasks.list")), addTodo: Boolean(connectedAccountById(a.id, "calendar.write", "tasks.add")) } }
        : {}),
    })),
    mailFrom: connectedMailAccount("read")?.described ?? null,
    editor: appsStatus(),
    packs,
  };
}

/* ---------------------------------------------------------------- profile */

const DESKTOP_OFF = "Desktop control is off, so Enio cannot propose changes here.";
const NOT_YET = "Enio cannot use it yet.";
/** An account's tools register when the agent starts. */
const RESTART = "Connected since Enio started: restart Enio to use it.";

/**
 * A change Enio can only propose by writing the steps itself. Said with
 * what was measured: for the Calendar app the steps were "click Create
 * Event", a guess at the window that failed when run. A reminder is not
 * one of these: its one step is compiled by Enio from the request.
 */
const guessedPlan = (what: string): string =>
  `${what}, as a plan you approve (the model writes the steps by guessing at the window, and they often fail)`;

/** An account as a row names it: whose, then the address. */
function accountName(a: MachineFacts["accounts"][number]): string {
  return a.owner === "agent" ? `Enio's own account (${a.email})` : a.label ? `Your account ${a.label} (${a.email})` : `Your account (${a.email})`;
}

/** The row for an app this platform has a definition for, or none. */
function appHome(def: AppDef, f: MachineFacts, can: string[], needs: string | null): HomeStatus[] {
  const here = f.platform.startsWith("macos") ? def.on.macos : f.platform === "linux" ? def.on.linux : undefined;
  if (!here) return [];
  const found = f.apps.has(def.id);
  return [
    {
      id: def.id,
      name: `${def.name} app`,
      kind: "app",
      found,
      can: found ? can : [],
      needs: found ? (can.length === 0 ? (needs ?? NOT_YET) : needs) : null,
    },
  ];
}

/**
 * The rows for the apps that have a pack and serve this job.
 *
 * What Enio can do is each action's own `can`, kept only when the tool it
 * goes through is there: a reading needs the recipes, a change needs
 * plans. A change is always said to be a plan the person approves,
 * because it always is, and the pack does not get to say otherwise. An
 * action nobody has seen work says so. A pack turned off is still a row:
 * the app is here, and the page is where the person learns why Enio does
 * nothing with it.
 */
function packHomes(f: MachineFacts, job: JobId, reads: boolean, plans: boolean, planNeeds: string | null): HomeStatus[] {
  return f.packs
    .filter((p) => p.job === job)
    .flatMap((p) => {
      const unchecked = (a: PackStatus["actions"][number]) => (a.checked ? "" : " (not yet checked to work)");
      const can = !p.on
        ? []
        : p.actions.flatMap((a) =>
            a.does === "reads" ? (reads ? [`${a.can}${unchecked(a)}`] : []) : plans ? [`${a.can}, as a plan you approve${unchecked(a)}`] : [],
          );
      const changes = p.actions.some((a) => a.does === "changes");
      const needs = !p.on ? "Turned off: Enio does not read or change it." : changes ? planNeeds : null;
      return appHome(packApp(p), f, can, needs).map((h) => ({ ...h, pack: p.id, on: p.on }));
    });
}

/** One row per connected account that holds `grant`, or one row that says
 *  no account is connected for this. */
function accountHomes(
  f: MachineFacts,
  grant: string | null,
  what: string,
  row: (a: MachineFacts["accounts"][number]) => { can: string[]; needs: string | null },
): HomeStatus[] {
  const holding = f.accounts.filter((a) => grant === null || a.grants.includes(grant as never));
  if (holding.length === 0) {
    return [
      {
        id: `account-${what}`,
        name: "A connected Google account",
        kind: "account",
        found: false,
        can: [],
        needs:
          f.accounts.length === 0
            ? "None is connected. Connect one under Connections."
            : `No connected account was given ${what}. Change what it allows under Connections.`,
      },
    ];
  }
  return holding.map((a) => {
    const { can, needs } = row(a);
    // A `can` is worded for what was measured, and the sign-in route has
    // only been run against a stand-in for Google.
    return {
      id: `account-${a.email}`,
      name: accountName(a),
      kind: "account" as const,
      found: true,
      can: a.signIn ? can.map((line) => `${line} (not yet checked to work)`) : can,
      needs,
    };
  });
}

export function machineProfile(f: MachineFacts): MachineProfile {
  const mac = f.platform.startsWith("macos");
  const has = (tool: string) => f.tools.has(tool);
  const reads = has("mac_recipe");
  const plans = f.desktopControl && has("propose_plan");
  const planNeeds = plans ? null : DESKTOP_OFF;
  const jobs: JobStatus[] = [];

  // ── Notes ────────────────────────────────────────────────────────────────
  jobs.push({
    id: "notes",
    title: "Notes",
    homes: [
      { id: "enio-notes", name: "Enio's own notes", kind: "enio", found: true, can: ["write a note, kept in Enio's Notes panel"], needs: null },
      ...appHome(
        APPS.notes!,
        f,
        [...(reads ? ["read the titles of recent notes"] : []), ...(plans ? [guessedPlan("write a note")] : [])],
        mac ? planNeeds : null,
      ),
    ],
    unsaid:
      mac && plans && f.routing && f.apps.has("notes-app")
        ? "Asked for a note with no place said, Enio asks which: its own notes or the Notes app."
        : "A note with no place said goes to Enio's own notes.",
  });

  // ── Calendar ─────────────────────────────────────────────────────────────
  const calendarWriter = f.accounts.find((a) => a.grants.includes("calendar.write"));
  jobs.push({
    id: "calendar",
    title: "Calendar",
    homes: [
      ...accountHomes(f, "calendar.read", "calendar reading", (a) => ({
        can: has("read_calendar")
          ? ["read the days ahead", ...(a.grants.includes("calendar.write") && has("add_event") ? ["add an event, with a Meet link when asked"] : [])]
          : [],
        needs: !has("read_calendar") ? RESTART : a.grants.includes("calendar.write") ? null : "Connected to read only: it cannot add events.",
      })),
      ...appHome(
        APPS.calendar!,
        f,
        [
          ...(reads ? ["read today's events, from the first calendar only"] : []),
          ...(plans ? [guessedPlan("add an event")] : []),
        ],
        mac ? planNeeds : null,
      ),
    ],
    unsaid: calendarWriter && has("add_event")
      ? `A change with no place said goes to ${accountName(calendarWriter)}.`
      : plans
        ? "A change with no place said becomes a plan in the Calendar app."
        : "Nothing here can change a calendar.",
  });

  // ── Reminders and todos ──────────────────────────────────────────────────
  jobs.push({
    id: "todos",
    title: "Reminders and todos",
    homes: [
      ...packHomes(f, "todos", reads, plans, mac ? planNeeds : null),
      // Todos are read with any account and added with the calendar grant
      // (tools/google.ts): there is no grant of their own.
      ...accountHomes(f, null, "access", (a) => {
        // A sign-in reads todos only with the permission the calendar tick
        // asks for, which an older sign-in never had.
        if (a.signIn && !a.signIn.todos) {
          return { can: [], needs: "Signed in without permission for todos. Connect it again in Connections with the calendar ticked." };
        }
        const adds = a.grants.includes("calendar.write") && (!a.signIn || a.signIn.addTodo);
        return {
          can: has("list_todos") ? ["read open todos (Google Tasks)", ...(adds && has("add_todo") ? ["add a todo"] : [])] : [],
          needs: !has("list_todos") ? RESTART : adds ? null : "Connected without calendar changes: it cannot add todos.",
        };
      }),
    ],
    unsaid: null,
  });

  // ── Alarms and timers ────────────────────────────────────────────────────
  // Enio's own (alarms.ts), on every platform and with no grant. The Clock
  // app is a row so that the page says why Enio does nothing with it: it
  // takes no command and has no scripting dictionary, and a plan through
  // its window was never seen to work, so none is claimed.
  jobs.push({
    id: "alarms",
    title: "Alarms and timers",
    homes: [
      {
        id: "enio-alarms",
        name: "Enio's own alarms",
        kind: "enio",
        found: true,
        can: ["set an alarm or a timer, list what is set, cancel one", "ring on this computer, and only while Enio is running and the computer is awake"],
        needs: null,
      },
      ...appHome(APPS.clock!, f, [], "The Clock app takes no commands from other programs, so Enio does not set alarms in it."),
    ],
    unsaid: "An alarm or timer with no place said is Enio's own.",
  });

  // ── Mail ─────────────────────────────────────────────────────────────────
  const byHand: HomeStatus[] =
    f.imap || f.smtp
      ? [
          {
            id: "mail-by-hand",
            name: "A mailbox set up by hand",
            kind: "system",
            found: true,
            can: [...(f.imap && has("search_email") ? ["read and search mail"] : []), ...(f.smtp && has("send_email") ? ["write a message for you to send"] : [])],
            needs: null,
          },
        ]
      : [];
  jobs.push({
    id: "mail",
    title: "Mail",
    homes: [
      ...accountHomes(f, "mail.read", "mail reading", (a) => ({
        can: has("search_email")
          ? ["read and search mail", ...(a.grants.includes("mail.send") && has("send_email") ? ["write a message for you to send"] : [])]
          : [],
        needs: !has("search_email") ? RESTART : a.grants.includes("mail.send") ? null : "Connected to read only: no message can be sent from it.",
      })),
      ...byHand,
      ...appHome(APPS.mail!, f, reads ? ["read recent and unread mail"] : [], null),
    ],
    unsaid:
      (f.mailFrom ? `Mail is read from ${f.mailFrom} unless you name another. ` : "") +
      `Enio writes a message and you send it. Sending is switched ${f.emailSend ? "on" : "off"} on this computer.`,
  });

  // ── Contacts ─────────────────────────────────────────────────────────────
  jobs.push({
    id: "contacts",
    title: "Contacts",
    homes: [
      ...accountHomes(f, null, "access", (a) =>
        a.signIn
          ? { can: [], needs: "Contacts are not read through a Google sign-in. An account connected with the script can." }
          : {
              can: has("find_contact") ? ["look up a person's address or number"] : [],
              needs: has("find_contact") ? null : RESTART,
            },
      ),
      ...appHome(APPS.contacts!, f, [], null),
    ],
    unsaid: null,
  });

  // ── Files ────────────────────────────────────────────────────────────────
  jobs.push({
    id: "files",
    title: "Files",
    homes: [
      {
        id: "project-folders",
        name: "Your project folders and Enio's workspace",
        kind: "enio",
        found: true,
        can: [
          ...(has("read_file") ? ["read and search files"] : []),
          ...(has("write_file") ? ["write and change files"] : []),
          ...(has("run_command") ? ["run commands in them"] : []),
        ],
        needs: null,
      },
      { id: "library", name: "Your library", kind: "enio", found: true, can: has("library_search") ? ["search saved documents by meaning"] : [], needs: has("library_search") ? null : NOT_YET },
      ...(mac
        ? [
            {
              id: "spotlight",
              name: "Spotlight",
              kind: "system" as const,
              found: true,
              can: has("find_file") ? ["find any file or folder by name; nothing is read"] : [],
              needs: has("find_file") ? null : NOT_YET,
            },
          ]
        : []),
      ...accountHomes(f, "drive.read", "Drive reading", () => ({
        can: has("search_drive") ? ["find and read Docs, Slides and Sheets in Drive"] : [],
        needs: has("search_drive") ? null : RESTART,
      })),
    ],
    unsaid: null,
  });

  // ── Browser ──────────────────────────────────────────────────────────────
  const opens = has("open_app");
  jobs.push({
    id: "browser",
    title: "Browser",
    homes: [
      {
        id: "enio-browser",
        name: "Enio's own browser",
        kind: "enio",
        found: has("browse") || has("web_fetch"),
        can: [
          ...(has("web_search") ? ["search the web"] : []),
          ...(has("web_fetch") || has("browse") ? ["open and read pages"] : []),
          ...(has("browse") && f.browserAct ? ["click and type on pages"] : []),
        ],
        needs: has("browse")
          ? f.browserAct
            ? null
            : "Clicking and typing on pages is off (ENIO_BROWSER_ACT)."
          : "The page-driving browser is not installed, so pages are fetched and read only.",
      },
      ...BROWSERS.filter((b) => f.apps.has(b.id)).map((b) => ({
        id: b.id,
        name: b.name,
        kind: "app" as const,
        found: true,
        can: opens ? ["open it"] : [],
        // Not a gap to close: reading the person's own browser is the one
        // thing here that is never built.
        needs: "Enio never reads your own browser or its logins.",
      })),
    ],
    unsaid: null,
  });

  // ── Code editor ──────────────────────────────────────────────────────────
  const installed = f.editor.editors.filter((e) => e.installed);
  jobs.push({
    id: "editor",
    title: "Code editor",
    homes: installed.map((e) => ({ id: `editor-${e.id}`, name: e.name, kind: "app" as const, found: true, can: ["open a file or a project folder in it"], needs: null })),
    unsaid:
      f.editor.choice === "set"
        ? `Code is handed to ${f.editor.editor?.name}, as you chose.`
        : f.editor.choice === "detected"
          ? `Code is handed to ${f.editor.editor?.name}, the only one found.`
          : f.editor.choice === "ambiguous"
            ? "Several were found and none is chosen: the first time code is handed over, Enio asks which."
            : "No code editor was found. Files open with the system's default app.",
  });

  // ── The screen ───────────────────────────────────────────────────────────
  jobs.push({
    id: "screen",
    title: "The screen",
    homes: [
      {
        id: "screen",
        name: "What is on screen",
        kind: "system",
        found: true,
        can: has("take_screenshot") ? ["take a screenshot and read what is in it"] : [],
        needs: has("take_screenshot") ? null : mac ? "Desktop control is off, so Enio cannot look at the screen." : NOT_YET,
      },
    ],
    unsaid: null,
  });

  // ── Shortcuts ────────────────────────────────────────────────────────────
  // Read from the Shortcuts pack and typed nowhere here: listing is a
  // reading, and running one is a plan step whose name is held to that
  // list. With the pack missing there is no row, and no claim.
  const shortcutHomes = mac ? packHomes(f, "shortcuts", reads, plans, planNeeds) : [];
  if (shortcutHomes.length > 0) jobs.push({ id: "shortcuts", title: "Shortcuts", homes: shortcutHomes, unsaid: null });

  return {
    system: { platform: f.platform, label: platformLabel(f.platform), version: f.version },
    desktopControl: f.desktopControl,
    desktopFromEnv: f.desktopFromEnv,
    autoRun: f.autoRun,
    sending: f.emailSend,
    sendingFromEnv: f.sendingFromEnv === true,
    jobs: jobs.filter((j) => j.homes.length > 0 || j.id === "editor"),
  };
}

/** The profile of the machine the agent is running on. */
export function thisMachine(registry: Registry): MachineProfile {
  return machineProfile(gatherFacts(registry));
}

/** The profile as text, for a terminal: the same rows the page draws. */
export function describeMachine(p: MachineProfile): string {
  const lines: string[] = [];
  lines.push(`${p.system.version ?? p.system.label}${p.system.version ? ` · ${p.system.label}` : ""}`);
  lines.push(`Desktop control is ${p.desktopControl ? "on" : "off"}. Saved scripts ${p.autoRun ? "marked safe may run without asking" : "always ask before they run"}.`);
  for (const job of p.jobs) {
    lines.push("", job.title);
    if (job.homes.length === 0) lines.push("  nothing found");
    for (const h of job.homes) {
      const state = !h.found ? "not here" : h.can.length > 0 ? h.can.join("; ") : "found";
      lines.push(`  ${h.name}: ${state}`);
      if (h.needs) lines.push(`    ${h.needs}`);
    }
    if (job.unsaid) lines.push(`  ${job.unsaid}`);
  }
  lines.push("", "Enio has not checked whether the system lets it into these apps: the first use of each one asks.");
  return lines.join("\n");
}
