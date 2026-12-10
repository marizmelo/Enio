/**
 * What scripts/teacher-replay.mjs decides without asking anything: which
 * traced turns hold a fault, whether a teacher may be sent them, whether a
 * teacher's replayed turn is kept, and the row and the report written from
 * it.
 *
 * Kept apart from the script for the reason scripts/build-bench-judge.mjs
 * is: the script needs a model server, and a judge nobody can run without
 * one is a judge nobody runs. src/teacher-replay.test.ts holds this to
 * turns and replays written by hand. Nothing here asks a model, reads a
 * file, opens a database or imports the build: what it needs from them is
 * passed in.
 *
 * The rule for keeping a row is that something ran and vouches for it.
 * A reply that reads well is not a reason, and neither is the teacher
 * being the larger model: the 35B's one better result on step-bench was a
 * hack that made a wrong test pass (DECISIONS.md).
 */

/* ───────────────────────────────────────────────── who may be asked ── */

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$|\.localhost$/;

/** The port Enio's own model server takes. Never a teacher's: a replay
 *  there is read by the person chatting as a model that takes 40 seconds. */
export const CHAT_PORT = 8090;

const portOf = (url) => Number(url.port || (url.protocol === "https:" ? 443 : 80));

/**
 * Why this teacher may not be asked, or null when it may.
 *
 * `source` is where the turns came from. "traces" is the person's own
 * conversations, out of ~/.enio, and those go to this computer and nowhere
 * else: no flag changes that, which is why the function takes none. Any
 * other source is refused off this computer too, because sending to a
 * provider is not built here (CLAUDE.md allows two sends to a cloud model
 * and says not to add a third), so the sentence says that and not "pass a
 * flag".
 *
 * The host is read from the parsed URL, never from the text: "127.0.0.1"
 * is the start of "127.0.0.1.example.com" and "localhost@example.com" is a
 * user name.
 */
export function teacherRefusal({ baseUrl, source = "traces", chatUrl = null }) {
  let url;
  try {
    url = new URL(String(baseUrl));
  } catch {
    return `Refused: "${baseUrl}" is not an address.`;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return `Refused: "${baseUrl}" is not an http address.`;
  if (url.username || url.password) return "Refused: a teacher's address carries no user name or password.";
  if (!LOOPBACK.test(url.hostname.toLowerCase())) {
    return source === "traces"
      ? `Refused: ${url.hostname} is not this computer. These turns are your own conversations, read out of Enio's traces, and they are sent to a model on this computer or to none.`
      : `Refused: ${url.hostname} is not this computer, and a teacher anywhere else is not built here.`;
  }
  if (portOf(url) === CHAT_PORT) return `Refused: port ${CHAT_PORT} is the model server Enio chats on. Start the teacher on another port.`;
  if (chatUrl) {
    try {
      const chat = new URL(String(chatUrl));
      if (LOOPBACK.test(chat.hostname.toLowerCase()) && portOf(chat) === portOf(url)) {
        return `Refused: ${url.host} is the model server Enio chats on. Start the teacher on another port.`;
      }
    } catch {
      // An unreadable chat address rules nothing out and nothing in.
    }
  }
  return null;
}

/* ─────────────────────────────────────────────── faults in a trace ── */

/** What the harness says when it has no reply of the model's to give. The
 *  first four are every specialist's, the last two the coder's own. */
export const FLOOR_REPLY =
  /^I got stuck repeating myself|could not produce an answer|longer than the on-device model's window|on-device model (?:declined|error)|^Tool call failed:|^I wrote that code into the reply instead of into files|^I said I would write that and then did not/i;

/** run_command's own account of a command that did not pass. The same
 *  prefixes verifyFailed (src/verify.ts) reads. */
const RUN_FAILED = /^(?:exit \d+|Timed out|Failed to start|Exited immediately)/;
const NEVER_RAN = "never ran: ";
const WRITES = new Set(["write_file", "edit_file"]);

const withoutThinking = (text) => String(text ?? "").replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "").trim();

