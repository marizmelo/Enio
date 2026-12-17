import { plainRequest } from "./app-pick.js";
import { bringHere, cannotHide, findScreenApp, holdsScreen, namesAnApp, screenAppsNamed, screenSettled, screenState, screenWhere, setScreenWhere, type ScreenApp } from "./hidden-screen.js";
import { appsOnDisk } from "./tools/ax.js";

/**
 * Where Enio works, asked in words: "work on the hidden screen", "work on
 * my screen", "bring it here", "what's on the hidden screen?".
 *
 * The owner asked for the hidden screen to be switched and its windows
 * brought to them by voice as well as by a button (15 December 2026). A
 * spoken request reaches the agent as the transcript of a message, so the
 * one grammar here serves both, read by the harness ahead of routing and
 * answered with no model asked: which screen Enio works on is a setting of
 * the person's, and a model choosing it is the kind of judgement this
 * codebase keeps from the model.
 *
 * Narrow on purpose. The whole message has to be the request, through
 * `plainRequest`, so "hey Enio, bring it here please." is "bring it here",
 * and anything more is routed as before. No word that also means a folder
 * or a Space: "move it to my desktop" is about a file, "switch to the
 * other desktop" is about Spaces, and "the second display" is a monitor of
 * the person's. "Send it to me" is mail and is left alone. Nor a word for
 * a screen that is somebody else's as often: "a separate monitor" and "the
 * virtual display" are the person's own hardware, "the main screen" and
 * "this screen" are a screen of the app they are building. A miss costs
 * nothing, because the message goes to the model as it always did;
 * screen-ask.test.ts holds both lists.
 */

export type ScreenAsk =
  | { kind: "hidden" }
  | { kind: "mine" }
  /** app null: everything on the hidden screen. `whole`: the name was
   *  said as a thing ("the code"), so only an app by that whole name is
   *  meant, never one with it as a word of its name (Visual Studio Code).
   *  `apps`: the words read as two to four names ("Notes and Safari"),
   *  each brought, when no app has the whole of `app` as its name. */
  | { kind: "bring"; app: string | null; whole?: true; apps?: string[] }
  | { kind: "what" };

const SCREEN = String.raw`(?:screen|display|monitor)`;
// Only words nobody uses for a screen of their own: "hidden", "invisible",
// "secret", and Enio's own ("your own screen").
const HIDDEN = String.raw`(?:(?:(?:the|a|your)\s+)?(?:hidden|invisible|secret)\s+${SCREEN}|your\s+own\s+${SCREEN})`;
// "My screen", and only that: "the main screen" and "this screen" are a
// screen of an app as often, and "my monitor" one monitor of several.
const MINE = String.raw`my\s+(?:own\s+|main\s+)?(?:screen|display)s?`;
// "On", "to"… before the screen. Optional only after a verb that takes the
// screen as its object ("use the hidden screen"); after the others it is
// what makes the screen a place: "change the background screen" asks for
// the screen itself to change, and "switch to the hidden screen" for Enio
// to go there.
const ON = String.raw`(?:on|in|to|onto|over\s+to|using|with)\s+`;
const TAKES = String.raw`(?:use|start\s+using|turn\s+(?:back\s+)?on|switch\s+(?:back\s+)?on|enable)`;
// "Use the hidden screen again": one word more than a request already read.
const AGAIN = String.raw`(?:\s+again)?`;

const TO_HIDDEN = new RegExp(
  [
    String.raw`^(?:(?:keep\s+)?work(?:ing)?|do\s+(?:your|the)\s+work|do\s+(?:things|everything|your\s+stuff)|go(?:\s+back)?|get\s+back|switch(?:\s+(?:over|back))?|move(?:\s+back)?|change|stay|run|start\s+working)\s+${ON}${HIDDEN}${AGAIN}$`,
    String.raw`^${TAKES}\s+(?:${ON})?${HIDDEN}${AGAIN}$`,
    String.raw`^(?:turn|switch)\s+${HIDDEN}\s+(?:back\s+)?on${AGAIN}$`,
    String.raw`^(?:work|go)\s+hidden${AGAIN}$`,
  ].join("|"),
  "i",
);

