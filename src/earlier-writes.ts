/**
 * An agent's earlier writes, shown to it as the calls they were.
 *
 * A thread reaches a turn as text. A turn that wrote two files and then
 * said "✅ Updated `src/App.jsx`:" over the code is, three messages later,
 * a reply with code in it and nothing behind it, and the coder answered
 * the next request in that shape: the code in the reply, a line saying it
 * was updated, and no call. Four of the owner's turns in eight one
 * evening. This is the keeper's lesson again (formsAsCalls in
 * tools/records.ts): what an earlier turn did has to be in view as what
 * it did.
 *
 * What was called is not in the thread, so it is read from the trace: a
 * turn is matched to its reply word for word, and a turn that cannot be
 * matched is left as the text it is. The code a reply repeats after
 * writing it is taken out of the reply, so the file is in view once, in
 * the call, and the reply is the short account a reply should be.
 *
 * Only at the model boundary, only for turns before this one, and only
 * within `capChars` of arguments, newest first: a whole file in every
 * earlier call would crowd out the turn's own work, and the newest turn
 * is the one a model copies.
 */

/** The tools whose calls are a write to a file. */
export const WRITE_TOOLS = ["write_file", "edit_file"] as const;

export interface TracedTurn {
  question: string;
  reply: string;
  writes: Array<{ name: string; args: string; output: string }>;
}

interface Msg {
  role: string;
  content: string | null;
  tool_calls?: unknown[];
}

const squeeze = (text: string): string => text.replace(/\s+/g, "");

/** The text a write put in a file: all of it, or the passage that went in. */
function written(args: Record<string, unknown>): string {
  for (const key of ["content", "new_string"]) if (typeof args[key] === "string") return args[key] as string;
  return "";
}

/**
 * A reply without the code it only repeats. A block is taken out when it
 * is what a write of the same turn put in a file, or a part of that, or
 * holds all of it; a block of anything else (a command to run, a piece
 * that was never written) stays. The line that led to it ends in a full
 * stop where it ended in a colon.
 */
export function withoutWrittenCode(reply: string, texts: string[]): string {
  const files = texts.map(squeeze).filter((t) => t.length >= 20);
  if (files.length === 0) return reply;
  const out = reply.replace(/[ \t]*```[^\n]*\n([\s\S]*?)```[ \t]*\n?/g, (block, body: string) => {
    const code = squeeze(body);
    if (code.length < 20) return block;
    return files.some((f) => f.includes(code) || code.includes(f)) ? "\u0000" : block;
  });
  if (!out.includes("\u0000")) return reply;
  return out
    .replace(/:[ \t]*\n+\u0000/g, ".\n")
    .replace(/\u0000/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

/**
 * `messages` with the turns before `before` that wrote something shown as
 * the calls, their results, and the reply. `turns` is the conversation's
 * trace, oldest first.
 */
export function writesAsCalls<M extends Msg>(messages: M[], before: number, turns: TracedTurn[], capChars: number): M[] {
  if (turns.length === 0 || capChars <= 0) return messages;
  // Each exchange before this turn: what was asked, and the reply to it.
  const exchanges: Array<{ ask: number; reply: number }> = [];
  let ask = -1;
  for (let i = 0; i < before && i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "user") ask = i;
    else if (ask >= 0 && m.role === "assistant" && typeof m.content === "string" && !m.tool_calls?.length) {
      const last = exchanges[exchanges.length - 1];
      // The last thing said under a request is the reply to it.
      if (last && last.ask === ask) last.reply = i;
      else exchanges.push({ ask, reply: i });
    }
  }
  // A turn is its request and its reply, word for word; the same pair
  // twice is taken newest first, as the thread is read below.
  const key = (question: string, reply: string) => `${question.trim()}\u0000${reply.trim()}`;
  const byWords = new Map<string, TracedTurn[]>();
  for (const turn of turns) {
    const k = key(turn.question, turn.reply);
    byWords.set(k, [...(byWords.get(k) ?? []), turn]);
  }
  const shown = new Map<number, { calls: Array<{ name: string; args: Record<string, unknown>; output: string }> }>();
  let spent = 0;
  for (let e = exchanges.length - 1; e >= 0; e--) {
    const { ask: a, reply: r } = exchanges[e]!;
    const turn = byWords.get(key(String(messages[a]!.content ?? ""), String(messages[r]!.content ?? "")))?.pop();
    if (!turn || turn.writes.length === 0) continue;
    const calls: Array<{ name: string; args: Record<string, unknown>; output: string }> = [];
    let cost = 0;
    for (const w of turn.writes) {
      let args: unknown;
      try {
        args = JSON.parse(w.args);
      } catch {
        args = null;
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        calls.length = 0;
        break;
      }
      calls.push({ name: w.name, args: args as Record<string, unknown>, output: w.output });
      cost += w.args.length;
    }
    // A turn is shown whole or not at all, and nothing older than the
    // first that does not fit: half of what a turn wrote is not what it did.
    if (calls.length === 0) continue;
    if (spent + cost > capChars) break;
    spent += cost;
    shown.set(r, { calls });
  }
  if (shown.size === 0) return messages;
  const out: M[] = [];
  messages.forEach((m, at) => {
    const turn = shown.get(at);
    if (!turn) {
      out.push(m);
      return;
    }
    const ids = turn.calls.map((_, k) => `wrote_${at}_${k}`);
    out.push({
      role: "assistant",
      content: "",
      tool_calls: turn.calls.map((c, k) => ({ id: ids[k], type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
    } as unknown as M);
    turn.calls.forEach((c, k) => {
      out.push({ role: "tool", tool_call_id: ids[k], name: c.name, content: c.output.split("\n")[0]!.slice(0, 240) || "Done." } as unknown as M);
    });
    out.push({ ...m, content: withoutWrittenCode(String(m.content ?? ""), turn.calls.map((c) => written(c.args))) });
  });
  return out;
}
