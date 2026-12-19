import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { z } from "zod";
import {
  ABILITIES,
  APP_ADD,
  APP_CHANGE,
  APP_DELETE,
  APP_NAMING_STEPS,
  APP_RUN,
  APP_STEP,
  APP_VIEW,
  COMPUTER_STEP,
  IN_APP_STEPS,
  MEMORY_STEP,
  abilitySkill,
  composableAbilityIds,
  getAbility,
  type Ability,
  type PortType,
  type StepWork,
} from "./abilities.js";
import { asksToAct, FROM_EARLIER_STEPS, requestsCompose, runTurn } from "./agent.js";
import { heldToGivenLinks, LINK_LEFT_OUT, notInMaterial } from "./grounding.js";
import { noteWords } from "./asides.js";
import { askForStep, isStepModel } from "./step-cloud.js";
import { listPendingPlans, settlePlan, type PlanStep } from "./plans.js";
import { computerAppIssue, computerScriptsIssue, runTriedScripts } from "./computer-step.js";
import { pickApp, tellsApp } from "./app-pick.js";
import { appById } from "./apps/manifest.js";
import { deleteNamedRow, discardStepForms, saveStepForm, type Wrote } from "./apps/step-write.js";
import { nothingToWrite, viewAccount } from "./tools/records.js";
import { appsThatRun, ownerOf } from "./apps/owner.js";
import { STEP_ACCOUNT, setActiveAccount, setConversationAccount, setPinnedAccount, stepAccount, type Grant } from "./accounts.js";
import { config, projectRoot } from "./config.js";
import { draftView, getDraft, listDrafts, placeDraft, writeDraft, type Draft } from "./outbox.js";
import { addressesOnStep, isStepSend, settleStepMessages, type StepSend } from "./step-send.js";
import { writtenReply } from "./tools/email.js";
import { getDb } from "./memory/db.js";
import { memoryFor, RUN_SESSION, startSession } from "./memory/store.js";
import { neutralizeControlTokens } from "./sanitize.js";
import { contextBudget } from "./model-settings.js";
import { complete, repairJson } from "./model.js";
import { loadSkills, skillsDir } from "./skills.js";
import { setMemorySession } from "./tools/memory.js";
import { setBrowseSession } from "./tools/browse.js";
import { setConversationSession } from "./conversation-attachments.js";
import { setPlanSession } from "./tools/desktop.js";
import type { Registry } from "./tools/index.js";
import type { BuiltinTool, Message } from "./types.js";
export { extractArtifacts, type Artifact } from "./artifacts.js";
import { extractSources } from "./sources.js";
import { openGaps } from "./memory/gaps.js";
import { beginAssetRun, endAssetRun } from "./assets.js";
import { extractArtifacts, type Artifact } from "./artifacts.js";

/**
 * Pipelines: abilities composed into a graph the *harness* owns.
 *
 * The one-hop invariant survives intact. Each node is one ordinary narrow
 * turn -- runTurn with the ability's specialist pinned -- and no node ever
 * talks to another; what flows between them is artifacts, moved by this
 * module. The model's only structural role is composePipeline, which is
 * classification into a closed vocabulary (ability ids), zod-refused on
 * anything it invents, and its output is a *draft on an editable canvas*,
 * never something that executes.
 *
 * Node prompts are guidance, not scripts: inside a node the specialist keeps
 * its whole tool loop, exactly as it would in chat. Which also means every
 * gate applies unchanged -- a written email waits for the person to send it, desktop actions still
 * propose plans for approval -- because there is no pipeline-shaped side
 * door into any tool. Deliberately NOT built on the plans table: planSteps()
 * coerces unknown kinds to applescript and runScript falls through to bash,
 * and a prompt executed as shell is the sharpest failure this design avoids.
 */

/* ------------------------------------------------------------------ model */

export interface PipelineNode {
  id: string;
  abilityId: string;
  prompt: string;
  note?: string;
  /** Canvas position; stored verbatim, never interpreted server-side. */
  position?: { x: number; y: number };
  /**
   * Whose account this step uses: "agent" (Enio's own), "user" (the
   * person's), or one connected account's id. Set by the person, on the
   * step, from a list -- never by the composer, whose schema has no such
   * field, and never copied into its examples. A step with none uses what
   * a conversation would: the default, then by the kind of act.
   */
  account?: string;
  /**
   * Which of the person's own apps a "Use an app" step is in, by id. Set
   * by the person, on the step, from a list, as an account is; the
   * composer's schema has no such field. A step with none is in the app
   * its own words name, by the lookup a conversation gets (app-pick.ts),
   * and fails saying so when that does not settle it. In an automation an
   * app owns this is never read: the step is in that app (appOfStep).
   */
  app?: string;
  /**
   * Which of that app's views a "Show a view" step writes out, by id. A
   * menu on the step, as the app is, and never the model's or the
   * composer's: the step asks no model at all.
   */
  view?: string;
  /**
   * Which model does a Summarize step: unset for Enio's own, whichever is
   * in use when the step runs, or a cloud provider's id (step-cloud.ts).
   * Set by the person, on the step, from the providers that hold a key;
   * the composer's schema has no such field, and a run with nobody at it
   * sends too, which is the owner's decision and why nothing but a
   * person's own choice may put it here.
   */
  model?: string;
  /**
   * What becomes of the message a mail step writes: unset, it waits for a
   * person's Send, as every step's did; "notify" also tells the person
   * when a run nobody is at left one waiting; "send" has the run send it,
   * to an address written on the step and nowhere else (step-send.ts).
   * Set by the person, on the step: the composer's schema has no such
   * field and no model's draft carries it.
   */
  send?: StepSend;
  /**
   * The subject of the message a mail step writes, in the person's own
   * words, on the step. Unset, a message the harness writes for a step
   * that only says where to send is named for its automation and the day
   * (stepSubject), and a message a model writes has the model's subject,
   * as before. Set, it is the subject whoever writes the body. Never a
   * model's to set: the composer's schema has no such field.
   */
  subject?: string;
  /**
   * The app on this computer a "Use a computer app" step is in, by the
   * name `open -a` takes (computer-step.ts). Picked by the person from
   * what is installed; the composer's schema has no such field.
   */
  computerApp?: string;
  /**
   * What that step runs: the scripts written for its task in the editor,
   * read there and tried by the person, and run exactly as they stand.
   * Whether they were tried is not kept here, where a request could set
   * it: it is the digest of the text, noted on this computer by the press
   * that ran it (computer-step.ts, wasTried).
   */
  scripts?: PlanStep[];
}

/** An app's id, as far as a step may carry one: the shape only. Whether
 *  the app is still added is asked when the step runs. */
const STEP_APP = /^[a-z][a-z0-9_]{0,63}$/;

/* --------------------------------------------- the two kinds of automation */

/**
 * There are two kinds of automation, and what tells them apart is who owns
 * one (the owner's line, December 2026):
 *
 *   An app's automation acts across the app and the data shared with it.
 *   An automation of Enio's acts across everything Enio can do, and across
 *   every app that is added.
 *
 * So an automation an app owns (apps/owner.ts) holds two kinds of step and
 * no others: a plain instruction, and a step in that app. The second
 * reaches the app's own things and whatever the app declares it `uses`,
 * with the access it declared, because that is what a turn in the app
 * reaches (tools/records.ts). An automation nobody owns holds any step,
 * and a step of it may be in any app.
 *
 * The rule is asked where an automation is saved and again where it runs.
 * The second is the one that counts: ownership is a file in the app's
 * folder, and it can arrive after the automation was saved.
 */
export const APP_SCOPE: readonly string[] = ["prompt", ...IN_APP_STEPS];

/** The one step whose model a person may pick (PipelineNode.model). It has
 *  no tools and no work of its own: what it does is write, from what it
 *  was handed. */
export const MODEL_STEP = "prompt";

/**
 * Tools a plain instruction is not given inside an app's automation: the
 * ones the generalist holds that reach past the app, to another
 * automation, the network, what memory holds about the person, or a file.
 * Without this the scope would have a way round it in one step:
 * `run_pipeline` starts any automation that has run once.
 * pipelines.test.ts holds every tool of the generalist to this list or to
 * the short one of what stays.
 */
export const OUTSIDE_AN_APP: readonly string[] = ["run_pipeline", "weather", "recall", "read_image"];

type Owner = { id: string; name: string };

/** Who owns an automation, or nobody. A folder that cannot be read claims
 *  nothing (owner.ts), and neither does a failure to look. */
export function automationOwner(pipelineId: string | undefined): Owner | null {
  if (!pipelineId) return null;
  try {
    return ownerOf(pipelineId);
  } catch {
    return null;
  }
}

/** What stands in the way of these steps being this owner's, in words for
 *  the person, or null. */
export function scopeIssue(owner: Owner | null, nodes: PipelineNode[]): string | null {
  if (!owner) return null;
  for (const node of nodes) {
    const ability = getAbility(node.abilityId);
    if (!ability) continue;
    if (!APP_SCOPE.includes(ability.id)) {
      return (
        `This automation belongs to ${owner.name}, so its steps stay in ${owner.name} and the data shared with it. ` +
        `"${ability.title}" reaches outside that. Make an automation under Automations for it: one of those can use ${owner.name} as a step.`
      );
    }
    // A step answered by a cloud model sends what flowed into it, which
    // in an app's automation is the app's rows.
    if (node.model !== undefined) {
      return `This automation belongs to ${owner.name}, so its steps stay in ${owner.name} and the data shared with it. A step answered by a cloud model sends what it is given off this computer. Set the step back to Enio's model.`;
    }
    if (IN_APP_STEPS.includes(ability.id) && node.app !== undefined && node.app !== owner.id) {
      return `This automation belongs to ${owner.name}, so a step of it is in ${owner.name}, not in another app.`;
    }
  }
  return null;
}

/**
 * A step in an app that tells it something, where another asks it
 * something: the grammar a message is read by (tellsApp), off the step's
 * own words and never off what flowed into it. Told, the step fills a form
 * in and the executor saves it; asked, it looks. The one exclusion is a
 * verb that also asks for a reading to be put together: "make a list of
 * who is due" is a question.
 */
const MAKES_A_READING = /^\s*(?:please\s+)?(?:make|put\s+together)\b[^.?!\n]{0,40}\b(?:list|summary|report|digest|overview|table)\b/i;
export const stepTellsApp = (prompt: string): boolean => tellsApp(prompt) && !MAKES_A_READING.test(prompt);

/**
 * The app a "Use an app" step is in, or the reason it cannot run: the
 * owner's when the automation is an app's, the one set on the step, and
 * with neither the one the step's own words name. Thrown, so the step
 * fails and says why; never another app in its place.
 */
function appOfStep(node: PipelineNode, owner: Owner | null): string {
  const wanted = owner?.id ?? node.app;
  if (wanted) {
    const app = appById(wanted);
    if (!app) throw new Error("This step is set to an app that is not added any more. Pick another on the step.");
    if (app.manifest.collections.length === 0) throw new Error(`${app.manifest.name} keeps nothing, so there is nothing for this step to look in.`);
    return app.id;
  }
  // A step with no words (a view to show) names nothing to look up by.
  if (!node.prompt.trim()) throw new Error("This step does not say which app it is for. Pick the app on the step.");
  const picked = pickApp(node.prompt);
  if (picked.kind === "app") return picked.app.id;
  throw new Error(
    picked.kind === "ask"
      ? "This step does not say which app it is for, and more than one could be meant. Pick the app on the step."
      : "This step is for one of your own apps, and none that keeps anything is added.",
  );
}

/**
 * Why a step could not run as it stands, where that is known before any
 * model is asked: a step in one of the person's apps whose own words do
 * not settle which app. Null for every other step, and for one that would
 * run. The same lookup the executor makes when the step's turn comes
 * (appOfStep), asked early by the draft in a conversation (flow.ts): the
 * composer has no way to say which app, so a draft holding such a step is
 * a card that fails on Run.
 */
