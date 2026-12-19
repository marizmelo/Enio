/**
 * The editor's list of steps, grouped the way the agent sorts them.
 *
 * The agent sends the categories in order and each ability's category.
 * Nothing here knows the categories by name, with one exception made on
 * purpose: an ability whose category the window was not told about goes
 * into a last group, "Other". Dropped instead, a step added to the agent
 * before the window was rebuilt would be on no list and nothing would say
 * so.
 *
 * Pure, so it can be tested without a window.
 */
export function groupAbilities(categories, abilities) {
  const groups = (categories ?? []).map((c) => ({ id: c.id, title: c.title, items: [] }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  const other = { id: "other", title: "Other", items: [] };
  for (const ability of abilities ?? []) (byId.get(ability.category) ?? other).items.push(ability);
  return [...groups, other].filter((g) => g.items.length > 0);
}

/** Why a step cannot be added, in the words the launcher uses, or null. */
export function unavailableWord(ability) {
  if (ability.availability === "available") return null;
  return ability.availability === "future" ? "soon" : "set up";
}

/**
 * The two kinds of automation, in the order the list shows them. An
 * automation an app owns acts in that app and the data shared with it;
 * one of Enio's acts across everything Enio can do and in any app. The
 * agent says which is which (`app` on each automation) and holds the rule;
 * these are the words for it.
 */
export const AUTOMATION_KINDS = [
  { id: "app", title: "App automations", reach: "Each belongs to an app, and acts in that app and the data shared with it." },
  { id: "enio", title: "Enio automations", reach: "Act across everything Enio can do, and in any of your apps." },
];

/** The saved automations under the kind each is, kinds with none left out. */
export function automationsByKind(saved) {
  const of = (p) => (p?.app ? "app" : "enio");
  return AUTOMATION_KINDS.map((kind) => ({ ...kind, items: (saved ?? []).filter((p) => of(p) === kind.id) })).filter((g) => g.items.length > 0);
}

/**
 * Whether a step is outside what this automation may hold: an app's own
 * automation holds only the steps the agent marks `inAppScope`. An agent
 * older than this window sends no mark, and then nothing is held back
 * here; the agent refuses the save, in its own words.
 */
export function outsideApp(ability, owner) {
  return Boolean(owner) && ability?.inAppScope === false;
}

/** The steps a computer plan is made of: a script, by its interpreter. */
export const SCRIPT_STEPS = [
  { kind: "applescript", title: "AppleScript" },
  { kind: "shell", title: "Shell command" },
  { kind: "python", title: "Python" },
];

/**
 * The same groups for a computer plan, with the script steps put first in
 * the group for this computer, and that group put first: it holds the only
 * steps a plan can take, and in the agent's order it opened below the
 * fold, under two groups of steps that cannot be added. The group is made
 * when the agent sent no such category: a plan must always have a way to
 * add a step.
 */
export function planGroups(categories, abilities) {
  const groups = groupAbilities(categories, abilities).map((g) => ({ ...g, scripts: [] }));
  const computer = groups.find((g) => g.id === "computer") ?? { id: "computer", title: "This computer", items: [], scripts: [] };
  computer.scripts = SCRIPT_STEPS;
  return [computer, ...groups.filter((g) => g !== computer)];
}

/**
 * What a step that names an app says under its menus: one line, by the
 * kind of step. The kinds are the agent's (`namesApp` on an ability, from
 * /capabilities); the sentences are here because they are the window's.
 */
export const APP_STEP_HINTS = {
  app: "Asked something, it looks. Told to add or change something, it writes one row, from what the step itself says.",
  "app-view": "Writes the view out as it is when the step runs. No model is asked.",
  "app-find": "Looks in the app for what the step describes. It does not add or change rows.",
  "app-add": "Adds one row, from what the step itself says. A row with that name already there is left as it is.",
  "app-change": "Changes the one row the step names, and only what the step says.",
  "app-delete": "Deletes the one row whose whole name the step writes out, and nothing when other rows point at it.",
  "app-run": "Runs what the app does by itself, now, and hands on what its last step said.",
};

/** The apps a step's App menu lists: the ones that keep something for a
 *  step in an app, the ones that do something for the step that runs one. */
export const appsForStep = (ability, apps) =>
  (apps ?? []).filter((a) => (ability?.namesApp === "runs" ? Boolean(a.automation) : (a.collections ?? []).length > 0));

/** Whether a step names an app at all. An agent from before the kinds
 *  says nothing, and then the one step it knows, "app", is in one. */
export const namesApp = (ability) => ability?.namesApp ?? (ability?.id === "app" ? "in" : null);

/**
 * A step's prompt as the editor shows it: what the person asked, without
 * the agent's address and without the step's own instruction.
 *
 * A template is "@researcher Search the web for ___". The address is the
 * conversation's way of choosing an agent, and a step has its agent; the
 * instruction is what makes the step a search, and the step's title says
 * that. Shown in the box, both were something to type after, and the
 * owner's word for it was not to display them. So the box holds the slot
 * and nothing else, and the stored prompt is put together again on every
 * key: the instruction with the words in its slot, and no address. What a
 * model reads of a step is therefore what it read before.
 *
 * A prompt that does not fit its template (the composer's, the
 * terminal's, one somebody reworded) is shown whole and stored as typed:
 * a frame is taken off only where it is there to take off.
 */
const ADDRESS = /^\s*(?:[@/][\w-]+[,:]?\s+)+/;

/** What stands before and after the slot of a step's template. */
function frameOf(ability) {
  const body = String(ability?.promptTemplate ?? "").replace(ADDRESS, "");
  const at = body.indexOf("___");
  return at < 0 ? { lead: "", tail: "" } : { lead: body.slice(0, at), tail: body.slice(at + 3) };
}

/** The prompt without an address the template would have put there:
 *  the step's own agent, or whatever its template opens with. */
function unaddressed(ability, prompt) {
  const own = new Set((ADDRESS.exec(String(ability?.promptTemplate ?? ""))?.[0] ?? "").trim().split(/\s+/).filter(Boolean));
  if (ability?.agent) own.add(`@${ability.agent}`);
  let rest = prompt;
  for (;;) {
    const lead = /^\s*([@/][\w-]+)[,:]?\s+/.exec(rest);
    if (!lead || !own.has(lead[1])) return rest;
    rest = rest.slice(lead[0].length);
  }
}

/** `words` is what the box shows; `framed` says the template's
 *  instruction stands round them in the stored prompt. */
export function stepSaid(ability, prompt) {
  const body = unaddressed(ability, String(prompt ?? ""));
  const { lead, tail } = frameOf(ability);
  if (!lead.trim() && !tail.trim()) return { words: body, framed: false };
  // As this editor stores it: exact, so a space typed at either end of
  // the words is still there on the next render.
  if (body.length >= lead.length + tail.length && body.startsWith(lead) && body.endsWith(tail)) {
    return { words: body.slice(lead.length, body.length - tail.length), framed: true };
  }
  // As an earlier editor, the composer or a person wrote it: trimmed, in
  // any case, and only on a whole word ("Search the web forever" is not
  // the instruction).
  const flat = body.trim();
  const l = lead.trim();
  const t = tail.trim();
  if (flat.length >= l.length + t.length && flat.toLowerCase().startsWith(l.toLowerCase()) && flat.toLowerCase().endsWith(t.toLowerCase())) {
    const words = flat.slice(l.length, flat.length - t.length);
    const cutClean = (!l || !words || /^\s/.test(words)) && (!t || !words || /\s$/.test(words));
    if (cutClean) return { words: words.trim(), framed: true };
  }
  return { words: body, framed: false };
}

/** The prompt to store for what the box holds. */
export function stepPrompt(ability, words, framed) {
  if (!framed) return words;
  const { lead, tail } = frameOf(ability);
  return lead + words + tail;
}

/** What a new step starts with: its instruction round an empty slot. */
export const stepStart = (ability) => stepPrompt(ability, "", true);

/** What the box suggests while it is empty: a template's suggestions are
 *  written to go in its slot. */
export function stepHint(ability) {
  const first = ability?.suggestions?.[0];
  const { lead, tail } = frameOf(ability);
  return first && (lead.trim() || tail.trim()) ? `For example: ${first}` : null;
}
