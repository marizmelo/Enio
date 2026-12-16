import { config } from "../config.js";
import { onlyGreets } from "../greeting.js";
import { appsWithData, installedApps } from "./manifest.js";

/**
 * The one agent every app is reached through.
 *
 * An app is not an agent of its own to the router. Seven near-identical
 * entries ("the user's contacts", "the user's follow-ups", …) are exactly
 * what a small model picks between at random, and each would need its own
 * examples to be reachable at all. So the router gains ONE entry however
 * many apps there are, and which app the turn is for is picked afterwards
 * by the harness from closed lists (app-pick.ts). For that turn the agent
 * is told the one app's collections, views and guide, which is what makes
 * it that app's agent to the person talking to it.
 *
 * It does not exist until an app is added: with none, nothing about
 * routing changes for anybody.
 */
export const KEEPER = "keeper";

const PROMPT =
  `You keep the records in the user's own apps.\n\n` +
  `To answer a question about what an app holds, look first: call show_view ` +
  `when one of the app's views is what was asked for, otherwise find_records. ` +
  `Answer only from what they return, and when nothing was found say so ` +
  `plainly. Never answer from memory: the rows change between messages.\n\n` +
  `To add something call add_record, and to change something that is there ` +
  `call change_record. Neither saves anything: the user is shown the form ` +
  `filled in and saves it themselves. Fill in only what the user said and ` +
  `leave every other field out. Never say a row was added, saved or ` +
  `changed.\n\n` +
  `Counts, dates and weekdays are worked out for you in every result. Read ` +
  `them off; do not work them out.`;

/** What the keeper holds, whatever apps there are: said once, so the
 *  reference (reference.ts) can list an agent that does not exist until an
 *  app is added. */
export const KEEPER_TOOLS: readonly string[] = ["show_view", "find_records", "add_record", "change_record", "read_skill"];

export interface KeeperSpecialist {
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
}

/** The agent as the router sees it, or null with no app to keep. The
 *  description is made of what the installed apps hold, because the router
 *  matches a request against these words and nothing else. */
export function keeperSpecialist(): KeeperSpecialist | null {
  if (!config.routingEnabled) return null;
  // Only the apps that hold rows: one that only does something on a
  // schedule has nothing for this agent to add, find or change.
  const apps = appsWithData();
  if (apps.length === 0) return null;
  const held = apps.map((a) => `${a.manifest.name} (${a.manifest.collections.map((c) => c.plural).join(", ")})`).join(", ");
  return {
    name: KEEPER,
    description: `The user's own apps in Enio and the records kept in them — ${held}: adding to them, changing them, finding or listing what is there.`,
    systemPrompt: PROMPT,
    tools: [...KEEPER_TOOLS],
  };
}

/** One request per app that the keeper is the answer to, for both routers
 *  (specialists.ts, routing-fast.ts): an agent with no example is
 *  unreachable for anything ambiguous.
 *
 *  Not one that is only a greeting. The owner's MorningGlow, drafted from
 *  "an app that says good morning in a random language", came with the
 *  example "good morning", and from then on the fast tier sent "how are
 *  you?" and "how are we doing today?" to the keeper at a margin of 0.06 to
 *  0.14, where the keeper asked which app the greeting was for. A greeting
 *  is said to Enio whatever apps there are. Left out here and not where
 *  the app is written: what the compiler writes for apps already made does
 *  not move (versions.ts), and this also covers an example a person typed.
 *  The app is still reached by its name and its words. */
export function appExamples(): Array<{ text: string; specialist: string }> {
  if (!config.routingEnabled) return [];
  return appsWithData()
    .filter((a) => a.manifest.example && !onlyGreets(a.manifest.example))
    .map((a) => ({ text: a.manifest.example!, specialist: KEEPER }));
}