const TO_MINE = new RegExp(
  [
    String.raw`^(?:(?:keep\s+)?work(?:ing)?|do\s+(?:your|the)\s+work|do\s+(?:things|everything)|go\s+back|come\s+back|switch(?:\s+(?:back|over))?|move\s+back|change|stay|run)\s+${ON}${MINE}$`,
    String.raw`^(?:use|start\s+using)\s+(?:${ON})?${MINE}$`,
    String.raw`^(?:stop\s+using|quit\s+using|turn\s+off|switch\s+off|disable|don'?t\s+use|do\s+not\s+use|no\s+more|get\s+rid\s+of|close|remove)\s+${HIDDEN}$`,
    String.raw`^(?:stop|quit|don'?t|do\s+not)\s+(?:work(?:ing)?|do(?:ing)?\s+(?:your\s+|the\s+)?(?:work|things|everything))\s+(?:on|in)\s+${HIDDEN}$`,
    String.raw`^(?:turn|switch)\s+${HIDDEN}\s+(?:back\s+)?off$`,
    String.raw`^work\s+where\s+i\s+can\s+see(?:\s+(?:it|you|you\s+work))?$`,
  ].join("|"),
  "i",
);

/**
 * What is brought: everything, or the app the words name. Everything only
 * to a place: after "bring" ("bring it here", "bring everything to me"),
 * or to a screen ("move it to my screen"). "Put it here", "move this here"
 * and "bring it back" are said of a file, a line of code or a button as
 * often, and a request read when it was not one is the costly miss here.
 * An app named is brought with any of the three verbs, and "back" alone,
 * only when that app is on the hidden screen, by its whole name
 * (findScreenApp).
 */
