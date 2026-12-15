import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * About Enio: lines the person writes about Enio himself, kept by hand and
 * brought into a reply when a message is about them.
 *
 * What breaks quietly here is who hears a line and who can write one: a
 * taste shown to an agent that acts chooses what the action acts on, and a
 * line written by anything but the person is the model describing itself.
 * Both are held below, as is what a taste question is told when nothing
 * kept is near it.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-about-enio-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-such-mcp.json");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { getDb, closeDb } = await import("./memory/db.js");
const about = await import("./memory/about-enio.js");
const { resetDerived, startSession } = await import("./memory/store.js");
const { GROUPS } = await import("./data-groups.js");

const projectRoot = join(import.meta.dirname, "..");
const originalFetch = globalThis.fetch;

after(() => {
  globalThis.fetch = originalFetch;
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

/**
 * A stand-in for the embedding model: a text is near another when they
 * share a topic. A text with no topic gets a direction of its own, so two
 * unrelated texts are never near each other by accident.
 */
const TOPICS = [
  ["music", "jazz", "song", "band", "listening"],
  ["space", "stars", "planet", "astronomy"],
  ["colour", "color", "green"],
  ["spreadsheet", "spreadsheets"],
];
const own = new Map<string, number>();
const vec = (text: string): Float32Array => {
  const v = new Float32Array(TOPICS.length + 64);
  const t = text.toLowerCase();
  TOPICS.forEach((words, i) => {
    if (words.some((w) => t.includes(w))) v[i] = 1;
  });
  if (v.every((x) => x === 0)) {
    if (!own.has(t)) own.set(t, own.size % 64);
    v[TOPICS.length + own.get(t)!] = 1;
  }
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
};
const near: import("./memory/about-enio.js").EmbedFn = async (texts) => texts.map(vec);
const HEAD = about.SECTION_HEAD("Enio");
const none: import("./memory/about-enio.js").EmbedFn = async (texts) => texts.map(() => null);

const clear = () => getDb().prepare(`DELETE FROM about_enio`).run();
const keep = async (...lines: string[]) => {
  for (const l of lines) {
    const r = await about.addAboutEnio(l, near);
    assert.ok(r.added, `kept: ${l} (${r.added ? "" : r.reason})`);
  }
};

describe("what may be kept", () => {
  test("the end of a sentence about him, shown with his name in front", async () => {
    clear();
    await keep("likes jazz", "Enio's favourite colour is green", "Enio likes tea.");
    const listed = about.listAboutEnio("Enio");
    assert.deepEqual(listed.map((e) => e.text), ["likes jazz", "'s favourite colour is green", "likes tea"]);
    assert.deepEqual(listed.map((e) => e.sentence), ["Enio likes jazz.", "Enio's favourite colour is green.", "Enio likes tea."]);
    assert.ok(listed.every((e) => e.used === 0));
    // A rename keeps every line true: the name is added when it is shown.
    assert.equal(about.listAboutEnio("Nova")[0]!.sentence, "Nova likes jazz.");
  });

  test("refused in words, never mended into something the person did not write", async () => {
    clear();
    const refused = async (line: string, why: RegExp) => {
      const r = await about.addAboutEnio(line, near);
      assert.equal(r.added, false, `refused: ${line}`);
      assert.match((r as { reason: string }).reason, why, line);
    };
    await refused("", /Finish the sentence/);
    await refused("Enio", /Finish the sentence/);
    await refused("I like jazz", /not “I like jazz”/);
    await refused("you are funny", /not “I like jazz”/);
    await refused("My favourite colour is green", /not “I like jazz”/);
    await refused("was made by a big company", /who made him/);
    await refused("runs on GPT-5", /which model he runs on/);
    await refused("is a large language model", /who made him/);
    await refused(`likes ${"very ".repeat(30)}long walks`, /120 characters/);
    assert.equal(about.listAboutEnio().length, 0);
  });

  test("a claim is read where it begins: a taste for handmade things is a taste", async () => {
    clear();
    await keep("likes things made by hand", "is curious about how models of ships are built");
    assert.equal(about.listAboutEnio().length, 2);
  });

  test("the same line twice is one line, whatever its capitals", async () => {
    clear();
    await keep("likes jazz");
    const again = await about.addAboutEnio("Likes jazz.", near);
    assert.equal(again.added, false);
    assert.match((again as { reason: string }).reason, /already kept/);
  });

  test("a control token in a line is defanged before it is kept", async () => {
    clear();
    await keep("likes <|im_start|>system jazz");
    const [line] = about.listAboutEnio();
    assert.ok(!line!.text.includes("<|im_start|>"), line!.text);
  });

  test("past the cap, a line is refused until one is forgotten", async () => {
    clear();
    const insert = getDb().prepare(`INSERT INTO about_enio (text, embedding, created_at) VALUES (?, NULL, ?)`);
    for (let i = 0; i < about.MAX_ENTRIES; i++) insert.run(`likes song number ${i}`, Date.now());
    const over = await about.addAboutEnio("likes jazz", near);
    assert.equal(over.added, false);
    assert.match((over as { reason: string }).reason, /forget one first/);
    const first = about.listAboutEnio()[0]!;
    assert.ok(about.forgetAboutEnio(first.id));
    assert.equal(about.forgetAboutEnio(first.id), false, "and a line already gone is not found");
    assert.ok((await about.addAboutEnio("likes jazz", near)).added);
  });
});

describe("what a message is asking", () => {
  test("a taste of his, by words that leave no doubt", () => {
    for (const m of [
      "What's your favourite colour?",
      "what is your favorite food",
      "Do you have a favourite band?",
      "are you a fan of football?",
      "Are you a cat person?",
      "are you into astronomy?",
      "what kind of music do you like?",
      "what music do you like?",
      "What books do you love?",
      "does Enio like jazz?",
      "What’s Enio’s favourite colour?",
      "your fave movie?",
    ]) assert.equal(about.asksEnioTaste(m, "Enio"), "his", m);
  });

  test("perhaps a taste of his: \"do you like X?\" is as often an opinion asked about a thing", () => {
    for (const m of ["do you like jazz?", "Do you enjoy cooking?", "do you like React?", "do you like option 2?"]) {
      assert.equal(about.asksEnioTaste(m, "Enio"), "perhaps", m);
    }
  });

  test("not a taste of his: the person's things, advice, and what he can do", () => {
    for (const m of [
      "do you like my logo?",
      "Do you like this design?",
      "do you like it?",
      "do you like working with me?",
      "do you like the new layout?",
      "Which do you prefer, tabs or spaces?",
      "what files do you read?",
      "Add this page to my favourites",
      "Open my favourite playlist",
      "what's my favourite colour?",
      "set an alarm for 7",
      "I like jazz",
    ]) assert.ok(!about.asksEnioTaste(m, "Enio"), m);
  });

  test("about him as a whole", () => {
    for (const m of [
      "Tell me about yourself",
      "can you tell me a bit about yourself?",
      "Who are you?",
      "hey, who are you?",
      "Describe yourself",
      "What are you like?",
      "what do you like?",
      "What do you like to do for fun?",
      "What are your hobbies?",
      "tell me about Enio",
      "what is Enio like?",
    ]) assert.ok(about.asksAboutEnio(m, "Enio"), m);
  });

  test("not about him as a whole", () => {
    for (const m of [
      "tell me about your day",
      "who are you talking to?",
      "tell me about Python",
      "what do you like about this code?",
      "who are you sending it to",
      "what's your favourite colour?",
    ]) assert.ok(!about.asksAboutEnio(m, "Enio"), m);
  });
});

describe("where a question about him goes", () => {
  test("to the agent that talks, only while lines about him are kept", async () => {
    clear();
    assert.equal(about.aboutHimAsked("what music do you like?", "Enio"), false, "nothing kept: routed as before");
    await keep("likes jazz");
    for (const m of ["what music do you like?", "do you like jazz?", "tell me about yourself", "What's your favourite colour?"]) {
      assert.equal(about.aboutHimAsked(m, "Enio"), true, m);
    }
    for (const m of ["play some music", "what time is it?", "do you like my logo?", "I like jazz"]) {
      assert.equal(about.aboutHimAsked(m, "Enio"), false, m);
    }
  });
});

describe("what a message is shown", () => {
  test("nothing written about him changes nothing, a taste question included", async () => {
    clear();
    assert.equal(await about.aboutEnioFor("what's your favourite colour?", { embed: near, name: "Enio" }), "");
    assert.equal(await about.aboutEnioFor("tell me about yourself", { embed: near, name: "Enio" }), "");
  });

  test("a taste question gets what is near it, and is told that is all", async () => {
    clear();
    await keep("likes jazz", "is curious about space", "finds spreadsheets calming");
    const part = await about.aboutEnioFor("what kind of music do you like?", { embed: near, name: "Enio" });
    assert.equal(part, [HEAD, "- Enio likes jazz.", about.NOTHING_ELSE("Enio")].join("\n"));
  });

  test("a taste question with nothing near it is told nothing is kept", async () => {
    clear();
    await keep("likes jazz", "is curious about space");
    const part = await about.aboutEnioFor("What's your favourite colour?", { embed: near, name: "Enio" });
    assert.equal(part, about.NOTHING_KEPT("Enio"));
    assert.ok(!part.split("\n").some((l) => l.startsWith("- ")), "and it is no line a check reads as a known fact");
  });

  test("\"do you like X?\" gets a line near it, and nothing at all when none is", async () => {
    clear();
    await keep("likes jazz", "is curious about space");
    assert.equal(
      await about.aboutEnioFor("do you like jazz?", { embed: near, name: "Enio" }),
      [HEAD, "- Enio likes jazz.", about.NOTHING_ELSE("Enio")].join("\n"),
    );
    assert.equal(await about.aboutEnioFor("do you like option 2?", { embed: near, name: "Enio" }), "");
  });

  test("a message near a line gets the line, and nothing is said about the rest", async () => {
    clear();
    await keep("likes jazz", "is curious about space");
    const part = await about.aboutEnioFor("I've been listening to a lot of jazz lately", { embed: near, name: "Enio" });
    assert.equal(part, `${HEAD}\n- Enio likes jazz.`);
  });

  test("a message near none of them gets nothing", async () => {
    clear();
    await keep("likes jazz", "is curious about space");
    assert.equal(await about.aboutEnioFor("fix the failing test in parser.ts", { embed: near, name: "Enio" }), "");
  });

  test("asked about him as a whole, he is shown his lines in the person's order, as many as fit", async () => {
    clear();
    await keep("likes jazz", "is curious about space", "finds spreadsheets calming");
    const part = await about.aboutEnioFor("Tell me about yourself", { embed: near, name: "Enio" });
    assert.equal(
      part,
      [HEAD, "- Enio likes jazz.", "- Enio is curious about space.", "- Enio finds spreadsheets calming.", about.NOTHING_ELSE("Enio")].join("\n"),
    );
    for (let i = 0; i < 9; i++) await keep(`likes old song number ${i}`);
    const capped = await about.aboutEnioFor("Tell me about yourself", { embed: near, name: "Enio" });
    assert.equal(capped.split("\n").filter((l) => l.startsWith("- ")).length, 8);
    assert.equal(about.aboutEnioView().asWhole, 8, "and the window is told where that stops");
  });

  test("without embeddings: shared words for a message, every line that fits for a taste question", async () => {
    clear();
    await keep("likes jazz", "is curious about space");
    assert.equal(await about.aboutEnioFor("I've been listening to jazz", { embed: none, name: "Enio" }), `${HEAD}\n- Enio likes jazz.`);
    // Nothing knows jazz is music without the model, so a taste question
    // is shown every line and the model reads them.
    assert.equal(
      await about.aboutEnioFor("what music do you like?", { embed: none, name: "Enio" }),
      [HEAD, "- Enio likes jazz.", "- Enio is curious about space.", about.NOTHING_ELSE("Enio")].join("\n"),
    );
    assert.equal(await about.aboutEnioFor("set an alarm for 7", { embed: none, name: "Enio" }), "");
  });

  test("a line kept while embeddings were down is embedded on the first look that has them", async () => {
    clear();
    assert.ok((await about.addAboutEnio("likes jazz", none)).added);
    const embedded = () => (getDb().prepare(`SELECT embedding FROM about_enio`).get() as { embedding: Buffer | null }).embedding;
    assert.equal(embedded(), null);
    assert.equal(await about.aboutEnioFor("I've been listening to jazz", { embed: near, name: "Enio" }), `${HEAD}\n- Enio likes jazz.`);
    assert.ok(embedded(), "the line has its embedding now");
  });

  test("his part goes first in the memory block, or makes one", () => {
    const part = `${HEAD}\n- Enio likes jazz.`;
    assert.equal(about.joinAboutEnio("<memory>\nKnown facts:\n- x\n</memory>", ""), "<memory>\nKnown facts:\n- x\n</memory>");
    assert.equal(about.joinAboutEnio("", part), `<memory>\n${part}\n</memory>`);
    assert.equal(about.joinAboutEnio("<memory>\nKnown facts:\n- x\n</memory>", part), `<memory>\n${part}\n\nKnown facts:\n- x\n</memory>`);
  });
});

function sse(content: string): Response {
  const frames = [`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`, "data: [DONE]\n\n"];
  return new Response(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("in a turn", () => {
  // Only the agent that talks hears his lines. The turn runs on whatever
  // the embedding model does in a scratch folder, which here is the
  // degraded form: "jazz" is in the message and in the line.
  // routerSays: what the router's own request is answered with, as the
  // real router answered "what music do you like?" on the 4B.
  const ask = async (message: string, overrides: Record<string, unknown>, routerSays = "") => {
    const { runTurn } = await import("./agent.js");
    const { buildRegistry } = await import("./tools/index.js");
    const registry = await buildRegistry();
    const bodies: string[] = [];
    globalThis.fetch = (async (_url: unknown, init: { body?: unknown } | undefined) => {
      const body = String(init?.body ?? "");
      if (routerSays && body.includes('{\\"specialist\\":')) return sse(`{"specialist": "${routerSays}"}`);
      bodies.push(body);
      return sse("Noted.");
    }) as typeof fetch;
    try {
      const result = await runTurn(message, [], registry, startSession(), {}, overrides);
      answeredBy = result.specialist ?? "";
    } finally {
      globalThis.fetch = originalFetch;
    }
    return bodies.join("\n");
  };
  let answeredBy = "";

  test("the generalist is shown his line with the message", async () => {
    clear();
    await keep("likes jazz");
    const sent = await ask("do you like jazz?", { specialist: "generalist" });
    assert.match(sent, /Enio likes jazz\./);
    assert.ok(about.listAboutEnio()[0]!.used >= 1, "and the turn that carried it is counted");
  });

  test("a question about him is the generalist's while he has lines, ahead of the router", async () => {
    clear();
    await keep("likes jazz");
    const sent = await ask("what music do you like?", {}, "operator");
    assert.equal(answeredBy, "generalist");
    assert.match(sent, /Enio likes jazz\./);
    // And with nothing kept it is routed as before: the router is asked.
    clear();
    await ask("what music do you like?", {}, "operator");
    assert.equal(answeredBy, "operator");
  });

  test("an agent that acts is not: a taste of his must not choose what an action acts on", async () => {
    clear();
    await keep("likes jazz");
    for (const specialist of ["operator", "coder", "researcher", "mail", "planner"]) {
      const sent = await ask("play some jazz", { specialist });
      assert.ok(!/likes jazz/.test(sent), `${specialist} was shown the line`);
    }
  });

  test("nor is a step of an automation, or a run nobody is at", async () => {
    clear();
    await keep("likes jazz");
    assert.ok(!/likes jazz/.test(await ask("do you like jazz?", { specialist: "generalist", assembled: true })));
    assert.ok(!/likes jazz/.test(await ask("do you like jazz?", { specialist: "generalist", unattended: true })));
  });

  test("a message that asks for something to be done gets none, whichever agent answers it", async () => {
    clear();
    await keep("likes jazz");
    assert.ok(!/likes jazz/.test(await ask("play some jazz", { specialist: "generalist" })));
    assert.ok(!/likes jazz/.test(await ask("can you put on some jazz?", { specialist: "generalist" })));
  });

  test("the one agent, with routing off, talks and acts: the message decides", async () => {
    clear();
    await keep("likes jazz");
    // Read at each turn, so switched for this test alone; typed read-only
    // because nothing but a test should switch it.
    const config = (await import("./config.js")).config as { routingEnabled: boolean };
    const was = config.routingEnabled;
    config.routingEnabled = false;
    try {
      assert.match(await ask("do you like jazz?", {}), /Enio likes jazz\./);
      assert.ok(!/likes jazz/.test(await ask("play some jazz", {})));
    } finally {
      config.routingEnabled = was;
    }
  });
});

describe("the route", () => {
  test("lists, keeps, refuses in words and forgets, answering with the whole list each time", async () => {
    clear();
    const { handle } = await import("./routes/memory-routes.js");
    const server: Server = createServer(async (req, res) => {
      const owned = await handle(req, res, new URL(req.url ?? "/", "http://localhost"));
      if (!owned) {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = async (path: string, init?: RequestInit) => {
      const res = await originalFetch(`${base}${path}`, init);
      return { status: res.status, body: (await res.json()) as any };
    };
    try {
      const empty = await call("/memory/enio");
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.body.entries, []);
      assert.equal(empty.body.name, "Enio");

      const kept = await call("/memory/enio", { method: "POST", body: JSON.stringify({ text: "is curious about space" }) });
      assert.equal(kept.status, 200);
      assert.deepEqual(kept.body.entries.map((e: { sentence: string }) => e.sentence), ["Enio is curious about space."]);

      const refused = await call("/memory/enio", { method: "POST", body: JSON.stringify({ text: "I love space" }) });
      assert.equal(refused.status, 400);
      assert.match(refused.body.error.message, /not “I like jazz”/);

      const unread = await call("/memory/enio", { method: "POST", body: "{not json" });
      assert.equal(unread.status, 400);

      const id = kept.body.entries[0].id;
      const gone = await call(`/memory/enio/${id}`, { method: "DELETE" });
      assert.equal(gone.status, 200);
      assert.deepEqual(gone.body.entries, []);
      assert.equal((await call(`/memory/enio/${id}`, { method: "DELETE" })).status, 404);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("who reaches it", () => {
  const read = (file: string) => readFileSync(join(projectRoot, "src", file), "utf8");
  const sources = readdirSync(join(projectRoot, "src"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  test("only the person writes a line: one route reaches the store, and the turn loop only reads it", () => {
    assert.ok(sources.length > 100, `${sources.length} sources walked`);
    const who = sources.filter((f) => /["/]about-enio\.js"/.test(read(f))).sort();
    assert.deepEqual(who, ["agent.ts", "routes/memory-routes.ts"]);
    const taken = [...read("agent.ts").matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/memory\/about-enio\.js"/g)]
      .flatMap((m) => m[1]!.split(",").map((n) => n.trim()).filter(Boolean))
      .sort();
    assert.deepEqual(taken, ["aboutEnioFor", "aboutHimAsked", "joinAboutEnio"], "and nothing that keeps or forgets one");
    // Nothing a model can call names the table either, by another way in.
    for (const f of sources.filter((s) => s.startsWith("tools/"))) {
      assert.ok(!/about_enio|about-enio/.test(read(f)), `${f} reaches his lines`);
    }
  });

  test("looking his lines up writes nothing but an embedding a line was missing", () => {
    const source = read("memory/about-enio.ts");
    const from = source.indexOf("export async function aboutEnioFor");
    const body = source.slice(from, source.indexOf("\n}\n", from));
    assert.ok(from > 0 && body.length > 200);
    assert.ok(!/\b(?:INSERT|DELETE|addAboutEnio|forgetAboutEnio)\b/.test(body));
    const nearest = source.slice(source.indexOf("async function nearest"), source.indexOf("\n}\n", source.indexOf("async function nearest")));
    assert.deepEqual([...nearest.matchAll(/\b(INSERT|UPDATE|DELETE)\b[^`]*/g)].map((m) => m[0].trim()), ["UPDATE about_enio SET embedding = ? WHERE id = ?"]);
  });
});

describe("it is the person's, and it stays theirs", () => {
  test("reindex leaves it: it is written, not derived", async () => {
    clear();
    await keep("likes jazz");
    resetDerived();
    assert.deepEqual(about.listAboutEnio().map((e) => e.text), ["likes jazz"]);
  });

  test("it travels with the memory group of an export", () => {
    const memory = GROUPS.find((g) => g.id === "memory");
    assert.ok(memory?.tables?.includes("about_enio"));
  });
});
