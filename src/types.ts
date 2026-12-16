import type { BuiltinToolName } from "./tool-traits.js";

/** Shared shapes. Deliberately close to the OpenAI wire format so the
 *  server module can pass things through with minimal translation. */

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Maple emits <think> blocks; we strip them from content and keep them here. */
  reasoning?: string;
}

export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  [k: string]: unknown;
}

/**
 * Structured display data a tool may emit alongside its text.
 *
 * The type is a closed set for the same reason the memory schema is: open-ended
 * types produce `map`, `Map` and `location_map` as three renderers for one
 * thing. A client that does not know a type renders the text instead, so adding
 * one here never breaks an older client.
 */
export type Widget =
  | { type: "clock"; label: string; iso: string; zone: string }
  /**
   * A question the harness asks, with its answers as buttons. Each button
   * sends `send` as an ordinary message from the person, so the answer is
   * in the thread in words and nothing is kept between the turns.
   */
  | {
      type: "choice";
      id: string;
      question: string;
      options: Array<{ label: string; detail?: string; send: string }>;
    }
  | {
      type: "weather";
      place: string;
      condition: string;
      temperature: number;
      feelsLike: number;
      high: number;
      low: number;
      rainChance: number;
    }
  /**
   * An action the model wants to take and has not taken. Carries the exact
   * script so the user approves what will actually run, rather than a
   * description of it -- a summary the model wrote is not a thing to consent
   * to when the model is the unreliable part.
   */
  | {
      type: "plan";
      id: string;
      summary: string;
      steps: Array<{ summary: string; script: string }>;
      /** What was asked, when known: what Try again asks again. */
      request?: string | null;
      /** `saved:<name>` for a script the person saved, offered again;
       *  `open` for an app the model went to open unasked; `reminder`
       *  for one the harness compiled from the request (reminders.ts);
       *  `alarm` for one with an alarm step that holds a date; `go:<browser>`
       *  for a page to show, read off the request (agent.ts, goToRequest). */
      source?: string | null;
      /** Set when it already ran, without asking, because the person
       *  greenlit it (plans.ts, runWithoutAsking): the card shows what ran
       *  and offers to ask first next time, and has nothing to approve. */
      ran?: { status: "approved" | "saved" | "failed"; results: Array<{ step: number; summary: string; output: string; ok: boolean }> };
    }
  /**
   * A message Enio wrote and has not sent (outbox.ts). The card shows the
   * stored draft; Send, the edits and Discard all act on that row by id.
   * `sendingOn` says whether Send can work on this machine at all.
   */
  | {
      type: "mail";
      id: string;
      revision: number;
      from: string;
      to: string[];
      cc: string[];
      subject: string;
      body: string;
      sendingOn: boolean;
    }
  /**
   * An alarm or timer of Enio's own (alarms.ts). The card asks the agent
   * what the row says now, so one drawn an hour ago still tells waiting
   * from rung, and Cancel acts on the row by id.
   */
  | { type: "alarm"; id: string; at: number; label: string; timer: boolean; status: string }
  /**
   * A picture the user should see with their own eyes — a screenshot,
   * primarily. The vision model's text stands alone as always; the widget
   * exists because that text is a *reading*, and the pixels are the check on
   * it. `path` is workspace-relative so clients resolve it through the same
   * bridge every other file preview uses; content never rides the stream.
   */
  | { type: "image"; path: string; caption?: string }
  /**
   * Files located by name, usually outside the workspace, where no other
   * affordance can reach them. Absolute paths: the desktop offers Open and
   * Show in Finder through guarded IPC, and a client without the renderer
   * loses nothing — the text lists the same locations.
   */
  | { type: "found_files"; paths: string[] }
  /**
   * Rows of one of the person's own apps (apps/): a view, or what a search
   * found. The first rows only; the card opens the app for the rest.
   */
  | {
      type: "records";
      app: string;
      appName: string;
      /** The view these are, when they are one: where the card opens. */
      view: string | null;
      title: string;
      collection: string;
      columns: Array<{ id: string; label: string }>;
      rows: Array<{ id: string; title: string; cells: Record<string, string> }>;
      total: number;
    }
  /**
   * A row filled in for the person to save (tools/records.ts). Stored as a
   * proposal in the app's own file, so the card acts on that by id: Save
   * writes the row from what the form holds, once.
   */
  | {
      type: "form";
      id: string;
      /** The app whose turn filled this in: where the form is saved through. */
      app: string;
      /** The app the row lives in, which is what the card says and opens. */
      appName: string;
      home?: string;
      collection: string;
      singular: string;
      /** The row being changed; null for a new one. */
      recordId: string | null;
      title: string | null;
      status: "pending" | "saved" | "discarded";
      fields: Array<{
        id: string;
        label: string;
        type: string;
        required: boolean;
        options?: Array<{ value: string; label: string }>;
        collection?: string;
        many?: boolean;
      }>;
      values: Record<string, unknown>;
      /** A referenced row's id → what it is called. */
      titles: Record<string, string>;
      /** The fields this proposal sets: what the card marks. */
      changed: string[];
    }
  /**
   * A draft plan for a request that takes more than one agent (flow.ts).
   * Unlike `plan` above it is not stored server-side: the client holds the
   * graph, sends it back to run, and the outcome returns to the thread as
   * a reply. `ran` is set on restore when the trace shows it already did,
   * and then `nodes` and `edges` are the graph that last ran (ranGraph),
   * which an edit on the canvas may have changed, and `runId` is that run,
   * for Save to adopt. A run recorded without its graph leaves the draft's
   * steps and no `runId`. An edit that has not run is the card's alone, as
   * a plan's is.
   */
  | {
      type: "flow";
      id: string;
      ran?: "succeeded" | "failed" | "cancelled";
      runId?: string;
      request: string;
      nodes: Array<{ id: string; abilityId: string; title: string; agent: string; prompt: string }>;
      edges: Array<{ from: string; to: string }>;
    };

