import { randomUUID } from "node:crypto";
import { appById, appsWithData, installedApps, type InstalledApp } from "./apps/manifest.js";
import type { Widget } from "./types.js";

/**
 * Which app a turn is in.
 *
 * Every app is reached through one agent (apps/manifest.ts), so something
 * has to say which app that agent is for this turn. It is not the model:
 * choosing between a contact list and a follow-ups log by their
 * descriptions is the choice between near-identical tools that a model
 * this size makes at random. And it is not a judgement of which app is
 * better. It is a lookup, in this order:
 *
 *   1. the app the person is inside, when the message came from its window
 *   2. an app the message names: "…in Contacts", "@followups"
 *   3. an app one of whose own words is in the message
 *   4. the one app that can do everything the others in question can,
 *      because it uses them: Follow-ups, which reads and writes Contacts
 *   5. otherwise the person is asked, with the apps as buttons
 *
 * Each button sends the request again with the app said in words, so the
 * answer is in the thread, nothing is kept between the two turns, and the
 * second turn is settled by rule 2 like any other message that names an
 * app. This is the note-home question (note-home.ts) with a list of
 * candidates in place of two fixed ones.
 *
 * A request that itself names two apps ("copy Bob from Contacts to Books")
 * still names both with the answer on its end, so there the answer is what
 * counts: the app said last, the way a button says it (`answeredWith`).
 */

export type AppPick =
  | { kind: "app"; app: InstalledApp; how: "inside" | "named" | "words" | "covers" | "only" }
  | { kind: "ask"; reply: string; widget: Extract<Widget, { type: "choice" }> }
  | { kind: "none" };

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name as people type it: "Follow-ups", "follow ups", "followups". */
const loosely = (name: string): string => escaped(name.toLowerCase()).replace(/[-\s]+/g, "[-\\s]?");
/** A character of a word. "_" is one, because an id holds it: without it
 *  the id "garden" was found inside "garden_2", and "@books_2" named Books
 *  as well as the app it was typed for. */
const WORD = "[\\p{L}\\p{N}_]";
const whole = (pattern: string, flags = "u"): RegExp => new RegExp(`(?<!${WORD})(?:${pattern})(?!${WORD})`, flags);

/** Where a message says an app: every run of it that is the app's name or
 *  its id, as [from, to). A run of nothing is not one, or a name that is
 *  only a dash would be said by every message. */
const saidAt = (said: string, app: InstalledApp): Array<[number, number]> =>
  [loosely(app.manifest.name), `@?${escaped(app.id)}`].flatMap((pattern) =>
    [...said.matchAll(whole(pattern, "gu"))].filter((m) => m[0].length > 0).map((m): [number, number] => [m.index, m.index + m[0].length]),
  );

/**
 * The apps a message names.
 *
 * One app's name can hold another's: "Work contacts" beside Contacts.
 * Taken name by name, "who is in Work contacts?" named both, the question
 * was asked, and its Work contacts button sent "…, in Work contacts",
 * which named both again, every time it was pressed. So the longest
 * reading of the words is the one taken: a run that lies inside a longer
 * run naming another app is not a naming of its own. A message that says
 * Contacts somewhere else as well still names both.
 *
 * Two apps said by the very same words are both named, and asked about:
 * taking the first would be the guess this file exists not to make.
 */
export function namedApps(message: string, apps: InstalledApp[] = appsWithData()): InstalledApp[] {
  const said = message.toLowerCase();
  const runs = apps.flatMap((app) => saidAt(said, app).map(([from, to]) => ({ id: app.id, from, to })));
  const stands = (run: (typeof runs)[number]): boolean =>
    !runs.some((other) => other.id !== run.id && other.from <= run.from && run.to <= other.to && other.to - other.from > run.to - run.from);
  return apps.filter((app) => runs.some((run) => run.id === app.id && stands(run)));
}

export const namesApp = (message: string, app: InstalledApp): boolean => namedApps(message).some((a) => a.id === app.id);

const hasWord = (message: string, app: InstalledApp): boolean => {
  const said = message.toLowerCase();
  return app.manifest.words.some((w) => whole(loosely(w)).test(said));
};

/** `a` can do whatever a turn in `b` could: it is `b`, or it reads and
 *  writes `b` as a module. */
