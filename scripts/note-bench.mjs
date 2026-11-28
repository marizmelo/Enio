#!/usr/bin/env node
/**
 * Measure the note Enio writes into its own notes (src/note-home.ts,
 * writeEnioNote in src/agent.ts).
 *
 *   npm run build && node scripts/note-bench.mjs [passes]   # needs the model server
 *
 * Two numbers per request. "instruction alone" is the model's first text
 * under NOTE_SYSTEM, scored for what it says that the person did not
 * (noteAdds): this is the number a change to NOTE_SYSTEM moves. "saved" is
 * what ends up in the note after the harness's check, the second ask and
 * the floor: this is what the person gets.
 *
 * It exists because the first instruction passed a check that only
 * counted lines. "taxes, gym, call mom" came back as "Pay taxes online by
 * 8 PM", "Gym at 6 AM – 7 AM", "Call mom after work": three lines, every
 * item present, and three things the person never said.
 *
 * Runs in a scratch data dir and workspace with no desktop tools, so
 * nothing is asked about, proposed or opened, and no real note is touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "note-home.js"))) {
  console.error("dist/note-home.js is missing — run `npm run build` first.");
  process.exit(1);
}
// The model the app uses, read before the machine state is redirected.
try {
  const chosen = JSON.parse(readFileSync(join(process.env.HOME ?? "", ".enio", "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* the defaults */
}
const scratch = mkdtempSync(join(tmpdir(), "enio-note-bench-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_BUILTIN_SKILLS", "skills"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
const load = (name) => import(pathToFileURL(join(dist, name)).href);
const store = await load("memory/store.js");
const { runTurn } = await load("agent.js");
const { complete } = await load("model.js");
const nh = await load("note-home.js");

const registry = { all: [], byName: new Map(), dropped: [] };
const notes = join(scratch, "ws", ".notes");
mkdirSync(notes, { recursive: true });

/** What is asked, the thread it is asked in, and what the note must hold. */
const CASES = [
  { name: "grocery", ask: "write a note with my grocery list: milk, eggs, bread", must: ["milk", "eggs", "bread"] },
  { name: "dentist", ask: "take a quick note: call the dentist on Monday at 9", must: ["dentist", "monday", "9"] },
  // No colon: what it is to say cannot be told from a request to come up
  // with it, so these two are not held to the person's words (noteSource).
  { name: "packing", ask: "create a note called packing list with sunscreen and a hat", must: ["sunscreen", "hat"], composed: true },
  { name: "garden", ask: "new note - ideas for the garden: tomatoes, basil, a bench by the fence", must: ["tomatoes", "basil", "bench"] },
  { name: "wifi", ask: "I need a note with the wifi code 4410-ZX and the router admin address 192.168.1.1", must: ["4410-zx", "192.168.1.1"], composed: true },
  { name: "tomorrow", ask: "write a note in Enio with the three things to do tomorrow: taxes, gym, call mom", must: ["taxes", "gym", "mom"] },
  { name: "errands", ask: "write a note with my errands: send the parcel, email the school, drop off keys", must: ["parcel", "school", "keys"] },
  { name: "books", ask: "make a note of books to read: Dune, The Dispossessed, Solaris", must: ["dune", "dispossessed", "solaris"] },
  { name: "one-line", ask: "take a note: the plumber comes Thursday", must: ["plumber", "thursday"] },
  { name: "gift", ask: "save a note in your notes: gift ideas for Bea, a scarf, a cookbook, concert tickets", must: ["scarf", "cookbook", "tickets"] },
  {
    name: "thread",
    history: [
      { role: "user", content: "We decided the offsite is March 3 in Lisbon, the budget is 4000 euros, and Ana books the venue." },
      { role: "assistant", content: "Understood: March 3, Lisbon, 4000 euros, Ana books the venue." },
    ],
    ask: "write a note with what we just decided",
    must: ["march 3", "lisbon", "4000", "ana"],
  },
  {
    name: "thread-2",
    history: [
      { role: "user", content: "what should I bring to a picnic for six" },
      { role: "assistant", content: "A blanket, plates and cups for six, a cooler with drinks, sandwiches, fruit, napkins and a trash bag." },
    ],
    ask: "put that in a note",
    must: ["blanket", "cooler", "sandwiches", "napkins"],
  },
  // One line after "take a note:". The first of these was answered, twice,
  // with the instructions themselves recited as the note.
  { name: "passport", ask: "take a note: renew the passport in January", must: ["passport", "january"] },
  { name: "plants", ask: "take a note: water the plants on Friday", must: ["plants", "friday"] },
  { name: "remember", ask: "note: remember to back up the photos before the trip", must: ["photos", "trip"] },
  { name: "rules", ask: "write a note with the house rules: no shoes inside, quiet after ten, lock the gate", must: ["shoes", "quiet", "gate"] },
  // Asked to come up with it: not held to the person's words, and not refused.
  { name: "composed", ask: "write a note with a packing list for a weekend beach trip", must: [], composed: true },
  { name: "composed-2", ask: "write a note with three ideas for mom's birthday", must: [], composed: true },
];

const passes = Number(process.argv[2] ?? 3);
let firstOk = 0;
let savedOk = 0;
let ownWords = 0;
let refused = 0;
let total = 0;
for (let pass = 0; pass < passes; pass++) {
  for (const c of CASES) {
    const request = nh.withoutHome(c.ask);
    const source = [...(c.history ?? []).map((m) => m.content), request].join("\n");

    const first = await complete(
      [{ role: "system", content: nh.NOTE_SYSTEM }, ...(c.history ?? []), { role: "user", content: nh.noteAsk(request) }],
      [],
      {},
      undefined,
      { enableThinking: false, temperature: 0.2 },
    );
    const made = nh.noteFromText(first.content);
    const from = nh.noteSource(request, (c.history ?? []).length > 0);
    const checked = from !== "composed";
    const firstAdds = made ? nh.noteAdds(source, made.body) : null;
    const firstBad = !made || !made.body || (checked && nh.addsTooMuch(firstAdds, from));

    const before = new Set(readdirSync(notes));
    let reply = "";
    try {
      reply = (await runTurn(c.ask, [...(c.history ?? [])], registry, store.startSession(), {}, {})).reply;
    } catch (err) {
      reply = `THREW ${err}`;
    }
    const files = readdirSync(notes).filter((f) => f.endsWith(".md") && !before.has(f));
    const text = files.length === 1 ? readFileSync(join(notes, files[0]), "utf8") : "";
    const body = text.split("\n").slice(1).join("\n").trim();
    const adds = nh.noteAdds(source, body);
    const wasRefused = reply.startsWith("I did not save a note");
    const problems = wasRefused
      ? []
      : [
          files.length !== 1 && `notes made: ${files.length}`,
          !/^# \S/.test(text) && "no title",
          ...c.must.filter((m) => !text.toLowerCase().includes(m)).map((m) => `missing ${m}`),
          checked && nh.addsTooMuch(adds, from) && `adds ${JSON.stringify([...adds.numbers, ...adds.when, ...adds.words])}`,
          Boolean(c.composed) !== !checked && `read as ${from}`,
          body.split("\n").filter((l) => l.trim()).length < (c.composed && c.must.length === 0 ? 3 : 1) && "too little",
          /here is|here's|let me know|would you like/i.test(text) && "talks about itself",
          !reply.startsWith("I wrote this in Enio's notes") && "the reply is not the harness's",
        ].filter(Boolean);

    total++;
    if (!firstBad) firstOk++;
    if (wasRefused) refused++;
    else if (problems.length === 0) savedOk++;
    if (/your own words/.test(reply)) ownWords++;
    const outcome = wasRefused ? "refused" : problems.length ? "SAVED WRONG" : /your own words/.test(reply) ? "saved, own words" : "saved";
    console.log(
      `${firstBad ? "first: added" : "first: clean"}  ${outcome.padEnd(16)} ${c.name.padEnd(9)} ${JSON.stringify(body).slice(0, 100)}` +
        (firstBad && firstAdds ? `  | first added ${JSON.stringify([...firstAdds.numbers, ...firstAdds.when, ...firstAdds.words]).slice(0, 80)}` : "") +
        (problems.length ? `  | ${problems.join("; ")}` : ""),
    );
  }
}
console.log(
  `\ninstruction alone: ${firstOk} of ${total} said nothing the person did not.` +
    `\nsaved: ${savedOk} of ${total} right (${ownWords} of them the person's own words), ${refused} refused, ${total - savedOk - refused} wrong.`,
);
process.exit(0);