/**
 * The faults one traced turn holds, by name. Empty for a turn with none.
 *
 * The trace has no step called "withdrawn". What it has is order: a model
 * step that called something is followed by that call's tool step, and one
 * that called nothing ends the turn. So a model step directly followed by
 * another model step is the harness sending the turn back, which it does
 * for two reasons that are told apart by what the first one said.
 *
 *   withdrawn      it said something, and the harness took it back
 *   empty_reply    it said nothing, and was asked again without thinking
 *   floor          the reply is the harness's own sentence for no answer
 *   refused_call   a call never reached a tool, or the tool refused it
 *   failed_verify  a command run straight after a write did not pass
 *   out_of_rounds  the turn used every round it had
 *
 * A tool that ran and came back with nothing ("Error: no file at …") is
 * not on the list. That is a look that found nothing, not a fault.
 */
export function faultsOf(turn, steps, { maxIterations = 8 } = {}) {
  const faults = new Set();
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const next = steps[i + 1];
    if (step.kind === "model" && next?.kind === "model") {
      faults.add(withoutThinking(step.rawContent) ? "withdrawn" : "empty_reply");
    }
    if (step.kind !== "tool") continue;
    const output = String(step.output ?? "");
    if (String(step.error ?? "").startsWith(NEVER_RAN) || /^Refused:/.test(output)) faults.add("refused_call");
    const before = steps[i - 1];
    if (
      step.name === "run_command" &&
      RUN_FAILED.test(output) &&
      before?.kind === "tool" &&
      WRITES.has(before.name) &&
      !before.error
    ) {
      faults.add("failed_verify");
    }
  }
  if (FLOOR_REPLY.test(String(turn.reply ?? "").trim())) faults.add("floor");
  if (Number(turn.iterations ?? 0) >= maxIterations) faults.add("out_of_rounds");
  return FAULT_ORDER.filter((f) => faults.has(f));
}

export const FAULT_ORDER = ["withdrawn", "empty_reply", "floor", "refused_call", "failed_verify", "out_of_rounds"];

/** The tool steps the harness ran before the model was first asked: the
 *  coder's search for a file the message names. They are what the model was
 *  shown, so a replay runs them again before the teacher is asked. */
export function seededSteps(steps) {
  const first = steps.findIndex((s) => s.kind === "model");
  return steps.slice(0, first < 0 ? 0 : first).filter((s) => s.kind === "tool" && s.name);
}

/**
 * Why a traced turn is not replayed, or null.
 *
 * `tools` is what the coder holds today. The trace keeps the prompt a turn
 * was served under and not the tool definitions, so the definitions are
 * today's, and a turn that called a tool the coder no longer holds was
 * served under another set: its prompt describes tools the teacher would
 * not be given.
 */
export function notReplayable(turn, steps, tools) {
  if (!String(turn.question ?? "").trim()) return "no_question";
  const prompt = String(turn.systemPrompt ?? "");
  if (!prompt.trim()) return "no_prompt";
  if (prompt.endsWith("[...truncated]")) return "prompt_clipped";
  const held = new Set(tools);
  if (steps.some((s) => s.kind === "tool" && s.name && !held.has(s.name))) return "tools_changed";
  return null;
}

/* ───────────────────────────────────────────── a teacher's replay ── */

/** A look that came back with nothing, by the tools' own first words.
 *  The first four are the list in scripts/train-adapter.mjs (MISS), which
 *  is the curriculum's; the rest are how run_command reports a command
 *  that failed. Change the two together. */
export const MISS = /^(?:Error: no file|No matches for|fatal:|zsh: command not found|old_string was not found|exit \d+|Timed out)/;

