/**
 * Teach Enio: one of the maintainer's own lessons made into one that ships.
 *
 * A lesson a person keeps is theirs and stays on their computer. One that
 * ships is a file in `examples/lessons/`, which every install puts in
 * front of its model, and the way from one to the other was four steps by
 * hand: export a draft, redo it, run the bench, write the verdict. This is
 * those steps as two presses, for whoever maintains Enio and nobody else:
 * the lesson is fitted to the file's format and checked on Enio's own
 * model, on requests that are not its own, and then, by a second press
 * made after the calls have been read, written into the checkout with what
 * the check found. Committing it is still the maintainer's.
 *
 * What holds it:
 *
 * - It writes into a checkout of Enio and nowhere else, and only a new
 *   file: one that is there is never written over.
 * - Nothing of a person's leaves the computer. The file is on this disk
 *   until somebody commits and pushes it, and everything in it is held to
 *   what a lesson that ships may hold (lessons.ts, notForShipping), with
 *   every reason given at once. What that check cannot see, a real
 *   person's name in a request, is said before the write.
 * - The verdict written is the check's, for the model it ran on. `helps`
 *   shows the lesson to everybody on that model, which is why the write is
 *   its own press. `known` ships it as a task for the exam. `no_help` is
 *   not written.
 * - The window's half is the maintainer's by a switch kept in this
 *   computer's machine state, turned on from a terminal and by nothing
 *   else, and its routes answer Enio's own key only. The terminal's
 *   command needs no switch: typing it in a checkout is the act.
 *
 * No tool, turn, automation or schedule reaches this file: the terminal's
 * command, the window's job file and its route do. It asks Enio's own
 * model through a check (lesson-run.ts) and names no provider.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { config, projectRoot } from "./config.js";
import { cannotShow, LESSON_FORMAT, LESSON_LIMITS, LessonRefused, leafStrings, notForShipping, numberVariations, OWN_ID, readLesson, shippedLessons, shippedLessonsDir, type Lesson, type Verdict } from "./lessons.js";
import { lessonRow } from "./lesson-store.js";
import type { Registry } from "./tools/index.js";

/* ---------------------------------------------------------------- switch */

const SWITCH = "maintainer.json";

/** Whether this Enio runs from a checkout of its own repository. */
export function inCheckout(): boolean {
  return existsSync(join(projectRoot, ".git")) && existsSync(shippedLessonsDir());
}

/**
 * Whether the window offers the maintainer's presses. Machine state, so it
 * is this computer's: not exported, not loaded, and off on every install
 * until somebody turns it on from a terminal. Off wherever there is no
 * checkout to write into, whatever the file says.
 */
export function maintainerOn(): boolean {
  if (!inCheckout()) return false;
  try {
    const kept = JSON.parse(readFileSync(join(config.machineStateDir, SWITCH), "utf8")) as { on?: unknown };
    return kept.on === true;
  } catch {
    return false;
  }
}

/** The terminal's, and nothing else's: no route writes the switch. */
export function setMaintainer(on: boolean): void {
  if (on && !inCheckout()) {
    throw new LessonRefused("This is not a checkout of Enio, so there is nowhere for a lesson that ships to be written. Clone the repository and run Enio from it.");
  }
  mkdirSync(config.machineStateDir, { recursive: true });
  writeFileSync(join(config.machineStateDir, SWITCH), `${JSON.stringify({ on }, null, 2)}\n`);
}

/* ------------------------------------------------------------- variations */

// Two more requests for a lesson whose one value is a number are written
// in lessons.ts, where a lesson learned in a conversation is offered them
// too; named here because the form opens on them.
export { numberVariations };

/** A file name for a lesson, from its request: the words that say what it
 *  is, in order. Offered, never used unasked. */
export function suggestedName(task: string): string {
  const words = task
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !["the", "and", "that", "this", "with", "for", "please", "make", "only"].includes(w));
  const name = words.slice(0, 3).join("-").slice(0, 40).replace(/-+$/, "");
  return LESSON_LIMITS.id.test(name) ? name : "";
}

/* ------------------------------------------------------------------ fit */

export interface ShipDraft {
  /** The lesson as its file would hold it, with nothing measured yet. */
  lesson: Lesson;
  /** Where the requests it is checked on came from. */
  checkedOn: "given" | "its own" | "another number";
  /** Where the file would be, from the checkout's root. */
  file: string;
}

const fileOf = (lesson: Lesson): string => join(shippedLessonsDir(), lesson.area, `${lesson.id}.json`);

/**
 * One of the person's lessons as the file that would ship, or every reason
 * it cannot be one. Nothing is written and no model is asked.
 */