const covers = (a: InstalledApp, b: InstalledApp): boolean => a.id === b.id || a.manifest.uses.some((u) => u.module === b.id && u.access === "readwrite");

/** The request with the app said in words: what a button sends. */
export const withApp = (request: string, app: InstalledApp): string => `${request.trim().replace(/[.?!\s]+$/, "")}, in ${app.manifest.name}`;

/**
 * The message ends the way a button of the question ends it: ", in <name>".
 *
 * Asked "copy Bob from Contacts to Books", the question was "Books or
 * Contacts?", and its Books button sent those words with ", in Books" on
 * the end. That names both apps again, so the same question came back for
 * as long as either button was pressed. The answer to the question is the
 * one thing in such a message that was said about which app, so it is read
 * as that. Only where the message would otherwise be asked about, and only
 * when one app is said so: two apps that go by the same words are still
 * two.
 */
const answeredWith = (message: string, app: InstalledApp): boolean => new RegExp(`,\\s+in\\s+(?:${loosely(app.manifest.name)})[.?!\\s]*$`, "u").test(message.toLowerCase());

export function pickApp(message: string, inside: string | null = null): AppPick {
  // The apps that hold rows. Inside one that holds none (it only does
  // something on a schedule) a message is an ordinary message.
  const apps = appsWithData();
  if (apps.length === 0) return { kind: "none" };
  const here = inside ? (apps.find((a) => a.id === inside) ?? null) : null;
  if (here) return { kind: "app", app: here, how: "inside" };

  const named = namedApps(message, apps);
  const answered = named.length > 1 ? named.filter((a) => answeredWith(message, a)) : [];
  if (answered.length === 1) return { kind: "app", app: answered[0]!, how: "named" };
  const worded = named.length > 0 ? [] : apps.filter((a) => hasWord(message, a));
  const said = named.length > 0 ? named : worded;
  if (said.length === 1) return { kind: "app", app: said[0]!, how: named.length > 0 ? "named" : "words" };

  // Several, or none said: the candidates are those said, or every app.
  // One of them that covers all the others loses nothing by being chosen.
  const among = said.length > 0 ? said : apps;
  if (among.length === 1) return { kind: "app", app: among[0]!, how: "only" };
  const top = among.filter((a) => among.every((b) => covers(a, b)));
  if (top.length === 1) return { kind: "app", app: top[0]!, how: "covers" };

  const reply = `Which app is this for: ${among.map((a) => a.manifest.name).join(", ").replace(/, ([^,]*)$/, " or $1")}?`;
  return {
    kind: "ask",
    reply,
    widget: {
      type: "choice",
      id: randomUUID(),
      question: "Which app?",
      options: among.slice(0, 6).map((a) => ({ label: a.manifest.name, detail: a.manifest.description || undefined, send: withApp(message, a) })),
    },
  };
}

/* ──────────────────────────────────────────────────────── told or asked ── */

const POLITE = String.raw`(?:(?:hey|ok|okay|hi|so)[,\s]+)?(?:enio[,:\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?`;
/** How a message opens when it wants to be told something. */
const ASKS = new RegExp(
  String.raw`^\s*${POLITE}(?:who|whom|whose|what|when|where|which|why|how|is|are|was|were|am|do|does|did|have|has|had\s+i|should|any|show|list|find|search|look|tell|give|count|see|check|get|display|pull\s+up|open|read|remind\s+me\s+(?:who|what|when|which))\b`,
  "i",
);
/** A word for putting something in, or changing what is there. */
const PUTS = new RegExp(String.raw`^\s*${POLITE}(?:add|log|record|new|create|save|put|note|register|enter|track|change|update|set|edit|rename|mark|correct|make)\b`, "i");
/** Something that happened, said in the first person or with the subject
 *  left off: "I talked to…", "we met…", "had a call with…". Not a wish or
 *  a search told as a story ("I need…", "I looked for…"). */