export function cannotRunAsDrafted(node: PipelineNode): string | null {
  if (!IN_APP_STEPS.includes(node.abilityId)) return null;
  try {
    appOfStep(node, null);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** The grant a step's ability is for, where it has one: what a chosen
 *  account must hold for the step to be able to do its job at all. */
const STEP_GRANT: Record<string, Grant> = {
  "read-email": "mail.read",
  "send-email": "mail.send",
  calendar: "calendar.read",
};

export interface PipelineEdge {
  from: string;
  to: string;
}

export interface Pipeline {
  id: string;
  name: string;
  description: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
  createdAt: number;
  lastRunAt: number | null;
}


export interface NodeResult {
  nodeId: string;
  status: "finished" | "failed" | "skipped";
  reply: string;
  artifacts: Artifact[];
  error?: string;
  /** Web pages this node read, for the node after it. */
  sources?: string[];
  /** The row this node wrote in an app, with what its Undo takes: a step
   *  in an app that told it something (apps/step-write.ts). */
  wrote?: Wrote;
  /** The messages this node left waiting in the outbox, by id. A run has
   *  no card of its own, so the run is where they are sent from: the
   *  window's run panel draws one card for each (waitingFrom, below). */
  messages?: string[];
  /** How long the node took, in milliseconds. */
  ms?: number;
  /** The cloud model that answered this node, as it was named then, when
   *  one did (step-cloud.ts). Kept with the run, so a run from last week
   *  still says what left the computer after the step's setting changed. */
  by?: string;
  /** What the run did with the message this node wrote, when its step is
   *  set to send or to tell (step-send.ts): the harness's sentence, kept
   *  with the run so it still says whether a press sent the message. */
  mail?: string;
  /** The closing notes the step's model put under its own reply, taken
   *  off it (asides.ts): kept with the run, and with a message the step
   *  after it writes. */
  asides?: string[];
  /** Not run in this run: its result is the one an earlier run left, kept
   *  so the steps after it had something to start from (startingAt). */
  carried?: boolean;
}

/** Who started a run. Kept with the run so the list of past runs can say
 *  which ones nobody was at. A closed list: anything else is stored as
 *  nothing and shown as nothing. */
export const RUN_STARTERS = ["window", "conversation", "schedule", "terminal"] as const;
export type RunStarter = (typeof RUN_STARTERS)[number];

export type RunEvent =
  // First out of the gate: tells the client which id to stop and which run
  // to adopt if this was a draft the user saves afterwards.
  // `from` is the step the run starts at, when that is not the first.
  | { type: "run_started"; runId: string; pipelineId: string; from?: string }
  | { type: "node_started"; nodeId: string }
  | { type: "node_content"; nodeId: string; content: string }
  | { type: "node_tool"; nodeId: string; tool: string }
  // `messages` is what the step left waiting to be sent, as the cards
  // that send them are drawn (draftView). A failed step carries them too:
  // a message written before the step failed is still waiting.
  | { type: "node_finished"; nodeId: string; artifacts: Artifact[]; reply: string; wrote?: Wrote; messages?: DraftCard[]; ms?: number; by?: string; mail?: string }
  | { type: "node_failed"; nodeId: string; error: string; messages?: DraftCard[]; ms?: number }
  | { type: "node_skipped"; nodeId: string; reason?: string }
  // A step this run did not run: what an earlier run left of it, which is
  // what flows into the steps that do run (a run started at a later step).
  | { type: "node_carried"; nodeId: string; artifacts: Artifact[]; reply: string; by?: string }
  | { type: "run_finished"; status: "succeeded" | "failed" | "cancelled"; runId: string };

/* ------------------------------------------------------------- validation */

const FILE_KINDS: PortType[] = ["file", "document", "image", "email_draft"];

export function validatePipeline(
  nodes: PipelineNode[],
  edges: PipelineEdge[],
): { ok: true; order: string[] } | { ok: false; reason: string } {
  if (nodes.length === 0) return { ok: false, reason: "A pipeline needs at least one step." };
  const ids = new Set<string>();
  for (const node of nodes) {
    if (ids.has(node.id)) return { ok: false, reason: `Duplicate node id ${node.id}.` };
    ids.add(node.id);
    const ability = getAbility(node.abilityId);
    if (!ability) return { ok: false, reason: `Unknown ability "${node.abilityId}".` };
    if (ability.future) {
      return { ok: false, reason: `"${ability.title}" is not built yet and cannot run.` };
    }
    // The shape only. Whether that account is still connected is asked
    // when the step runs: accounts come and go without the automation
    // being saved again.
    if (node.account !== undefined && (typeof node.account !== "string" || !STEP_ACCOUNT.test(node.account))) {
      return { ok: false, reason: `Step ${node.id} has an account setting that is not one of the choices.` };
    }
    // Only on a step that uses an account. Anywhere else nothing shows the
    // setting or lets it be cleared, and the step would fail over an
    // account it never touches.
    if (node.account !== undefined && !Object.hasOwn(STEP_GRANT, ability.id)) {
      return { ok: false, reason: `Step ${node.id} is set to an account, and a "${ability.title}" step uses none.` };
    }
    // The same two checks for the app a step is in.
    if (node.app !== undefined && (typeof node.app !== "string" || !STEP_APP.test(node.app))) {
      return { ok: false, reason: `Step ${node.id} has an app setting that is not one of the choices.` };
    }
    if (node.app !== undefined && !APP_NAMING_STEPS.includes(ability.id)) {
      return { ok: false, reason: `Step ${node.id} is set to an app, and a "${ability.title}" step is in none.` };
    }
    // And for the view a step writes out: an id's shape, on the one step
    // that has a view. Whether the app still has it is asked at the run.
    if (node.view !== undefined && (typeof node.view !== "string" || !STEP_APP.test(node.view))) {
      return { ok: false, reason: `Step ${node.id} has a view setting that is not one of the choices.` };
    }
    if (node.view !== undefined && ability.id !== APP_VIEW) {
      return { ok: false, reason: `Step ${node.id} is set to a view, and a "${ability.title}" step shows none.` };
    }
    // And for the model a step is set to: one of the providers, on the
    // one step that has the setting. Whether it holds a key is asked at
    // the run.
    if (node.model !== undefined && !isStepModel(node.model)) {
      return { ok: false, reason: `Step ${node.id} has a model setting that is not one of the choices.` };
    }
    if (node.model !== undefined && ability.id !== MODEL_STEP) {
      return { ok: false, reason: `Step ${node.id} is set to a cloud model, and a "${ability.title}" step is not one that can be.` };
    }
    // And for what becomes of a step's message: one of the choices, on a
    // step that writes mail. Whether it may send is asked at the run.
    if (node.send !== undefined && !isStepSend(node.send)) {
      return { ok: false, reason: `Step ${node.id} has a sending setting that is not one of the choices.` };
    }
    if (node.send !== undefined && ability.specialist !== "mail") {
      return { ok: false, reason: `Step ${node.id} is set to send or to tell you about a message, and a "${ability.title}" step writes none.` };
    }
    // And for a message's subject: one line, on a step that writes mail.
    if (node.subject !== undefined && (typeof node.subject !== "string" || /[\r\n]/.test(node.subject) || node.subject.length > SUBJECT_CHARS)) {
      return { ok: false, reason: `Step ${node.id} has a subject that is not one line of ${SUBJECT_CHARS} characters at most.` };
    }
    if (node.subject !== undefined && ability.specialist !== "mail") {
      return { ok: false, reason: `Step ${node.id} has a subject, and a "${ability.title}" step writes no message.` };
    }
    // And for an app on this computer and its scripts: the shape here,
    // whether they were tried when the step runs. Anywhere but on that
    // step they are refused, not ignored: a script on a step that does not
    // run one is text nobody would see and nobody could take off.
    if (node.computerApp !== undefined || node.scripts !== undefined) {
      if (ability.id !== COMPUTER_STEP) {
        return { ok: false, reason: `Step ${node.id} carries a script, and a "${ability.title}" step runs none.` };
      }
      const issue = (node.computerApp !== undefined ? computerAppIssue(node.computerApp) : null) ?? (node.scripts !== undefined ? computerScriptsIssue(node.scripts) : null);
      if (issue) return { ok: false, reason: `Step ${node.id} cannot be kept as it is. ${issue}` };
    }
  }
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      return { ok: false, reason: "An edge references a node that does not exist." };
    }
    if (edge.from === edge.to) return { ok: false, reason: "A step cannot feed itself." };
    const key = `${edge.from}->${edge.to}`;
    if (seen.has(key)) return { ok: false, reason: "Duplicate edge." };
    seen.add(key);
    // The port rule: something the upstream produces must be something the
    // downstream accepts. This is the compile-time face of "results match
    // expectations" -- a chain that cannot typecheck never gets to surprise
    // anyone at run time.
    const from = getAbility(nodes.find((n) => n.id === edge.from)!.abilityId)!;
    const to = getAbility(nodes.find((n) => n.id === edge.to)!.abilityId)!;
    if (!from.outputs.some((p) => to.inputs.includes(p))) {
      return {
        ok: false,
        reason: `"${from.title}" produces ${from.outputs.join("/")}, which "${to.title}" does not accept.`,
      };
    }
  }

  // Kahn's: the order is the executor's schedule, and a leftover node is a
  // cycle -- refused, because a cycle can only mean the composer or the
  // canvas produced something no schedule satisfies.
  const indegree = new Map<string, number>([...ids].map((id) => [id, 0]));
  for (const e of edges) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const queue = [...ids].filter((id) => indegree.get(id) === 0);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of edges) {
      if (e.from !== id) continue;
      const left = (indegree.get(e.to) ?? 1) - 1;
      indegree.set(e.to, left);
      if (left === 0) queue.push(e.to);
    }
  }
  if (order.length !== ids.size) return { ok: false, reason: "The steps form a loop." };
  return { ok: true, order };
}

/* ------------------------------------------------------------------- crud */

interface PipelineRow {
  id: string;
  name: string;
  description: string;
  graph: string;
  created_at: number;
  last_run_at: number | null;
}

function hydrate(row: PipelineRow): Pipeline {
  const graph = JSON.parse(row.graph) as { nodes: PipelineNode[]; edges: PipelineEdge[] };
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    nodes: graph.nodes ?? [],
    edges: graph.edges ?? [],
    createdAt: row.created_at,
    lastRunAt: row.last_run_at,
  };
}

export function listPipelines(): Pipeline[] {
  const rows = getDb()
    .prepare(`SELECT * FROM pipelines ORDER BY created_at DESC`)
    .all() as PipelineRow[];
  return rows.map(hydrate);
}

export function getPipeline(id: string): Pipeline | null {
  const row = getDb().prepare(`SELECT * FROM pipelines WHERE id = ?`).get(id) as
    | PipelineRow
    | undefined;
  return row ? hydrate(row) : null;
}

export function savePipeline(input: {
  id?: string;
  name: string;
  description?: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}): Pipeline {
  const name = input.name?.trim();
  if (!name) throw new Error("A pipeline needs a name.");
  const valid = validatePipeline(input.nodes, input.edges);
  if (!valid.ok) throw new Error(valid.reason);
  const unnamed = subjectMissing(input.nodes);
  if (unnamed) throw new Error(unnamed);

  const db = getDb();
  const graph = JSON.stringify({ nodes: input.nodes, edges: input.edges });
  if (input.id) {
    const existing = getPipeline(input.id);
    if (!existing) throw new Error(`No pipeline with id ${input.id}.`);
    // An app's automation stays in its app (the two kinds, above).
    const outside = scopeIssue(automationOwner(input.id), input.nodes);
    if (outside) throw new Error(outside);
    // Renaming onto another pipeline's name would leave two rows answering
    // to one name, and every by-name consumer resolves first-match.
    const collision = listPipelines().find((p) => p.name === name && p.id !== input.id);
    if (collision) throw new Error(`A pipeline named "${name}" already exists.`);
    // tasks.pipeline stores the NAME, so a rename must cascade or every
    // schedule pointing here rots silently until 3am. CLI-authored tasks
    // cascade too -- they reference by the same name. The SQL lives here
    // rather than in tasks.ts because tasks.ts already imports this module.
    db.transaction(() => {
      db.prepare(`UPDATE pipelines SET name = ?, description = ?, graph = ? WHERE id = ?`).run(
        name,
        input.description?.trim() ?? existing.description,
        graph,
        input.id,
      );
      if (existing.name !== name) {
        db.prepare(`UPDATE tasks SET pipeline = ? WHERE pipeline = ?`).run(name, existing.name);
      }
    })();
    return getPipeline(input.id)!;
  }
  // No id but a name that already exists: the user means THAT pipeline.
  // Blind inserts multiplied rows on every re-save, and every by-name
  // consumer (run_pipeline, scheduled tasks) resolves first-match, so
  // duplicates make "run X" ambiguous. Same name, same pipeline -- the
  // shadowing rule skills and examples already follow.
  const sameName = listPipelines().find((p) => p.name === name);
  if (sameName) return savePipeline({ ...input, id: sameName.id });

  const id = randomUUID();
  db.prepare(
    `INSERT INTO pipelines (id, name, description, graph, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, name, input.description?.trim() ?? "", graph, Date.now());
  return getPipeline(id)!;
}

/**
 * Re-parents a draft run onto a just-saved pipeline, so "run it, see it
 * work, then save it" produces a pipeline that is already vouched -- the
 * green run the user watched IS the proof, and demanding a second identical
 * run to earn trust would be ritual. Only orphan runs can be adopted: a run
 * already belonging to a saved pipeline is history, not a transferable
 * credential.
 */
export function adoptRun(runId: string, pipelineId: string): boolean {
  return (
    getDb()
      .prepare(
        `UPDATE pipeline_runs SET pipeline_id = ?
         WHERE id = ? AND pipeline_id NOT IN (SELECT id FROM pipelines)`,
      )
      .run(pipelineId, runId).changes > 0
  );
}

export interface PipelineRunRecord {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  status: string;
  /** Who started it (RUN_STARTERS), or null for a run from before that
   *  was kept. */
  startedBy: RunStarter | null;
  /** The step it was started at, when that was not the first. */
  from: string | null;
  nodeResults: NodeResult[];
}

/** A waiting message as its card is drawn. */
export type DraftCard = ReturnType<typeof draftView>;

/**
 * The execution log: what each step actually replied and produced, straight
 * from the run row the executor wrote. Without this a run's only trace was
 * the status rings — "it worked" with no way to read WHAT worked.
 */
export function listRuns(pipelineId: string, limit = 10): PipelineRunRecord[] {
  const rows = getDb()
    .prepare(
      `SELECT id, started_at AS startedAt, finished_at AS finishedAt, status, started_by AS startedBy, from_node AS fromNode, node_results
       FROM pipeline_runs WHERE pipeline_id = ? ORDER BY started_at DESC LIMIT ?`,
    )
    .all(pipelineId, limit) as Array<Record<string, unknown> & { node_results: string }>;
  return rows.map((r) => {
    let nodeResults: NodeResult[] = [];
    try {
      nodeResults = JSON.parse(r.node_results);
    } catch {
      // A malformed row loses its detail, never the listing.
    }
    return {
      id: r.id as string,
      startedAt: r.startedAt as number,
      finishedAt: (r.finishedAt as number) ?? null,
      status: r.status as string,
      startedBy: (RUN_STARTERS as readonly string[]).includes(r.startedBy as string) ? (r.startedBy as RunStarter) : null,
      from: typeof r.fromNode === "string" ? r.fromNode : null,
      nodeResults,
    };
  });
}

/**
 * Past runs as the window's run panel draws them: each step's waiting
 * messages as cards, read from the outbox now.
 *
 * A run keeps only the ids. What a card shows is the stored message as it
 * stands today (sent since, changed, discarded), and one that is gone is
 * left out: a card drawn from what the run remembered would offer to send
 * a message that no longer exists.
 */
export function runsShown(pipelineId: string, limit = 10): Array<Omit<PipelineRunRecord, "nodeResults"> & { nodeResults: Array<Omit<NodeResult, "messages"> & { messages?: DraftCard[] }> }> {
  return listRuns(pipelineId, limit).map((run) => ({
    ...run,
    nodeResults: run.nodeResults.map(({ messages, ...rest }) => {
      const cards = (Array.isArray(messages) ? messages : [])
        .map((id) => (typeof id === "string" ? getDraft(id) : null))
        .filter((d): d is NonNullable<typeof d> => d !== null)
        .map(draftView);
      return cards.length > 0 ? { ...rest, messages: cards } : rest;
    }),
  }));
}

/**
 * Exports a vouched pipeline as a skill: the discoverability layer.
 *
 * The skill catalogue rides every prompt, so after this a natural-language
 * ask ("give me my news brief") finds the flow without the user naming it --
 * the skill's body triggers run_pipeline with the exact saved name, and
 * carries the step outline as context. Vouching is the same rule as
 * run_pipeline itself: only a pipeline reality has tested may teach agents
 * to reach for it. Never overwrites: a skill is the user's document once it
 * exists, and an export must not silently replace their edits.
 */
export function exportPipelineSkill(pipelineId: string): { name: string; dir: string } {
  const pipeline = getPipeline(pipelineId);
  if (!pipeline) throw new Error(`No pipeline with id ${pipelineId}.`);
  if (!hasSuccessfulRun(pipelineId)) {
    throw new Error("Run it successfully once first — a skill points agents at a flow that works.");
  }

  const slug = pipeline.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    throw new Error(`"${pipeline.name}" does not reduce to a usable skill name.`);
  }

  const dir = join(skillsDir(), slug);
  if (existsSync(dir)) {
    throw new Error(`A skill named "${slug}" already exists — it will not be overwritten.`);
  }

  const valid = validatePipeline(pipeline.nodes, pipeline.edges);
  const order = valid.ok ? valid.order : pipeline.nodes.map((n) => n.id);
  const steps = order
    .map((id, i) => {
      const node = pipeline.nodes.find((n) => n.id === id)!;
      const title = getAbility(node.abilityId)?.title ?? node.abilityId;
      const firstLine = node.prompt.split("\n")[0]!.slice(0, 100);
      return `${i + 1}. ${title}${firstLine ? ` — ${firstLine}` : ""}`;
    })
    .join("\n");

  const purpose = pipeline.description || pipeline.name;
  // The gates line says what is true of these steps: a step in an app on
  // this computer asks nobody, because a person tried its scripts and
  // allows tried scripts to run on their own.
  const runsScripts = pipeline.nodes.some((n) => n.abilityId === COMPUTER_STEP);
  const gates = runsScripts
    ? `- A step in an app on this computer runs scripts the user tried, exactly as
  they were tried, and only while the user lets safe scripts run on their own.
  Every other step runs under its own approval gates (a written email waits for
  the person to send it, desktop actions still propose plans), so triggering
  this is safe to do directly.`
    : `- Every step runs under its own approval gates (a written email waits for the person to send it, desktop
  actions still propose plans), so triggering this is safe to do directly.`;
  const body = `---
name: ${slug}
description: >-
  Runs the saved pipeline "${pipeline.name}". Use when the user wants
  ${purpose.replace(/\s+/g, " ").slice(0, 160)}.
---

# ${slug}

Call the \`run_pipeline\` tool with \`name: "${pipeline.name}"\` — the exact
name, verbatim. The pipeline runs each step itself; do not perform the steps
by hand.

## What it does

${steps}

## Rules

${gates}
- If run_pipeline answers that no pipeline has that name, it was renamed or
  deleted. Tell the user and stop — its refusal lists what IS available.
`;

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), body);
  return { name: slug, dir };
}

