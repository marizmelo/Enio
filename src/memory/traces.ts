import { getDb } from "./db.js";

/**
 * Turn-level tracing.
 *
 * Separate from `messages`, which is the conversational record. This is the
 * diagnostic record: what the model was actually shown, what it emitted before
 * anything was cleaned up, and which repairs fired.
 *
 * That distinction matters because the interesting failures with a small model
 * are invisible in the conversation. A turn where the tool call had to be
 * scavenged out of plain text and the JSON repaired reads identically to a
 * clean one once it's finished — but a run of them means the prompt is
 * confusing the model, and you can only see that if it was recorded.
 *
 * Generic LLM observability can't capture this: it sees prompt-in/completion-out
 * and has no concept of which memories were retrieved or which specialist was
 * chosen.
 */

export interface StepRecord {
  seq: number;
  /** "harness" marks an act of the loop itself (a handoff save) rather than
   *  a model or tool step -- restored conversations derive artifacts from it
   *  without growing a tool badge no live turn ever showed. */
  kind: "model" | "tool" | "harness";
  name?: string | null;
  args?: string | null;
  output?: string | null;
  rawContent?: string | null;
  reasoning?: string | null;
  repaired?: boolean;
  scavenged?: boolean;
  durationMs?: number;
  error?: string | null;
}

export interface TurnRecord {
  sessionId: string;
  question: string;
  reply: string;
  specialist: string;
  systemPrompt: string;
  memoryBlock: string;
  startedAt: number;
  durationMs: number;
  iterations: number;
  /** Which model produced the turn (the served id). Adapter training mines
   *  turns by it: a base must not learn another model's habits. */
  model?: string | null;
  steps: StepRecord[];
}

/** Tool output can be huge; a trace database shouldn't grow without bound.
 *  A field cut here is no longer JSON, so what has to be read back whole is
 *  measured against this before it is written (flow.ts, recordFlowOutcome). */
export const MAX_FIELD = 20_000;
const clip = (s: string | null | undefined): string | null =>
  s == null ? null : s.length > MAX_FIELD ? s.slice(0, MAX_FIELD) + "\n[...truncated]" : s;

/**
 * The specialist that handled this conversation's last routed turn, or null.
 *
 * Read for sticky routing: a short follow-up ("try again", "go ahead")
 * continues the conversation it is in rather than resetting to the default
 * specialist. 'single' rows are skipped — that is the no-routing marker, not a
 * specialist. Failure returns null for the same reason recordTurn is wrapped:
 * tracing must never decide whether a turn happens, in either direction.
 */
export function lastSpecialist(sessionId: string): string | null {
  try {
    const row = getDb()
      .prepare(
        `SELECT specialist FROM turns
          WHERE session_id = ? AND specialist != 'single'
          ORDER BY id DESC LIMIT 1`,
      )
      .get(sessionId) as { specialist: string } | undefined;
    return row?.specialist ?? null;
  } catch {
    return null;
  }
}

/**
 * What this conversation's last `count` turns were asked and what each one
 * called, oldest first. Null when fewer than that are on record or the read
 * fails.
 *
 * Read for "try again" (agent.ts): the request before is asked again only
 * when it is known to have changed nothing, and a turn that is not on record
 * is not known to have done anything. Null is therefore "do not", the same
 * direction lastSpecialist fails in: a lost trace leaves the turn as it
 * would have been without one.
 */
export function lastTurnsCalled(
  sessionId: string,
  count: number,
  /** Also what each step was called with, for a caller that has to tell
   *  one use of a tool from another (a built-in reading from a saved
   *  script, both mac_recipe). */
  withArgs = false,
): Array<{ question: string; steps: Array<{ kind: string; name: string | null; args?: string | null }> }> | null {
  if (count < 1) return null;
  try {
    const db = getDb();
    const turns = db
      .prepare(`SELECT id, question FROM turns WHERE session_id = ? ORDER BY id DESC LIMIT ?`)
      .all(sessionId, count) as Array<{ id: number; question: string }>;
    if (turns.length < count) return null;
    const steps = db.prepare(`SELECT kind, name${withArgs ? ", args" : ""} FROM turn_steps WHERE turn_id = ? ORDER BY seq`);
    return turns
      .reverse()
      .map((t) => ({ question: t.question, steps: steps.all(t.id) as Array<{ kind: string; name: string | null; args?: string | null }> }));
  } catch {
    return null;
  }
}

/**
 * What each turn of a conversation asked, answered and wrote, oldest first.
 *
 * For showing an agent its earlier writes as the calls they were
 * (earlier-writes.ts): the thread reaches a turn as text, and this is the
 * only record of what was called behind a reply. A step that failed is
 * left out, because nothing was written by it. Null when the trace cannot
 * be read, which the caller takes as nothing to show.
 */
