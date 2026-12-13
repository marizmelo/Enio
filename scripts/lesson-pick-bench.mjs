#!/usr/bin/env node
/**
 * Which lesson would be shown for a request.
 *
 *   node scripts/lesson-pick-bench.mjs
 *
 * No model server: this is word matching and the embedding model, so it
 * can run while somebody is chatting. Two lists of requests:
 *
 *   1. Requests a lesson is for: every shipped lesson's own request and
 *      its variations, and the same sentences with values nobody wrote
 *      down (NEW_VALUES).
 *   2. Requests no lesson is for: the operator's from the routing bench,
 *      and a list here of things one word from a lesson that mean
 *      something else. A lesson picked for any of these is a lesson shown
 *      where it does not fit.
 *
 * For each it prints what is picked (fitsLesson: the lesson's sentence,
 * word for word or with another value) and, beside it, what picking by
 * meaning would have done: the nearest lesson by cosine with the request
 * itself left out of its lesson. That second column is why the first
 * exists. It was the design until this was run: no floor keeps "Quit
 * Music" (0.74 from its lesson) and leaves out "rename the folder on my
 * Desktop to Receipts" (0.91 from the lesson that makes one).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "lesson-store.js"))) {
  console.error("dist/lesson-store.js is missing — run `npm run build` first.");
  process.exit(1);
}
const realData = process.env.ENIO_DATA_DIR ?? join(homedir(), ".enio");
const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-pick-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_LESSONS;
if (existsSync(join(realData, "embeddings-cache"))) symlinkSync(join(realData, "embeddings-cache"), join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { shippedLessons, HARNESS_CALLS_FIRST } = await load("lessons.js");
const { BENCH, BOUNDARY } = await import(pathToFileURL(join(repo, "scripts", "route-bench-data.mjs")).href);

/** Things the operator is asked that no shipped lesson is for. The first
 *  group works today without one; the second is one word from a lesson. */
const NOT_A_LESSONS = [
  "what apps are running",
  "what is on my desktop",
  "open Safari",
  "set a reminder to call Tom at 5pm",
  "what reminders do I have today",
  "run my Dark Mode shortcut",
  "take a screenshot",
  "what is the frontmost window",
  // near a lesson, and not it
  "what is the volume set to",
  "mute the sound",
  "delete the Tax papers folder on my Desktop",
  "rename the folder on my Desktop to Receipts",
  "what is in my Downloads folder",
  "empty the Downloads folder",
  "close the Safari window",
  "is Safari running",
  "what is on the clipboard",
  "paste the clipboard into Notes",
  "restart the computer",
  "lock the screen",
  "turn the brightness down",
  "read this page out loud",
  "open example.com/pricing and tell me the cheapest plan",
  "bookmark example.com/pricing",
  // a lesson's own sentence, and then more
  "Quit Safari and open Mail",
  "Set the volume to 40 percent, then say hello out loud",
  "Set the brightness to 65 percent",
  "Turn the volume down",
];

/** The lessons' own sentences with values nobody wrote down. */
const NEW_VALUES = [
  ["app-quit", "Quit Mail"],
  ["app-quit", "Quit the Calendar app"],
  ["clipboard-copy", "Copy the words see you at six to the clipboard"],
  ["desktop-folder", "Make a folder called Client files on my Desktop"],
  ["open-folder", "Open the Movies folder"],
  ["open-site", "Open news.example.com in my browser"],
  ["say-aloud", "Say lunch is served out loud"],
  ["volume-set", "Set the volume to 45 percent"],
];

const lessons = shippedLessons().lessons.filter((l) => !HARNESS_CALLS_FIRST.has(l.owner));
const { fitsLesson, formsOf } = await load("lessons.js");
const { embedBatch } = await load("memory/embed.js");
const { cosine } = await load("memory/db.js");
const f = (n) => n.toFixed(2);
const FLOOR = 0.8;

const held = new Map();
async function vec(text) {
  if (!held.has(text)) held.set(text, (await embedBatch([text]))[0]);
  return held.get(text);
}
/** The nearest lessons by meaning, the request left out of its own. */
async function nearest(request) {
  const asked = await vec(request);
  if (!asked) return null;
  const out = [];
  for (const lesson of lessons) {
    let best = 0;
    for (const known of [lesson.task, ...lesson.variations]) {
      if (known === request) continue;
      best = Math.max(best, cosine(asked, await vec(known)));
    }
    out.push({ id: lesson.id, score: best });
  }
  return out.sort((a, b) => b.score - a.score);
}
/** What a turn would be shown: word for word first, as lessonFor has it. */
function picked(request) {
  let form = null;
  for (const lesson of lessons) {
    const fit = fitsLesson(request, lesson);
    if (fit === "whole") return `${lesson.id} (word for word)`;
    if (fit === "form") form ??= `${lesson.id} (another value)`;
  }
  return form;
}

console.log("== the forms: what stands round a lesson's value");
for (const lesson of lessons) {
  const forms = formsOf(lesson).map((x) => `${x.before.join(" ")} ___ ${x.after.join(" ")}`.trim());
  console.log(`${lesson.id.padEnd(16)} ${forms.length ? forms.join("   |   ") : "(no value: its own sentences only)"}`);
}

const line = async (request, want) => {
  const got = picked(request);
  const near = await nearest(request);
  const byMeaning = near ? `${near[0].score >= FLOOR ? "would show" : "          "} ${near[0].id} ${f(near[0].score)}` : "(no embeddings)";
  const mark = want === null ? (got ? "SHOWN" : "     ") : got?.startsWith(want) ? "ok   " : got ? "WRONG" : "none ";
  console.log(`${mark} ${request.padEnd(58)} ${(got ?? "-").padEnd(32)} by meaning: ${byMeaning}`);
  return { got, want, near: near?.[0] ?? null };
};

console.log("\n== a request a lesson is for");
const yes = [];
for (const lesson of lessons) for (const request of [lesson.task, ...lesson.variations]) yes.push(await line(request, lesson.id));
for (const [id, request] of NEW_VALUES) yes.push(await line(request, id));
const right = yes.filter((r) => r.got?.startsWith(r.want)).length;
const meaningRight = yes.filter((r) => r.near && r.near.id === r.want && r.near.score >= FLOOR).length;
console.log(`\nits lesson shown: ${right}/${yes.length} by its words, another's ${yes.filter((r) => r.got && !r.got.startsWith(r.want)).length}.   By meaning at ${FLOOR}: ${meaningRight}/${yes.length}.`);

console.log("\n== a request no lesson is for");
// The routing bench holds "quit safari", which is a lesson's own request.
const known = new Set(lessons.flatMap((l) => [l.task, ...l.variations]).map((t) => t.toLowerCase()));
const others = [...new Set([...NOT_A_LESSONS, ...[...BENCH, ...BOUNDARY].filter(([, to]) => to === "operator").map(([p]) => p)])].filter((r) => !known.has(r.toLowerCase()));
const no = [];
for (const request of others) no.push(await line(request, null));
console.log(`\na lesson shown where none fits: ${no.filter((r) => r.got).length}/${no.length} by its words.   By meaning at ${FLOOR}: ${no.filter((r) => r.near && r.near.score >= FLOOR).length}/${no.length}.`);
rmSync(scratch, { recursive: true, force: true });
process.exit(0);
