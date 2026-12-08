import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deletePipeline, getPipeline, hasSuccessfulRun, listPipelines, listRuns, savePipeline, type Pipeline } from "../pipelines.js";
import { addTask, getTask, removeTask, updateTask, validateSchedule } from "../tasks.js";
import { APP_STEP } from "../abilities.js";
import type { Does } from "./drafts.js";
import { appById, appsDir } from "./manifest.js";

/**
 * An app owns an automation, and that is all "an app that does something"
 * is.
 *
 * The owner's request was an app that says good morning in a random language
 * every morning. It keeps nothing, so the builder refused it: an app was a
 * set of records. But everything such an app needs was already there, an
 * automation (pipelines.ts) and its schedule (the reserved task
 * `auto-<pipeline id>`, tasks.ts), and nothing here is a second engine. On
 * Add the app's "what it does" becomes one ordinary automation of one step,
 * and the app's folder gains `automation.json`, which says which one is
 * its. It is listed under Automations like any other, where its step, its
 * agent and its account are changed with the editor that already does that.
 *
 * Ownership is the file and nothing in the database: the folder is the
 * app (CLAUDE.md), so removing the app takes the claim with it, and putting
 * it back brings it back.
 *
 * The schedule is on from Add. Under Automations a schedule waits for one
 * run that worked (tasks-routes.ts), because there the schedule is picked
 * after the flow is built and the run is what vouches for it. Here the
 * person picked when it runs, read it in the editor, and pressed Add app:
 * that press is the vouching, as typing `enio automation add` with a
 * schedule is (the same comment in tasks-routes.ts). Two earlier versions
 * tied it to Run now, first turned on by the first run that finished, then
 * allowed only after one, and the owner's answer to both was that Run now
 * runs it now and has nothing to do with the schedule, as in any
 * automation editor. So the schedule is a switch of its own on the app's
 * page, on or off whenever the person says, and a run changes nothing
 * about it.
 *
 * Nothing here is reached by a tool, a turn, an automation or a schedule:
 * the routes that call it are a person's presses.
 */

const FILE = "automation.json";

export interface Owned {
  /** The automation's id. */
  pipeline: string;
  /** The schedule the person picked, on or not yet. */
  cron: string;
}

const fileOf = (appId: string): string => join(appsDir(), appId, FILE);

const read = (appId: string): Owned | null => readAt(fileOf(appId));

function readAt(file: string): Owned | null {
  try {
    if (!existsSync(file)) return null;
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    return typeof raw.pipeline === "string" && typeof raw.cron === "string" ? { pipeline: raw.pipeline, cron: raw.cron } : null;
  } catch {
    // A file that cannot be read claims nothing: the app is still an app.
    return null;
  }
}

/** A name no automation has: saving under one that is taken is saving OVER
 *  that automation (pipelines.ts, "same name, same pipeline"), and an app
 *  called Digest must not replace the person's own Digest. */
function freeName(wanted: string): string {
  const taken = new Set(listPipelines().map((p) => p.name));
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; n < 100; n++) if (!taken.has(`${wanted} ${n}`)) return `${wanted} ${n}`;
  return `${wanted} ${Date.now()}`;
}

/**
 * Whether what an app does is about what it keeps: one of its own nouns is
 * in the instruction. The names of its things, of its views and of the app,
 * and the words it is asked for by, looked up and never judged. "Tell me
 * which plants to water" says plants; "say good morning in a random
 * language" says nothing a greeting app holds. Wrong toward a plain
 * instruction costs a step that cannot see the rows, which is what every
 * such step was before this; wrong the other way costs a step that fails
 * saying the app was not looked in. Either is changed on the step, under
 * Automations.
 */
export function aboutItsRows(appId: string, prompt: string): boolean {
  const app = appById(appId);
  if (!app || app.manifest.collections.length === 0) return false;
  const nouns = [
    app.manifest.name,
    ...(app.manifest.words ?? []),
    ...app.collections.flatMap((c) => [c.label, c.singular, c.plural]),
    ...app.views.map((v) => v.label),
  ]
    .map((n) => String(n ?? "").trim().toLowerCase())
    .filter((n) => n.length >= 3);
  const said = prompt.toLowerCase();
  return nouns.some((n) => new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(said));
}

/**
 * Makes the automation for an app that has just been added, and says in the
 * app's folder that it is the app's. One step: a step in the app when what
 * it does is about what it keeps (aboutItsRows), and otherwise a plain
 * instruction, the node `enio automation add` writes. Either is inside
 * what an app's automation may hold (APP_SCOPE in pipelines.ts). Throws
 * what savePipeline throws.
 */
