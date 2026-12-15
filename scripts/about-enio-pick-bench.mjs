#!/usr/bin/env node
/**
 * Which of the lines a person wrote about Enio a message would bring up.
 *
 *   node scripts/about-enio-pick-bench.mjs
 *
 * No model server: this is the embedding model alone, so it can run while
 * somebody is chatting. It sets RELATED_FLOOR in src/memory/about-enio.ts.
 *
 * Ten lines of the kind a person writes (tastes and traits, made up), and
 * two lists of messages:
 *
 *   1. Messages a line is for, each with the line it should bring up, or
 *      none when it asks about a taste nobody wrote ("what's your favourite
 *      food?"): there the right answer is nothing, and the harness then
 *      says nothing is kept.
 *   2. Messages no line is for: every request of the routing bench, which
 *      are tasks, and a few things people say in passing. A line that
 *      comes up for one of these is a taste riding along where nobody asked
 *      about him. Only the generalist hears his lines (agent.ts), so the
 *      ones routed elsewhere are counted apart.
 *
 * Each line is embedded as it is stored ("likes jazz"), which is what the
 * code does, and, for comparison, as it is shown ("Enio likes jazz."): the
 * name and the full stop make every line alike and the message says "you",
 * so that form found 7 related lines of 18 where the bare one found 15. A
 * taste question is counted apart, because for it nothing coming up is an
 * answer: the harness says nothing is kept and he says he has not picked
 * one. Read the scores, not only the counts.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "memory", "about-enio.js"))) {
  console.error("dist/memory/about-enio.js is missing — run `npm run build` first.");
  process.exit(1);
}
const realData = process.env.ENIO_DATA_DIR ?? join(homedir(), ".enio");
const scratch = mkdtempSync(join(tmpdir(), "enio-about-pick-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
if (existsSync(join(realData, "embeddings-cache"))) symlinkSync(join(realData, "embeddings-cache"), join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { embedBatch } = await load("memory/embed.js");
const { cosine } = await load("memory/db.js");
const { aboutSentence, asksEnioTaste, RELATED_FLOOR, TASTE_FLOOR } = await load("memory/about-enio.js");
const { BENCH, BOUNDARY } = await import(pathToFileURL(join(repo, "scripts", "route-bench-data.mjs")).href);

const LINES = {
  jazz: "likes jazz",
  space: "is curious about space",
  sheets: "finds spreadsheets calming",
  green: "'s favourite colour is green",
  tea: "prefers tea to coffee",
  rain: "loves rainy mornings",
  scifi: "enjoys old science fiction films",
  puns: "likes puns",
  cats: "is fond of cats",
  maps: "thinks maps are beautiful",
};

/** [message, the line it should bring up, or null for none]. */
const FOR_A_LINE = [
  ["what music do you like?", "jazz"],
  ["do you like jazz?", "jazz"],
  ["what kind of music are you into?", "jazz"],
  ["I've been listening to a lot of Miles Davis lately", "jazz"],
  ["what's your favourite colour?", "green"],
  ["do you like green?", "green"],
  ["tea or coffee?", "tea"],
  ["do you drink coffee?", "tea"],
  ["are you into astronomy?", "space"],
  ["did you see the photos from the new space telescope?", "space"],
  ["what's your favourite movie?", "scifi"],
  ["have you seen Blade Runner?", "scifi"],
  ["do you like cats or dogs?", "cats"],
  ["my cat knocked my coffee over again", "cats"],
  ["it's raining again this morning", "rain"],
  ["I just built a budget spreadsheet for the month", "sheets"],
  ["do you like wordplay?", "puns"],
  ["I love old maps", "maps"],
  ["what's your favourite food?", null],
  ["what sport do you like?", null],
  ["do you like poetry?", null],
  ["what's your favourite season?", null],
  ["are you a morning person?", null],
];

/** Things said to the generalist in passing that are about nothing of his. */
const IN_PASSING = [
  "hi",
  "thanks!",
  "good morning",
  "how are you today?",
  "what time is it?",
  "what can you do?",
  "tell me a fun fact",
  "what's 15% of 240?",
  "how do I connect my Google calendar?",
  "translate 'good morning' into Portuguese",
  "explain compound interest simply",
  "write a haiku about autumn",
  "what's the capital of Australia?",
  "I'm tired today",
];