const EVERYTHING =
  /^(?:it|them|that|this|those|these|everything|it\s+all|them\s+all|all\s+of\s+(?:it|them)|both(?:\s+of\s+them)?|all|(?:the|your|my)\s+windows?|(?:the|your|my)\s+apps?|what\s+you(?:'re|\s+are)\s+(?:doing|working\s+on))$/i;
const KINDS = String.raw`(?:windows?|apps?|applications?)`;
// "All the windows", "every app", "both windows": everything, as "them" is.
const ALL_KINDS = new RegExp(String.raw`^(?:all|every|each|both)\s+(?:of\s+)?(?:the\s+|your\s+|my\s+|those\s+|these\s+)?${KINDS}$`, "i");
// Two to four names said together: "Notes and Safari", "Pages, Numbers and Keynote".
const LIST = /\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/i;
// What begins a part of a list that is not a name: "Notes and everything else".
const NOT_A_NAME = /^(?:it|them|that|this|those|these|everything|everyone|all|both|anything|something|whatever|what|me|us|you|him|her)\b/i;
// A person, never an app: "bring me back", "get me out of the hidden
// screen". "Me" is the first letters of Microsoft Edge, and "us" a word of
// zoom.us.
const PERSON = /^(?:me|us|you|him|her|myself|ourselves|yourself|yourselves|himself|herself)$/i;
// "That window", "this app": one, and which is not said.
const POINTED = new RegExp(String.raw`^(?:that|this|those|these)\s+${KINDS}$`, "i");
// The hidden screen itself, or what is on it: all of it.
const THE_SCREEN = new RegExp(
  String.raw`^(?:(?:everything|all|what(?:'s|\s+is)|whatever(?:'s|\s+is)?|the\s+(?:windows?|apps?))\s+(?:on|in|from)\s+)?${HIDDEN}$`,
  "i",
);
const WHERE = String.raw`(?:(?:over\s+)?here|to\s+(?:me|my\s+screen|my\s+display)|on(?:to)?\s+my\s+screen|in\s+front\s+of\s+me)`;
const BRING = new RegExp(String.raw`^(bring|move|put)\s+(?:back\s+)?(.{1,48}?)\s+(?:back\s+)?(${WHERE})$`, "i");
const BRING_BACK = new RegExp(String.raw`^bring\s+(?:back\s+(.{1,48}?)|(.{1,48}?)\s+back)$`, "i");
// Off the hidden screen, wherever to: the screen named is the place. The
// place may come first too, as it does when it is said aloud: "bring it
// here from the hidden screen", "bring me Notes from the hidden screen".
const BRING_FROM = new RegExp(
  String.raw`^(?:bring|move|get|take|pull)\s+(?:me\s+)?(?:back\s+)?(.{1,64}?)(?:\s+back)?(?:\s+${WHERE})?(?:\s+back)?\s+(?:from|off(?:\s+of)?|out\s+of)\s+${HIDDEN}(?:\s+(?:back\s+)?${WHERE})?$`,
  "i",
);
const SHOW = new RegExp(
  String.raw`^(?:show\s+me|let\s+me\s+see)\s+(?:what\s+you(?:'re|\s+are)\s+(?:doing|working\s+on)|(?:(?:what(?:'s|\s+is)|everything|whatever(?:'s|\s+is)?|(?:the\s+|your\s+|all\s+(?:of\s+)?(?:the\s+)?)?(?:apps?|windows?))\s+(?:on|in)\s+)?${HIDDEN})$`,
  "i",
);

const NOW = String.raw`(?:\s+(?:right\s+)?now)?`;
const WHAT = new RegExp(
  String.raw`^(?:(?:what(?:'s|\s+is|\s+are\s+you\s+doing|\s+do\s+you\s+have)|(?:what|which)\s+(?:apps?|windows?)\s+(?:are|is)(?:\s+open)?)\s+(?:on|in)\s+${HIDDEN}${NOW}|where\s+are\s+you\s+working|are\s+you\s+(?:working\s+)?(?:on|in)\s+${HIDDEN}|are\s+you\s+using\s+${HIDDEN}|is\s+(?:there\s+)?anything\s+(?:on|in)\s+${HIDDEN}${NOW}|is\s+${HIDDEN}\s+(?:(?:turned|switched)\s+)?(?:on|off)|is\s+${HIDDEN}\s+(?:working|running))$`,
  "i",
);

/** An app's name as said, with "the", "app" or "window" and a possessive
 *  taken off: "the TextEdit window", "Safari's window". `whole` when it was
 *  said as a thing, with "the" and no word for an app: "put the code here"
 *  is about some code, and only an app called Code is that. Not when the
 *  hidden screen is named (`screenNamed`): "bring the code from the hidden
 *  screen" is about what is on it, and "the Kindle" is Amazon Kindle. */
function named(raw: string, screenNamed = false): { name: string; whole: boolean } | null {
  const said = raw.trim();
  const thing = /^(?:the|my|your)\s+/i.test(said);
  const app = /\s+(?:app|application|window|windows)$/i.test(said) || /'s\s+windows?$/i.test(said);
  const name = said
    .replace(/^(?:the|my|your)\s+/i, "")
    .replace(/\s+(?:app|application|window|windows)$/i, "")
    .replace(/'s$/i, "")
    .trim();
  if (!name || name.split(/\s+/).length > 4) return null;
  return { name, whole: thing && !app && !screenNamed };
}

/** `all`: whether "it", "everything"… may stand for what is on the
 *  hidden screen. Otherwise only an app's name is read, or the hidden
 *  screen named, which is all of it wherever it is brought.
 *  `screenNamed`: the words take it off the hidden screen by name. */
function bringing(what: string, all: boolean, screenNamed = false): ScreenAsk | null {
  const said = what.trim();
  if (THE_SCREEN.test(said)) return { kind: "bring", app: null };
  if (EVERYTHING.test(said) || ALL_KINDS.test(said)) return all ? { kind: "bring", app: null } : null;
  if (POINTED.test(said) || PERSON.test(said)) return null;
  // "bring it up" asks for an app to be opened, not for one to be brought.
  if (/^(?:it|them|that|this)\s+up$/i.test(said)) return null;
  const parts = said.split(LIST).map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1) {
    // A list is names, every one: "Notes and everything else" is not.
    if (parts.length > 4) return null;
    const names = parts.map((p) => (NOT_A_NAME.test(p) || ALL_KINDS.test(p) || POINTED.test(p) || THE_SCREEN.test(p) ? null : named(p, screenNamed)));
    if (names.some((n) => n === null)) return null;
    return {
      kind: "bring",
      app: said,
      apps: names.map((n) => n!.name),
      ...(names.some((n) => n!.whole) ? { whole: true as const } : {}),
    };
  }
  const app = named(said, screenNamed);
  return app ? { kind: "bring", app: app.name, ...(app.whole ? { whole: true as const } : {}) } : null;
}

/** The request about where Enio works, or null for anything else. */
export function screenAsk(message: string): ScreenAsk | null {
  // A phone's keyboard sends "don’t" with a curly apostrophe.
  const text = plainRequest(message).replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
  if (!text || text.length > 120) return null;
  if (TO_HIDDEN.test(text)) return { kind: "hidden" };
  if (TO_MINE.test(text)) return { kind: "mine" };
  if (WHAT.test(text)) return { kind: "what" };
  if (SHOW.test(text)) return { kind: "bring", app: null };
  const from = BRING_FROM.exec(text);
  if (from) return bringing(from[1]!, true, true);
  const back = BRING_BACK.exec(text);
  if (back) return bringing(back[1] ?? back[2] ?? "", false);
  const bring = BRING.exec(text);
  if (bring) return bringing(bring[2]!, bring[1]!.toLowerCase() === "bring" || /\b(?:screen|display)$/i.test(bring[3]!));
  return null;
}

/** The message without "@canvas", when it is words about where Enio works
 *  that the window tagged because a file is open beside the thread (it
 *  tags every message then); null otherwise. The tag stays on the turn,
 *  which is the coder's with that file: the turn loop reads these words
 *  first, and only the harness answering them takes the turn from the
 *  coder. "Put the code here" and "bring back the old header" are about
 *  the file as often, and the harness does not answer them. */
export function screenWordsBesideCanvas(said: string): string | null {
  const bare = said.replace(/\s*@canvas\s*$/i, "");
  return bare !== said && screenAsk(bare) !== null ? bare : null;
}

/** Whether the words name the hidden screen itself. "Show me the hidden
 *  screen" is about it whatever is on it; "bring Notes here" may be about
 *  something else when Notes is not there. */
export function namesHiddenScreen(message: string): boolean {
  return new RegExp(String.raw`\b${HIDDEN}\b`, "i").test(plainRequest(message));
}

/* ---------- the harness's answer ---------------------------------------- */

function listed(names: string[], and = "and"): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names.at(-1)}`;
}

let diskOverride: string[] | null = null;
/** For a test: the apps on this computer, in place of its Applications
 *  folders. Null reads the folders again. */
export function useAppsOnDisk(names: string[] | null): void {
  diskOverride = names;
}
/** The apps on this computer, read off its Applications folders: never
 *  System Events, which would ask the person for a permission. */
async function diskApps(): Promise<string[]> {
  if (diskOverride) return diskOverride;
  try {
    return await appsOnDisk();
  } catch {
    return [];
  }
}

/** An app as the person knows it: by its bundle's name when it calls
 *  itself something else (Visual Studio Code, whose menu bar says Code). */
const known = (a: ScreenApp) => a.full ?? a.name;

function onIt(list: ScreenApp[]): string {
  return listed(list.map((a) => `${known(a)} (${a.windows} ${a.windows === 1 ? "window" : "windows"})`));
}

const are = (names: string[]) => (names.length === 1 ? "is" : "are");

/** Names that fit more than one app on the hidden screen ("Microsoft",
 *  with Excel and Word there): which one is not said, and "nothing called
 *  Microsoft" would be false. Nothing is brought for them. */
function whichOf(unsure: { name: string; fits: ScreenApp[] }[]): string {
  if (!unsure.length) return "";
  const each = unsure.map((u) => `${u.name} could be ${listed(u.fits.map(known), "or")}`).join("; ");
  return `${each} on the hidden screen. Say which ${unsure.length === 1 ? "one" : "ones"} to bring.`;
}

export const HIDDEN_ON =
  "From now on I'll work on a hidden screen. Apps I open for a job stay there, out of your way; apps you ask me to open come to you, and the screen button at the top shows what's on it. " +
  'Say "bring it here" when you want to see something. A plan that presses keys still takes your keyboard while those steps run, and I give it back to the app you were in after the last of them.';

/** What is said where no hidden screen can be had: a Mac that cannot make
 *  one, or another Enio holding it. No "try again": it would fail the
 *  same way. */
function cannotHere(why: string): string {
  return `I can't use a hidden screen here: ${why}. I'm working on your screen.`;
}

/** What is said of a hidden screen that is turned on and not there. */
function notThere(state: { status: string; reason: string | null; can: boolean }): string {
  if (!state.can) return cannotHere(state.reason ?? "one cannot be made on this computer");
  return state.status === "starting"
    ? "The hidden screen is still being made, and nothing is on it yet."
    : `The hidden screen is turned on, but it isn't working: ${state.reason ?? "it was not made"}. I'm working on your screen; say "work on the hidden screen" to try again.`;
}

/** Said where the words arrive in a process that does not hold the
 *  screen and could: the terminal's chat, which runs its turns in its own
 *  process. */
export const NOT_HELD_HERE =
  "I can't switch the hidden screen from here: only Enio's app holds it. Switch it in the app (Settings, This computer), or say it in the app's chat.";

/**
 * Each of the apps named, brought: what was on the hidden screen comes,
 * what was not is said, and a name that fits two apps there is asked
 * about. Null when one of the names is not the whole name of an app on
 * this computer (the words were not a list of apps), or when, with the
 * hidden screen not named, one of them is not on it or fits two apps on
 * it: "bring the tests and the docs here" is about something else as
 * often.
 */
async function bringEach(
  names: string[],
  kept: ScreenApp[],
  whole: boolean,
  aboutIt: boolean,
): Promise<{ reply: string; args: Record<string, unknown> } | null> {
  const found: ScreenApp[] = [];
  const missing: string[] = [];
  const unsure: { name: string; fits: ScreenApp[] }[] = [];
  let disk: string[] | null = null;
  for (const name of names) {
    const fits = screenAppsNamed(name, kept, { whole });
    if (fits.length === 1) {
      if (!found.includes(fits[0]!)) found.push(fits[0]!);
      continue;
    }
    if (fits.length > 1) {
      unsure.push({ name, fits });
      continue;
    }
    disk ??= await diskApps();
    if (!namesAnApp(name, disk)) return null;
    missing.push(name);
  }
  if ((missing.length || unsure.length) && !aboutIt) return null;
  const notThereLine = missing.length ? `Nothing called ${listed(missing, "or")} is on the hidden screen.` : "";
  const which = whichOf(unsure);
  const unsureArgs = unsure.length ? { which: unsure.map((u) => u.fits.map(known)) } : {};
  if (!found.length) {
    return {
      reply: kept.length ? [notThereLine, which || `On it now: ${onIt(kept)}.`].filter(Boolean).join(" ") : "Nothing of mine is on the hidden screen right now.",
      args: { kind: "bring", missing, ...unsureArgs },
    };
  }
  const brought: string[] = [];
  // Not answered is not the same as not there: the helper fell silent, and
  // what it was asked for, and what was not asked yet, is still on it.
  let unanswered: ScreenApp[] = [];
  for (const [i, app] of found.entries()) {
    // By the name it has on the hidden screen, which is exact.
    const out = await bringHere(app.name);
    if (out.unanswered) {
      if (!brought.length) return { reply: "I couldn't bring it here: the hidden screen did not answer.", args: { kind: "bring", brought: [], answered: false } };
      unanswered = found.slice(i).filter((a) => !brought.includes(a.name));
      break;
    }
    for (const name of out.brought) if (!brought.includes(name)) brought.push(name);
  }
  const said = brought.map((name) => {
    const app = kept.find((a) => a.name === name);
    return app ? known(app) : name;
  });
  const gone = found.filter((a) => !brought.includes(a.name) && !unanswered.includes(a)).map(known);
  const lines = [
    said.length ? `${listed(said)} ${are(said)} on your screen now.` : "",
    unanswered.length ? `I couldn't bring ${listed(unanswered.map(known))} here: the hidden screen did not answer.` : "",
    gone.length ? `Nothing called ${listed(gone, "or")} is on the hidden screen now.` : "",
    notThereLine,
    which,
  ].filter(Boolean);
  return {
    reply: lines.join(" "),
    args: {
      kind: "bring",
      brought: said,
      missing: [...gone, ...missing],
      ...(unanswered.length ? { unanswered: unanswered.map(known) } : {}),
      ...unsureArgs,
    },
  };
}