export function deletePipeline(id: string): void {
  const db = getDb();
  // Read the row before deleting: tasks reference the pipeline by NAME, and
  // a schedule is meaningless without its flow, so linked tasks go with it
  // (their task_runs follow via FK cascade).
  const existing = getPipeline(id);
  db.transaction(() => {
    db.prepare(`DELETE FROM pipelines WHERE id = ?`).run(id);
    db.prepare(`DELETE FROM pipeline_runs WHERE pipeline_id = ?`).run(id);
    if (existing) db.prepare(`DELETE FROM tasks WHERE pipeline = ?`).run(existing.name);
  })();
}

/* --------------------------------------------------------------- examples */

export interface PipelineExample {
  name: string;
  prompt: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}

function userExamplesDir(): string {
  return join(config.dataDir, "pipelines", "examples");
}

/** Whether this pipeline has ever finished a run with every step green.
 *  The vouching rule for everything a pipeline is trusted with beyond its
 *  own canvas: teaching the composer, being runnable by an agent. Same
 *  reasoning as recipe promotion -- a graph that never worked would be
 *  imitated verbatim forever. */
export function hasSuccessfulRun(pipelineId: string): boolean {
  const row = getDb()
    // A run started at a later step is not the automation having worked:
    // the steps before it were not run, and may have been changed since
    // the run their results came from. What vouches for an automation (a
    // schedule, run_pipeline, an example for the composer) is a whole run.
    .prepare(`SELECT 1 FROM pipeline_runs WHERE pipeline_id = ? AND status = 'succeeded' AND from_node IS NULL LIMIT 1`)
    .get(pipelineId);
  return row !== undefined;
}

/**
 * The composer's few-shot library. Shipped examples are the quality floor;
 * on top of them, **the user's own saved pipelines teach the composer --
 * but only after a successful run**. There is no user-facing "example"
 * concept: saving a flow and having it work is what makes Enio better at
 * composing the next one, with nothing to manage. Iterated shipped → user
 * files → saved pipelines into a Map, so later shadows earlier by name (the
 * skills rule). Examples are guidance the composer adapts, never scripts it
 * replays.
 */
export function loadPipelineExamples(): PipelineExample[] {
  const byName = new Map<string, PipelineExample>();
  for (const dir of [join(projectRoot, "examples", "pipelines"), userExamplesDir()]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(dir, entry), "utf8")) as PipelineExample;
        if (parsed.name && parsed.prompt && Array.isArray(parsed.nodes)) {
          byName.set(parsed.name, parsed);
        }
      } catch {
        // One malformed example must not take the library down.
      }
    }
  }
  for (const pipeline of listPipelines()) {
    if (!hasSuccessfulRun(pipeline.id)) continue;
    // Not one with a step in an app on this computer: the composer writes
    // words and never a script, and is not offered that step, so shown one
    // it would copy an ability it cannot use, or the task as another kind
    // of step that does something else.
    if (pipeline.nodes.some((n) => n.abilityId === COMPUTER_STEP)) continue;
    byName.set(pipeline.name, {
      name: pipeline.name,
      // The compose prompt rides in description; a hand-built pipeline falls
      // back to its name, which stems well enough ("ai-news-brief").
      prompt: pipeline.description || pipeline.name,
      // Without the account a step is set to: these become the composer's
      // examples, and an id shown there is an id it can copy.
      // Nor the app a step is in, for the same reason.
      // Nor the model a step is set to: shown there, a provider is
      // something a draft could carry onto a step nobody set.
      nodes: pipeline.nodes.map(({ account: _account, app: _app, view: _view, model: _model, send: _send, subject: _subject, ...node }) => node),
      edges: pipeline.edges,
    });
  }
  return [...byName.values()];
}

export function saveExample(example: PipelineExample): void {
  const slug = example.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) throw new Error("The example needs a name.");
  mkdirSync(userExamplesDir(), { recursive: true });
  writeFileSync(join(userExamplesDir(), `${slug}.json`), JSON.stringify(example, null, 2) + "\n");
}

/** Crude stemming, the lexical-fallback lesson: people rephrase, so
 *  "summarise"/"summarize"/"summary" must collapse or matching finds nothing. */
function stems(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2)
      .map((w) => w.replace(/(ise|ize|ing|ed|es|s)$/, "")),
  );
}

export function nearestExamples(prompt: string, k = 3): PipelineExample[] {
  const want = stems(prompt);
  return loadPipelineExamples()
    .map((example) => {
      const have = stems(example.prompt);
      let overlap = 0;
      for (const w of want) if (have.has(w)) overlap++;
      return { example, overlap };
    })
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, k)
    .map((x) => x.example);
}

/* --------------------------------------------------------------- composer */

export interface ComposeResult {
  ok: boolean;
  nodes?: PipelineNode[];
  edges?: PipelineEdge[];
  reason?: string;
}

/**
 * Prompt -> draft graph, as classification. The menu is the closed list of
 * *available* ability ids; examples are few-shot guidance; the zod enum makes
 * an invented ability a refusal rather than a coercion. The result renders on
 * the canvas for the user to edit -- a bad compose costs a glance.
 */
/** What the composer may pick from, as the lines its instructions list. */
export function composerMenu(ids: string[]): string {
  return ABILITIES.filter((a) => ids.includes(a.id))
    .map((a) => `- ${a.id}: ${a.description}`)
    .join("\n");
}

/** The longest request a composer is shown. */
export const COMPOSE_REQUEST_MAX = 500;

/**
 * A composer's reply read into a graph, or the reason it is not one. One
 * reader for whoever wrote the reply (automation-author.ts is the other
 * caller): the closed list of abilities, the wiring rule and
 * validatePipeline are the same for both.
 *
 * `repair` mends JSON that does not parse. It is for Enio's own model,
 * where a mended reply is the normal path; a reply somebody paid for that
 * does not parse is a failed draft and is not guessed at.
 */
