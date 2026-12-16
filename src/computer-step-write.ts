import { runTurn } from "./agent.js";
import { COMPUTER_TASK_MAX, cleanScripts, computerAppIssue } from "./computer-step.js";
import { startSession } from "./memory/store.js";
import { getPlan, planSteps, settlePlan, type PlanStep } from "./plans.js";
import { getSpecialist, toolsFor } from "./specialists.js";
import { appsOnDisk } from "./tools/ax.js";
import { setPlanSession } from "./tools/desktop.js";
import type { Registry } from "./tools/index.js";

/**
 * The script of a computer-app step, written by Enio's operator for the
 * task a person gave it: the editor's "Write the script" (computer-step.ts
 * says what such a step is).
 *
 * The operator writes it down the way it writes any plan, with
 * propose_plan, and nothing else: the plan is taken off the turn, its
 * steps go back to the editor, and the plan itself is settled at once,
 * because it was never meant for a card. Nothing runs here. What comes
 * back is text the person reads, can change, and tries; until that try
 * ran it all the way through, a run of the automation will not run it.
 *
 * The turn is an automation step's (`assembled`): none of the shortcuts a
 * conversation has, which here would act on the computer while a script
 * was only being written (an open asked for is opened at once, an alarm is
 * set, a greenlit script runs). And it is handed propose_plan alone. Not
 * open_app, which acts; not mac_recipe, whose list holds the scripts a
 * person marked safe, which run when chosen; not a screenshot. So the
 * operator writes blind, as it does in a step of "Control my computer",
 * and a guess at a window is found out when the person tries it, here,
 * rather than at three in the morning.
 *
 * Reached from its authed route and nothing else (computer-step.test.ts
 * walks the sources for it): no tool, turn, automation or schedule writes
 * a step's script.
 */

export type Written =
  | { ok: true; summary: string; scripts: PlanStep[] }
  | { ok: false; reason: string; said?: string };

/** A press waits this long at most. The model server is the one the
 *  conversation uses, and a request nothing answers held a press, and
 *  everything behind it, until somebody gave up. */
const WRITE_DEADLINE_MS = 150_000;

/** What the plan written for the editor is settled with. */
export const WRITTEN_FOR_STEP = "Written for a step of an automation, where it runs only once it has been tried.";

/** The second asking, when the first wrote nothing down. A clean turn
 *  with one line added, as a step is asked again (pipelines.ts, stepAgain):
 *  shown its own reply and told it was wrong, a model this size answers
 *  the correction. */
function writeAgain(app: string): string {
  return (
    `(Nothing was written down. Call propose_plan now with the steps for this, in ${app}. ` +
    `Nobody can answer a question here, and nothing runs until the person has read the steps and tried them.)`
  );
}

/** Why a plan with a source cannot be kept on a step: each holds something
 *  that was right for the moment it was written and not for every run. */
function keptNowhere(source: string): string {
  if (source === "alarm") {
    return "What came back sets an alarm for one moment, and kept on a step it would set that same moment on every run. Set alarms from a conversation.";
  }
  return (
    "What came back uses one of an app's own actions (a reminder, which holds the day it was read for, or a shortcut, which runs only when a person approves it each time), " +
    "and a step of an automation cannot keep either. Say the task another way, or do it from a conversation."
  );
}

let writing = false;

export async function writeComputerStep(
  app: string,
  task: string,
  registry: Registry,
  opts: { signal?: AbortSignal; deadlineMs?: number } = {},
): Promise<Written> {
  if (computerAppIssue(app)) return { ok: false, reason: "Pick the app this step is in." };
  const said = task.replace(/\s+/g, " ").trim();
  if (!said) return { ok: false, reason: `Say what to do in ${app}.` };
  if (said.length > COMPUTER_TASK_MAX) return { ok: false, reason: `Say it in ${COMPUTER_TASK_MAX} characters or fewer.` };
  if (!registry.byName.has("propose_plan")) {
    return {
      ok: false,
      reason: "Desktop control is off, so Enio cannot write a script for this computer. Turn it on from Control my computer on a new chat, or start Enio with ENIO_DESKTOP=1.",
    };
  }
  // The name is the person's pick from this list; anything else is a name
  // that would reach `open -a` in a step nobody chose.
  if (!(await appsOnDisk()).includes(app)) return { ok: false, reason: `${app} is not in this computer's Applications folders. Pick it again.` };
  if (writing) return { ok: false, reason: "Enio is writing another step's script. Try again when it has finished." };
  writing = true;

  // A conversation of its own that no window lists: a child of a session
  // with nothing in it (History lists only top-level conversations), so the
  // turn is traced like any other and is nobody's thread.
  const sessionId = startSession(startSession());
  setPlanSession(sessionId);
  const plans: string[] = [];
  const deadline = Date.now() + (opts.deadlineMs ?? WRITE_DEADLINE_MS);
  const stopped = () => Date.now() > deadline || opts.signal?.aborted === true;
  const withhold = toolsFor(getSpecialist("operator"), registry)
    .map((t) => t.name)
    .filter((name) => name !== "propose_plan");
  const message = `In ${app}: ${said.replace(/[.!?\s]+$/, "")}.`;
  const ask = (again?: string) =>
    runTurn(
      message,
      [],
      registry,
      sessionId,
      {
        // The plans this turn wrote, by id: settled below whichever
        // conversation the plan tool filed them under, and nothing else is.
        onWidget: (widget) => {
          if (widget.type === "plan") plans.push(widget.id);
        },
        shouldStop: stopped,
      },
      { specialist: "operator", assembled: true, withhold, skills: [], again },
    );

  try {
    let result = await ask();
    if (plans.length === 0 && !stopped()) result = await ask(writeAgain(app));
    const plan = plans.length > 0 ? getPlan(plans[plans.length - 1]!) : null;
    if (!plan) {
      const reply = result.reply.trim().replace(/\s+/g, " ");
      return { ok: false, reason: "No script was written.", ...(reply ? { said: reply.length > 300 ? `${reply.slice(0, 300).trimEnd()}…` : reply } : {}) };
    }
    if (plan.source) return { ok: false, reason: keptNowhere(plan.source) };
    const scripts = cleanScripts(planSteps(plan));
    if (scripts.length === 0) return { ok: false, reason: "No script was written." };
    return { ok: true, summary: plan.summary, scripts };
  } catch (err) {
    if (stopped()) {
      return {
        ok: false,
        reason: opts.signal?.aborted ? "Stopped." : "Writing the script took too long, so it was stopped. Try again, or say the task more simply.",
      };
    }
    return { ok: false, reason: `Enio's model could not write it: ${(err as Error).message}` };
  } finally {
    for (const id of plans) {
      if (getPlan(id)?.status === "pending") settlePlan(id, "declined", WRITTEN_FOR_STEP);
    }
    writing = false;
  }
}
