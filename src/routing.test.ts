import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-route-"));
// A stand-in `open` comes first on PATH. A request that names an app
// ("launch the Notes app", below) is opened by the harness with no model
// asked, so with the real one every run of this suite launched Notes on the
// developer's Mac: the owner saw it open "from time to time" and asked what
// was doing it. What is asserted is who the turn went to, never that an app
// came up.
mkdirSync(join(scratch, "bin"), { recursive: true });
writeFileSync(join(scratch, "bin", "open"), "#!/bin/sh\nexit 0\n");
chmodSync(join(scratch, "bin", "open"), 0o755);
process.env.PATH = `${join(scratch, "bin")}:${process.env.PATH ?? ""}`;
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
// Machine-wide state (model choice, desktop-control consent) must never be
// read from or written to the developer's real machine by a test.
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_MCP_CONFIG = join(scratch, "none.json");
process.env.ENIO_ROUTING = "1";

const { route, DEFAULT_SPECIALIST } = await import("./specialists.js");
const { runTurn } = await import("./agent.js");
const { buildRegistry } = await import("./tools/index.js");
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");
import type { Message } from "./types.js";

const originalFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = originalFetch;
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

/** Reply with a fixed content string to every model call. */
function stubReply(...contents: string[]) {
  const queue = [...contents];
  globalThis.fetch = (async () => {
    const content = queue.length > 1 ? queue.shift()! : queue[0] ?? "";
    const frame = `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
    return new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          c.enqueue(enc.encode(frame));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
}

describe("router", () => {
  test("parses a clean JSON decision", async () => {
    stubReply('{"specialist": "researcher"}');
    assert.equal(await route("what happened at WWDC this year"), "researcher");
  });

  test("tolerates surrounding prose", async () => {
    stubReply('Sure thing!\n{"specialist": "coder"}\nHope that helps.');
    assert.equal(await route("why does my build fail with TS2307"), "coder");
  });

  test("salvages a bare specialist name when JSON is malformed", async () => {
    // The common small-model failure: right answer, wrong envelope.
    stubReply("I think this should go to the librarian.");
    assert.equal(await route("what did I tell you about my setup"), "librarian");
  });

  test("falls back to the generalist on an unknown name", async () => {
    stubReply('{"specialist": "database_admin"}');
    assert.equal(await route("some request that is long enough to route"), DEFAULT_SPECIALIST);
  });

  test("falls back when the model errors entirely", async () => {
    globalThis.fetch = (async () => new Response("boom", { status: 500 })) as typeof fetch;
    assert.equal(await route("a request long enough to trigger routing"), DEFAULT_SPECIALIST);
  });

  test("skips the extra call for very short inputs", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("", { status: 200 });
    }) as typeof fetch;
    assert.equal(await route("hi"), DEFAULT_SPECIALIST);
    assert.equal(called, false, "a greeting should not cost a routing call");
  });

  test("a one-word input sticks without a routing call", async () => {
    // One word is a greeting or an acknowledgement; several words is a small
    // command. "open notes" routed by length alone stuck to a TCP chat's
    // generalist, so only the one-word case skips the router now.
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("", { status: 200 });
    }) as typeof fetch;
    assert.equal(await route("ok", "operator"), "operator");
    assert.equal(called, false, "an acknowledgement should not cost a routing call");
  });

  test("a multi-word follow-up consults the router, with the conversation as context", async () => {
    // The router sees "handled by operator" in its prompt and the reply keeps
    // it there; measured live, "try again" stays and "open notes" switches.
    stubReply('{"specialist": "operator"}');
    assert.equal(await route("try again", "operator"), "operator");
  });

  test("who handled the conversation is said last, so the rest of the prompt is reused", async () => {
    // The model server reuses a prompt only up to the first character that
    // differs. Named ahead of the examples, a change of agent had two thirds
    // of the router's prompt read again on the next message, and no test
    // would have seen the sentence move back.
    // The fast tier would answer some requests with no model asked; the
    // property is read-only to the type and plain to the runtime.
    const { config } = await import("./config.js");
    const knob = config as { fastRoute: boolean };
    const was = knob.fastRoute;
    knob.fastRoute = false;
    const asked = async (previous: string | null) => {
      let system = "";
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        system = JSON.parse(String(init?.body)).messages[0].content;
        const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: '{"specialist": "coder"}' } }] })}\n\n`;
        return new Response(frame + "data: [DONE]\n\n", { status: 200 });
      }) as typeof fetch;
      await route("rename every photo in the folder to its date", previous);
      return system;
    };
    try {
      const alone = await asked(null);
      const afterOperator = await asked("operator");
      const afterMail = await asked("mail");
      assert.ok(alone.includes("Examples:"), "the router was asked");
      assert.ok(afterOperator.startsWith(alone), "with an agent before, the prompt is the one with nobody before and then the sentence");
      assert.ok(afterMail.startsWith(alone));
      assert.match(afterOperator.slice(alone.length), /handled by operator/);
      assert.match(afterMail.slice(alone.length), /handled by mail/);
    } finally {
      knob.fastRoute = was;
    }
  });

  test("a stale specialist name from the database is not trusted", async () => {
    // The column outlives renames of the specialists themselves.
    stubReply('{"specialist": "researcher"}');
    assert.equal(await route("hm", "assistant_v1"), DEFAULT_SPECIALIST);
  });

  test("a router error falls back to the conversation, then the default", async () => {
    globalThis.fetch = (async () => new Response("boom", { status: 500 })) as typeof fetch;
    assert.equal(
      await route("a request long enough to trigger routing", "mail"),
      "mail",
      "an errored router knows nothing; the history knows something",
    );
  });
});