const HAPPENED = new RegExp(
  String.raw`^\s*(?:(?:so|ok|okay)[,\s]+)?(?:(?:i|we)(?:'ve|\s+have)?\s+(?:just\s+|also\s+|finally\s+)?(?!need|want|wonder|tried|forgot|thought|looked|searched|checked|hoped|assumed)(?:talked|spoke|spoken|chatted|met|called|phoned|rang|emailed|messaged|texted|wrote|written|saw|seen|visited|had|got|heard|sent|received|finished|bought|paid|signed|read|ran\s+into|caught\s+up|\w{3,}ed)|(?:just\s+)?(?:had|got|finished|talked|spoke|met|called|emailed|messaged|caught\s+up)\s+(?:a|an|the|to|with|up)?)\b`,
  "i",
);
/** What follows a row's name when the sentence is news about it. */
const NEWS = /^(?:\s+(?:is|was|has|have|had|moved|left|joined|works|now|changed|got|became|wants|asked|said|called|emailed|wrote|will|no\s+longer)\b|'s\s+[\p{L}\s]{2,30}\s+(?:is|was|changed)\b)/iu;

/**
 * The message tells the app something, where another asks it something:
 * a thing to add, a change, or news of something that happened. Read off
 * how the message opens, from closed lists.
 *
 * It exists because told "I talked to Tom today about the renewal" the
 * keeper searched for conversations with Tom, found the one from October
 * and answered "you had a call with Tom Reed on Thursday": four requests
 * of sixteen, once with "was already logged" (scripts/app-bench.mjs). A
 * line in its prompt did not move that. A turn this is true of is not
 * handed the tools that read: the rows the message names are already
 * looked up for it and said on the message, so there is nothing it needs
 * to search for and one fewer thing it can do instead of the work.
 *
 * `titles` are the names of rows found in the message. A sentence that
 * opens with one and goes on to say something about it ("Tom Reed moved
 * to Hooli") is news; the name alone, or the name and a noun ("Tom Reed's
 * email"), is a question with the question mark left off.
 */
/** How a message opens when it carries on from the one before: "and I
 *  met Lena yesterday", "also add Mara". The grammar reads what follows. */
const CARRIES_ON = /^(?:(?:and|also|oh|then|plus|btw|by the way)\b[,\s]*)+/i;

export function tellsApp(message: string, titles: string[] = []): boolean {
  const said = message.trim().replace(CARRIES_ON, "");
  if (!said || /\?\s*$/.test(said) || ASKS.test(said)) return false;
  if (PUTS.test(said) || HAPPENED.test(said)) return true;
  const lower = said.toLowerCase();
  for (const title of titles) {
    for (const name of [title, title.split(/\s+/)[0]!]) {
      if (name.length >= 3 && lower.startsWith(name.toLowerCase()) && NEWS.test(said.slice(name.length))) return true;
    }
  }
  return false;
}

/**
 * The reply says a row was written. From the keeper that is never true of
 * its own words: no tool writes a row, and a turn that did fill a form in
 * ends on the harness's account of it, not on a reply. In a thread it said
 * "I updated Lena Park's conversation record… The record is now in the
 * app" with nothing called, to a message the grammar above had not heard
 * as told, so nothing sent it back.
 */
const CLAIMS_WRITE = [
  /\b(?:i|we)(?:'ve|\s+have)?\s+(?:just\s+|now\s+|already\s+|successfully\s+|also\s+)*(?:updated|added|saved|logged|recorded|created|changed|filled\s+in|entered|noted|marked|stored|renamed|removed|deleted)\b/i,
  /\b(?:has|have)\s+been\s+(?:successfully\s+)?(?:updated|added|saved|logged|recorded|created|changed|entered|stored|removed|deleted)\b/i,
  /\b(?:record|row|entry|contact|conversation|person|change|update)\s+is\s+now\s+(?:in|saved|updated|added|logged|recorded)\b/i,
];
/** Said of a row in the passive: "a conversation was logged for Tom Reed
 *  today". In an answer that reads rows back this is true of an old row
 *  ("the call was logged as a renewal discussion"), so it counts only on
 *  a turn that told the app something and called nothing, where it came
 *  with a question on the end and passed as a question back. */
const CLAIMS_WRITE_TOLD = /\b(?:was|were|is|are|got)\s+(?:now\s+|just\s+|successfully\s+)?(?:logged|added|saved|recorded|created|updated|entered|noted|stored)\b/i;
export const claimsRowWritten = (reply: string, told = false): boolean => CLAIMS_WRITE.some((re) => re.test(reply)) || (told && CLAIMS_WRITE_TOLD.test(reply));

/* ─────────────────────────────────────────────────────────── opening ── */

export type AppOpen =
  /** Said to be Enio's, or nothing else it could be: enter it. */
  | { kind: "enter"; app: InstalledApp }
  /** Said to be the computer's: open that, as if the app's name were all that was typed. */
  | { kind: "computer"; name: string }
  /** Only the name: Enio has an app called that, and the computer may too. */
  | { kind: "either"; app: InstalledApp; name: string };

const OPEN =
  /^(?:open|launch|start|show|go to|take me to|enter)\s+(?:the\s+|my\s+)?(.{1,40}?)(?:\s+app)?(\s+(?:in|inside|from)\s+enio|\s+on\s+(?:this|my|the)\s+(?:computer|mac|machine))?$/i;

/**
 * A request to open something, with what is said round it taken off: the
 * name Enio is called by, "can you", "please", "for me", "now", a stop.
 * "Hey Enio, can you open up Safari for me, please?" is "open Safari".
 *
 * Both grammars for opening read the message through this, this one for
 * Enio's apps and the one for the computer's (`openOnlyName` in agent.ts),
 * so a way of asking one of them hears is heard by the other: heard only
 * by the second, "open contacts for me" would open the computer's
 * Contacts over Enio's. Each piece is said round a request and changes
 * nothing about what it asks. What is left still has to be the whole
 * of a request to open a name, so "open Safari and go to apple.com"
 * keeps its second half and is not this.
 *
 * Spoken requests come with more of it than typed ones, and their full
 * stop always: "Open Safari." and "Can you open Safari for me?" both went
 * to the 4B, which answered "Opening Safari." with nothing called.
 *
 * "Let's try this again," in front is taken off too, when something
 * follows it: the owner's "lets try this again, open safari and navigate
 * to app.com" asks for what comes after it. Alone it is a retry, and it
 * is left whole for the reading of one (asksAgain), which does not come
 * through here.
 */
export function plainRequest(message: string): string {
  return message
    .trim()
    .replace(/^(?:(?:hey|hi|hello|ok|okay)[\s,]+)?enio\s*[,.!:]?\s+/i, "")
    .replace(/^(?:(?:ok|okay)[\s,]+)?(?:(?:let(?:'|’)?s|let\s+us)\s+)?try\s+(?:(?:this|that|it)\s+)?again\s*[,.:;!-]+\s*(?=\S)/i, "")
    .replace(/^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:go\s+ahead\s+and\s+)?/i, "")
    .replace(/^open\s+up\s+/i, "open ")
    .replace(/\s*[.!?]+$/, "")
    .replace(/(?:,?\s+(?:for\s+me|please|now|right\s+now|thanks|thank\s+you))+$/i, "")
    .replace(/\s*[.!?,]+$/, "")
    .trim();
}

/**
 * "Open contacts": a request to open something whose name is one of
 * Enio's apps. A person says "app" for both kinds, so the name alone does
 * not say which was meant; the caller looks at what is on the computer and
 * asks when both are there. Null for anything else, which is routed as it
 * always was.
 */
export function appOpenRequest(message: string): AppOpen | null {
  const m = OPEN.exec(plainRequest(message));
  if (!m) return null;
  const name = m[1]!.trim();
  const app = installedApps().find((a) => new RegExp(`^${loosely(a.manifest.name)}$`).test(name.toLowerCase()) || a.id === name.toLowerCase());
  if (!app) return null;
  const where = (m[2] ?? "").toLowerCase();
  if (/enio/.test(where)) return { kind: "enter", app };
  if (where) return { kind: "computer", name };
  return { kind: "either", app, name };
}

/** The question for a name both have, each answer said in words. */
export function whichAppQuestion(app: InstalledApp, computerName: string): { reply: string; widget: Extract<Widget, { type: "choice" }> } {
  return {
    reply: `There are two: ${app.manifest.name} in Enio, and the ${computerName} app on this computer. Which one?`,
    widget: {
      type: "choice",
      id: randomUUID(),
      question: `Which ${app.manifest.name}?`,
      options: [
        { label: `${app.manifest.name} in Enio`, detail: app.manifest.description || undefined, send: `open ${app.manifest.name} in Enio` },
        { label: `The ${computerName} app`, detail: "On this computer", send: `open ${computerName} on this computer` },
      ],
    },
  };
}

export const enterReply = (app: InstalledApp): string => `Opening [${app.manifest.name}](enio://panel/app/${app.id}).`;
