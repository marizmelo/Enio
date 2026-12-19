import Database from "better-sqlite3";
import { dbPath, ensureDirs } from "../config.js";

/**
 * Schema notes
 *
 * `messages` is the source of truth and is never derived from anything. The
 * graph (`entities` + `edges`) and `sessions.summary` are *derived indexes* —
 * built by asking Maple to extract structure, which it does imperfectly. Keeping
 * the raw log means a bad extraction is never destructive: `enio reindex`
 * rebuilds the graph from scratch, including with a better model later.
 *
 * Edges carry `valid_to` rather than being deleted when superseded. "Mariz uses
 * Hyper" doesn't stop being a true statement about the past when it stops being
 * true about the present, and a memory that silently rewrites history is worse
 * than one that forgets.
 */

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;
  ensureDirs();
  db = new Database(dbPath());
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

/** FTS5 is absent from some SQLite builds (notably node:sqlite on macOS). We use
 *  better-sqlite3, which bundles it, but verify rather than assume. */
/**
 * What stands as the parent of a session that is a run's working room and
 * nobody's conversation: an automation run from the editor, a schedule or
 * a terminal. A run asked for in a conversation has that conversation as
 * its parent; this is the same mark for a run with no conversation behind
 * it, which was listed in History as a conversation the person never had,
 * one line a run ("running automation generating chat conversation, it
 * should not"). It is no session's id, and nothing looks a parent up.
 */
export const RUN_SESSION = "automation-run";
/** Runs before this moment made their sessions unmarked (below). */
const RUNS_UNMARKED_BEFORE = Date.UTC(2026, 11, 21);

export let ftsAvailable = false;
export let libraryFtsAvailable = false;

/** Add a column if it is not there yet. SQLite has no IF NOT EXISTS for
 *  columns, and re-adding one throws, so the check is a read of the table
 *  shape -- cheaper than a schema-version table for a handful of additions. */