export function ownAutomation(appId: string, appName: string, does: Does): Owned {
  const pipeline = savePipeline({
    name: freeName(appName),
    description: `What the app ${appName} does.`,
    nodes: [{ id: "n1", abilityId: aboutItsRows(appId, does.prompt) ? APP_STEP : "prompt", prompt: does.prompt }],
    edges: [],
  });
  const owned: Owned = { pipeline: pipeline.id, cron: does.cron };
  writeFileSync(fileOf(appId), `${JSON.stringify(owned, null, 2)}\n`);
  // On, as picked. A schedule that cannot be kept leaves an app whose
  // schedule is off and says so on its page: that is not a reason to have
  // no automation.
  try {
    if (validateSchedule(owned.cron).ok) turnOn(pipeline, owned.cron);
  } catch (err) {
    console.error(`[apps] the schedule of ${appId} could not be turned on: ${(err as Error).message}`);
  }
  return owned;
}

function turnOn(pipeline: Pipeline, cron: string): void {
  const name = `auto-${pipeline.id}`;
  if (getTask(name)) updateTask(name, { schedule: cron, pipeline: pipeline.name, enabled: true });
  else addTask({ name, pipeline: pipeline.name, schedule: cron });
}

export interface OwnedView {
  pipeline: string;
  name: string;
  /** The first step's instruction: for an app made here, the only one. */
  prompt: string;
  steps: number;
  cron: string;
  /** Whether the schedule is on. */
  scheduled: boolean;
  /** Whether it has run successfully once, which a schedule waits for. */
  ran: boolean;
  /** The latest runs, newest first: when, how it ended, and what each step said. */
  runs: Array<{ id: string; startedAt: number; status: string; replies: string[] }>;
}

/** The automation an app owns, as the app's page shows it. Null for an app
 *  with none, and for one whose automation was deleted under Automations:
 *  the app is then an app that does nothing, which is true. */
export function automationOf(appId: string): OwnedView | null {
  const owned = read(appId);
  const pipeline = owned ? getPipeline(owned.pipeline) : null;
  if (!owned || !pipeline) return null;
  const task = getTask(`auto-${pipeline.id}`);
  return {
    pipeline: pipeline.id,
    name: pipeline.name,
    prompt: pipeline.nodes[0]?.prompt ?? "",
    steps: pipeline.nodes.length,
    cron: task?.enabled ? task.schedule : owned.cron,
    scheduled: Boolean(task?.enabled),
    ran: hasSuccessfulRun(pipeline.id),
    runs: listRuns(pipeline.id, 5).map((run) => ({
      id: run.id,
      startedAt: run.startedAt,
      status: run.status,
      replies: run.nodeResults.map((r) => r.reply).filter(Boolean),
    })),
  };
}

/** Turns the app's schedule on: the switch on the app's page, and nothing
 *  a run has to come before (the comment at the top says why). */
export function scheduleOwned(appId: string): { ok: true; cron: string } | { ok: false; code: "none" | "invalid"; reason: string } {
  const owned = read(appId);
  const pipeline = owned ? getPipeline(owned.pipeline) : null;
  if (!owned || !pipeline) return { ok: false, code: "none", reason: "This app has nothing that runs by itself." };
  const check = validateSchedule(owned.cron);
  if (!check.ok) return { ok: false, code: "invalid", reason: `That schedule cannot be used: ${check.reason}.` };
  turnOn(pipeline, owned.cron);
  return { ok: true, cron: owned.cron };
}

/** The schedule turned off, from the app's page: the way back from the
 *  press that turned it on, in the same place. The automation and what the
 *  person picked both stay, so it can be turned on again. */
export const unscheduleOwned = (appId: string): boolean => stopOwned(appId);

/** The schedule off, and nothing else. */
export function stopOwned(appId: string): boolean {
  const owned = read(appId);
  return owned ? removeTask(`auto-${owned.pipeline}`) : false;
}

/**
 * Which automation the app in this folder owns: asked BEFORE the folder is
 * deleted, while the file can still be read. Of an app that is added, or of
 * a folder kept under `.removed` from before deleting was for good.
 */
export const ownedAt = (dir: string): string | null => readAt(join(dir, FILE))?.pipeline ?? null;

/**
 * The automation goes with its app. The first version left it under
 * Automations, unscheduled, on the rule that removing deletes nothing; the
 * owner deleted an app and found its automation still listed: "automation
 * outlived app (it should not)". Its runs and its schedule go with it
 * (deletePipeline). Called only after the app's folder is gone.
 */
export function deleteOwned(pipelineId: string): void {
  deletePipeline(pipelineId);
}