/**
 * The harness's answer to a request about where Enio works, acted on
 * before it is said. Null for a request this does not answer: "bring it
 * here" with no hidden screen on, or "bring Notes here" with no Notes on
 * it, may be about something else, and goes to the model as before.
 */
export async function answerScreenAsk(asked: ScreenAsk, message: string): Promise<{ reply: string; args: Record<string, unknown> } | null> {
  // The screen belongs to the process that holds it. Anywhere else, what
  // this process knows of it is nothing, and switching it here would split
  // the setting from the screen.
  // Only a request that is surely about it is told so: "where are you
  // working?" and "work on my screen" are about something else as often,
  // and go to the model as before.
  if (!holdsScreen()) {
    if (asked.kind !== "hidden" && !namesHiddenScreen(message)) return null;
    // Pointed to the app only where the app could make one: with no way
    // to make it here, or another Enio holding it, the switch there is off.
    const cannot = cannotHide();
    if (cannot) return { reply: cannotHere(cannot), args: { kind: asked.kind, held: false, ok: false } };
    return { reply: NOT_HELD_HERE, args: { kind: asked.kind, held: false } };
  }
  const why = cannotHide();
  // A switch is answered from the screen as the switches already asked for
  // leave it: "work on the hidden screen" said while it is being let go
  // was answered "already working on it", and then it went.
  if (asked.kind === "hidden" || asked.kind === "mine") await screenSettled();
  const now = screenState();

  if (asked.kind === "hidden") {
    if (why) return { reply: cannotHere(why), args: { kind: "hidden", ok: false } };
    if (now.where === "hidden" && now.status === "on") {
      return {
        reply: `I'm already working on the hidden screen. ${now.apps.length ? `On it now: ${onIt(now.apps)}.` : "Nothing is on it right now."}`,
        args: { kind: "hidden", ok: true, already: true },
      };
    }
    const state = await setScreenWhere("hidden");
    // Found just now to be something this Mac cannot do: said as it will
    // be said every time after, with no "until it works".
    if (!state.can) return { reply: cannotHere(state.reason ?? "one cannot be made on this computer"), args: { kind: "hidden", ok: false } };
    if (state.status !== "on") {
      return {
        reply: `I couldn't make the hidden screen: ${state.reason ?? "it did not start"}. Until it works, I'll keep working on your screen.`,
        args: { kind: "hidden", ok: false },
      };
    }
    return { reply: HIDDEN_ON, args: { kind: "hidden", ok: true } };
  }

  if (asked.kind === "mine") {
    if (now.where === "mine" && now.status !== "on") {
      // With the hidden screen off, "work on my screen" is about a screen
      // of an app as often, and is left to the model unless it names the
      // hidden screen ("turn off the hidden screen").
      if (!namesHiddenScreen(message)) return null;
      return { reply: "I'm already working on your screen.", args: { kind: "mine", already: true } };
    }
    const before = now.apps.map(known);
    await setScreenWhere("mine");
    return {
      reply: `From now on I'll work on your screen.${before.length ? ` ${listed(before)} ${are(before)} on your screen now.` : ""}`,
      args: { kind: "mine", brought: before },
    };
  }

  if (asked.kind === "what") {
    if (screenWhere() !== "hidden") {
      // "Where are you working?" with the hidden screen off, asked by
      // somebody who may never have turned it on, is as often about a
      // folder or a project: answered only when the screen is named.
      if (!namesHiddenScreen(message)) return null;
      return { reply: "I'm working on your screen; the hidden screen is off.", args: { kind: "what", where: "mine" } };
    }
    if (now.status !== "on") {
      return { reply: notThere(now), args: { kind: "what", where: "hidden", ok: false, status: now.status } };
    }
    return {
      reply: now.apps.length ? `On the hidden screen: ${onIt(now.apps)}.` : "I'm working on the hidden screen, and nothing is on it right now.",
      args: { kind: "what", where: "hidden", apps: now.apps.map((a) => a.name) },
    };
  }

  // Bringing it here.
  const aboutIt = namesHiddenScreen(message);
  if (now.status !== "on") {
    if (!aboutIt) return null;
    if (screenWhere() === "hidden") return { reply: notThere(now), args: { kind: "bring", where: "hidden", status: now.status } };
    return { reply: "The hidden screen is off, so everything I do is already on your screen.", args: { kind: "bring", where: "mine" } };
  }
  const whole = asked.whole === true;
  // Two or more apps named ("Notes and Safari"), unless one app has all
  // of those words as its name.
  if (asked.app && asked.apps && !findScreenApp(asked.app, now.apps, { whole })) return bringEach(asked.apps, now.apps, whole, aboutIt);
  const fits = asked.app ? screenAppsNamed(asked.app, now.apps, { whole }) : [];
  if (asked.app && fits.length > 1) {
    if (!aboutIt) return null;
    return { reply: whichOf([{ name: asked.app, fits }]), args: { kind: "bring", which: [fits.map(known)] } };
  }
  if (asked.app && !fits.length) {
    if (!aboutIt) return null;
    // No app on this computer has that whole name ("get the link from the
    // hidden screen", "the file", though Bluetooth File Exchange has the
    // word): something on the hidden screen is asked for, which is the
    // model's to answer, and "Nothing called the link" is wrong.
    if (!namesAnApp(asked.app, await diskApps())) return null;
    return {
      reply: now.apps.length ? `Nothing called ${asked.app} is on the hidden screen. On it now: ${onIt(now.apps)}.` : "Nothing of mine is on the hidden screen right now.",
      args: { kind: "bring", missing: asked.app },
    };
  }
  if (now.apps.length === 0) {
    // "Bring it here" with nothing of Enio's to bring may be about
    // something else, and goes on to be routed as before.
    if (!aboutIt) return null;
    return { reply: "Nothing of mine is on the hidden screen right now.", args: { kind: "bring", brought: [] } };
  }
  const out = await bringHere(asked.app, { whole });
  if (out.unanswered) return { reply: "I couldn't bring it here: the hidden screen did not answer.", args: { kind: "bring", brought: [], answered: false } };
  // Answered with nothing: it went (quit, or brought by the button) since
  // it was looked at above.
  if (out.brought.length === 0) {
    return {
      reply: asked.app ? `Nothing called ${asked.app} is on the hidden screen now.` : "Nothing of mine is on the hidden screen now.",
      args: { kind: "bring", brought: [] },
    };
  }
  const brought = out.brought.map((name) => {
    const app = now.apps.find((a) => a.name === name);
    return app ? known(app) : name;
  });
  return { reply: `${listed(brought)} ${are(brought)} on your screen now.`, args: { kind: "bring", brought } };
}