function addColumn(d: Database.Database, table: string, column: string, decl: string): void {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

function migrate(d: Database.Database): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      started_at  INTEGER NOT NULL,
      ended_at    INTEGER,
      summary     TEXT,
      embedding   BLOB,
      indexed     INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS messages (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      role        TEXT NOT NULL,
      content     TEXT NOT NULL,
      ts          INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);

    CREATE TABLE IF NOT EXISTS entities (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      type        TEXT NOT NULL,
      embedding   BLOB,
      mentions    INTEGER NOT NULL DEFAULT 1,
      first_seen  INTEGER NOT NULL,
      last_seen   INTEGER NOT NULL,
      UNIQUE(name, type)
    );

    CREATE TABLE IF NOT EXISTS edges (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      src         INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      rel         TEXT NOT NULL,
      dst         INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      confidence  REAL NOT NULL DEFAULT 0.5,
      session_id  TEXT,
      valid_from  INTEGER NOT NULL,
      valid_to    INTEGER,
      UNIQUE(src, rel, dst)
    );
    CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src);
    CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst);

    CREATE TABLE IF NOT EXISTS preferences (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      text        TEXT NOT NULL UNIQUE,
      created_at  INTEGER NOT NULL,
      active      INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS exemplars (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      question    TEXT NOT NULL UNIQUE,
      answer      TEXT NOT NULL,
      embedding   BLOB,
      created_at  INTEGER NOT NULL
    );

    -- What the person wrote about Enio (memory/about-enio.ts): the end of a
    -- sentence that starts with his name, as typed. Authored like
    -- preferences, never derived, so reindex leaves it alone. Not a column
    -- on facts: those are about the person, the model can write them, and
    -- a correction to one closes its nearest neighbours by similarity.
    CREATE TABLE IF NOT EXISTS about_enio (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      text        TEXT NOT NULL UNIQUE,
      embedding   BLOB,
      created_at  INTEGER NOT NULL
    );

    -- Diagnostic record, distinct from the messages table (the conversational
    -- record). Captures what the model was shown and what it emitted before
    -- any repair, which is where small-model failures are visible.
    CREATE TABLE IF NOT EXISTS turns (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id    TEXT NOT NULL,
      question      TEXT NOT NULL,
      reply         TEXT NOT NULL DEFAULT '',
      specialist    TEXT NOT NULL DEFAULT 'single',
      system_prompt TEXT NOT NULL DEFAULT '',
      memory_block  TEXT NOT NULL DEFAULT '',
      started_at    INTEGER NOT NULL,
      duration_ms   INTEGER NOT NULL DEFAULT 0,
      iterations    INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_turns_session ON turns(session_id);

    CREATE TABLE IF NOT EXISTS turn_steps (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      turn_id     INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
      seq         INTEGER NOT NULL,
      kind        TEXT NOT NULL,
      name        TEXT,
      args        TEXT,
      output      TEXT,
      raw_content TEXT,
      reasoning   TEXT,
      repaired    INTEGER NOT NULL DEFAULT 0,
      scavenged   INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      error       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_steps_turn ON turn_steps(turn_id);

    -- Scheduled work. Each run produces a normal turn, so task output is
    -- traceable in the inspector exactly like a conversation.
    CREATE TABLE IF NOT EXISTS tasks (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL UNIQUE,
      prompt       TEXT NOT NULL,
      schedule     TEXT NOT NULL,
      specialist   TEXT,
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   INTEGER NOT NULL,
      last_run_at  INTEGER,
      last_status  TEXT,
      last_error   TEXT
    );

    CREATE TABLE IF NOT EXISTS task_runs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      started_at  INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL,
      output      TEXT,
      error       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_task_runs_task ON task_runs(task_id);

    CREATE TABLE IF NOT EXISTS watches (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      prompt          TEXT NOT NULL,
      enabled         INTEGER NOT NULL DEFAULT 1,
      created_at      INTEGER NOT NULL,
      last_checked_at INTEGER,
      last_report     TEXT,
      last_alerted_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS watch_alerts (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      watch_id  INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
      at        INTEGER NOT NULL,
      report    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_watch_alerts_watch ON watch_alerts(watch_id);

    CREATE TABLE IF NOT EXISTS plans (
      id          TEXT PRIMARY KEY,
      session_id  TEXT,
      summary     TEXT NOT NULL,
      kind        TEXT NOT NULL,
      payload     TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'pending',
      result      TEXT,
      created_at  INTEGER NOT NULL,
      decided_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_plans_status ON plans(status);

    CREATE TABLE IF NOT EXISTS outbox (
      id          TEXT PRIMARY KEY,
      session_id  TEXT,
      origin      TEXT,
      account_id  TEXT,
      from_addr   TEXT NOT NULL,
      to_addrs    TEXT NOT NULL,
      cc_addrs    TEXT NOT NULL,
      subject     TEXT NOT NULL,
      body        TEXT NOT NULL,
      proposed    TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'pending',
      revision    INTEGER NOT NULL DEFAULT 1,
      result      TEXT,
      last_error  TEXT,
      file        TEXT,
      created_at  INTEGER NOT NULL,
      decided_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status);
    CREATE INDEX IF NOT EXISTS idx_outbox_session ON outbox(session_id);

    -- Enio's own alarms and timers (alarms.ts). One row rings once: its
    -- status moves waiting, ringing, rang, or to missed or cancelled, and
    -- the move out of waiting is what two processes race for.
    CREATE TABLE IF NOT EXISTS alarms (
      id          TEXT PRIMARY KEY,
      at          INTEGER NOT NULL,
      label       TEXT NOT NULL,
      timer       INTEGER NOT NULL DEFAULT 0,
      status      TEXT NOT NULL DEFAULT 'waiting',
      session_id  TEXT,
      created_at  INTEGER NOT NULL,
      settled_at  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_alarms_status ON alarms(status, at);

    CREATE TABLE IF NOT EXISTS saved_recipes (
      name        TEXT PRIMARY KEY,
      summary     TEXT NOT NULL,
      script      TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS facts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      text        TEXT NOT NULL UNIQUE,
      embedding   BLOB,
      pinned      INTEGER NOT NULL DEFAULT 0,
      source      TEXT NOT NULL DEFAULT 'tool',
      session_id  TEXT,
      created_at  INTEGER NOT NULL
    );

    -- What was asked that nothing covered (memory/gaps.ts). Derived from the
    -- traces, so reindex drops and replays it; resolved_by is the fact that
    -- later carried every word of the key. No foreign key on purpose: a
    -- forgotten fact reopens its gaps explicitly in forgetFact.
    CREATE TABLE IF NOT EXISTS gaps (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      key         TEXT NOT NULL UNIQUE,
      question    TEXT NOT NULL,
      specialist  TEXT NOT NULL,
      first_at    INTEGER NOT NULL,
      last_at     INTEGER NOT NULL,
      count       INTEGER NOT NULL DEFAULT 1,
      resolved_by INTEGER
    );
  `);

  try {
    d.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
        text, content='facts', content_rowid='id'
      );
      CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
        INSERT INTO facts_fts(rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
        INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE ON facts BEGIN
        INSERT INTO facts_fts(facts_fts, rowid, text) VALUES ('delete', old.id, old.text);
        INSERT INTO facts_fts(rowid, text) VALUES (new.id, new.text);
      END;
    `);
    ftsAvailable = true;
  } catch {
    // No FTS5 in this build. searchFactsKeyword() degrades to LIKE.
    ftsAvailable = false;
  }
  // Recipes learned to be more than AppleScript, and to carry whether a person
  // has vouched for them. Both default to what the old rows already meant.
  addColumn(d, "saved_recipes", "kind", "TEXT NOT NULL DEFAULT 'applescript'");
  addColumn(d, "saved_recipes", "safe", "INTEGER NOT NULL DEFAULT 0");
  // What the person asked for when a plan was written, quoted. A plan can
  // be written again from it (Try again), and a script saved from the plan
  // keeps it, so the same request later finds the script without a model.
  // Where it came from says whether it is a saved script being run again.
  addColumn(d, "plans", "request", "TEXT");
  addColumn(d, "plans", "source", "TEXT");
  addColumn(d, "saved_recipes", "request", "TEXT");
  // Whether the person changed the steps before approving. A lesson read
  // off a plan that ran has to hold what ran, and the trace holds what the
  // model wrote (lesson-store.ts).
  addColumn(d, "plans", "edited", "INTEGER NOT NULL DEFAULT 0");
  // The apps the person asked to see, read when the plan was proposed with
  // the reply before the request in view, JSON. The hidden screen keeps
  // none of them when the plan runs, whenever it is approved.
  addColumn(d, "plans", "asked", "TEXT");
  // What the harness could tell was wrong with a plan when it was proposed,
  // before anything ran: sentences, JSON (plan-check.ts). Null on a plan it
  // had nothing to say about, which is every plan from before it was kept.
  addColumn(d, "plans", "doubts", "TEXT");
  // The running summary compaction produces mid-session, kept so the final
  // session summary can cover the whole arc instead of the first 12k chars.
  addColumn(d, "sessions", "fold_summary", "TEXT");
  // Which project a conversation belonged to. A tag, not a foreign key:
  // deleting a project keeps its conversations -- the raw transcript stays
  // the source of truth whatever happens to the project folder.
  addColumn(d, "sessions", "project_id", "TEXT");
  // A task can trigger a pipeline instead of a prompt. A name, not an id:
  // pipelines are addressed by name everywhere a person types one, and the
  // lookup is re-done at run time so a deleted pipeline fails loudly.
  addColumn(d, "tasks", "pipeline", "TEXT");
  // Standing attachments scoped to one conversation: a JSON Attachment list,
  // the same shape projects use. A column rather than a table because the
  // list is small, read whole, and written whole -- and it rides the row
  // whose lifetime it shares.
  addColumn(d, "sessions", "attachments", "TEXT");
  // The conversation a session works for. A plan run from a conversation
  // executes its steps in a session of its own, so they trace like any
  // turn; this says that session is that conversation's working room, not
  // a conversation someone had, which keeps it out of History and out of
  // "reopen the last conversation".
  addColumn(d, "sessions", "parent_id", "TEXT");
  // A fact that stops being true is closed, not deleted — the same rule edges
  // already follow. valid_to says when; superseded_by says by which newer
  // fact, so a correction is traceable and a wrong one can be undone. origin
  // is where a fact came from when that is a URL or a file, beyond the coarse
  // source label.
  addColumn(d, "facts", "valid_to", "INTEGER");
  addColumn(d, "facts", "superseded_by", "INTEGER");
  addColumn(d, "facts", "origin", "TEXT");
  // Facts a person saved together from one reply (store.ts, factGroups).
  addColumn(d, "facts", "group_id", "TEXT");
  // Which model produced a turn. Adapter training mines turns per base, and
  // before this column a 4B was trained on a 3B's and the on-device model's
  // turns because nothing could tell them apart. Older rows stay NULL and
  // are never mined.
  addColumn(d, "turns", "model", "TEXT");
  // Which exchange a good answer was: resolved at save time so the source
  // ledger can credit the pages that turn read. Joining on question text
  // later would hit whichever repeat came last.
  addColumn(d, "exemplars", "turn_id", "INTEGER");
  // Which connected account a conversation means by "my mail": chosen by
  // the person (chip or phrase), never inferred, and kept so reopening the
  // conversation keeps the choice.
  addColumn(d, "sessions", "account_id", "TEXT");

  // The scheduler lease: which process may fire cron jobs. One row, taken and
  // refreshed by a guarded UPSERT, so desktop serve and a headless daemon can
  // coexist without double-firing. Lives in the shared DB on purpose -- both
  // processes already have it open in WAL mode, and a guarded write is atomic
  // where a lock file needs a create/stat/unlink dance with races in between.
  d.exec(`
    CREATE TABLE IF NOT EXISTS scheduler_lease (
      id  INTEGER PRIMARY KEY CHECK (id = 1),
      pid INTEGER NOT NULL,
      at  INTEGER NOT NULL
    );
  `);

  // Pipelines get their own tables rather than riding the plans table on
  // purpose: planSteps() coerces unknown step kinds to applescript and
  // runScript's fallthrough is bash, so a pipeline row leaking into that
  // machinery would execute node prompts as shell. The graph is JSON because
  // nodes carry canvas positions the server never interprets.
  d.exec(`
    CREATE TABLE IF NOT EXISTS pipelines (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      graph       TEXT NOT NULL,
      created_at  INTEGER NOT NULL,
      last_run_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS pipeline_runs (
      id           TEXT PRIMARY KEY,
      pipeline_id  TEXT NOT NULL,
      started_at   INTEGER NOT NULL,
      finished_at  INTEGER,
      status       TEXT NOT NULL DEFAULT 'running',
      node_results TEXT NOT NULL DEFAULT '[]'
    );
  `);
  // Who started a run (RUN_STARTERS in pipelines.ts): the list of past
  // runs says which ones nobody was at. Null for a run from before this.
  addColumn(d, "pipeline_runs", "started_by", "TEXT");
  // The step a run was started at, when it was not the first (startingAt
  // in pipelines.ts). Such a run is part of one: the steps before it were
  // not run, so it does not count as the automation having worked.
  addColumn(d, "pipeline_runs", "from_node", "TEXT");
  // The runs made before a run marked its own session (RUN_SESSION) left
  // theirs listed in History. A run stores no session, so those are told
  // by when they began: a run opens its session in the same breath as it
  // writes its row, and on the owner's install all eighteen began within
  // two milliseconds of their run. Only for runs before the mark existed,
  // so that nothing begun later is ever read this way.
  try {
    d.prepare(
      `UPDATE sessions SET parent_id = ?
        WHERE parent_id IS NULL
          AND EXISTS (SELECT 1 FROM pipeline_runs r
                       WHERE r.started_at < ?
                         AND sessions.started_at BETWEEN r.started_at AND r.started_at + 50)`,
    ).run(RUN_SESSION, RUNS_UNMARKED_BEFORE);
  } catch {
    /* History lists them, as it did */
  }

  // Lessons a person made from a cloud model's turn (lesson-store.ts). The
  // row is the request and the calls as the trace held them, so nothing here
  // is a model's account. A verdict is kept apart, by model: what helps the
  // 4B says nothing about another model, and the lessons that come with
  // Enio are files that are never written, so what this machine measured of
  // them is here too, with the switch that turns one off.
  d.exec(`
    CREATE TABLE IF NOT EXISTS lessons (
      id          TEXT PRIMARY KEY,
      turn_id     INTEGER,
      area        TEXT NOT NULL,
      owner       TEXT NOT NULL,
      task        TEXT NOT NULL,
      calls       TEXT NOT NULL,
      closing     TEXT NOT NULL,
      variations  TEXT NOT NULL DEFAULT '[]',
      status      TEXT NOT NULL DEFAULT 'candidate',
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lessons_turn ON lessons(turn_id) WHERE turn_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS lesson_verdicts (
      lesson_id   TEXT NOT NULL,
      model       TEXT NOT NULL,
      verdict     TEXT NOT NULL,
      runs        TEXT NOT NULL DEFAULT '{}',
      checked_at  INTEGER NOT NULL,
      PRIMARY KEY (lesson_id, model)
    );
    CREATE TABLE IF NOT EXISTS lesson_switches (
      lesson_id   TEXT PRIMARY KEY,
      off         INTEGER NOT NULL DEFAULT 0
    );
  `);

  // Conversations started from Train my model to have a cloud model show
  // how a task is done. They are an exercise and not what the person asked
  // of Enio, so what mines conversations (suggestions, the gap ledger,
  // memory's indexing) passes them over by this table. The variations are
  // typed with the task, before there is a lesson to hold them.
  d.exec(`
    CREATE TABLE IF NOT EXISTS practice_sessions (
      session_id  TEXT PRIMARY KEY,
      area        TEXT NOT NULL,
      task        TEXT NOT NULL,
      variations  TEXT NOT NULL DEFAULT '[]',
      created_at  INTEGER NOT NULL
    );
  `);
  // Learn how (learn-store.ts): what a cloud model answered when asked how
  // a request that Enio's own model did nothing for is done. One per turn
  // that did nothing; asked again, the newest replaces the last. The call
  // is never run: it is the example Enio's own model is shown on the retry.
  d.exec(`
    CREATE TABLE IF NOT EXISTS lesson_examples (
      turn_id     INTEGER PRIMARY KEY,
      session_id  TEXT NOT NULL,
      request     TEXT NOT NULL,
      owner       TEXT NOT NULL,
      call        TEXT NOT NULL,
      provider    TEXT NOT NULL,
      model       TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'asked',
      asked       INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER NOT NULL
    );
  `);
  // The newest turn of the conversation when the answer arrived: with no
  // turn after it, the answer has been read and not yet tried.
  addColumn(d, "lesson_examples", "after_turn", "INTEGER NOT NULL DEFAULT 0");
  // Whether the answer in hand was asked for with no press, because the
  // person has asking when stuck turned on (cloud.ts). Kept with the
  // answer so a conversation opened again still says how it was asked.
  addColumn(d, "lesson_examples", "unpressed", "INTEGER NOT NULL DEFAULT 0");
  // Where a lesson of the person's came from when not from a cloud turn:
  // 'learned' is one saved from a conversation, on its own request.
  addColumn(d, "lessons", "source", "TEXT");
  // Requests of a lesson's kind that a cloud model gave with its answer:
  // offered for a check, and showing the lesson for nothing until one ran.
  addColumn(d, "lesson_examples", "similar", "TEXT NOT NULL DEFAULT '[]'");
  addColumn(d, "lessons", "proposed", "TEXT NOT NULL DEFAULT '[]'");

  // The document library. Unlike facts, these tables are wholly derived: the
  // files on disk are the source of truth, so a wipe-and-rescan is always
  // correct and reindex owns them. Paths are workspace-relative so what
  // search prints is what read_file and @mentions accept.
  d.exec(`
    CREATE TABLE IF NOT EXISTS library_docs (
      path        TEXT PRIMARY KEY,
      category    TEXT NOT NULL,
      mtime       REAL NOT NULL,
      size        INTEGER NOT NULL,
      indexed_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS library_chunks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_path    TEXT NOT NULL REFERENCES library_docs(path) ON DELETE CASCADE,
      seq         INTEGER NOT NULL,
      text        TEXT NOT NULL,
      embedding   BLOB
    );
    CREATE INDEX IF NOT EXISTS library_chunks_doc ON library_chunks(doc_path);
  `);
  try {
    d.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
        text, content='library_chunks', content_rowid='id'
      );
      CREATE TRIGGER IF NOT EXISTS library_ai AFTER INSERT ON library_chunks BEGIN
        INSERT INTO library_fts(rowid, text) VALUES (new.id, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS library_ad AFTER DELETE ON library_chunks BEGIN
        INSERT INTO library_fts(library_fts, rowid, text) VALUES ('delete', old.id, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS library_au AFTER UPDATE ON library_chunks BEGIN
        INSERT INTO library_fts(library_fts, rowid, text) VALUES ('delete', old.id, old.text);
        INSERT INTO library_fts(rowid, text) VALUES (new.id, new.text);
      END;
    `);
    libraryFtsAvailable = true;
  } catch {
    // Same degradation as facts_fts: no FTS5, lexical search uses keyword overlap.
    libraryFtsAvailable = false;
  }
}

/* ---------- vector helpers ---------------------------------------------- */

/** Embeddings are stored as raw float32 blobs. At personal scale (low tens of
 *  thousands of rows) brute-force cosine in JS is a few milliseconds, which is
 *  well worth not depending on a vector extension that may not compile. */
export function toBlob(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function fromBlob(buf: Buffer | Uint8Array | null): Float32Array | null {
  if (!buf || buf.byteLength === 0) return null;
  const copy = Buffer.from(buf);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

/** Inputs are L2-normalised at embed time, so this is a plain dot product. */
export function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < n; i++) dot += a[i]! * b[i]!;
  return dot;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