export function shipDraft(id: string, name: string, variations: string[], registry: Registry, model: string): ShipDraft {
  if (!inCheckout()) throw new LessonRefused("This is not a checkout of Enio, so there is nowhere for a lesson that ships to be written.");
  const row = lessonRow(id, model);
  if (!row || row.pool !== "own") throw new LessonRefused(`None of your lessons is called ${id}.`);
  if (row.status === "struck") throw new LessonRefused(`${id} is struck. A lesson you would not show your own model is not one to ship.`);
  if (!LESSON_LIMITS.id.test(name) || OWN_ID.test(name)) throw new LessonRefused("Give the lesson a name of lower-case letters, digits and hyphens, such as volume-set.");
  if (shippedLessons().lessons.some((l) => l.id === name)) throw new LessonRefused(`A lesson called ${name} already comes with Enio.`);
  const own = row.lesson;

  const given = variations.map((v) => v.replace(/\s+/g, " ").trim()).filter(Boolean);
  const numbered = numberVariations(own);
  const [checked, checkedOn]: [string[], ShipDraft["checkedOn"]] =
    given.length >= 2 ? [given, "given"] : own.variations.length >= 2 ? [own.variations, "its own"] : numbered && numbered.length >= 2 ? [numbered, "another number"] : [[], "given"];
  if (checked.length < 2) {
    throw new LessonRefused(
      "It needs two more requests to be checked on: the same kind of request with other values, best one that is the sentence with another value and one that asks another way. Checked on its own request, a lesson only shows it can be copied.",
    );
  }

  // Every reason at once: a maintainer told about the address should not
  // find the folder's path on the next try.
  const held: Array<[string, string]> = [
    ["the request", own.task],
    ["the closing line", own.closing],
    ...checked.map((v, i): [string, string] => [`request ${i + 1} to check on`, v]),
    ...own.calls.flatMap((c, i): Array<[string, string]> => [[`call ${i + 1}'s result`, c.result], ...leafStrings(c.args).map((l): [string, string] => [`call ${i + 1}'s ${l.key || "argument"}`, l.text])]),
  ];
  const reasons = held.flatMap(([what, text]) => {
    const why = notForShipping(text);
    return why ? [`${what}: ${why}`] : [];
  });
  if (reasons.length > 0) {
    throw new LessonRefused(`A lesson that ships holds nothing of a real person or place. In this one, ${reasons.join("; ")}. Make the lesson again on a made-up task and ship that.`);
  }

  // Through the loader's own reader, so what would be written is what the
  // loader would take: nothing here is a second idea of a lesson's shape.
  const lesson = readLesson({
    format: LESSON_FORMAT,
    id: name,
    area: own.area,
    owner: own.owner,
    task: own.task,
    calls: own.calls.map((c) => ({ name: c.name, args: c.args, result: c.result })),
    closing: own.closing,
    fixtures: own.fixtures,
    variations: checked,
    measured: {},
    reported: {},
  });
  if (lesson.fixtures.length === 0) throw new LessonRefused(`Nothing stands in for the ${lesson.owner}'s tools in a check yet, so a lesson of its kind cannot be measured here.`);
  const cannot = cannotShow(lesson, registry);
  if (cannot) throw new LessonRefused(`${cannot} So it could not be shown, and there is nothing to ship.`);
  const file = fileOf(lesson);
  if (existsSync(file) || existsSync(file.replace(/\.json$/, ".draft.json"))) {
    throw new LessonRefused(`${relative(projectRoot, file)} or its draft is already there. Pick another name, or finish or delete that one.`);
  }
  return { lesson, checkedOn, file: relative(projectRoot, file) };
}

/* ---------------------------------------------------------------- write */

/** What each verdict means for a file that ships, said before the write. */
export function whatShipping(verdict: Verdict | null, model: string): { writes: boolean; says: string } {
  if (verdict === "helps") return { writes: true, says: `It helps on ${model}. Written, it is shown to everybody on that model, for this sentence and what it was checked on.` };
  if (verdict === "known") return { writes: true, says: `${model} does this without the lesson. Written, it is a task for Score my model and is shown to nobody.` };
  if (verdict === "no_help") return { writes: false, says: `It did not help on ${model}, so it is not written. Read the calls: the lesson may be wrong, or the requests it was checked on may not be its kind.` };
  return { writes: false, says: "The check ended without a finding, so nothing is written." };
}

/** What a check cannot see, said beside every write. */
export const READ_FIRST =
  "Read the request and the steps before you commit the file: a real person's name or a folder of yours in them cannot be told from a made-up one, and every install shows this text to its model.";

/**
 * The lesson written into the checkout with what the check found, and read
 * back as the loader reads it. A person's press, made after the check's
 * calls were shown; the file is new, and is taken away again if the loader
 * would not take it.
 */
export function writeShipped(lesson: Lesson, model: string, verdict: Verdict): string {
  if (!inCheckout()) throw new LessonRefused("This is not a checkout of Enio, so there is nowhere for a lesson that ships to be written.");
  if (!whatShipping(verdict, model).writes) throw new LessonRefused(whatShipping(verdict, model).says);
  if (!model.trim()) throw new LessonRefused("The check did not say which model it ran on.");
  const file = fileOf(lesson);
  if (existsSync(file)) throw new LessonRefused(`${relative(projectRoot, file)} is already there.`);
  mkdirSync(join(shippedLessonsDir(), lesson.area), { recursive: true });
  const held = {
    format: LESSON_FORMAT,
    id: lesson.id,
    area: lesson.area,
    owner: lesson.owner,
    task: lesson.task,
    calls: lesson.calls.map((c) => ({ name: c.name, args: c.args, result: c.result })),
    closing: lesson.closing,
    fixtures: lesson.fixtures,
    variations: lesson.variations,
    measured: { [model]: verdict },
    reported: {},
  };
  writeFileSync(file, `${JSON.stringify(held, null, 2)}\n`);
  const read = shippedLessons();
  const refused = read.refused.find((r) => r.file === join(lesson.area, `${lesson.id}.json`));
  if (refused || !read.lessons.some((l) => l.id === lesson.id)) {
    rmSync(file, { force: true });
    throw new LessonRefused(`The file was not one the loader takes, so it was taken away again${refused ? `: ${refused.why}` : "."}`);
  }
  return relative(projectRoot, file);
}