describe("routing inside a turn", () => {
  test("reports the chosen specialist and narrows the tools", async () => {
    // First call is the router, second is the specialist answering.
    stubReply('{"specialist": "researcher"}', "Here is what I found.");

    const registry = await buildRegistry();
    const sessionId = store.startSession();
    const history: Message[] = [];
    let routed = "";

    const result = await runTurn(
      "what is the current state of ternary quantisation research",
      history,
      registry,
      sessionId,
      { onRoute: (s) => { routed = s; } },
    );

    assert.equal(routed, "researcher");
    assert.equal(result.specialist, "researcher");

    // The system prompt should carry the researcher's instructions, not the
    // generic ones — this is what actually changes behaviour.
    const system = String(history[0]?.content ?? "");
    assert.match(system, /You research things and report what you find/i);

    // Matched against the coder's own opening line rather than the word
    // "workspace". The bare noun was a proxy for the coder's framing, and it
    // stopped being one when a shared rule started mentioning the workspace
    // legitimately — the fs tools are scoped to it for every specialist, so
    // the word belongs to all of them and identifies none.
    assert.ok(
      !/you work with code in the user's workspace/i.test(system),
      "should not carry the coder's framing",
    );
  });

  test("returns the question so the caller can save it as an exemplar", async () => {
    stubReply('{"specialist": "generalist"}', "An answer.");
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    const result = await runTurn("explain what a monad is", [], registry, sessionId);
    assert.equal(result.question, "explain what a monad is");
  });
});

describe("the route decision is recorded", () => {
  test("a short input is sticky, a routed one names the model when embeddings are absent", async () => {
    const { lastRouteDecision } = await import("./specialists.js");
    assert.equal(await route("ok", "operator"), "operator");
    assert.equal(lastRouteDecision()?.via, "sticky");
    stubReply('{"specialist": "coder"}');
    assert.equal(await route("please fix the failing build for me"), "coder");
    // No embedding model in this scratch data dir: the fast tier yields and
    // the record says the model decided.
    assert.equal(lastRouteDecision()?.via, "model");
    assert.equal(lastRouteDecision()?.specialist, "coder");
  });
});

/**
 * Here and not with the other label tests: those run unrouted, where the
 * registry is cut to sixteen tools and the library is the one it loses, so
 * a call to library_search there is refused and proves nothing.
 */
describe("the label on an answer from the library", () => {
  test("files, not the model — the tool by the name it has", async () => {
    // The list said search_library; the tool is library_search. A wrong
    // name in a set never matches and never errors, so the librarian's
    // answers from the user's own documents wore "nothing was looked up".
    const turns: Array<{ content?: string; toolCall?: { name: string; args: unknown } }> = [
      { toolCall: { name: "library_search", args: { query: "lease terms" } } },
      { content: "Nothing saved mentions a lease." },
    ];
    globalThis.fetch = (async (url: unknown) => {
      // The embedding model is not on a test machine, and its download is
      // not a model call: refused, the search falls back to keywords.
      if (/huggingface/.test(String(url))) throw new Error("no network in tests");
      const turn = turns.shift() ?? { content: "(exhausted)" };
      const delta = turn.toolCall
        ? {
            tool_calls: [
              {
                index: 0,
                id: "call_lib",
                function: { name: turn.toolCall.name, arguments: JSON.stringify(turn.toolCall.args) },
              },
            ],
          }
        : { content: turn.content };
      return new Response(
        new ReadableStream({
          start(c) {
            const enc = new TextEncoder();
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
            c.enqueue(enc.encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const registry = await buildRegistry();
    const sessionId = store.startSession();
    const seen: string[] = [];
    const result = await runTurn(
      "what does my lease say about pets",
      [],
      registry,
      sessionId,
      { onBasis: (b) => seen.push(b) },
      { specialist: "librarian" },
    );
    assert.deepEqual(result.toolsUsed, ["library_search"], "the case under test: the library was searched");
    assert.deepEqual(seen, ["files"]);
  });
});

describe("launch the app, in a conversation that made one", () => {
  test("is the coder's with no router asked, and elsewhere is the router's call", async () => {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const registry = await buildRegistry();
    const sessionId = store.startSession();
    const dir = join(process.env.ENIO_WORKSPACE!, "assets", "2026-12-09-1936-todo");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "package.json"), '{"name":"todo","scripts":{"dev":"vite"}}');
    writeFileSync(join(dir, "index.html"), '<div id="root"></div><script type="module" src="/src/main.jsx"></script>');
    writeFileSync(join(dir, "src", "main.jsx"), "import './app';");
    writeFileSync(join(dir, ".asset.json"), JSON.stringify({ createdAt: Date.now(), request: "build me a todo app", agents: ["coder"], source: "chat", conversationId: sessionId }));

    // The router would say operator, as it did for the owner.
    stubReply('{"specialist": "operator"}', "Run npm run dev in the app's folder.");
    const here = await runTurn("launch the app for me", [], registry, sessionId);
    assert.equal(here.specialist, "coder");

    stubReply('{"specialist": "operator"}', "Which app?");
    const elsewhere = await runTurn("launch the app for me", [], registry, store.startSession());
    assert.notEqual(elsewhere.specialist, "coder", "nothing was made there");

    stubReply('{"specialist": "operator"}', "Which app?");
    const named = await runTurn("launch the Notes app", [], registry, sessionId);
    assert.notEqual(named.specialist, "coder", "an app that is named is a computer app");
  });
});
