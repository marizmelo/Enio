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
