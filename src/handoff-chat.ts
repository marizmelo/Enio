import { mkdirSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, relative } from "node:path";
import { placeOwnFile } from "./assets.js";
import { config } from "./config.js";
import { conversationMessages } from "./memory/store.js";

/**
 * A conversation written up for an AI the person has on this machine.
 *
 * The arrow under a reply asks a bigger model. With a key saved that is a
 * cloud turn, which answers in the conversation and can act. A CLI agent
 * (Claude Code) has no key here and cannot be given Enio's tools, so what
 * it can be given is a file: the request, what Enio answered, and the
 * conversation before it. The hand-off already runs a file through a CLI
 * and brings the answer back as a file.
 *
 * What was wrong with the hand-off as it stood is who wrote the file. The
 * owner pressed the arrow after "set volume to 60%" failed, and Enio's own
 * model composed a prompt about "packaging a prompt", for a request it had
 * just shown it could not do. So this file is the harness's: fixed
 * instructions, the kind of computer, and the stored messages as they are.
 * No model is asked for any of it, the way a teach file is written from
 * the trace and not retold.
 *
 * Nothing here sends anything. This module reads a conversation and writes
 * a file; the file leaves by the hand-off's own run, started by the route
 * a person's press reaches.
 */

export class HandoffChatRefused extends Error {}

/** One message at most this long in the file, and the file this long: the
 *  newest end of a long conversation is the part the request is about. */
const MESSAGE_LIMIT = 6_000;
const BEFORE_LIMIT = 40_000;

/** A request for the old hand-off, and the prompt Enio's model wrote for
 *  it: neither is part of what the person was asking about. */
const PACKAGING = /^(?:\/ask-bigger-model\b|(?:@\w+\s+)?The answer was not enough\. Package this task into a handoff prompt)/i;

const plain = (text: string): string => text.replace(/\s+@canvas$/i, "").replace(/\s+/g, " ").trim().toLowerCase();
const clipped = (text: string): string =>
  text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT).trimEnd()}\n[… the rest of this message is left out]` : text;

/** The system and its version. Nothing that names the machine or the person. */
function computerKind(): string {
  const system = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
  return `${system} (${process.platform} ${release()}, ${process.arch})`;
}

export interface ChatMessage {
  role: string;
  content: string;
}

/**
 * The file's text. `request` is the message the reply was to, as the
 * window holds it; it is found in the stored conversation, newest first,
 * and what is written is what is stored. Null when it is not there.
 */
export function conversationText(messages: ChatMessage[], request: string, computer = computerKind()): string | null {
  const wanted = plain(request);
  if (!wanted || PACKAGING.test(request.trim())) return null;
  // Without the hand-off requests and what was written for them.
  const kept: ChatMessage[] = [];
  let skipping = false;
  for (const m of messages) {
    if (m.role === "user") skipping = PACKAGING.test(m.content.trim());
    if (!skipping && (m.role === "user" || m.role === "assistant") && m.content.trim()) kept.push(m);
  }
  let at = -1;
  for (let i = kept.length - 1; i >= 0; i--) {
    if (kept[i]!.role === "user" && plain(kept[i]!.content) === wanted) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const asked = kept[at]!.content.trim();
  const replies: string[] = [];
  for (let i = at + 1; i < kept.length && kept[i]!.role === "assistant"; i++) replies.push(clipped(kept[i]!.content.trim()));

  // The conversation before it, newest kept when it is long.
  const before: string[] = [];
  let room = BEFORE_LIMIT;
  let left = 0;
  for (let i = at - 1; i >= 0; i--) {
    const m = kept[i]!;
    const text = `**${m.role === "user" ? "Person" : "Enio"}:**\n\n${clipped(m.content.trim())}`;
    if (text.length > room) {
      left = i + 1;
      break;
    }
    room -= text.length;
    before.unshift(text);
  }

  const title = asked.replace(/\s+/g, " ").slice(0, 120);
  return [
    `# Hand-off: ${title}`,
    "",
    "You are asked in place of Enio, a small AI assistant that runs on this person's computer. " +
      "It was asked the request below and its reply was not enough. Answer the request yourself, for the person.",
    "",
    "- Answer the request. Do not describe how you would go about answering it.",
    "- You cannot run anything on their computer from here. When the answer is something to run, give the exact " +
      "command or script in a code block and say in a line what it does. Prefer a terminal command to clicking " +
      "through a window.",
    "- If something you would need is not in what follows, say what it is in one line and answer as far as you can.",
    "",
    `The computer: ${computer}.`,
    "",
    "## The request",
    "",
    clipped(asked),
    "",
    "## What Enio replied",
    "",
    replies.length > 0 ? replies.join("\n\n---\n\n") : "(nothing)",
    "",
    "## The conversation before it",
    "",
    before.length > 0
      ? `${left > 0 ? `[The ${left} earliest message${left === 1 ? " is" : "s are"} left out.]\n\n` : ""}${before.join("\n\n")}`
      : "(this was the first message)",
    "",
  ].join("\n");
}

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

/** Writes the file as an asset of its own and answers with its path, as the tools address it. */
export function writeConversationFile(sessionId: string, request: string): { path: string } {
  const text = conversationText(conversationMessages(sessionId), request);
  if (text === null) {
    throw new HandoffChatRefused("That request is not in this conversation as Enio has it stored, so there is nothing to write up.");
  }
  const slug = slugOf(request);
  const target = placeOwnFile(
    { request: `Hand-off: ${request}`, source: "chat", conversationId: sessionId },
    `handoff-chat${slug ? `-${slug}` : ""}.md`,
  );
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
  return { path: relative(config.workspace, target) };
}
