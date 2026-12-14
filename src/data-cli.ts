import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { GROUPS, groupById, surveyHere } from "./data-groups.js";
import { defaultGroups, exportTo, suggestedName } from "./data-export.js";
import { loadFrom, reviewFile, type ReviewGroup } from "./data-load.js";

/**
 * `enio export` and `enio import`: the Settings page's two buttons, typed.
 *
 * The same rules by the same code. The keys group is taken only when
 * `--keys` says so, on the way out and on the way in, and a load shows what
 * it would replace and asks before anything is touched.
 */

const size = (bytes: number): string =>
  bytes < 1000 ? `${bytes} B` : bytes < 1e6 ? `${(bytes / 1e3).toFixed(0)} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;

const amount = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

interface Flags {
  only: string[] | null;
  without: string[];
  keys: boolean;
  yes: boolean;
  list: boolean;
  rest: string[];
  bad: string | null;
}

function flagsOf(args: string[]): Flags {
  const flags: Flags = { only: null, without: [], keys: false, yes: false, list: false, rest: [], bad: null };
  const names = (value: string | undefined): string[] => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--only") flags.only = names(args[++i]);
    else if (arg === "--without") flags.without = names(args[++i]);
    else if (arg === "--keys") flags.keys = true;
    else if (arg === "--yes" || arg === "-y") flags.yes = true;
    else if (arg === "--list") flags.list = true;
    else if (arg.startsWith("-")) flags.bad = arg;
    else flags.rest.push(arg);
  }
  const unknown = [...(flags.only ?? []), ...flags.without].find((id) => !groupById(id));
  if (unknown) flags.bad = `There is no group called ${unknown}. The groups: ${GROUPS.map((g) => g.id).join(", ")}.`;
  return flags;
}

/** What is taken: the named groups or all of them, less what was left out, and one that holds keys only with --keys. */
function chosen(flags: Flags, offered: Array<{ id: string; secret: boolean }>): string[] {
  const from = flags.only ? offered.filter((g) => flags.only!.includes(g.id)) : offered;
  return from.filter((g) => !flags.without.includes(g.id) && (!g.secret || flags.keys)).map((g) => g.id);
}

export async function exportCommand(args: string[]): Promise<number> {
  const flags = flagsOf(args);
  if (flags.bad) {
    console.error(flags.bad.startsWith("-") ? `Unknown option ${flags.bad}.` : flags.bad);
    return 1;
  }
  const here = surveyHere();
  if (flags.list) {
    for (const g of here) {
      const what = g.empty ? "nothing here" : [amount(g.count, g.one, g.many), g.bytes ? size(g.bytes) : ""].filter(Boolean).join(", ");
      console.log(`  ${g.id.padEnd(14)} ${what}${g.secret ? "   (holds keys: only with --keys)" : ""}`);
    }
    console.log("\n  Never exported: this Enio's own key, paired devices, the env file, and the switches for what Enio may do on this computer.");
    return 0;
  }
  const file = resolve(flags.rest[0] ?? suggestedName());
  if (!/\.zip$/i.test(file)) {
    console.error("The file has to be a .zip.");
    return 1;
  }
  const ids = chosen(flags, here).filter((id) => !here.find((g) => g.id === id)!.empty);
  if (!ids.length) {
    console.error("There is nothing to export in what was chosen.");
    return 1;
  }
  try {
    const done = await exportTo(file, ids);
    for (const [id, g] of Object.entries(done.groups)) {
      const group = groupById(id)!;
      console.log(`  ${g.label}: ${amount(g.count, group.counts.one, group.counts.many)}`);
    }
    console.log(`\nWrote ${done.file} (${size(done.bytes)}).`);
    if (ids.some((id) => here.find((g) => g.id === id)!.secret)) console.log("It holds your keys and logins, and it is not encrypted. Keep it where only you can read it.");
    else if (here.some((g) => g.secret && !g.empty)) console.log("Accounts, keys and logins were left out. Add --keys to take them.");
    return 0;
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
}

const line = (g: ReviewGroup): string => {
  const inFile = amount(g.count, g.one, g.many);
  if (g.whole) return g.here ? `${inFile}. Replaces the ${amount(g.here, g.one, g.many)} here` : inFile;
  if (g.replaces) return `${inFile}. ${g.replaces === g.count ? "Each replaces" : `${g.replaces} of them replace`} the one of its name here`;
  return g.touches ? `${inFile}. Replaces some of what is here` : inFile;
};

export async function importCommand(args: string[]): Promise<number> {
  const flags = flagsOf(args);
  if (flags.bad) {
    console.error(flags.bad.startsWith("-") ? `Unknown option ${flags.bad}.` : flags.bad);
    return 1;
  }
  if (!flags.rest[0]) {
    console.error("Usage: enio import FILE.zip [--only a,b] [--without a,b] [--keys] [--yes]");
    return 1;
  }
  try {
    const review = await reviewFile(resolve(flags.rest[0]));
    const ids = chosen(flags, review.groups);
    console.log(`Exported ${review.made.slice(0, 10)}${review.version ? ` by Enio ${review.version}` : ""}.\n`);
    for (const g of review.groups) {
      const mark = ids.includes(g.id) ? "load" : g.secret ? "skip (holds keys: only with --keys)" : "skip";
      console.log(`  ${g.id.padEnd(14)} ${line(g)}   [${mark}]`);
    }
    for (const label of review.unknown) console.log(`  ${label}: this Enio does not know what that is, and leaves it.`);
    if (!ids.length) {
      console.error("\nNothing was chosen to load.");
      return 1;
    }
    if (!flags.yes) {
      if (!process.stdin.isTTY) {
        console.error("\nNothing was loaded. Add --yes to load without being asked.");
        return 1;
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question("\nWhat is replaced is exported first, so it can be put back. Load? [y/N] ");
      rl.close();
      if (!/^y(es)?$/i.test(answer.trim())) {
        console.log("Nothing was loaded.");
        return 0;
      }
    }
    const done = await loadFrom(review.file, ids, review.mark);
    console.log(`\nLoaded ${done.loaded.map((g) => g.label.toLowerCase()).join(", ")}.`);
    if (done.kept) console.log(`What was here before is in ${done.kept}. Load that file to put it back.`);
    console.log("If Enio is running, quit it and open it again.");
    return 0;
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
}