/**
 * What a tool hands back.
 *
 * A bare string is still valid and is what almost every tool returns. The
 * object form exists for tools that can also be *shown*: `text` is what the
 * model reads and what any client without a renderer displays, so it must
 * stand alone. The widget is additive — never the only copy of the answer.
 */
export type ToolOutput =
  | string
  | {
      text: string;
      widget?: Widget;
      /**
       * The reply for the turn, written by the harness. When a tool sets
       * it the turn ends after this batch of calls: this is what the
       * person reads, and the model gets no further round. For the one
       * kind of result the model must not be the one to report -- after
       * writing a message it said "sent".
       */
      final?: string;
      /**
       * Something the USER should know, which the model must not be told.
       *
       * The distinction is the same one attachments already make: telling the
       * model its eyesight is limited makes it announce the limitation instead
       * of answering, while the person reading the window is the only one who
       * can act on it. A screenshot read by OCR is the case this exists for --
       * without it the reply says "no error is visible" and nothing says that
       * nothing ever looked at the pixels, which reads as the agent being
       * unable to see rather than as a model not being installed.
       */
      notice?: string;
    };

/** The text of a tool result, whichever form it came back in. */
export const toolText = (out: ToolOutput): string =>
  typeof out === "string" ? out : out.text;

interface ToolShape {
  name: string;
  description: string;
  parameters: JsonSchema;
  server?: string;
  run(args: Record<string, unknown>): Promise<ToolOutput>;
}

/**
 * A tool this codebase defines. Its name has to be a row of the traits table
 * (tool-traits.ts), so a definition nobody classified does not compile --
 * including one this machine would withhold, which no test here could see.
 */
export interface BuiltinTool extends ToolShape {
  name: BuiltinToolName;
  origin: "builtin";
}

/** A tool an MCP server brought. No row: see traitsOf for what that means. */
export interface McpTool extends ToolShape {
  origin: "mcp";
}

/**
 * Any tool. A union and not one shape with `origin: "builtin" | "mcp"`, so
 * that "builtin" cannot be written beside a name the table does not hold:
 * the guarantee sits on the definition, not on the one list in
 * buildRegistry that a new path could route around.
 */
export type ToolDef = BuiltinTool | McpTool;

/** OpenAI-format tool definition, i.e. what actually goes on the wire. */
export interface WireTool {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchema };
}

export const toWireTool = (t: ToolDef): WireTool => ({
  type: "function",
  function: { name: t.name, description: t.description, parameters: t.parameters },
});