export function writesBySession(
  sessionId: string,
  tools: readonly string[],
): Array<{ question: string; reply: string; writes: Array<{ name: string; args: string; output: string }> }> | null {
  if (tools.length === 0) return [];
  try {
    const db = getDb();
    const turns = db
      .prepare(`SELECT id, question, reply FROM turns WHERE session_id = ? ORDER BY id`)
      .all(sessionId) as Array<{ id: number; question: string; reply: string | null }>;
    const marks = tools.map(() => "?").join(", ");
    const steps = db.prepare(
      `SELECT name, args, output FROM turn_steps
        WHERE turn_id = ? AND kind = 'tool' AND error IS NULL AND name IN (${marks}) ORDER BY seq`,
    );
    return turns.map((t) => ({
      question: t.question,
      reply: t.reply ?? "",
      writes: (steps.all(t.id, ...tools) as Array<{ name: string; args: string | null; output: string | null }>).map((s) => ({
        name: s.name,
        args: s.args ?? "",
        output: s.output ?? "",
      })),
    }));
  } catch {
    return null;
  }
}

export function recordTurn(turn: TurnRecord): number {
  const db = getDb();

  const insert = db.transaction((t: TurnRecord) => {
    const result = db
      .prepare(
        `INSERT INTO turns
           (session_id, question, reply, specialist, system_prompt, memory_block,
            started_at, duration_ms, iterations, model)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        t.sessionId,
        clip(t.question) ?? "",
        clip(t.reply) ?? "",
        t.specialist,
        clip(t.systemPrompt) ?? "",
        clip(t.memoryBlock) ?? "",
        t.startedAt,
        t.durationMs,
        t.iterations,
        t.model ?? null,
      );

    const turnId = Number(result.lastInsertRowid);
    const step = db.prepare(
      `INSERT INTO turn_steps
         (turn_id, seq, kind, name, args, output, raw_content, reasoning,
          repaired, scavenged, duration_ms, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of t.steps) {
      step.run(
        turnId,
        s.seq,
        s.kind,
        s.name ?? null,
        clip(s.args),
        clip(s.output),
        clip(s.rawContent),
        clip(s.reasoning),
        s.repaired ? 1 : 0,
        s.scavenged ? 1 : 0,
        s.durationMs ?? 0,
        s.error ?? null,
      );
    }
    return turnId;
  });

  return insert(turn);
}

/* ---------- read side, for the inspector ------------------------------- */

export interface SessionSummary {
  id: string;
  startedAt: number;
  endedAt: number | null;
  summary: string | null;
  turnCount: number;
}

export function listSessions(limit = 100): SessionSummary[] {
  return getDb()
    .prepare(
      `SELECT s.id,
              s.started_at AS startedAt,
              s.ended_at   AS endedAt,
              s.summary,
              (SELECT COUNT(*) FROM turns t WHERE t.session_id = s.id) AS turnCount
       FROM sessions s
       WHERE EXISTS (SELECT 1 FROM turns t WHERE t.session_id = s.id)
       ORDER BY s.started_at DESC
       LIMIT ?`,
    )
    .all(limit) as SessionSummary[];
}

export function turnsForSession(sessionId: string): unknown[] {
  const db = getDb();
  const turns = db
    .prepare(
      `SELECT id, session_id AS sessionId, question, reply, specialist,
              system_prompt AS systemPrompt, memory_block AS memoryBlock,
              started_at AS startedAt, duration_ms AS durationMs, iterations
       FROM turns WHERE session_id = ? ORDER BY id`,
    )
    .all(sessionId) as Record<string, unknown>[];

  const steps = db.prepare(
    `SELECT seq, kind, name, args, output,
            raw_content AS rawContent, reasoning,
            repaired, scavenged, duration_ms AS durationMs, error
     FROM turn_steps WHERE turn_id = ? ORDER BY seq`,
  );

  return turns.map((t) => ({
    ...t,
    steps: (steps.all(t.id) as Record<string, unknown>[]).map((s) => ({
      ...s,
      // SQLite has no boolean type; the UI expects real ones.
      repaired: s.repaired === 1,
      scavenged: s.scavenged === 1,
    })),
  }));
}

/** How much of one field of a step the window is sent. A page read or a
 *  file can be 20,000 characters; the steps view is for reading what ran,
 *  and says when it was cut. */
const SHOWN = 4000;
const shown = (v: unknown): string | null =>
  typeof v !== "string" || v === "" ? null : v.length > SHOWN ? `${v.slice(0, SHOWN)}\n[… ${v.length - SHOWN} more characters, in the inspector]` : v;

export interface ShownStep {
  seq: number;
  kind: "model" | "tool" | "harness";
  name: string | null;
  args: string | null;
  output: string | null;
  /** What the model wrote on a model step. */
  said: string | null;
  repaired: boolean;
  scavenged: boolean;
  durationMs: number;
  error: string | null;
}

export interface ShownTurn {
  id: number;
  agent: string;
  model: string | null;
  startedAt: number;
  durationMs: number;
  steps: ShownStep[];
}

/**
 * The steps of the turn behind one reply, for the window's steps view.
 *
 * Found the way Teach finds a turn: by the conversation, the question and
 * the reply, word for word, then by the conversation and the question. The
 * window holds the message as it was typed, with the "@agent" in front
 * that the trace does not keep, so that is taken off for a second look.
 * What the turn was given (its instructions, what memory held) is not
 * sent: that is the inspector's, and it is most of a trace's size. Read
 * only; null when there is no record.
 */
export function shownTurn(sessionId: string | null, question: string, reply: string): ShownTurn | null {
  const db = getDb();
  const a = reply.trim();
  const typed = question.trim();
  const bare = typed.replace(/^(?:@[\w-]+\s+)+/, "");
  const columns = "id, specialist AS agent, model, started_at AS startedAt, duration_ms AS durationMs";
  let turn: Record<string, unknown> | undefined;
  for (const q of typed === bare ? [typed] : [typed, bare]) {
    if (!q || turn) continue;
    turn = (sessionId
      ? db.prepare(`SELECT ${columns} FROM turns WHERE session_id = ? AND question = ? AND reply = ? ORDER BY id DESC LIMIT 1`).get(sessionId, q, a)
      : db.prepare(`SELECT ${columns} FROM turns WHERE question = ? AND reply = ? ORDER BY id DESC LIMIT 1`).get(q, a)) as typeof turn;
  }
  for (const q of typed === bare ? [typed] : [typed, bare]) {
    if (!q || turn || !sessionId) continue;
    turn = db.prepare(`SELECT ${columns} FROM turns WHERE session_id = ? AND question = ? ORDER BY id DESC LIMIT 1`).get(sessionId, q) as typeof turn;
  }
  if (!turn) return null;
  const rows = db
    .prepare(
      `SELECT seq, kind, name, args, output, raw_content AS said, repaired, scavenged,
              duration_ms AS durationMs, error
       FROM turn_steps WHERE turn_id = ? ORDER BY seq`,
    )
    .all(turn.id as number) as Record<string, unknown>[];
  return {
    id: turn.id as number,
    agent: String(turn.agent ?? ""),
    model: typeof turn.model === "string" ? turn.model : null,
    startedAt: Number(turn.startedAt) || 0,
    durationMs: Number(turn.durationMs) || 0,
    steps: rows.map((r) => ({
      seq: Number(r.seq) || 0,
      kind: r.kind === "tool" || r.kind === "harness" ? r.kind : "model",
      name: typeof r.name === "string" && r.name ? r.name : null,
      args: shown(r.args),
      output: shown(r.output),
      said: shown(r.said),
      repaired: r.repaired === 1,
      scavenged: r.scavenged === 1,
      durationMs: Number(r.durationMs) || 0,
      error: shown(r.error),
    })),
  };
}

export interface GraphView {
  nodes: { id: number; name: string; type: string; mentions: number }[];
  edges: {
    id: number;
    source: number;
    target: number;
    relation: string;
    confidence: number;
  }[];
}

/**
 * Most-mentioned entities first, then every edge between the ones returned.
 * Taking the top N entities and *then* filtering edges — rather than taking
 * the top N edges — avoids dangling references to nodes that were cut.
 */
export function graphView(limit = 300): GraphView {
  const db = getDb();
  const nodes = db
    .prepare(
      `SELECT id, name, type, mentions FROM entities
       ORDER BY mentions DESC, id LIMIT ?`,
    )
    .all(limit) as GraphView["nodes"];

  if (nodes.length === 0) return { nodes: [], edges: [] };

  const ids = nodes.map((n) => n.id);
  const placeholders = ids.map(() => "?").join(",");
  const edges = db
    .prepare(
      `SELECT id, src AS source, dst AS target, rel AS relation, confidence
       FROM edges
       WHERE src IN (${placeholders}) AND dst IN (${placeholders})
         AND valid_to IS NULL`,
    )
    .all(...ids, ...ids) as GraphView["edges"];

  return { nodes, edges };
}

export function deleteEdge(id: number): boolean {
  return getDb().prepare(`DELETE FROM edges WHERE id = ?`).run(id).changes > 0;
}

/** Foreign keys are ON with CASCADE, so this removes the entity's edges too. */
export function deleteEntity(id: number): boolean {
  return getDb().prepare(`DELETE FROM entities WHERE id = ?`).run(id).changes > 0;
}

export function turnCount(): number {
  return (getDb().prepare(`SELECT COUNT(*) AS n FROM turns`).get() as { n: number }).n;
}