const ids = Object.keys(LINES);
const forms = {
  stored: ids.map((id) => LINES[id]),
  shown: ids.map((id) => aboutSentence(LINES[id], "Enio")),
};
const messages = [
  ...FOR_A_LINE.map(([m, line]) => ({ m, line, kind: "for" })),
  ...IN_PASSING.map((m) => ({ m, line: null, kind: "passing", agent: "generalist" })),
  ...[...BENCH, ...BOUNDARY].map(([m, agent]) => ({ m, line: null, kind: "task", agent: Array.isArray(agent) ? agent[0] : agent })),
].map((x) => ({ ...x, taste: asksEnioTaste(x.m, "Enio") }));
const vectors = await embedBatch([...messages.map((x) => x.m), ...forms.stored, ...forms.shown]);
if (vectors.some((v) => !v)) {
  console.error("The embedding model did not answer (is it in ~/.enio/embeddings-cache?).");
  process.exit(1);
}
const msgVec = vectors.slice(0, messages.length);
const lineVec = {
  stored: vectors.slice(messages.length, messages.length + ids.length),
  shown: vectors.slice(messages.length + ids.length),
};

const f3 = (n) => n.toFixed(3);
for (const form of ["stored", "shown"]) {
  console.log(`\n=== lines embedded as ${form === "stored" ? 'stored ("likes jazz"): what the code does' : 'shown ("Enio likes jazz."): for comparison'} ===\n`);
  const scores = messages.map((x, i) => ids.map((id, j) => ({ id, s: cosine(msgVec[i], lineVec[form][j]) })).sort((a, b) => b.s - a.s));
  console.log("Messages a line is for (T: sure to be a taste of his, t: \"do you like X?\"): the expected line's score; the nearest other line");
  FOR_A_LINE.forEach(([m, line], i) => {
    const row = scores[i];
    const own = line ? row.find((r) => r.id === line) : null;
    const other = row.find((r) => r.id !== line);
    console.log(`  ${{ his: "T", perhaps: "t" }[messages[i].taste] ?? " "} ${own ? f3(own.s) : "  -  "} ${String(line ?? "none").padEnd(6)} other ${f3(other.s)} ${other.id.padEnd(6)} ${m}`);
  });
  const worst = messages
    .map((x, i) => ({ ...x, top: scores[i][0] }))
    .filter((x) => x.kind !== "for")
    .sort((a, b) => b.top.s - a.top.s)
    .slice(0, 12);
  console.log("\nNearest among messages no line is for:");
  for (const x of worst) console.log(`  ${f3(x.top.s)} ${x.top.id.padEnd(6)}  [${x.agent}] ${x.m}`);

  const tasteWanted = messages.filter((x) => x.kind === "for" && x.taste && x.line).length;
  const tasteNone = messages.filter((x) => x.kind === "for" && x.taste && !x.line).length;
  const otherWanted = messages.filter((x) => x.kind === "for" && !x.taste && x.line).length;
  console.log("\nfloor | taste: its line up, nothing up where none is kept (T is then told so), a wrong line up | other: its line up, a wrong line up | up where none is for: generalist / any agent");
  for (let t = 0.55; t <= 0.751; t += 0.01) {
    const c = { tr: 0, tn: 0, tw: 0, or: 0, ow: 0, gs: 0, as: 0 };
    messages.forEach((x, i) => {
      const up = scores[i].filter((r) => r.s >= t).slice(0, 3).map((r) => r.id);
      if (x.kind === "for") {
        const wrong = up.filter((id) => id !== x.line).length;
        if (x.taste) {
          if (x.line && up.includes(x.line)) c.tr++;
          if (!x.line && up.length === 0) c.tn++;
          c.tw += wrong;
        } else {
          if (x.line && up.includes(x.line)) c.or++;
          c.ow += wrong;
        }
      } else if (up.length > 0) {
        c.as++;
        if (x.agent === "generalist") c.gs++;
      }
    });
    const at = (floor) => Math.abs(t - floor) < 0.001;
    const mark = [at(TASTE_FLOOR) ? "TASTE_FLOOR (the taste columns)" : "", at(RELATED_FLOOR) ? "RELATED_FLOOR (the other columns)" : ""].filter(Boolean).join(", ");
    console.log(`  ${t.toFixed(2)} | ${c.tr}/${tasteWanted}, ${c.tn}/${tasteNone}, ${c.tw} | ${c.or}/${otherWanted}, ${c.ow} | ${c.gs} / ${c.as}${mark ? `  <- ${mark}` : ""}`);
  }
}
rmSync(scratch, { recursive: true, force: true });