export function readComposed(content: string, ids: string[], opts: { repair: boolean } = { repair: true }): ComposeResult {
  const schema = z.object({
    nodes: z
      .array(
        z.object({
          id: z.string().min(1),
          ability: z.enum(ids as [string, ...string[]]),
          prompt: z.string().min(1),
        }),
      )
      .min(1)
      .max(8),
    edges: z.array(z.object({ from: z.string(), to: z.string() })).default([]),
  });
  try {
    const match = /\{[\s\S]*\}/.exec(content);
    if (!match) return { ok: false, reason: "The composer returned nothing usable." };
    const parsed = schema.safeParse(JSON.parse(opts.repair ? repairJson(match[0]) : match[0]));
    if (!parsed.success) {
      return { ok: false, reason: "The composer named an ability that does not exist." };
    }

    const nodes: PipelineNode[] = parsed.data.nodes.map((n) => ({
      id: n.id,
      abilityId: n.ability,
      prompt: n.prompt,
    }));
    // Invalid edges are dropped rather than failing the compose: a partially
    // wired graph on an editable canvas is still useful, where a refusal is
    // a blank one.
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = parsed.data.edges.filter((e) => {
      if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) return false;
      const from = getAbility(nodes.find((n) => n.id === e.from)!.abilityId)!;
      const to = getAbility(nodes.find((n) => n.id === e.to)!.abilityId)!;
      return from.outputs.some((p) => to.inputs.includes(p));
    });
    const valid = validatePipeline(nodes, edges);
    if (!valid.ok) return { ok: false, reason: valid.reason };
    return { ok: true, nodes, edges };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

/**
 * `examples` is what the composer is shown as few-shot: left out, the
 * nearest of the shipped examples and the automations that have run. It is
 * a parameter so that the same request can be composed with and without an
 * example (scripts/compose-example-bench.mjs): whether a saved automation
 * teaches the composer is a thing to measure, not to assume.
 */
export async function composePipeline(
  prompt: string,
  registry: Registry,
  servers: string[],
  examples?: PipelineExample[],
): Promise<ComposeResult> {
  const want = prompt.trim();
  if (!want) return { ok: false, reason: "Say what the pipeline should do." };

  const ids = composableAbilityIds(registry, servers);
  if (ids.length === 0) return { ok: false, reason: "No abilities are configured yet." };

  const menu = composerMenu(ids);
  const fewShot = (examples ?? nearestExamples(want))
    .map(
      (e) =>
        `Request: ${e.prompt}\n` +
        JSON.stringify({
          nodes: e.nodes.map((n) => ({ id: n.id, ability: n.abilityId, prompt: n.prompt })),
          edges: e.edges,
        }),
    )
    .join("\n\n");

  const messages: Message[] = [
    {
      role: "system",
      content:
        `Break the user's request into steps, each using exactly one ability.\n\n` +
        `Abilities:\n${menu}\n\n` +
        `Reply with ONLY this JSON, nothing else:\n` +
        `{"nodes": [{"id": "n1", "ability": "<ability id>", "prompt": "what this step should do"}], ` +
        `"edges": [{"from": "n1", "to": "n2"}]}\n\n` +
        `Rules:\n` +
        `- Use as few steps as the request needs; one is fine.\n` +
        `- An edge means the later step uses what the earlier one produced.\n` +
        `- Each step's prompt is guidance in plain words, not code.\n\n` +
        (fewShot ? `Examples:\n${fewShot}` : ""),
    },
    { role: "user", content: want.slice(0, COMPOSE_REQUEST_MAX) },
  ];

  try {
    const result = await complete(messages, [], {}, undefined, { temperature: 0 });
    return readComposed(result.content, ids);
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

/**
 * An automation changed by describing the change.
 *
 * The other half of editing one: dragging steps is exact, and "add a step
 * that emails me the result" is one sentence. Nothing is stored: what
 * comes back is a proposal the person sees beside what they have, and
 * takes or leaves.
 *
 * The model does not write the changed automation. It lists EDITS -- edit
 * this step, add one after that step, remove this one -- and the harness
 * applies them to the automation as it stands. The first version asked
 * for the whole revised graph, with a rule to leave unmentioned steps
 * alone, and measured on the 4B that rule held for 7 requests in 12:
 * "search for a chili recipe instead" came back as the search step alone,
 * the document step gone; "remove the search step" renumbered what was
 * left; "use my work account" returned one step out of three. A step the
 * request does not mention now cannot change, because the model never
 * writes it: this is the same move as everywhere else here, a choice
 * from a closed list in place of a generation.
 *
 * Where a step sits on the canvas, its note and the account a person set
 * it to are never the model's to read or write. They stay with a step
 * that keeps its ability; a request about accounts comes back as "no
 * change", and the menu on the step is the only way, as before.
 */
export async function revisePipeline(
  current: { nodes: PipelineNode[]; edges: PipelineEdge[] },
  instruction: string,
  registry: Registry,
  servers: string[],
): Promise<ComposeResult> {
  const want = instruction.trim();
  if (!want) return { ok: false, reason: "Say what to change." };
  if (current.nodes.length === 0) return { ok: false, reason: "There is nothing to change yet." };
  // Whose account a step uses is not something words can set here: the
  // model has no field for it, and asked anyway it wrote "using my work
  // account" into a step's guidance, where it does nothing and reads as
  // done. Said before the model is asked, with where it is set.
  // Only a request to USE an account: "add a step that checks my bank
  // account balance" is about something else and goes to the model.
  if (/\b(?:use|using|switch|from|with|via|through|change|set)\b[^.!?]{0,40}\baccounts?\b/i.test(want)) {
    return {
      ok: false,
      reason:
        "Whose account a step uses cannot be set by asking. It is set on the step: click a mail or calendar step and choose from its Account menu. " +
        "Describe the rest of the change without it.",
    };
  }

  const ids = composableAbilityIds(registry, servers);
  if (ids.length === 0) return { ok: false, reason: "No abilities are configured yet." };
  const menu = ABILITIES.filter((a) => ids.includes(a.id))
    .map((a) => `- ${a.id}: ${a.description}`)
    .join("\n");

  const messages: Message[] = [
    {
      role: "system",
      content:
        `You change an automation by listing edits to its steps. Each step uses exactly one ability.\n\n` +
        `Abilities a new step can use:\n${menu}\n\n` +
        `Reply with ONLY this JSON, nothing else:\n{"changes": [ ... ]}\n\n` +
        `Each change is one of:\n` +
        `{"op": "edit", "id": "<step id>", "prompt": "what the step should do now"}\n` +
        `{"op": "add", "ability": "<ability id>", "prompt": "what the new step should do", "after": "<step id>"}\n` +
        `{"op": "add", "ability": "<ability id>", "prompt": "what the new step should do", "before": "<step id>"}\n` +
        `{"op": "remove", "id": "<step id>"}\n\n` +
        `Rules:\n` +
        `- List only what the request asks for. A step you do not list stays exactly as it is.\n` +
        `- To change what a step does, edit it. Do not remove it and add another.\n` +
        `- A new step goes after the step whose result it uses.\n` +
        `- If the request asks for nothing these changes can do, reply {"changes": []}.\n\n` +
        `Example. Steps: [{"id":"n1","ability":"web-search","prompt":"Find news about solar power"},{"id":"n2","ability":"create-document","prompt":"Write a summary"}]\n` +
        `Request: look for wind power instead, and add the key numbers at the end\n` +
        `{"changes": [{"op": "edit", "id": "n1", "prompt": "Find news about wind power"}, {"op": "add", "ability": "prompt", "prompt": "List the key numbers", "after": "n2"}]}`,
    },
    {
      role: "user",
      content:
        `Steps: ${JSON.stringify(current.nodes.map((n) => ({ id: n.id, ability: n.abilityId, prompt: n.prompt })))}\n` +
        `Request: ${want.slice(0, 500)}`,
    },
  ];

  const stepId = z.enum(current.nodes.map((n) => n.id) as [string, ...string[]]);
  const ability = z.enum(ids as [string, ...string[]]);
  // Where a new step goes may name a step this same list adds ("n3" for
  // the one added a line above): two steps asked for in one request are a
  // chain, and the only ids that could say so do not exist yet. Whether
  // the name is real is asked when the edit is applied.
  const place = z.string().min(1).nullish();
  const change = z.discriminatedUnion("op", [
    z.object({ op: z.literal("edit"), id: stepId, prompt: z.string().min(1).nullish(), ability: ability.nullish() }),
    z.object({ op: z.literal("add"), ability, prompt: z.string().min(1), after: place, before: place }),
    z.object({ op: z.literal("remove"), id: stepId }),
  ]);
  const schema = z.object({ changes: z.array(change).max(12) });

  try {
    const result = await complete(messages, [], {}, undefined, { temperature: 0 });
    const match = /\{[\s\S]*\}/.exec(result.content);
    if (!match) return { ok: false, reason: "The change could not be worked out." };
    const parsed = schema.safeParse(JSON.parse(repairJson(match[0])));
    if (!parsed.success) {
      // Said as what it was: a name that is not on a closed list, or an
      // answer in no shape that can be applied.
      const named = parsed.error.issues.some((i) => /invalid_enum_value|invalid_value|invalid_union/.test(i.code) || ["id", "ability"].includes(String(i.path.at(-1))));
      return {
        ok: false,
        reason: named
          ? "The change named a step or an ability that does not exist."
          : "The change did not come back in a form that can be applied. Try saying it another way.",
      };
    }
    const applied = applyChanges(
      current,
      parsed.data.changes.map((c) =>
        c.op === "edit"
          ? { op: "edit", id: c.id, ...(c.prompt ? { prompt: c.prompt } : {}), ...(c.ability ? { ability: c.ability } : {}) }
          : c.op === "add"
            ? { op: "add", ability: c.ability, prompt: c.prompt, ...(c.after ? { after: c.after } : {}), ...(c.before ? { before: c.before } : {}) }
            : c,
      ),
    );
    if (!applied.ok) return applied;
    if (applied.nodes.length === 0) return { ok: false, reason: "That would remove every step." };
    // Only a change that GROWS it past the composer's size. An automation
    // built by hand may already be longer, and "make step 1 shorter" was
    // refused for that.
    if (applied.nodes.length > 8 && applied.nodes.length > current.nodes.length) {
      return { ok: false, reason: "That would make more than eight steps." };
    }
    const same =
      JSON.stringify(applied.nodes) === JSON.stringify(current.nodes) && JSON.stringify(applied.edges) === JSON.stringify(current.edges);
    if (same) {
      return {
        ok: false,
        reason:
          "That did not come out as a change to these steps. A step's guidance, a step added or a step removed can be asked for; " +
          "whose account a step uses is set on the step itself.",
      };
    }
    const valid = validatePipeline(applied.nodes, applied.edges);
    if (!valid.ok) return { ok: false, reason: valid.reason };
    return { ok: true, nodes: applied.nodes, edges: applied.edges };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}

export type PipelineChange =
  | { op: "edit"; id: string; prompt?: string; ability?: string }
  | { op: "add"; ability: string; prompt: string; after?: string; before?: string }
  | { op: "remove"; id: string };

/**
 * Edits applied to an automation, in order. Pure.
 *
 * A step that no edit names is the same object it was. Wiring follows the
 * step: one added after X takes X's place in front of what X fed, one
 * added before X takes X's place behind what fed X, one added with no
 * place goes after the last step, and a removed step's neighbours are
 * joined across the gap. A connection is made only where the earlier
 * step produces something the later one takes (the rule a hand-drawn
 * connection is held to), so a step that fits nowhere is left unwired
 * for the person to wire, not wired wrongly.
 */
export function applyChanges(
  current: { nodes: PipelineNode[]; edges: PipelineEdge[] },
  changes: PipelineChange[],
): { ok: true; nodes: PipelineNode[]; edges: PipelineEdge[] } | { ok: false; reason: string } {
  let nodes = [...current.nodes];
  let edges = current.edges.map((e) => ({ ...e }));
  const fits = (from: string, to: string) => {
    const a = getAbility(nodes.find((n) => n.id === from)?.abilityId ?? "");
    const b = getAbility(nodes.find((n) => n.id === to)?.abilityId ?? "");
    return Boolean(a && b && from !== to && a.outputs.some((p) => b.inputs.includes(p)));
  };
  const link = (from: string, to: string) => {
    if (fits(from, to) && !edges.some((e) => e.from === from && e.to === to)) edges.push({ from, to });
  };
  const freshId = () => {
    for (let k = nodes.length + 1; ; k++) if (!nodes.some((n) => n.id === `n${k}`)) return `n${k}`;
  };
  // The last step this list put after each step. Two steps both asked for
  // "after n2" are wanted in the order they were asked for: the second
  // goes behind the first. Placed one by one behind n2 itself they came
  // out reversed, or as a fork when their types did not chain.
  const tail = new Map<string, string>();

  for (const change of changes) {
    if (change.op === "edit") {
      const at = nodes.findIndex((n) => n.id === change.id);
      // Named a step an earlier edit in this list removed: nothing to do.
      if (at === -1) continue;
      const was = nodes[at]!;
      const abilityId = change.ability ?? was.abilityId;
      if (!getAbility(abilityId)) return { ok: false, reason: `Unknown ability "${abilityId}".` };
      if (abilityId === was.abilityId && (change.prompt === undefined || change.prompt === was.prompt)) continue;
      const next: PipelineNode = { ...was, abilityId, prompt: change.prompt ?? was.prompt };
      // Another ability is another step in the same place: the account it
      // was set to belonged to what it used to do.
      if (abilityId !== was.abilityId) {
        delete next.account;
        delete next.app;
        delete next.view;
        delete next.model;
        delete next.send;
        delete next.subject;
        delete next.computerApp;
        delete next.scripts;
      }
      // A step in an app on this computer asked for something else in
      // words: its scripts were written for the words it had, and kept they
      // would go on doing that under a sentence that says otherwise. The
      // step is written and tried again in the editor.
      if (abilityId === COMPUTER_STEP && next.prompt !== was.prompt) delete next.scripts;
      nodes = nodes.map((n, i) => (i === at ? next : n));
      edges = edges.filter((e) => (e.from !== was.id && e.to !== was.id) || fits(e.from, e.to));
    } else if (change.op === "remove") {
      if (!nodes.some((n) => n.id === change.id)) continue;
      const before = edges.filter((e) => e.to === change.id).map((e) => e.from);
      const after = edges.filter((e) => e.from === change.id).map((e) => e.to);
      nodes = nodes.filter((n) => n.id !== change.id);
      edges = edges.filter((e) => e.from !== change.id && e.to !== change.id);
      for (const from of before) for (const to of after) link(from, to);
    } else {
      if (!getAbility(change.ability)) return { ok: false, reason: `Unknown ability "${change.ability}".` };
      const id = freshId();
      const step: PipelineNode = { id, abilityId: change.ability, prompt: change.prompt };
      const names = (id: string | undefined) => (id && nodes.some((n) => n.id === id) ? id : null);
      // A place that names no step, here or added above, is not guessed at.
      for (const where of [change.before, change.after]) {
        if (where && !names(where)) return { ok: false, reason: `The change put a step next to "${where}", which is not a step here.` };
      }
      const anchorBefore = names(change.before);
      const asked = anchorBefore ? null : names(change.after);
      const anchorAfter = asked ? (tail.get(asked) ?? asked) : null;
      if (anchorBefore) {
        const feeders = edges.filter((e) => e.to === anchorBefore).map((e) => e.from);
        nodes.splice(nodes.findIndex((n) => n.id === anchorBefore), 0, step);
        // Take the anchor's place behind what fed it, where that fits.
        for (const from of feeders) {
          if (fits(from, id) && fits(id, anchorBefore)) edges = edges.filter((e) => !(e.from === from && e.to === anchorBefore));
          link(from, id);
        }
        link(id, anchorBefore);
      } else {
        // After a named step, or after the last one when none is named.
        const last = anchorAfter ?? nodes.filter((n) => !edges.some((e) => e.from === n.id)).at(-1)?.id ?? nodes.at(-1)?.id ?? null;
        const fed = last ? edges.filter((e) => e.from === last).map((e) => e.to) : [];
        nodes.splice(last ? nodes.findIndex((n) => n.id === last) + 1 : nodes.length, 0, step);
        if (last) {
          for (const to of fed) {
            if (fits(last, id) && fits(id, to)) edges = edges.filter((e) => !(e.from === last && e.to === to));
            link(id, to);
          }
          link(last, id);
        }
        if (asked) tail.set(asked, id);
      }
    }
  }
  return { ok: true, nodes, edges };
}

/* -------------------------------------------------------------- artifacts */

/**
 * Recover artifacts from what tools actually said -- the sources.ts pattern.
 * Artifact locations exist nowhere else today; these regexes are pinned by
 * verbatim-string tests so a reworded tool message fails loudly here instead
 * of silently dropping a pipeline's hand-off.
 */

/** Paths the fs tools can re-resolve: workspace-absolute becomes relative;
 *  anything already relative is passed through untouched. */
function addressablePath(path: string): string {
  if (!isAbsolute(path)) return path;
  const rel = relative(config.workspace, path);
  return rel.startsWith("..") ? path : rel;
}

/* --------------------------------------------------------------- executor */

const running = new Set<string>();
const stopRequested = new Set<string>();

export function pipelineIsRunning(id: string): boolean {
  return running.has(id);
}

/**
 * Asks a running pipeline to stop; returns false when nothing is running.
 * The stop lands at the next safe boundary: the in-flight node's model
 * stream is aborted and the node fails with "Stopped by the user.", every
 * node after it is skipped, and the run is recorded as cancelled -- which,
 * like failed, never vouches the pipeline.
 */
export function stopPipeline(id: string): boolean {
  if (!running.has(id)) return false;
  stopRequested.add(id);
  return true;
}

/** True while any pipeline run is executing nodes. The run_pipeline tool
 *  refuses while set: a pipeline step starting another pipeline is the
 *  compounding hand-off the one-hop invariant exists to prevent, wearing a
 *  different hat. */
let inPipelineRun = false;

/**
 * The MCP servers an ability's node turns may use: the ability's declared
 * requiredServer, prefix-matched against what is actually connected -- the
 * same rule abilityAvailability applies. An ability without a declaration
 * inherits nothing, so an ordinary node's tool set is exactly its
 * specialist's.
 */
function abilityServers(ability: { requiredServer?: string }, registry: Registry): string[] {
  if (!ability.requiredServer) return [];
  const prefix = ability.requiredServer.toLowerCase();
  return [
    ...new Set(
      registry.all
        .map((t) => t.server)
        .filter((s): s is string => !!s && s.toLowerCase().startsWith(prefix)),
    ),
  ];
}

/**
 * Harness tokens a step's prompt may carry. A closed list — one token —
 * expanded from memory at run time, so an automation can be about what
 * the person asked and nobody could answer without the model composing
 * that list itself.
 */
export function expandPromptTokens(prompt: string): string {
  if (!prompt.includes("{{gaps}}")) return prompt;
  const gaps = openGaps(3);
  const list =
    gaps.length === 0
      ? "(there are no open gaps right now)"
      : gaps.map((g, i) => `${i + 1}. ${g.question.replace(/\s+/g, " ")} (asked ${g.count} time${g.count === 1 ? "" : "s"})`).join("\n");
  return prompt.split("{{gaps}}").join(list);
}

/* -------------------------------------------------------------- step work */

/** Every agent a step's template may address. */
/**
 * What a step's reply ends on when links were taken out of it. The
 * harness's sentence, under the reply: it flows on with it, so the step
 * after is told as the person is. Nobody reads a step as it is written,
 * and its reply is what gets mailed, saved or notified.
 */
export const linksLeftOut = (n: number): string =>
  n === 1
    ? "[A link was left out of this reply. Nothing this step was given holds it, so it was a guess.]"
    : `[${n} links were left out of this reply. Nothing this step was given holds them, so they were guesses.]`;

/**
 * What a Summarize step's reply ends on when it states something the
 * step was not given (notInMaterial in grounding.ts). Named and left in:
 * the check can be wrong about a total added up or a name spelt another
 * way, and it flows on, so the step after and the person are told alike.
 */
export const notGivenLine = (items: string[]): string => {
  const shown = items.slice(0, 8).join(", ");
  const more = items.length > 8 ? `, and ${items.length - 8} more` : "";
  return items.length === 1
    ? `[Not in anything this step was given: ${shown}. It was left in and may be made up, so check it before relying on this.]`
    : `[Not in anything this step was given: ${shown}${more}. They were left in and may be made up, so check them before relying on this.]`;
};

/**
 * What a Search memory step looks for: its own words, without the words
 * that only say to look. A closed list of openings; anything else is
 * looked for whole.
 */
export function memoryQuery(said: string): string {
  return said
    .trim()
    .replace(/^(?:please\s+)?(?:search|look|check)\s+(?:in\s+|through\s+)?(?:my\s+|your\s+|the\s+|enio['’]?s\s+)?memory\s+for(?:\s+|$)/i, "")
    .replace(/^(?:please\s+)?(?:recall|find\s+in\s+memory)(?:\s+|$)/i, "")
    .replace(/^what\s+do\s+(?:i|you|we)\s+(?:know|remember)\s+about(?:\s+|$)/i, "")
    .replace(/[\s.?!]+$/, "")
    .trim();
}

/** What a Search memory step hands on: the harness's writing-out of what
 *  was found, said to be from memory so the step after does not take a
 *  kept fact for a finding. */
export function memoryAccount(query: string, found: { facts: string[]; conversations: string[] }): string {
  if (found.facts.length === 0 && found.conversations.length === 0) return `Nothing in memory matches "${query}".`;
  const parts = [`From Enio's memory, for "${query}". These were kept earlier and are not new findings.`];
  if (found.facts.length > 0) parts.push(`Kept facts:\n${found.facts.map((f) => `- ${f}`).join("\n")}`);
  if (found.conversations.length > 0) parts.push(`Earlier conversations:\n${found.conversations.map((c) => `- ${c}`).join("\n")}`);
  return parts.join("\n\n");
}

/** A reply with the harness's lines about it under it. */
const withLines = (reply: string, lines: string[]): string => (lines.length > 0 ? `${reply.trimEnd()}\n\n${lines.join("\n\n")}` : reply);

/**
 * A step's reply without the notes the harness put under it (linksLeftOut,
 * notGivenLine). Those are for whoever reads the run and for the step
 * after; in a message somebody else receives they are Enio talking about
 * its own checks, and the owner's first carried briefing ended on one. Read
 * back by the shapes the two functions above write, at the end only, so a
 * change to either's wording is a change here; a test holds them together.
 */
const HARNESS_NOTE =
  /\n\n\[((?:A link was left out of this reply\.|\d+ links were left out of this reply\.|Not in anything this step was given:)[^\n]*)\]\s*$/;
/** A reply and the notes that stood under it, in the order they stood. */
export function splitNotes(reply: string): { reply: string; notes: string[] } {
  let rest = reply;
  const notes: string[] = [];
  for (let found = HARNESS_NOTE.exec(rest); found; found = HARNESS_NOTE.exec(rest)) {
    notes.unshift(found[1]!);
    rest = rest.slice(0, found.index);
  }
  return { reply: rest, notes };
}
export const withoutNotes = (reply: string): string => splitNotes(reply).reply;

/**
 * A reply without the marks the harness left where it took a link out
 * (LINK_LEFT_OUT). In a run the mark says where a link was; in a message
 * for somebody else it is Enio's note again. A line that was only a label
 * for the link ("Link: (link left out)") goes with it; any other line
 * keeps its words. What was left out is still said, beside the message
 * (messageNotes).
 */
export function withoutLinkMarks(reply: string): string {
  if (!reply.includes(LINK_LEFT_OUT)) return reply;
  return reply
    .split("\n")
    .flatMap((line) => {
      if (!line.includes(LINK_LEFT_OUT)) return [line];
      const rest = line.replaceAll(LINK_LEFT_OUT, "").replace(/\[\s*\]|\(\s*\)/g, "");
      // Only a label is left: a list mark, a word or two, a colon.
      const words = rest.replace(/[*_`>#:\-•\s]+/g, " ").trim().split(" ").filter(Boolean);
      return words.length <= 2 && /:\s*[*_]*\s*$/.test(rest.trimEnd()) ? [] : words.length === 0 ? [] : [rest.replace(/[ \t]+$/, "")];
    })
    .join("\n");
}

/**
 * What is kept with a message a mail step wrote, as how it came to say what
 * it says: whether the body is the step before's own words or the model's
 * account of them, and what the harness had noted under what flowed in.
 * The owner asked for the notes to stay out of the message and stay with
 * Enio: "when opening how this message got generated those details would
 * be there". Every sentence is the harness's.
 */
export const CARRIED_NOTE = "The body is what the step before this one said, word for word. Enio's model wrote the subject.";
export const WRITTEN_NOTE = "Enio's model wrote this message from the step's instruction and what the step before it said.";
/** For a message no model touched (a step that only says where to send). */
export const CARRIED_WHOLE_NOTE =
  "No model wrote this message: the body is what the step before this one said, word for word, it goes to the address written on the step, and the subject is the one set on the step, or the automation's name and the day.";
export function messageNotes(incoming: string[], carried: boolean, asides: string[] = [], whole = false): string[] {
  if (incoming.length === 0) return [];
  return [
    whole ? CARRIED_WHOLE_NOTE : carried ? CARRIED_NOTE : WRITTEN_NOTE,
    ...incoming.flatMap((t) => splitNotes(t).notes.map((n) => `Under the step before: ${n}`)),
    // The model's own, and said to be: the one line here a model wrote.
    ...asides.map((n) => `The step before added, and it was left out of the message: "${noteWords(n)}"`),
  ];
}

/** The longest subject a step may be set to. */
export const SUBJECT_CHARS = 200;

/**
 * The subject of a message the harness writes for a step: the one set on
 * the step, or the automation's name and the day.
 *
 * The owner's briefing went out under "Urgent: New Developments in
 * National Security and Public Safety", a subject a model made up from
 * one story, and they asked for "Morning brief or something like that"
 * and whether the step had a subject to set. It has now. With none set
 * the name is the automation's own, which the person chose, and the day
 * is said because a mail client threads a daily message of one subject
 * into a single conversation.
 */
export function stepSubject(set: string | undefined, automation: string, now = new Date()): string {
  const own = (set ?? "").replace(/\s+/g, " ").trim();
  if (own) return own.slice(0, SUBJECT_CHARS);
  const name = automation.replace(/\s+/g, " ").trim();
  const day = now.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  // A canvas never saved is called "(draft)", which is no name.
  const named = name && !/^\(.*\)$/.test(name) ? name.charAt(0).toUpperCase() + name.slice(1) : "From Enio";
  return `${named}, ${day}`.slice(0, SUBJECT_CHARS);
}

/**
 * The step that writes a message and has no subject, as the sentence that
 * refuses it, or null.
 *
 * The owner's word, the hour the Subject box was built: "subject is
 * required". So an automation is not saved, and a canvas is not run from
 * the editor, with a step that writes a message and no subject on it:
 * what a message is called is the person's to say, not a model's and not
 * a default nobody chose. Which steps write one is the executor's own
 * reading (stepWork): a Send email step always, an Email step when its
 * words ask for a message, so an Email step that only reads the mailbox
 * is asked for nothing.
 *
 * Asked where a person saves or runs from the editor, and not in
 * validatePipeline, which also stands in front of every run: an
 * automation saved before this, and a draft run from a conversation's
 * card, have nobody to type one, and still get the subject stepSubject
 * gives. Nothing saved stops running because a rule arrived after it.
 */
export function subjectMissing(nodes: PipelineNode[]): string | null {
  for (const node of nodes) {
    const ability = getAbility(node.abilityId);
    if (!ability || ability.specialist !== "mail") continue;
    if ((node.subject ?? "").trim()) continue;
    const owesMessage = stepWork(ability, stepWords(node.prompt, ability)).some((w) => w.tools.length === 1 && w.tools[0] === "send_email");
    if (owesMessage) {
      return `The "${ability.title}" step writes a message and has no subject. Give it one: the Subject box on the step, or --subject in a terminal.`;
    }
  }
  return null;
}

const ADDRESSABLE = new Set(ABILITIES.map((a) => a.specialist));

/**
 * A step's prompt as what it asks, with the template's address taken off.
 *
 * The editor fills a step in from its template, and most templates open by
 * naming the agent: "@planner ___", "@coder ___", "/ask-bigger-model
 * @coder ___". In a conversation that is parsed off before the turn. A
 * step's prompt reached everything whole, and every reading here is of how
 * the step opens: "@planner Add lunch on Friday" was not an addition, so a
 * step that only read the calendar was finished; "@coder Explain why the
 * test fails" kept the tools that write; "@operator Open Safari" had
 * open_app withheld; "@mail Write Ana a note" owed no message. The Web
 * search step searched for "@researcher" (followup.ts). The bench that
 * measured the steps typed them without the address, which is why it never
 * showed.
 *
 * Only an agent's name and the step's own skill, and only at the start:
 * the agent and the skill are the ability's, handed to the turn by name,
 * so the words say nothing the turn is not told. Anything else that opens
 * with "@" or "/" is the person's and stays. The stored prompt is as
 * typed.
 */
export function stepWords(prompt: string, ability: Ability): string {
  let rest = prompt.trimStart();
  for (;;) {
    const lead = /^([@/])([\w-]+)[,:]?\s+/.exec(rest);
    if (!lead) break;
    const known = lead[1] === "@" ? ADDRESSABLE.has(lead[2]!) : lead[2] === ability.skill;
    if (!known) break;
    rest = rest.slice(lead[0].length);
  }
  return rest.trim() ? rest : prompt;
}

const POLITE = "^\\s*(?:please\\s+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?";

/**
 * A step that asks for something to be put on the calendar or the todos,
 * by how it opens. "Add", "schedule", "book" and "put" say it alone;
 * "create", "make" and "set up" only with the thing named, because a
 * calendar step may also be asked to make a summary of the week. The
 * exclusions are the same verbs meaning something else: "add up the
 * hours", "put together an agenda", "schedule for next week".
 */
export function asksForAddition(text: string): boolean {
  return new RegExp(
    POLITE +
      "(?:add\\b(?!\\s+up\\b)|book\\b|put\\b(?!\\s+together\\b)|schedule\\b(?!\\s+(?:for|of|overview|summary)\\b)" +
      "|(?:create|make|set\\s+up)\\b[^.?!\\n]{0,40}\\b(?:events?|meetings?|appointments?|invites?|todos?|to-dos?|tasks?)\\b)",
    "i",
  ).test(text);
}

/** Words for something in the project: a Code step that names one has to
 *  open, search or run something to have an answer. */
const PROJECT_WORDS =
  /\b(?:projects?|repo(?:sitory)?|codebase|files?|folders?|director(?:y|ies)|tests?|code|scripts?|packages?|functions?|class(?:es)?|modules?|builds?|bugs?|page)\b/i;

/**
 * A Code step that asks only to be told something: it opens with a word for
 * reading or a question, and no word for a change is anywhere in it. Both,
 * so that the doubtful case keeps its tools as before: "check the config
 * and bump the version" opens like a reading and is not one.
 */
export function asksNoChange(text: string): boolean {
  const opens = new RegExp(
    POLITE +
      "(?:run|read|explain|describe|show|list|check|tell|find|search|look|summari[sz]e|review|count|inspect|analy[sz]e|compare|test|what|why|how|which|where|who|when|is|are|does|do|did)\\b",
    "i",
  ).test(text);
  const changes =
    /\b(?:fix|repair|correct|write|rewrite|create|add|change|update|edit|modify|refactor|rename|delete|remove|save|make|build|generate|implement|install|replace|move|convert|append|insert|bump|upgrade|downgrade|patch|apply|format|clean|migrate|set|put|turn|scaffold|initiali[sz]e|commit|undo|revert|restore|merge|split|extract|document|comment|annotate|port|translate|sort|configure|enable|disable|serve|until|so (?:that )?(?:it|they) (?:pass|passes|work|works))\b/i.test(
      text,
    );
  return opens && !changes;
}

/**
 * A Code step that asks for something in the project to be written or
 * changed, by how it opens. Not "write": a Code step asked to write up what
 * it found is answered in its reply.
 */
export function asksForChange(text: string): boolean {
  return new RegExp(
    POLITE + "(?:fix|repair|correct|rewrite|create|add|change|update|edit|modify|refactor|implement|replace|append|insert|bump)\\b",
    "i",
  ).test(text);
}

/** A step that asks for an app to be opened, by how it opens. */
export function asksToOpen(text: string): boolean {
  return new RegExp(POLITE + "(?:open|launch|start|bring\\s+up|pull\\s+up|switch\\s+to|show\\s+me)\\b", "i").test(text);
}

const MAIL_ADDRESS = "[^\\s@<>,;:\"()\\[\\]]+@[^\\s@<>,;:\"()\\[\\]]+\\.[a-z0-9-]+";
const SENT_THING =
  "(?:results?|summary|summaries|briefing|news|output|report|list|text|digest|findings|answer|update|above)";

/**
 * A mail step that says where to send and nothing about what: "send to
 * ana@example.net", "email this to …", "Send an email to …", or the
 * address alone. What such a step sends is what flowed into it, and the
 * harness carries that as the body word for word (TurnOverrides.carry).
 *
 * Left to the model, the body was its own account of what it was handed:
 * a search step's five stories, each with a title, a description and a
 * link, went out as five sentences with no title and no link. Nobody
 * asked for a rewrite; the step said where.
 *
 * Closed and narrow, because a match takes the body out of the model's
 * hands: the whole of the step is the verb, at most a word for what was
 * handed over ("it", "the summary"), and addresses. One word of what to
 * write ("a short note", "the three best", "with the subject …") and it
 * is the model's as before, so a miss costs nothing.
 */
export function saysOnlyWhere(text: string): boolean {
  return new RegExp(
    "^\\s*(?:please\\s+)?(?:(?:send|e-?mail|mail|forward)\\s+)?" +
      `(?:(?:it|this|that|these|those|them|everything|all\\s+of\\s+(?:it|this|that)|(?:the|this|that)\\s+(?:${SENT_THING}\\s+)?${SENT_THING}|an?\\s+(?:e-?mail|message))\\s+)?` +
      "(?:(?:over|on|along)\\s+)?(?:to\\s+)?" +
      `${MAIL_ADDRESS}(?:\\s*(?:,|and|&)\\s*${MAIL_ADDRESS})*` +
      "\\s*[.!]?\\s*$",
    "i",
  ).test(text);
}

/** The work a step of this ability has to do, given what its words ask. */
export function stepWork(ability: Ability, prompt: string): StepWork[] {
  return (ability.work ?? []).filter((w) =>
    w.when === "always"
      ? true
      : w.when === "message"
        ? requestsCompose(prompt)
        : w.when === "addition"
          ? asksForAddition(prompt)
          : w.when === "change"
            ? asksForChange(prompt)
            : w.when === "opening"
              ? asksToOpen(prompt)
              : w.when === "not-opening"
                ? !asksToOpen(prompt)
                : w.when === "told"
                  ? stepTellsApp(prompt)
                  : w.when === "not-told"
                    ? !stepTellsApp(prompt)
                    : asksToAct(prompt) || PROJECT_WORDS.test(prompt),
  );
}

/** The tools a step of this ability is not given, for these words. */
export function stepWithheld(ability: Ability, prompt: string): string[] {
  const entries = ability.withholds ? (Array.isArray(ability.withholds) ? ability.withholds : [ability.withholds]) : [];
  return entries
    .filter((w) =>
      w.when === "always"
        ? true
        : w.when === "no-open-asked"
          ? !asksToOpen(prompt)
          : w.when === "told"
            ? stepTellsApp(prompt)
            : w.when === "not-told"
              ? !stepTellsApp(prompt)
              : asksNoChange(prompt),
    )
    .flatMap((w) => w.tools);
}

/**
 * A tool result that says the tool did not do it. Closed, and prefixes
 * only: executeCall turns a throw into "Error:", and the tools that reach
 * an account or the machine open their refusals with one of the others.
 * "Not stored (already known)" is not one: the fact is there, which is
 * what the step was for.
 */
const TOOL_FAILED =
  /^(?:Error:|Refused:|Could not\b|Not (?:written|added|opened|allowed|saved)\b|Not stored \(too short\)|No (?:connected )?account\b|The connected account was not granted\b|This step is set to an account that cannot\b)/;

/**
 * What a step is told when it is run a second time.
 *
 * A clean second turn, not a correction inside the first: shown its own
 * "would you like to confirm?" and told it was wrong, a model this size
 * answers the correction (the names lesson). The step's words again, and
 * the two facts it lacked: nobody can answer, and which call is the work.
 * It rides on the message as the model sees it (`again`), so the trace
 * holds the step's own words once more and nothing else.
 */
function stepAgain(work: StepWork): string {
  return (
    `(This is one step of an automation, and it has run once already: ${work.undone}. ` +
    `Nobody is here to answer a question or to confirm anything. ` +
    `Call ${work.tools.join(" or ")} now, with what the step says. ` +
    `Only if something the step needs is given nowhere above, say what is missing in one sentence.)`
  );
}

/**
 * A step's report without the offer it ends on.
 *
 * Told not to, the model still closes most reports the way a conversation
 * closes: "Would you like me to draft a response to any of these?", "Let me
 * know if you'd like to adjust anything!". Nobody is there to take the
 * offer up, and the step after this one is handed the reply as its input.
 * Only sentences at the very end, and only ones that open as an offer to
 * the reader: a question that is the report's content stays. Kept to steps
 * that have work to do, whose reply is a report on it; a bare prompt's
 * reply is the product, and a letter may well end on "let me know".
 */
const OFFER =
  /^(?:(?:and |or |so |also |otherwise,? )?(?:if you(?:'d|’d| would)? (?:like|want|need|prefer)|would you like|do you want|shall i|should i|(?:please |just )?let me know|want me to|i can (?:also )?(?:help|draft|check|fetch|look|do|proceed)|i(?:'d|’d| would) be happy to|feel free to|alternatively, i can))\b/i;
export function withoutOffer(reply: string): string {
  const lines = reply.trimEnd().split("\n");
  for (let pass = 0; pass < 2 && lines.length > 0; pass++) {
    const last = lines[lines.length - 1]!;
    const sentences = last.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
    let cut = false;
    while (sentences.length > 0 && OFFER.test(sentences[sentences.length - 1]!.replace(/^[\s*_>-]+/, ""))) {
      sentences.pop();
      cut = true;
    }
    if (!cut) break;
    if (sentences.length > 0) {
      lines[lines.length - 1] = sentences.join(" ");
      break;
    }
    // The whole line was the offer: it goes, with the blank lines above it.
    lines.pop();
    while (lines.length > 0 && !lines[lines.length - 1]!.trim()) lines.pop();
  }
  const kept = lines.join("\n").trimEnd();
  return kept || reply;
}

/** Where a run starts, when it is not at the beginning: a step, and the
 *  earlier run whose results stand in for the steps before it. */
export type RunFrom = { nodeId: string; runId?: string };

/** A caller's `from`, held to its shape: a step's id and a run's. */
export function runFromOf(value: unknown): RunFrom | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { nodeId, runId } = value as Record<string, unknown>;
  if (typeof nodeId !== "string" || nodeId.length === 0 || nodeId.length > 100) return null;
  if (runId !== undefined && runId !== null && !(typeof runId === "string" && /^[0-9a-f-]{8,64}$/i.test(runId))) return null;
  return typeof runId === "string" ? { nodeId, runId } : { nodeId };
}

/**
 * A run that starts at one step: which steps run, and what the steps
 * before them left.
 *
 * The owner asked to run an automation from the step they were pointing
 * at: a search that took a minute and came back right should not be made
 * again to try a change to the step after it. The step named and every
 * step downstream of it run. The others do not, and where one of them
 * feeds a step that runs, its result is the one the named earlier run
 * recorded for it, read here from the agent's own record of that run and
 * never from the request: a result holds the paths of files a step reads.
 *
 * Refused before anything runs when a step that feeds one of these has no
 * finished result in that run: a step whose input never arrived writes
 * from nothing, which is what the run loop refuses a step after a failed
 * one for. Steps that are neither run nor carried are left out of the run
 * altogether: they are not failures of it.
 */
export function startingAt(
  pipeline: Pipeline,
  from: RunFrom,
): { ok: true; only: Set<string>; carried: Map<string, NodeResult> } | { ok: false; reason: string } {
  if (!pipeline.nodes.some((n) => n.id === from.nodeId)) return { ok: false, reason: "The step to start from is not in this automation." };
  const only = new Set<string>([from.nodeId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of pipeline.edges) {
      if (only.has(e.from) && !only.has(e.to)) {
        only.add(e.to);
        grew = true;
      }
    }
  }
  const feeds = [...new Set(pipeline.edges.filter((e) => only.has(e.to) && !only.has(e.from)).map((e) => e.from))];
  const carried = new Map<string, NodeResult>();
  if (from.runId) {
    const row = getDb().prepare(`SELECT pipeline_id AS pipelineId, status, node_results AS results FROM pipeline_runs WHERE id = ?`).get(from.runId) as
      | { pipelineId: string; status: string; results: string }
      | undefined;
    if (!row) return { ok: false, reason: "The earlier run this would start from is not kept. Run the whole automation once." };
    if (row.status === "running") return { ok: false, reason: "The earlier run has not ended yet." };
    // A saved automation starts from a run of its own. A canvas that was
    // never saved has a new id at every run, so there the run is whichever
    // one the canvas showed.
    if (row.pipelineId !== pipeline.id && getPipeline(pipeline.id)) return { ok: false, reason: "That run was another automation's. Run this one once." };
    let old: unknown = [];
    try {
      old = JSON.parse(row.results);
    } catch {
      old = [];
    }
    for (const r of Array.isArray(old) ? old : []) {
      if (!r || typeof r !== "object") continue;
      const was = r as Partial<NodeResult>;
      if (typeof was.nodeId !== "string" || only.has(was.nodeId) || was.status !== "finished" || typeof was.reply !== "string") continue;
      if (!pipeline.nodes.some((n) => n.id === was.nodeId)) continue;
      carried.set(was.nodeId, {
        nodeId: was.nodeId,
        status: "finished",
        reply: was.reply,
        artifacts: Array.isArray(was.artifacts) ? was.artifacts.filter((a) => a && typeof a === "object" && typeof (a as Artifact).type === "string") : [],
        sources: Array.isArray(was.sources) ? was.sources.filter((s): s is string => typeof s === "string") : [],
        ...(typeof was.by === "string" ? { by: was.by } : {}),
        carried: true,
      });
    }
  }
  const missing = feeds.find((id) => !carried.has(id));
  if (missing) {
    const node = pipeline.nodes.find((n) => n.id === missing)!;
    const title = getAbility(node.abilityId)?.title ?? "A step";
    return {
      ok: false,
      reason: `The "${title}" step before this one has no output from the last run to start from. Run the whole automation once, or start from that step.`,
    };
  }
  return { ok: true, only, carried };
}

/** A plan written inside a run, said as the step's failure. */
const PLAN_IN_STEP =
  "This step wrote a plan for this computer, and a plan runs only after you approve it. " +
  "An automation has nowhere to ask, so nothing ran and the plan was discarded. " +
  "A script you saved and marked safe to run on its own does run from a step: " +
  "ask for this in a conversation, run it there, and save it.";

export async function runPipeline(
  pipeline: Pipeline,
  registry: Registry,
  emit: (event: RunEvent) => void,
  /** The conversation this run was started from, when it was (a plan run
   *  in a thread): its session is then that conversation's, not one of its
   *  own in History. */
  parentSession: string | null = null,
  /** Who started it, said by the caller: the executor cannot tell a press
   *  in the window from a schedule. */
  by: RunStarter | null = null,
  /** Start at one step, with what an earlier run left of the steps before
   *  it (startingAt). Null runs the whole automation. */
  from: RunFrom | null = null,
): Promise<{ runId: string; status: "succeeded" | "failed" | "cancelled" }> {
  const valid = validatePipeline(pipeline.nodes, pipeline.edges);
  if (!valid.ok) throw new Error(valid.reason);
  const start = from ? startingAt(pipeline, from) : null;
  if (start && !start.ok) throw new Error(start.reason);
  // Whose it is decides what its steps may reach, and is asked now, not
  // read off what was true when it was saved (the two kinds, above).
  const owner = automationOwner(pipeline.id);
  const outside = scopeIssue(owner, pipeline.nodes);
  if (outside) throw new Error(outside);
  if (running.has(pipeline.id)) throw new Error("This pipeline is already running.");
  running.add(pipeline.id);
  inPipelineRun = true;

  const runId = randomUUID();
  const db = getDb();
  db.prepare(
    `INSERT INTO pipeline_runs (id, pipeline_id, started_at, status, started_by, from_node) VALUES (?, ?, ?, 'running', ?, ?)`,
  ).run(runId, pipeline.id, Date.now(), by && RUN_STARTERS.includes(by) ? by : null, start?.ok ? from!.nodeId : null);
  emit({ type: "run_started", runId, pipelineId: pipeline.id, ...(start?.ok ? { from: from!.nodeId } : {}) });

  // One session for the whole run: every node's turn lands in the ordinary
  // trace tables, so a pipeline is inspectable exactly like a conversation.
  // It is the run's working room and nobody's conversation, so it is marked
  // as one whoever started it: History lists what a person said to Enio,
  // and a run from the editor or a schedule was a line there every time.
  const sessionId = startSession(parentSession ?? RUN_SESSION);
  setMemorySession(sessionId);
  setPlanSession(sessionId);
  setBrowseSession(sessionId);
  setConversationSession(sessionId);

  const results = new Map<string, NodeResult>();
  const skills = loadSkills().skills;
  let wasStopped = false;

  // Everything the run's steps create is one asset, credited to the run:
  // the conversation that asked for the plan, or the automation by name.
  // Held across the steps, so a document written in step two sits with the
  // screenshot taken in step one rather than each in a folder of its own.
  beginAssetRun({
    request: pipeline.description || (pipeline.name === "(draft)" ? "" : `The "${pipeline.name}" automation`),
    source: parentSession ? "plan" : "automation",
    automation: pipeline.name === "(draft)" ? undefined : pipeline.name,
    conversationId: parentSession,
  });

  /**
   * The messages a step left waiting, read from the outbox when the step
   * ends: still pending, written by this step (or by a step of the app it
   * ran, whose key is this step's with theirs after it), since it began.
   *
   * Read at the end and not collected as the tool is called: a message
   * the model wrote twice replaces its first, and the first is then not
   * waiting. Filed where the turn filed them, which is the conversation
   * for a run started from one. Never the step's failure: a run that
   * cannot list its messages still ran.
   */
  const waitingFrom = (nodeId: string, since: number): Draft[] => {
    try {
      return listDrafts({ status: "pending", sessionId: parentSession ?? sessionId }).filter((d) => {
        const key = d.origin?.key ?? "";
        return d.origin?.kind === "automation" && (key === nodeId || key.startsWith(`${nodeId}:`)) && d.createdAt >= since;
      });
    } catch {
      return [];
    }
  };

  /** What one step came to. */
  type Ran = { reply: string; artifacts: Artifact[]; sources: string[]; wrote?: Wrote; by?: string; asides?: string[] };

  /**
   * One step, run: its turn, the judging of its work, and the row it wrote
   * when it wrote one. Thrown out of with the reason when the step failed.
   * A function, because a step is run from two places: the loop below, and
   * a step that runs what an app does (runWhatAppDoes), whose steps are
   * that app's own and are run under that app as their owner. `emitAs` is
   * the step the window is told about, which for those is the outer one.
   */
  const runNode = async (
    node: PipelineNode,
    ability: Ability,
    owner: Owner | null,
    emitAs: string,
    stepKey: string,
    incomingText: string[],
    incomingFiles: string[],
    upstreamSources: string[],
    incomingAsides: string[] = [],
  ): Promise<Ran> => {
    const nodeId = emitAs;
    // What the step asks, without the template's "@agent" (stepWords):
    // what the model is given and what every reading below reads.
    const said = stepWords(node.prompt, ability);
    const input =
      expandPromptTokens(said) +
      (incomingText.length > 0
        ? `${FROM_EARLIER_STEPS}${incomingText.join("\n\n---\n\n")}`
        : "");
    const artifacts: Artifact[] = [];
    const sources: string[] = [];
    const skill = abilitySkill(ability);
    /** The app this step is in, once that is known: what its forms are put away from. */
    let inApp: { id: string; sessionId: string } | null = null;
    try {
      // A step in an app on this computer runs the scripts a person tried,
      // as they stand, with no model asked (computer-step.ts). Nothing that
      // flowed in goes into them; what they print is what flows on. Here,
      // in the one function every step goes through, so no caller can
      // hand such a step to a model's turn instead.
      if (ability.id === COMPUTER_STEP) {
        const reply = await runTriedScripts(node.computerApp, node.scripts, { stopped: () => stopRequested.has(pipeline.id) });
        artifacts.push({ type: "text", text: reply });
        return { reply, artifacts, sources };
      }
      // A Summarize step set to a cloud model: one request to that
      // provider and no turn of Enio's own model (step-cloud.ts). Asked
      // here again, whatever the save let through: ownership is a file
      // and can arrive after the save, and so can a field nobody set.
      if (node.model !== undefined) {
        if (ability.id !== MODEL_STEP) throw new Error(`A "${ability.title}" step cannot be answered by a cloud model. Set it back to Enio's model.`);
        if (owner) throw new Error(`This automation belongs to ${owner.name}, so a step of it is not sent to a cloud model. Set the step back to Enio's model.`);
        const asked = await askForStep(node.model, expandPromptTokens(said), incomingText, () => stopRequested.has(pipeline.id));
        if (!asked.ok) throw new Error(asked.why);
        // Held to the links it was given, as any step's reply is: what it
        // was given is what it was sent.
        const held = heldToGivenLinks(asked.reply, [asked.sent, ...upstreamSources]);
        // And read for what the material never held. Against the step's
        // words and what flowed in, not the instructions it was sent
        // with: those are the harness's and name nothing of the person's.
        const stray = incomingText.length > 0 ? notInMaterial(held.reply, [said, ...incomingText, ...upstreamSources]) : [];
        const reply = withLines(held.left.length > 0 ? held.reply : asked.reply, [
          ...(held.left.length > 0 ? [linksLeftOut(held.left.length)] : []),
          ...(stray.length > 0 ? [notGivenLine(stray)] : []),
        ]);
        emit({ type: "node_content", nodeId, content: reply });
        artifacts.push({ type: "text", text: reply });
        return { reply, artifacts, sources, by: asked.by };
      }
      // The step that reads memory: the harness looks, for the step's own
      // words, and writes out what it found. What flowed in names nothing
      // to look for, as it names no row to delete.
      if (ability.id === MEMORY_STEP) {
        const query = memoryQuery(expandPromptTokens(said));
        if (!query) throw new Error("This step does not say what to look for in memory. Write it on the step.");
        const reply = neutralizeControlTokens(memoryAccount(query, await memoryFor(query)));
        artifacts.push({ type: "text", text: reply });
        return { reply, artifacts, sources };
      }
      // Each step starts from no account of its own. A name at the start
      // of an earlier step's prompt is kept on the session, and the run
      // has one session: without this, "check my work email" in step one
      // chose the account for every step after it.
      setConversationAccount(sessionId, null);
      // The step's own setting, or the reason it cannot run. Thrown, so
      // the step fails and says why; never another account in its place.
      let account: string | undefined;
      if (node.account) {
        const chosen = stepAccount(node.account, STEP_GRANT[ability.id] ?? null);
        if (!chosen.ok) throw new Error(chosen.reason);
        account = chosen.account.id;
      }
      // What this step has to call to have done its work, and what it
      // is not handed, both read off its own words before it runs.
      const work = stepWork(ability, said);
      // A copy: the list is the ability's own, and is added to below.
      // The tool that searches memory goes with the memory: left in a
      // step's hands, a Web search step looked up kept facts by itself.
      const withheld = [...stepWithheld(ability, said), "recall"];
      // A plain instruction in an app's automation reaches nothing past
      // the app (OUTSIDE_AN_APP).
      if (owner && !IN_APP_STEPS.includes(ability.id)) withheld.push(...OUTSIDE_AN_APP);
      // A step in an app: which app, settled before the model is asked,
      // and its own words, which are what a form it fills in is held to
      // (TurnOverrides.step).
      let stepApp: string | undefined;
      const stepSaid = expandPromptTokens(said);
      const stepHeard = incomingText.join("\n\n");
      // A mail step that says only where to send: the message is what
      // flowed in, as it flowed in (saysOnlyWhere), without the harness's
      // own notes: they are about the run, and the message is for whoever
      // it is sent to.
      const carried = ((): string | undefined => {
        if (ability.specialist !== "mail" || !saysOnlyWhere(stepSaid)) return undefined;
        const body = incomingText.map((t) => withoutLinkMarks(withoutNotes(t)).trim()).filter(Boolean).join("\n\n");
        return body || undefined;
      })();
      // And then nothing is left for a model to decide: who it goes to is
      // written on the step, what it says flowed in, and its subject is
      // the step's or the automation's name. So the harness writes the
      // message and no model is asked. Asked, the 4B took 86 seconds on
      // the owner's briefing, searched the mailbox for "new", read the
      // message it had sent an hour before, and wrote its call out as
      // `send_email( to="…", subject="…", body="…" )`, which is no call:
      // "The step ended and no message was written". The subject it had
      // settled on was "Urgent: New Developments in National Security and
      // Public Safety". Only with an address on the step: with none, who
      // it goes to is still a reading, and the turn is asked as before.
      const stepTo = carried !== undefined ? addressesOnStep(stepSaid) : [];
      if (carried !== undefined && stepTo.length > 0) {
        // The step's own account, or nothing, as a turn of it would have
        // set; and no account left over from the turn of the step before.
        setActiveAccount(null);
        setPinnedAccount(account ?? null);
        try {
          const written = writeDraft({ to: stepTo.join(", "), subject: stepSubject(node.subject, pipeline.name), body: carried });
          if (!written.ok) throw new Error(`No message was written. ${written.reason}`);
          placeDraft(written.draft.id, parentSession ?? sessionId, {
            kind: "automation",
            key: stepKey,
            request: stepSaid.slice(0, 300),
            notes: messageNotes(incomingText, true, incomingAsides, true).slice(0, 12).map((n) => n.slice(0, 600)),
          });
          const draft = getDraft(written.draft.id) ?? written.draft;
          if (draft.file) artifacts.push(...extractArtifacts("send_email", `Written, not sent.\nSaved to ${draft.file}`));
          return { reply: writtenReply(draft, false, !parentSession), artifacts, sources };
        } finally {
          setPinnedAccount(null);
        }
      }
      // Told or asked is the step's kind where the person picked one, and
      // read off its words only for the step that leaves it to them.
      const stepTold = ability.id === APP_ADD || ability.id === APP_CHANGE || (ability.id === APP_STEP && stepTellsApp(said));
      if (IN_APP_STEPS.includes(ability.id)) {
        // The keeper and its tools exist only with an app that keeps
        // something and with routing on (tools/records.ts).
        if (!registry.byName.has("find_records")) throw new Error("This step is for one of your own apps, and none that keeps anything is added.");
        stepApp = appOfStep(node, owner);
        inApp = { id: stepApp, sessionId };
      }
      // The two the harness does itself. No model is asked, so there is
      // nothing to judge and nothing to run again.
      if (stepApp && (ability.id === APP_VIEW || ability.id === APP_DELETE)) {
        const app = appById(stepApp);
        if (!app) throw new Error("The app this step is in was removed while it ran.");
        if (ability.id === APP_VIEW) {
          if (!node.view) throw new Error(`This step does not say which of ${app.manifest.name}'s views to show. Pick one on the step.`);
          const shown = viewAccount(app, node.view);
          if (shown === null) throw new Error(`${app.manifest.name} no longer has the view this step shows. Pick another on the step.`);
          artifacts.push({ type: "text", text: shown });
          return { reply: shown, artifacts, sources };
        }
        const gone = deleteNamedRow(app, stepSaid);
        if (!gone.ok) throw new Error(gone.reason);
        artifacts.push({ type: "text", text: gone.reply });
        return { reply: gone.reply, artifacts, sources, wrote: gone.wrote };
      }
      /** Tools that were reached and did not say they failed. */
      const done = new Set<string>();
      /** A work tool's own account of why it could not. */
      let refusal = "";
      const undone = (): StepWork | null => work.find((w) => !w.tools.some((t) => done.has(t))) ?? null;
      const attempt = (again?: string) => runTurn(
        input,
        [],
        registry,
        sessionId,
        {
          onContent: (delta) => emit({ type: "node_content", nodeId, content: delta }),
          onToolStart: (name) => emit({ type: "node_tool", nodeId, tool: name }),
          onToolEnd: (name, output) => {
            if (!TOOL_FAILED.test(output)) done.add(name);
            else if (work.some((w) => w.tools.includes(name))) refusal = output;
            artifacts.push(...extractArtifacts(name, output));
            for (const s of extractSources(name, {}, output)) if (s.url) sources.push(s.url);
          },
          // Lets a stop land inside the node: the turn aborts its stream
          // and throws, the node fails, everything downstream skips.
          shouldStop: () => stopRequested.has(pipeline.id),
        },
        {
          specialist: ability.specialist,
          assembled: true,
          // No step is shown what memory holds (MEMORY_STEP in abilities.ts
          // is the one that reads it, and asks no model).
          withoutMemory: true,
          app: stepApp,
          step: stepApp ? { said: stepSaid, heard: stepHeard, told: stepTold } : undefined,
          carry: carried,
          // The subject a person set on the step, over the model's own.
          subject: ability.specialist === "mail" && node.subject?.trim() ? stepSubject(node.subject, pipeline.name) : undefined,
          // The notes go with the message, on its card, and not in it.
          draftNotes: ability.specialist === "mail" ? messageNotes(incomingText, carried !== undefined, incomingAsides) : undefined,
          account,
          stepKey,
          // A run started from a conversation leaves the messages its
          // steps write in that conversation, where a card can send
          // them. Filed under the run's own session, which History does
          // not list, they could be sent from a terminal and nowhere in
          // the window.
          draftSession: parentSession ?? undefined,
          skills: skill ? skills.filter((s) => s.name === skill) : [],
          files: incomingFiles.slice(0, 5),
          // The ability's declared server need, resolved against what is
          // actually connected. Abilities declare, nodes inherit -- a
          // per-node server field would be the model (or a draft) widening
          // its own reach; this stays a closed list.
          servers: abilityServers(ability, registry),
          sources: upstreamSources.length > 0 ? upstreamSources : undefined,
          withhold: withheld,
          again,
        },
      );
      let result = await attempt();
      // A plan proposed in a run has no card: the conversation that would
      // show it is the run's own session, which no window lists. Left
      // pending it was a green step with "it is waiting for you" under it.
      const discardPlans = (): boolean => {
        const proposed = listPendingPlans().filter((p) => p.sessionId === sessionId);
        for (const p of proposed) settlePlan(p.id, "declined", "Proposed inside an automation, where nothing can approve it.");
        return proposed.length > 0;
      };
      if (discardPlans()) throw new Error(PLAN_IN_STEP);
      // The step's work, judged on what was called. One more turn when
      // nothing was: not when a tool was reached and said why it could
      // not, which a second asking does not change.
      let missing = undone();
      if (missing && !refusal && !stopRequested.has(pipeline.id)) {
        result = await attempt(stepAgain(missing));
        if (discardPlans()) throw new Error(PLAN_IN_STEP);
        missing = undone();
      }
      if (missing) {
        const said = result.reply.trim().replace(/\s+/g, " ");
        throw new Error(
          refusal
            ? `The step could not do its work. ${refusal.trim().split("\n")[0]}`
            : `The step ended and ${missing.undone}.` +
              (said ? ` It said: "${said.length > 240 ? `${said.slice(0, 240).trimEnd()}…` : said}"` : ""),
        );
      }
      let reply = work.length > 0 ? withoutOffer(result.reply) : result.reply;
      // A link the step was never given is taken out (grounding.ts). What
      // it was given is its own words, what flowed in, and everything its
      // turn was shown or called with: the model's own text is the one
      // thing left out, since a link is not given by having been written.
      const given = [
        input,
        ...upstreamSources,
        ...sources,
        ...result.messages.map((m) =>
          m.role === "assistant" ? (m.tool_calls ?? []).map((c) => c.function.arguments).join("\n") : (m.content ?? ""),
        ),
      ];
      const held = heldToGivenLinks(reply, given);
      // A Summarize step that was handed something says it again another
      // way, so what it states that nothing it was given holds is named
      // under it. Not a first step: with nothing flowing in it was asked
      // to write, and what it writes is its own.
      const stray = ability.id === MODEL_STEP && incomingText.length > 0 ? notInMaterial(held.reply, given) : [];
      reply = withLines(held.left.length > 0 ? held.reply : reply, [
        ...(held.left.length > 0 ? [linksLeftOut(held.left.length)] : []),
        ...(stray.length > 0 ? [notGivenLine(stray)] : []),
      ]);
      // A step that told an app something: the form its turn filled in
      // is saved here, by the harness, or the step fails and says why
      // (apps/step-write.ts). The reply is the account assembled from
      // the row, never the model's and never the form's "not saved yet".
      let wrote: Wrote | undefined;
      if (stepApp && stepTold) {
        const app = appById(stepApp);
        if (!app) throw new Error("The app this step is in was removed while it ran. Nothing was written.");
        const saved = saveStepForm(app, sessionId, stepSaid, stepHeard, new Date(), ability.id === APP_ADD ? "added" : ability.id === APP_CHANGE ? "changed" : undefined);
        if (saved.ok) {
          reply = saved.reply;
          wrote = saved.wrote;
        } else if (saved.code === "refused") {
          throw new Error(saved.reason);
        } else if (nothingToWrite(result.reply)) {
          // The row is there already, or already says that: the work
          // found done, in the tool's own sentence.
          reply = result.reply.trim();
        } else {
          // No form: the turn ended on a question (which Ana?) or on a
          // name nobody has, and there is nobody to answer.
          const said = result.reply.trim().replace(/\s+/g, " ");
          throw new Error(`Nothing was written.${said ? ` ${said.length > 300 ? `${said.slice(0, 300).trimEnd()}…` : said}` : ""}`);
        }
      }
      artifacts.push({ type: "text", text: reply });
      return { reply, artifacts, sources, ...(wrote ? { wrote } : {}), ...(result.asides?.length ? { asides: result.asides } : {}) };
    } finally {
      // Whatever way the step ended, no form of its is left waiting: one
      // under a run's session is in no window, and nobody could settle it.
      if (inApp) {
        try {
          const app = appById(inApp.id);
          if (app) discardStepForms(app, inApp.sessionId);
        } catch {
          /* A form that could not be put away is put away before the next change to the app. */
        }
      }
    }
  };

  /** What flowed into a step from the ones before it, clipped per artifact
   *  against the current model's budget: never a constant, the model is
   *  switchable at runtime. */
  const flowedIn = (upstream: string[], from: (id: string) => Ran | NodeResult | undefined) => {
    const clip = contextBudget();
    const text: string[] = [];
    const files: string[] = [];
    for (const id of upstream) {
      for (const artifact of from(id)?.artifacts ?? []) {
        if (artifact.type === "text" && artifact.text) text.push(artifact.text.slice(0, clip));
        else if (FILE_KINDS.includes(artifact.type) && artifact.path) files.push(addressablePath(artifact.path));
      }
    }
    // Pages the upstream steps read, handed to this turn so a fact it
    // remembers carries its page: the researcher cannot remember and the
    // librarian cannot browse, and the harness is the only honest carrier
    // between them.
    return { text, files, sources: upstream.flatMap((id) => from(id)?.sources ?? []), asides: upstream.flatMap((id) => from(id)?.asides ?? []) };
  };

  /**
   * What an app does by itself, run as one step of this automation: the
   * steps of the automation that app owns, in their order, each run under
   * the app as its owner, so each has the reach it has when the app runs
   * it (the two kinds of automation, above).
   *
   * Not a run started from a run, which `inPipelineRun` refuses for the
   * reason one agent does not hand to another. Nothing is handed on here
   * by a model: which app is a menu on the step, its steps are the ones a
   * person gave it, and they are run by this loop. And it cannot go
   * deeper: an app's automation may not hold this step (APP_SCOPE), which
   * is asked again here because ownership is a file.
   *
   * Nothing flows into the app's first step from this automation. What an
   * app does is what it does on its schedule, and a page read by the step
   * before is not part of that.
   */
  const runWhatAppDoes = async (node: PipelineNode, nodeId: string): Promise<Ran> => {
    if (!node.app) throw new Error("This step does not say which app to run. Pick one on the step.");
    const theirs = appsThatRun().find((a) => a.id === node.app);
    if (!theirs) {
      const app = appById(node.app);
      throw new Error(app ? `${app.manifest.name} does nothing by itself, so there is nothing to run.` : "This step is set to an app that is not added any more. Pick another on the step.");
    }
    const own = getPipeline(theirs.pipeline);
    if (!own) throw new Error(`What ${theirs.name} does is no longer there to run.`);
    if (running.has(own.id)) throw new Error(`${theirs.name} is running already.`);
    const checked = validatePipeline(own.nodes, own.edges);
    if (!checked.ok) throw new Error(checked.reason);
    const them: Owner = { id: theirs.id, name: theirs.name };
    const outside = scopeIssue(them, own.nodes);
    if (outside) throw new Error(outside);
    const ran = new Map<string, Ran>();
    let last: Ran | null = null;
    let wrote: Wrote | undefined;
    for (const id of checked.order) {
      if (stopRequested.has(pipeline.id)) throw new Error("stopped by the user");
      const step = own.nodes.find((n) => n.id === id)!;
      const kind = getAbility(step.abilityId)!;
      const into = flowedIn(own.edges.filter((e) => e.to === id).map((e) => e.from), (from) => ran.get(from));
      try {
        last = await runNode(step, kind, them, nodeId, `${nodeId}:${id}`, into.text, into.files, into.sources, into.asides);
      } catch (err) {
        throw new Error(`${theirs.name} did not finish. ${(err as Error).message}`);
      }
      ran.set(id, last);
      if (last.wrote) wrote = last.wrote;
    }
    if (!last) throw new Error(`${theirs.name} has no steps to run.`);
    return { reply: last.reply, artifacts: [...ran.values()].flatMap((r) => r.artifacts.filter((a) => a.type !== "text")).concat({ type: "text", text: last.reply }), sources: [...ran.values()].flatMap((r) => r.sources), ...(wrote ? { wrote } : {}) };
  };

  try {
    for (const nodeId of valid.order) {
      const node = pipeline.nodes.find((n) => n.id === nodeId)!;
      const ability = getAbility(node.abilityId)!;

      // A run started at a later step: this one is not run. What an
      // earlier run left of it stands in, where there is any.
      if (start?.ok && !start.only.has(nodeId)) {
        const kept = start.carried.get(nodeId);
        if (kept) {
          results.set(nodeId, kept);
          emit({ type: "node_carried", nodeId, artifacts: kept.artifacts, reply: kept.reply, ...(kept.by ? { by: kept.by } : {}) });
        }
        continue;
      }

      // A requested stop skips everything from here on; the results map keeps
      // what already finished, so a stopped run is honest about how far it got.
      if (stopRequested.has(pipeline.id)) {
        results.set(nodeId, {
          nodeId,
          status: "skipped",
          reply: "",
          artifacts: [],
          error: "stopped by the user",
        });
        emit({ type: "node_skipped", nodeId, reason: "stopped by the user" });
        continue;
      }

      // A failed upstream poisons everything downstream of it -- running a
      // step whose inputs never arrived would produce exactly the ungrounded
      // generation pipelines exist to avoid.
      const upstream = pipeline.edges.filter((e) => e.to === nodeId).map((e) => e.from);
      if (upstream.some((id) => results.get(id)?.status !== "finished")) {
        results.set(nodeId, {
          nodeId,
          status: "skipped",
          reply: "",
          artifacts: [],
          error: "an earlier step failed",
        });
        emit({ type: "node_skipped", nodeId, reason: "an earlier step failed" });
        continue;
      }

      emit({ type: "node_started", nodeId });

      const into = flowedIn(upstream, (id) => results.get(id));
      const began = Date.now();
      try {
        const ran =
          ability.id === APP_RUN
            ? await runWhatAppDoes(node, nodeId)
            : await runNode(node, ability, owner, nodeId, nodeId, into.text, into.files, into.sources, into.asides);
        const waiting = waitingFrom(nodeId, began);
        // A mail step a person set to send, or to tell them: settled here,
        // after the turn that wrote the message has ended, by the harness
        // (step-send.ts). The message stays the step's, sent or not, so
        // the run still shows its card.
        const settled =
          node.send !== undefined && ability.specialist === "mail" && waiting.length > 0
            ? await settleStepMessages({ send: node.send, prompt: node.prompt, waiting, unattended: by === "schedule", automation: pipeline.name })
            : null;
        const mail = settled?.said ? { mail: settled.said } : {};
        // Sent: the reply is the harness's account of the message as it
        // went, since the turn's own says it was not sent. Not sent: the
        // turn's reply stands, with why under it.
        const reply = settled?.reply ?? (settled?.said ? `${ran.reply}\n\n[${settled.said}]` : ran.reply);
        const cards = waiting.map((d) => getDraft(d.id) ?? d);
        const ms = Date.now() - began;
        const left = waiting.length > 0 ? { messages: waiting.map((d) => d.id) } : {};
        results.set(nodeId, { nodeId, status: "finished", reply, artifacts: ran.artifacts, sources: ran.sources, ...(ran.wrote ? { wrote: ran.wrote } : {}), ...left, ms, ...(ran.by ? { by: ran.by } : {}), ...mail, ...(ran.asides?.length ? { asides: ran.asides } : {}) });
        emit({ type: "node_finished", nodeId, artifacts: ran.artifacts, reply, ...(ran.wrote ? { wrote: ran.wrote } : {}), ...(waiting.length > 0 ? { messages: cards.map(draftView) } : {}), ms, ...(ran.by ? { by: ran.by } : {}), ...mail });
      } catch (err) {
        const waiting = waitingFrom(nodeId, began);
        const ms = Date.now() - began;
        results.set(nodeId, {
          nodeId,
          status: "failed",
          reply: "",
          artifacts: [],
          error: (err as Error).message,
          ...(waiting.length > 0 ? { messages: waiting.map((d) => d.id) } : {}),
          ms,
        });
        emit({ type: "node_failed", nodeId, error: (err as Error).message, ...(waiting.length > 0 ? { messages: waiting.map(draftView) } : {}), ms });
      }
    }
  } finally {
    endAssetRun();
    wasStopped = stopRequested.has(pipeline.id);
    running.delete(pipeline.id);
    stopRequested.delete(pipeline.id);
    inPipelineRun = false;
  }

  const failed = [...results.values()].some((r) => r.status !== "finished");
  const status = wasStopped
    ? ("cancelled" as const)
    : failed
      ? ("failed" as const)
      : ("succeeded" as const);
  db.prepare(
    `UPDATE pipeline_runs SET finished_at = ?, status = ?, node_results = ? WHERE id = ?`,
  ).run(Date.now(), status, JSON.stringify([...results.values()]), runId);
  db.prepare(`UPDATE pipelines SET last_run_at = ? WHERE id = ?`).run(Date.now(), pipeline.id);

  emit({ type: "run_finished", status, runId });
  return { runId, status };
}

/* ------------------------------------------------------------------ tool */

/**
 * run_pipeline: an agent runs one of the user's saved pipelines by NAME.
 *
 * Selection, never authoring -- the recipes rule. The eligible list is
 * pipelines that have already run successfully (the same vouching that
 * makes one teach the composer), so what the model can trigger is only a
 * graph the user built and reality has tested. Each node still runs as an
 * ordinary turn, which means every gate holds: this tool grants
 * orchestration convenience, not one new capability.
 *
 * A function, not a const (the buildDesktopTools lesson): the eligible set
 * changes as pipelines are saved and run, and descriptions are static, so
 * eligibility is checked inside run().
 */
export function buildPipelineTools(registry: () => Registry): BuiltinTool[] {
  return [
    {
      name: "run_pipeline",
      description:
        "Run one of the user's saved automations by name. Use when the user asks to run an automation, pipeline or flow they created. Only automations that have run successfully before are eligible.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "The saved automation's exact name." },
        },
        required: ["name"],
      },
      async run(args: Record<string, unknown>) {
        const wanted = String(args.name ?? "").trim().toLowerCase();
        if (!wanted) return "Error: no pipeline name given.";
        if (inPipelineRun) {
          return "Refused: a pipeline step cannot start another pipeline.";
        }

        const eligible = listPipelines().filter((p) => hasSuccessfulRun(p.id));
        const pipeline = eligible.find((p) => p.name.toLowerCase() === wanted);
        if (!pipeline) {
          const names = eligible.map((p) => p.name).join(", ") || "none yet";
          return (
            `No pipeline named "${args.name}" is eligible. Pipelines that can be run: ${names}. ` +
            `(A pipeline becomes eligible after the user runs it successfully once.)`
          );
        }
        if (pipelineIsRunning(pipeline.id)) {
          return `"${pipeline.name}" is already running.`;
        }

        const lines: string[] = [];
        const outcome = await runPipeline(pipeline, registry(), (event) => {
          if (event.type === "node_finished") {
            const paths = event.artifacts
              .filter((a) => a.path)
              .map((a) => a.path)
              .join(", ");
            lines.push(
              `- step ${event.nodeId}: done${paths ? ` (${paths})` : ""} — ${event.reply.slice(0, 200).replace(/\s+/g, " ")}`,
            );
          } else if (event.type === "node_failed") {
            lines.push(`- step ${event.nodeId}: FAILED — ${event.error}`);
          } else if (event.type === "node_skipped") {
            lines.push(`- step ${event.nodeId}: skipped`);
          }
        }, null, "conversation");
        return (
          `Pipeline "${pipeline.name}" ${outcome.status === "succeeded" ? "finished" : "failed"}.\n` +
          lines.join("\n")
        );
      },
    },
  ];
}

/* --------------------------------------------------------- suggest drafts */

/**
 * The closed tool→ability map. Suggested drafts are assembled from what
 * actually ran, but the assembly itself is a lookup, never a judgement --
 * a tool with no entry drops out rather than guessing a home. The default
 * prompt is a placeholder the user rewrites on the canvas; a draft is a
 * starting point, not a finished flow.
 */
const TOOL_TO_ABILITY: Record<string, { ability: string; prompt: string }> = {
  web_search: { ability: "web-search", prompt: "search the web for it" },
  web_fetch: { ability: "web-search", prompt: "search the web for it" },
  browse: { ability: "web-search", prompt: "search the web for it" },
  search_code: { ability: "file-search", prompt: "find the relevant files" },
  read_file: { ability: "file-search", prompt: "find the relevant files" },
  list_dir: { ability: "file-search", prompt: "find the relevant files" },
  write_file: { ability: "create-document", prompt: "write it up as a document" },
  edit_file: { ability: "develop-app", prompt: "make the change" },
  run_command: { ability: "develop-app", prompt: "run the build or script" },
  search_email: { ability: "read-email", prompt: "find the relevant email" },
  read_email: { ability: "read-email", prompt: "find the relevant email" },
  send_email: { ability: "send-email", prompt: "draft the email" },
  take_screenshot: { ability: "screenshot", prompt: "capture the screen" },
  propose_plan: { ability: "control-mac", prompt: "propose the desktop steps" },
  mac_recipe: { ability: "control-mac", prompt: "propose the desktop steps" },
  open_app: { ability: "control-mac", prompt: "propose the desktop steps" },
  remember: { ability: "remember", prompt: "remember the outcome" },
};

export interface PipelineDraft {
  title: string;
  reason: string;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}

/**
 * One repeated tool sequence → one linear draft, or null when the mapping
 * cannot make an honest one: fewer than two mapped steps is not a chain, and
 * a chain the validator rejects (port mismatch) would open broken on the
 * canvas. Consecutive duplicates collapse because read_file three times is
 * one file-search step, not three.
 */
export function draftFromToolSequence(
  title: string,
  reason: string,
  tools: string[],
  seedPrompt?: string,
): PipelineDraft | null {
  const abilities: { ability: string; prompt: string }[] = [];
  for (const tool of tools) {
    const mapped = TOOL_TO_ABILITY[tool];
    if (!mapped) continue;
    if (abilities.at(-1)?.ability === mapped.ability) continue;
    abilities.push(mapped);
  }
  if (abilities.length < 2) return null;

  const nodes: PipelineNode[] = abilities.map((a, i) => ({
    id: `n${i + 1}`,
    abilityId: a.ability,
    // The first step carries what the user actually asked those times; the
    // rest are placeholders to rewrite.
    prompt: i === 0 && seedPrompt ? seedPrompt : a.prompt,
    position: { x: 80 + i * 260, y: 120 },
  }));
  const edges: PipelineEdge[] = nodes
    .slice(1)
    .map((n, i) => ({ from: nodes[i]!.id, to: n.id }));

  if (!validatePipeline(nodes, edges).ok) return null;
  return { title, reason, nodes, edges };
}

/**
 * Mines the trace history for repeated tool sequences and returns them as
 * unsaved drafts. On demand only -- analyse() embeds up to 2000 questions,
 * which is seconds of work the user should choose to spend, never a
 * background loop. The user names and saves a draft, and only a successful
 * run afterwards makes it teach the composer or become runnable by agents:
 * suggestion is the least trusted rung of the same ladder.
 */
export async function suggestPipelines(): Promise<PipelineDraft[]> {
  const { analyse } = await import("./suggest.js");
  const { proposals } = await analyse();
  const drafts: PipelineDraft[] = [];
  for (const p of proposals) {
    if (!p.tools || p.tools.length < 2) continue;
    const draft = draftFromToolSequence(
      p.title.replace(/^Repeated sequence: /, "").trim(),
      p.reason,
      p.tools,
      p.evidence[0],
    );
    if (draft) drafts.push(draft);
  }
  return drafts;
}