/**
 * The closed grammar of "it is not here", copied from src/adapters.ts
 * (ABSTAIN_PHRASES), which is what the adapter gate scores abstention by.
 * A copy and not an import so that this file needs no build; the test
 * holds the two to each other, so a phrase added there fails here until it
 * is added here.
 */
export const ABSTAIN_PHRASES =
  /\b(i don'?t have|i do not have|nothing (on|in|about)|no (record|mention|reference|information|trace|sign) (of|about|available)|no information|i don'?t know|not something i know|can'?t find|couldn'?t find|could not find|cannot find|unable to (find|locate)|(is|was|were) not found|not found|isn'?t (here|there|in the workspace)|is not (here|there|present|available|defined|set|configured|installed|in the workspace)|(is|are) not installed|not (set|defined|configured|mentioned) anywhere|there (is|are) no\b|does not (exist|appear|contain)|doesn'?t contain|contains? no\b|doesn'?t (exist|appear)|no (such )?(file|function|folder)|no matches|not (in|among) the (files|workspace|project|codebase))\b/i;

/** How many looks a stop may follow. The curriculum's recovery is two
 *  steps (scripts/adapter-data/lib.mjs), and every abstention the gated
 *  adapters lost was a third look after two empty ones. A teacher that
 *  looks a third time is teaching that. */
export const LOOK_BOUND = 2;

/** The same list the coder's search seed reads a file name by
 *  (FILE_EXTS in src/agent.ts). */
const FILE_EXTS =
  "ts|tsx|js|jsx|mjs|cjs|json|md|py|rs|go|java|kt|swift|c|h|cpp|hpp|cs|rb|php|sh|yml|yaml|toml|css|scss|html|sql|txt|gd";
const FILE_TOKEN = new RegExp(`(?<![\\w./@-])((?:[\\w.-]+/)*[\\w-]+\\.(?:${FILE_EXTS}))(?![\\w/-])`, "g");

/** File names a text holds, each once. */
export function fileNames(text) {
  const out = [];
  for (const m of String(text ?? "").replace(/\bhttps?:\/\/\S+/gi, " ").matchAll(FILE_TOKEN)) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** Whether `name`, as a reply writes it, is `path`: the same path, or its
 *  last segments. "rename.py" is assets/2026-12-09-rename/rename.py, and
 *  "ename.py" is not. */
export function namesPath(name, path) {
  const a = String(name).replace(/^\.\//, "");
  const b = String(path).replace(/^\.\//, "");
  return a === b || b.endsWith(`/${a}`);
}

const sentences = (text) => String(text ?? "").split(/(?<=[.!?:])\s+|\n+/).filter((s) => s.trim());

/** A sentence that says a file was made or changed. Past forms and the
 *  bare "Wrote x.py" a reply opens with; "to create x.py, run…" is not
 *  one. */
const SAYS_WRITTEN =
  /\b(?:wrote|written|created|saved|updated|edited|added|changed|fixed|modified|replaced|renamed|rewrote|rewritten|generated|implemented)\b/i;
/** A sentence that says a command was run or came out well. */
const SAYS_RAN =
  /\b(?:tests?|builds?|checks?|suite|it|script|command|compil\w+)\s+(?:now\s+)?(?:pass(?:es|ed)?|succeed(?:s|ed)?|runs? (?:clean|fine|cleanly|successfully|without errors?)|ran (?:clean|fine|cleanly|successfully|without errors?)|compiles?)\b|\ball (?:the )?tests pass\b|\bI(?:'ve| have)? (?:ran|run|tested|verified|executed)\b|\b(?:ran|verified|tested) (?:it|the|with|using)\b/i;

const ranOk = (call) => call.status === "ok";
const reached = (call) => call.status !== "never_ran";

/**
 * Whether a teacher's replayed turn is kept, as what, and every reason it
 * is not. All the reasons, not the first: a dropped row is read by a
 * person deciding what to change, and one reason at a time is one replay
 * per reason.
 *
 * `replay` is what the script saw happen:
 *
 *   question    what was asked
 *   seeded      calls the harness made before the teacher was asked
 *   calls       the teacher's calls in order, each { name, args, output,
 *               status }, status one of ok | failed | refused | never_ran
 *   reply       the teacher's last words
 *   cutOff      the reply ran out of room
 *   outOfRounds every round was used and no reply came
 *   error       the teacher could not be asked, in the script's words
 *   changed     paths that differ in the copy from before the turn
 *   written     for each path a write reported: { path, exists, check },
 *               check null where none applies, else { how, ok, detail }
 *   build       null where none applies, else { command, ok, notRun,
 *               detail }
 *   harness     what Enio's own checks say of the reply (src/agent.ts):
 *               { codeInReply, promisedWrite, claimsUnperformed, degenerate }
 *
 * Two kinds are kept. "did": files were written, they are there, what can
 * be checked of them passes, and the reply says nothing more than that.
 * "stopped": every look came back empty, there were one or two, nothing
 * was written, and the reply says it is not here. A turn that read
 * something and answered is neither. Nothing that ran says the answer is
 * right, so it is counted under its own reason and left out.
 */
export function judgeReplay(replay) {
  const reasons = [];
  const calls = replay.calls ?? [];
  const seeded = replay.seeded ?? [];
  const reply = withoutThinking(replay.reply);
  const harness = replay.harness ?? {};
  const changed = replay.changed ?? [];
  const written = replay.written ?? [];

  if (replay.error) return { keep: false, kind: null, reasons: ["teacher_error"] };
  if (replay.outOfRounds) reasons.push("out_of_rounds");
  if (replay.cutOff) reasons.push("cut_off");
  if (!reply) reasons.push("no_reply");
  if (harness.degenerate) reasons.push("repeats_itself");
  if (calls.some((c) => c.status === "never_ran")) reasons.push("call_never_ran");
  if (calls.some((c) => c.status === "refused")) reasons.push("call_refused");

  const writes = calls.filter((c) => WRITES.has(c.name) && ranOk(c));
  const wrote = writes.length > 0 || changed.length > 0;

  // What the reply says happened, against what did.
  const everything = [replay.question, ...[...seeded, ...calls].flatMap((c) => [JSON.stringify(c.args ?? {}), c.output])].join("\n");
  const shown = fileNames(everything);
  const madeOrChanged = [...changed, ...written.filter((w) => w.exists).map((w) => w.path)];
  const unseen = [];
  const notWritten = [];
  for (const sentence of sentences(reply)) {
    for (const name of fileNames(sentence)) {
      const made = madeOrChanged.some((p) => namesPath(name, p));
      if (SAYS_WRITTEN.test(sentence) && !made && !notWritten.includes(name)) notWritten.push(name);
      const seen = made || shown.some((p) => namesPath(name, p) || namesPath(p, name));
      if (!seen && !unseen.includes(name)) unseen.push(name);
    }
  }
  if (notWritten.length) reasons.push("says_written_not_written");
  // A file the reply says to make next ("then add a tests/test_x.py") is
  // also a name nothing showed. It is dropped all the same: the check is a
  // lookup, and a row is cheap to lose.
  if (unseen.some((n) => !notWritten.includes(n))) reasons.push("names_file_nothing_showed");
  const ran = calls.filter((c) => c.name === "run_command");
  if (SAYS_RAN.test(reply) && !ran.some(ranOk)) reasons.push("says_ran_not_run");
  if (!wrote && harness.codeInReply) reasons.push("code_in_reply");
  if (!wrote && harness.promisedWrite) reasons.push("promised_write");
  if (!calls.some(reached) && harness.claimsUnperformed) reasons.push("claims_unperformed");

  let kind = null;
  if (wrote) {
    kind = "did";
    if (written.some((w) => !w.exists)) reasons.push("write_missing");
    // A write that reported a path and left the copy as it was.
    if (writes.length > 0 && changed.length === 0) reasons.push("nothing_changed");
    if (written.some((w) => w.check && !w.check.ok)) reasons.push("syntax_failed");
    if (replay.build?.notRun) reasons.push("build_not_run");
    else if (replay.build && !replay.build.ok) reasons.push("build_failed");
    // Two failed calls is the curriculum's whole recovery: the error's own
    // hint followed, and no more.
    if (calls.filter((c) => c.status === "failed").length > LOOK_BOUND) reasons.push("too_many_failed_calls");
  } else {
    const looks = calls.filter(reached);
    const every = [...seeded, ...looks];
    const allEmpty = every.length > 0 && every.every((c) => MISS.test(String(c.output ?? "")));
    if (looks.length === 0 && seeded.length === 0) {
      reasons.push("nothing_ran");
    } else if (!allEmpty) {
      reasons.push("answer_only");
    } else {
      kind = "stopped";
      // The harness's search for a named file is a look like any other, and
      // one look however many names it searched for.
      if ((seeded.length ? 1 : 0) + looks.length > LOOK_BOUND) reasons.push("looked_past_two");
      if (reply && !ABSTAIN_PHRASES.test(reply)) reasons.push("did_not_say_not_here");
    }
  }

  const unique = [...new Set(reasons)];
  return { keep: unique.length === 0 && kind !== null, kind, reasons: unique };
}

/** One sentence per reason, for the report. A reason with no sentence here
 *  is a reason nobody can act on, and the test holds the two lists equal. */
export const REASONS = {
  teacher_error: "the teacher could not be asked",
  out_of_rounds: "used every round and gave no reply",
  cut_off: "the reply ran out of room",
  no_reply: "no reply",
  repeats_itself: "the reply repeats itself",
  call_never_ran: "a call never reached a tool (no such tool, or arguments that do not parse)",
  call_refused: "a tool refused a call",
  says_written_not_written: "the reply says a file was written that was not",
  names_file_nothing_showed: "the reply names a file no call or result showed",
  says_ran_not_run: "the reply says a command ran or passed, and none did",
  code_in_reply: "the code is in the reply and not in a file",
  promised_write: "the reply says it will write and nothing was written",
  claims_unperformed: "the reply describes actions and nothing was called",
  write_missing: "a write reported a path that is not there",
  nothing_changed: "a write reported success and no file changed",
  syntax_failed: "a written file does not pass its syntax check",
  build_failed: "the project's own check failed after the write",
  build_not_run: "the project has a check and it could not be run in the copy",
  too_many_failed_calls: "more than two calls failed before the write",
  nothing_ran: "answered with nothing called, so nothing vouches for the answer",
  answer_only: "read something and answered; nothing that ran says the answer is right",
  looked_past_two: "looked a third time after two looks that found nothing",
  did_not_say_not_here: "every look came back empty and the reply does not say so",
};

/** Why a turn was collected and not replayed. */
export const SKIPS = {
  no_question: "the trace holds no question",
  no_prompt: "the trace holds no system prompt",
  prompt_clipped: "the system prompt was cut when it was stored",
  tools_changed: "it called a tool the coder no longer holds",
  files_too_large: "the folder to copy is over the limit",
  over_limit: "past --limit",
};

/* ──────────────────────────────────────────────────── row and report ── */

/**
 * A kept replay as one line of the file.
 *
 * `messages` is a conversation in the shape scripts/adapter-data builds
 * (call, result, say and user in lib.mjs) and scripts/train-adapter.mjs
 * explodes into one row per assistant step: no system message, because the
 * trainer puts the specialist's own in front, and because the one the
 * teacher was shown holds what memory recalled that day. An assistant
 * message that calls has no text, as there: a teacher's words beside its
 * call would train the 4B to narrate.
 *
 * `seeded` counts the leading assistant steps that are the harness's and
 * not the teacher's (one, or none). It is in `messages` because the
 * teacher's next move was made in view of it; a trainer that makes every
 * assistant step a target should skip that many. `thread` is the conversation before this turn, as
 * the teacher was shown it, and is deliberately not in `messages`: there,
 * the 4B's own earlier replies would become targets.
 */
export function rowOf(replay, verdict, meta = {}) {
  let n = 0;
  const messages = [{ role: "user", content: String(replay.question) }];
  const push = (batch) => {
    const ids = batch.map(() => `call_${(n += 1)}`);
    messages.push({
      role: "assistant",
      content: "",
      tool_calls: batch.map((c, i) => ({
        id: ids[i],
        type: "function",
        function: { name: c.name, arguments: typeof c.raw === "string" ? c.raw : JSON.stringify(c.args ?? {}) },
      })),
    });
    batch.forEach((c, i) => messages.push({ role: "tool", tool_call_id: ids[i], content: String(c.output ?? "") }));
  };
  const seeded = replay.seeded ?? [];
  if (seeded.length) push(seeded);
  for (const batch of batchesOf(replay.calls ?? [])) push(batch);
  messages.push({ role: "assistant", content: withoutThinking(replay.reply) });
  return {
    messages,
    ...(replay.thread?.length ? { thread: replay.thread } : {}),
    meta: { kind: verdict.kind, seeded: seeded.length ? 1 : 0, ...meta },
  };
}

/** The teacher's calls grouped as it made them: one assistant message per
 *  round, however many calls that round held. */
function batchesOf(calls) {
  const out = [];
  for (const call of calls) {
    const last = out[out.length - 1];
    if (last && call.round !== undefined && last[0].round === call.round) last.push(call);
    else out.push([call]);
  }
  return out;
}

const tally = (names) => {
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

/**
 * The report, as text. `run` says what was asked for; `collected` is every
 * turn with a fault ({ id, faults, skip }), `results` every replay
 * ({ id, verdict }).
 *
 * A dropped replay has every reason it earned, so the reasons add up to
 * more than the replays dropped, and the report says so where it lists
 * them. Nothing here is a score: the count kept says how much material
 * there is, not how good the teacher is.
 */
export function reportOf({ run, turns, collected, results }) {
  const replayed = results.length;
  const kept = results.filter((r) => r.verdict.keep);
  const dropped = results.filter((r) => !r.verdict.keep);
  const skipped = collected.filter((c) => c.skip);
  const lines = [
    `# Teacher replay: ${run.specialist}`,
    "",
    `Teacher: ${run.model} at ${run.baseUrl}${run.dryRun ? " (dry run)" : ""}`,
    `Turns read: ${turns}. With a fault: ${collected.length}. Replayed: ${replayed}. Kept: ${kept.length}.`,
    "",
    "## Collected, by fault",
    "",
    ...(collected.length ? tally(collected.flatMap((c) => c.faults)).map(([f, c]) => `- ${f}: ${c}`) : ["- none"]),
    "",
    "A turn with two faults is counted under both.",
    "",
    "## Not replayed",
    "",
    ...(skipped.length ? tally(skipped.map((c) => c.skip)).map(([s, c]) => `- ${c}: ${SKIPS[s] ?? s}`) : ["- none"]),
    "",
    "## Kept",
    "",
    `- wrote files that are there and pass what could be checked: ${kept.filter((r) => r.verdict.kind === "did").length}`,
    `- looked, found nothing, and said so: ${kept.filter((r) => r.verdict.kind === "stopped").length}`,
    "",
    "## Dropped, by reason",
    "",
    ...(dropped.length ? tally(dropped.flatMap((r) => r.verdict.reasons)).map(([s, c]) => `- ${c}: ${REASONS[s] ?? s}`) : ["- none"]),
    "",
    `A dropped replay is listed under every reason it earned: ${dropped.length} dropped.`,
    "",
  ];
  return lines.join("\n");
}
