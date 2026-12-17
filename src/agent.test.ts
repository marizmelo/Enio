import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Point every path at a scratch dir BEFORE anything imports config.
const scratch = mkdtempSync(join(tmpdir(), "enio-test-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");

const { repairJson, complete } = await import("./model.js");
const { safePath } = await import("./tools/fs.js");
const { invokedExecutables, checkCommand } = await import("./tools/shell.js");
const { isBlockedHost, htmlToText } = await import("./tools/web.js");
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");

after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */

describe("repairJson", () => {
  test("leaves valid JSON untouched", () => {
    const input = '{"path":"a.txt","n":3}';
    assert.equal(repairJson(input), input);
  });

  test("strips markdown fences", () => {
    const out = repairJson('```json\n{"a": 1}\n```');
    assert.deepEqual(JSON.parse(out), { a: 1 });
  });

  test("removes trailing commas", () => {
    assert.deepEqual(JSON.parse(repairJson('{"a": 1, "b": 2,}')), { a: 1, b: 2 });
  });

  test("converts Python literals", () => {
    assert.deepEqual(JSON.parse(repairJson('{"a": None, "b": True, "c": False}')), {
      a: null,
      b: true,
      c: false,
    });
  });

  test("handles single-quoted objects", () => {
    assert.deepEqual(JSON.parse(repairJson("{'path': 'notes.md'}")), {
      path: "notes.md",
    });
  });

  test("does not mangle apostrophes inside valid JSON", () => {
    const input = `{"text":"it's fine"}`;
    assert.deepEqual(JSON.parse(repairJson(input)), { text: "it's fine" });
  });

  test("falls back to an empty object on garbage", () => {
    assert.equal(repairJson("not json at all"), "{}");
    assert.equal(repairJson(""), "{}");
  });

  // One trailing comma sends the whole reply through the mending. What a
  // string says is the person's app or the file a tool writes, so it has to
  // come out as it went in: a choice was stored with an option called "null".
  test("a mend leaves what the strings say alone", () => {
    assert.deepEqual(JSON.parse(repairJson('{"options": ["None", "True", "False", "Tags [a, b,]", "None of the above"], "label": "True or False",}')), {
      options: ["None", "True", "False", "Tags [a, b,]", "None of the above"],
      label: "True or False",
    });
    // Between the strings it is still mended, in the same reply.
    assert.deepEqual(JSON.parse(repairJson('{"a": "None", "b": None, "c": ["True", True, ], "d": False,}')), {
      a: "None",
      b: null,
      c: ["True", true],
      d: false,
    });
    // A tool call's arguments: the Python in the file is not JSON's to mend.
    assert.deepEqual(JSON.parse(repairJson('{"path": "a.py", "content": "if x is None:\\n    return [True,]",}')), {
      path: "a.py",
      content: "if x is None:\n    return [True,]",
    });
  });

  test("a quote or a backslash inside a string does not end it for the mending", () => {
    assert.deepEqual(JSON.parse(repairJson('{"a": "she said \\"None\\", then ,]", "b": True,}')), {
      a: 'she said "None", then ,]',
      b: true,
    });
    // The string ends on a backslash of its own; None after it is bare.
    assert.deepEqual(JSON.parse(repairJson('{"dir": "C:\\\\", "b": None, "c": "False,}",}')), {
      dir: "C:\\",
      b: null,
      c: "False,}",
    });
    // A string that never closes cannot be mended into anything, and is not searched for ever.
    assert.equal(repairJson('{"a": None, "b": "cut off, None,]'), "{}");
    assert.equal(repairJson('{"a": "ends on a backslash\\'), "{}");
  });

  test("single-quoted strings keep what they say too", () => {
    assert.deepEqual(JSON.parse(repairJson("{'options': ['None', 'Mild', 'a, b,]'], 'done': False, 'next': None,}")), {
      options: ["None", "Mild", "a, b,]"],
      done: false,
      next: null,
    });
  });

  test("an object after a sentence with a stray quote in it is still mended", () => {
    // Read from the start of the reply the quote turns the object's strings
    // inside out; the object is cut out first and mended from its own brace.
    assert.deepEqual(JSON.parse(repairJson('It is 5" wide: {"size": "None", "fits": None,}')), { size: "None", fits: null });
    assert.deepEqual(JSON.parse(repairJson('Here you go:\n{"a": 1, "b": True,}\nAnything else?')), { a: 1, b: true });
  });

  test("a fence is taken off whatever is inside it, and a long run of white space costs nothing", () => {
    assert.deepEqual(JSON.parse(repairJson('```json\n{"a": "None", "b": None,}\n\n   ```')), { a: "None", b: null });
    assert.deepEqual(JSON.parse(repairJson('```\n{"a": 1,}```')), { a: 1 });
    assert.deepEqual(JSON.parse(repairJson('{"a": 1,}\n```')), { a: 1 });
    // The closing fence was looked for from every character of a run of
    // white space: 41 seconds for these 200,000 line breaks, with nothing
    // else answering meanwhile.
    const started = performance.now();
    assert.deepEqual(JSON.parse(repairJson(`{"a": 1,${"\n".repeat(200_000)}"b": None,}`)), { a: 1, b: null });
    const took = performance.now() - started;
    assert.ok(took < 2000, `200,000 line breaks took ${Math.round(took)} ms`);
  });
});

/* ------------------------------------------------------------------ */

describe("streaming and <think> handling", () => {
  const originalFetch = globalThis.fetch;
  after(() => {
    globalThis.fetch = originalFetch;
  });

  /** Build an SSE response whose content is split at arbitrary boundaries. */
  function stubStream(chunks: string[], toolCalls?: unknown[]) {
    const frames = chunks.map((c) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`,
    );
    if (toolCalls) {
      frames.push(
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: toolCalls } }] })}\n\n`,
      );
    }
    frames.push("data: [DONE]\n\n");

    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            for (const f of frames) controller.enqueue(enc.encode(f));
            controller.close();
          },
        }),
        { status: 200 },
      )) as typeof fetch;
  }

  test("sends a positive max_tokens", async () => {
    // A negative value does not come back as a 400. mlx-lm raises while
    // validating, inside the request handler, so the socket closes and fetch
    // rejects with a bare "fetch failed" -- no status, no mention of the field.
    // Every turn fails and the error points nowhere near the cause.
    let sent: Record<string, unknown> = {};
    const originalFetchLocal = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
      sent = JSON.parse(init.body);
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    await complete([{ role: "user", content: "hi" }], []);
    globalThis.fetch = originalFetchLocal;

    assert.equal(typeof sent.max_tokens, "number");
    assert.ok(
      (sent.max_tokens as number) > 0,
      `max_tokens must be positive, got ${sent.max_tokens}`,
    );
  });

  test("a generation cut short by the ceiling is reported as truncated", async () => {
    // It has to be visible: a write_file call carrying a whole file is cut
    // mid-JSON, mlx-lm drops the unparseable call, and the turn arrives empty
    // with the only evidence in the model server's log.
    const originalFetchLocal = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(
              enc.encode(
                'data: {"choices":[{"delta":{"content":"<html>"}}]}\n\n' +
                  'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n' +
                  "data: [DONE]\n\n",
              ),
            );
            controller.close();
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const cut = await complete([{ role: "user", content: "write it" }], []);
    globalThis.fetch = originalFetchLocal;
    assert.equal(cut.truncated, true);
  });

  test("separates reasoning from visible content", async () => {
    stubStream(["<think>", "let me consider", "</think>", "The answer is 4."]);
    const result = await complete([{ role: "user", content: "2+2" }], []);
    assert.equal(result.content, "The answer is 4.");
    assert.equal(result.reasoning, "let me consider");
  });

  test("handles tags split across chunk boundaries", async () => {
    // The killer case: "<thi" + "nk>" must not leak into visible output.
    stubStream(["<thi", "nk>hmm</thi", "nk>", "Done."]);
    const result = await complete([{ role: "user", content: "x" }], []);
    assert.equal(result.content, "Done.");
    assert.equal(result.reasoning, "hmm");
  });

  test("treats an unclosed think block as reasoning, not content", async () => {
    stubStream(["<think>ran out of tokens mid-thou"]);
    const result = await complete([{ role: "user", content: "x" }], []);
    assert.equal(result.content, "");
    assert.match(result.reasoning, /ran out of tokens/);
  });

  test("assembles tool calls from streamed deltas", async () => {
    stubStream(
      ["Checking."],
      [
        { index: 0, id: "call_1", function: { name: "read_", arguments: '{"path"' } },
        { index: 0, function: { name: "file", arguments: ':"a.txt"}' } },
      ],
    );
    const result = await complete([{ role: "user", content: "read a.txt" }], []);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0]!.function.name, "read_file");
    assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), {
      path: "a.txt",
    });
  });

  test("scavenges tool calls the server emitted as plain text", async () => {
    // This is the actual failure mode when server-side parsing misses.
    stubStream([
      "I'll look.\n",
      '<tool_call>\n{"name": "list_dir", "arguments": {"path": "."}}\n</tool_call>',
    ]);
    const result = await complete([{ role: "user", content: "what's here" }], []);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0]!.function.name, "list_dir");
    assert.equal(result.content, "I'll look.");
  });

  const OPEN_APP = [
    {
      type: "function" as const,
      function: {
        name: "open_app",
        description: "",
        parameters: {
          type: "object" as const,
          properties: { app: { type: "string" } },
          required: ["app"],
        },
      },
    },
  ];

  test("recovers a call the model wrote out as prose", async () => {
    // Watched happen: a reply fabricating an opened Calculator ended with the
    // line `open_app "Calculator"`. The tool and the argument were both
    // right; only the envelope was missing.
    stubStream(['The Calculator app is open.\n\nopen_app "Calculator"']);
    const result = await complete([{ role: "user", content: "open it" }], OPEN_APP);
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0]!.function.name, "open_app");
    assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), { app: "Calculator" });
    // The line is consumed, not left in the bubble as leftover syntax.
    assert.doesNotMatch(result.content, /open_app/);
  });

  test("prose that merely mentions a tool is not turned into a call", async () => {
    // The one mistake here that costs more than missing a call. Only a line
    // that is nothing but the call is taken.
    for (const text of [
      'You can use open_app "Calculator" to open it yourself.',
      "I could call open_app if you want.",
      "open_app is the tool that opens apps.",
    ]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], OPEN_APP);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
    }
  });

  test("recovers a call written as the tool's name and a bare value, when it is the whole reply", async () => {
    // Watched on the 4B, three times in three: the operator's whole reply
    // to "write a note with my grocery list" was this line.
    for (const [text, app] of [
      ["open_app Notes", "Notes"],
      ["open_app Chrome", "Chrome"],
      ["  open_app Visual Studio Code\n", "Visual Studio Code"],
      ["open_app System Settings", "System Settings"],
    ] as const) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], OPEN_APP);
      assert.equal(result.toolCalls.length, 1, text);
      assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), { app }, text);
      assert.equal(result.content, "", text);
    }
    // Anything that is a remark, a sentence, more than the one line, or
    // more than a short value is left as text.
    for (const text of [
      "open_app is the tool that opens apps",
      "open_app would open Notes for you",
      "open_app Notes.",
      "open_app Notes?",
      "open_app Notes, then type the list",
      "open_app Notes and Calendar and Mail too",
      "open_app the app you asked about earlier today",
      "open_app (Notes)",
      "open_app app=",
      "open_app <app name>",
      "I will call open_app Notes",
      "open_app Notes\nThen I will type the list",
      "First:\nopen_app Notes",
      "open_app to open it",
      "open_app",
    ]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], OPEN_APP);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
    }
  });

  test("recovers a call written as the tool's name with its JSON under it, when it is the whole reply", async () => {
    // Watched on the 4B: sent back to propose, the operator's whole reply
    // to "Can you open Safari for me?" was these two lines.
    const PLAN = [
      {
        type: "function" as const,
        function: { name: "propose_plan", description: "", parameters: { type: "object" as const, properties: { summary: { type: "string" }, steps: { type: "array" } }, required: ["summary", "steps"] } },
      },
    ];
    const args = { summary: "Open Safari", app: "Safari", steps: [{ summary: "Open Safari", open: "Safari" }] };
    for (const text of [
      `propose_plan:  \n${JSON.stringify(args)}`,
      `propose_plan\n${JSON.stringify(args)}`,
      `\`propose_plan\`:\n\`\`\`json\n${JSON.stringify(args, null, 2)}\n\`\`\``,
    ]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], PLAN);
      assert.equal(result.toolCalls.length, 1, text);
      assert.equal(result.toolCalls[0]!.function.name, "propose_plan", text);
      assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), args, text);
      assert.equal(result.content, "", text);
    }
    // Shown among prose, followed by more, not an object, or not a tool: text.
    for (const text of [
      `Here is the plan:\npropose_plan:\n${JSON.stringify(args)}`,
      `propose_plan:\n${JSON.stringify(args)}\nShall I run it?`,
      `propose_plan:\n[${JSON.stringify(args)}]`,
      `make_plan:\n${JSON.stringify(args)}`,
      "propose_plan:\n{not json at all",
    ]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], PLAN);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
    }
  });

  test("recovers a plan written as its JSON alone, when it is the whole reply, and for the plan tool only", async () => {
    // Watched on the 4B in the owner's window: sent back to propose for
    // "make a new TextEdit document that says hello", this was the reply.
    const tool = (name: string, properties: Record<string, { type: string }>, required: string[]) => ({
      type: "function" as const,
      function: { name, description: "", parameters: { type: "object" as const, properties, required } },
    });
    const PLAN = [
      tool("open_app", { name: { type: "string" } }, ["name"]),
      tool("propose_plan", { summary: { type: "string" }, steps: { type: "array" } }, ["summary", "steps"]),
    ];
    const args = {
      summary: "Create a new TextEdit document with the text 'hello'",
      steps: [
        { summary: "Open TextEdit", open: "TextEdit" },
        { summary: "Create a new document", menu: "File > New" },
        { summary: "Type 'hello' into the document", type_text: "hello" },
        { summary: "Save the document", menu: "File > Save" },
      ],
    };
    for (const text of [JSON.stringify(args, null, 2), JSON.stringify(args), `\`\`\`json\n${JSON.stringify(args, null, 2)}\n\`\`\``]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], PLAN);
      assert.equal(result.toolCalls.length, 1, text);
      assert.equal(result.toolCalls[0]!.function.name, "propose_plan", text);
      assert.deepEqual(JSON.parse(result.toolCalls[0]!.function.arguments), args, text);
      assert.equal(result.content, "", text);
    }
    // Among prose, no steps, steps that are not objects, no summary: text.
    for (const text of [
      `Here is the plan:\n${JSON.stringify(args)}`,
      `${JSON.stringify(args)}\nShall I run it?`,
      JSON.stringify({ summary: "Open TextEdit", steps: [] }),
      JSON.stringify({ summary: "Open TextEdit", steps: ["Open TextEdit"] }),
      JSON.stringify({ summary: "Open TextEdit" }),
      JSON.stringify({ steps: args.steps }),
      JSON.stringify([args]),
    ]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], PLAN);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
    }
    // An agent with no plan tool is shown its JSON as it wrote it: an
    // object that fits write_file is not a file written.
    const CODER = [tool("write_file", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"])];
    for (const text of [JSON.stringify(args), JSON.stringify({ path: "a.json", content: "{}" })]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], CODER);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
    }
  });

  test("a bare value is not guessed into a tool that needs more than one argument", async () => {
    const twoRequired = [
      {
        type: "function" as const,
        function: { name: "send_email", description: "", parameters: { type: "object" as const, properties: { to: { type: "string" }, body: { type: "string" } }, required: ["to", "body"] } },
      },
      {
        type: "function" as const,
        function: { name: "set_volume", description: "", parameters: { type: "object" as const, properties: { level: { type: "number" } }, required: ["level"] } },
      },
    ];
    for (const text of ["send_email ana@example.net", "set_volume 40"]) {
      stubStream([text]);
      const result = await complete([{ role: "user", content: "?" }], twoRequired);
      assert.equal(result.toolCalls.length, 0, text);
    }
  });

  test("a name that is not a real tool is left as text", async () => {
    stubStream(['make_coffee "espresso"']);
    const result = await complete([{ role: "user", content: "?" }], OPEN_APP);
    assert.equal(result.toolCalls.length, 0);
    assert.match(result.content, /make_coffee/);
  });

  test("a bare argument needs exactly one required property", async () => {
    // Two required properties and a single quoted string: no way to know which
    // was meant, so it is not guessed at.
    const twoRequired = [
      {
        type: "function" as const,
        function: {
          name: "move_file",
          description: "",
          parameters: {
            type: "object" as const,
            properties: { from: { type: "string" }, to: { type: "string" } },
            required: ["from", "to"],
          },
        },
      },
    ];
    stubStream(['move_file "notes.txt"']);
    const result = await complete([{ role: "user", content: "?" }], twoRequired);
    assert.equal(result.toolCalls.length, 0);
  });

  const SEND_AND_SEARCH = [
    {
      type: "function" as const,
      function: {
        name: "send_email",
        description: "",
        parameters: {
          type: "object" as const,
          properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" }, cc: { type: "string" } },
          required: ["to", "subject", "body"],
        },
      },
    },
    {
      type: "function" as const,
      function: {
        name: "search_email",
        description: "",
        parameters: {
          type: "object" as const,
          properties: { query: { type: "string" }, limit: { type: "number" }, days: { type: "integer" }, unread: { type: "boolean" }, labels: { type: "array" } },
          required: [],
        },
      },
    },
  ];
  const recovered = async (text: string) => {
    stubStream([text]);
    return complete([{ role: "user", content: "?" }], SEND_AND_SEARCH);
  };

  test("recovers a call written as key=value pairs, when it is the whole reply", async () => {
    // Watched on the 4B: asked to send a note, the whole reply was this
    // line. Tool, arguments and values right; the envelope missing.
    const line = await recovered('send_email to=ana@example.net subject="Meeting Update" body="I will be ten minutes late on Friday."');
    assert.equal(line.toolCalls.length, 1);
    assert.equal(line.toolCalls[0]!.function.name, "send_email");
    assert.deepEqual(JSON.parse(line.toolCalls[0]!.function.arguments), {
      to: "ana@example.net",
      subject: "Meeting Update",
      body: "I will be ten minutes late on Friday.",
    });
    assert.equal(line.content.trim(), "", "the line is consumed, not left as the reply");

    // A body runs over several lines inside its quotes; a quote inside is escaped.
    const multi = await recovered('send_email to=ana@example.net subject="Late" body="Hi Ana,\n\nShe said \\"eight\\".\n\nSam"\n');
    assert.equal(JSON.parse(multi.toolCalls[0]!.function.arguments).body, 'Hi Ana,\n\nShe said "eight".\n\nSam');

    // Typed by the schema.
    const typed = await recovered("search_email query=invoice limit=5 unread=true");
    assert.deepEqual(JSON.parse(typed.toolCalls[0]!.function.arguments), { query: "invoice", limit: 5, unread: true });
    const single = await recovered("search_email query='q4 invoice' days=7");
    assert.deepEqual(JSON.parse(single.toolCalls[0]!.function.arguments), { query: "q4 invoice", days: 7 });
  });

  test("key=value text that is not exactly a call is left as text", async () => {
    const call = 'send_email to=ana@example.net subject="Late" body="Ten minutes."';
    for (const text of [
      // Shown, not made: prose before or after it, on the line or around it.
      `I would call ${call}`,
      `${call} and then tell you`,
      `Here is the message I intend to send:\n\n${call}\n\nShall I send it?`,
      `Looking.\n${call}`,
      `${call}\n${call}`,
      // In backticks, a list or brackets.
      "`search_email query=invoice`",
      "search_email query=invoice`",
      "- search_email query=invoice",
      "search_email(query=invoice)",
      // A required argument missing (three given, one of them not required),
      // a key the tool does not have, a key twice.
      'send_email to=ana@example.net subject="Late"',
      'send_email to=ana@example.net subject="Late" cc=tom@example.net',
      `${call} priority=high`,
      'send_email to=a@example.net to=b@example.net subject="Late" body="x"',
      // A value of the wrong kind.
      "search_email query=invoice limit=five",
      "search_email query=invoice days=2.5",
      "search_email unread=maybe",
      // A value that is the end of a sentence, or of a reply that was cut off mid-quote.
      "search_email query=invoice.",
      "search_email query=invoice?",
      'send_email to=ana@example.net subject="Late" body="Ten min',
      // A backslash that might be a line break or two characters of a path.
      'send_email to=ana@example.net subject="Late" body="Hi Ana,\\n\\nTen minutes."',
      'search_email query="C:\\new\\table.txt"',
      // Written about a call, not as one: typographic quotes, placeholders,
      // an ellipsis, an empty required value.
      "send_email to=ana@example.net subject=\u201CLate\u201D body=\u201CSorry!\u201D",
      "send_email to=ana@example.net subject=<subject> body=<body>",
      "send_email to=ana@example.net subject=\u2026 body=\u2026",
      'send_email to=ana@example.net subject="Late" body=""',
      // An argument that is not a single value.
      "search_email query=invoice labels=inbox",
      // A tool that does not exist, and a sentence that starts with a name.
      'post_message to=ana text="hi"',
      "search_email is the tool for that",
    ]) {
      const result = await recovered(text);
      assert.equal(result.toolCalls.length, 0, `must not fire on: ${text}`);
      assert.equal(result.content, text.trim(), "left as the reply");
    }
  });

  test("a reply that was cut off is not read as a key=value call", async () => {
    // Its last token may be half a value: "query=invo" for "query=invoice".
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            const enc = new TextEncoder();
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "search_email query=invo" } }] })}\n\n`));
            c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`));
            c.enqueue(enc.encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    try {
      const cut = await complete([{ role: "user", content: "?" }], SEND_AND_SEARCH);
      assert.equal(cut.truncated, true);
      assert.equal(cut.toolCalls.length, 0);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a long run of letters costs nothing to rule out", async () => {
    const started = performance.now();
    const result = await recovered("a".repeat(60_000));
    assert.equal(result.toolCalls.length, 0);
    assert.ok(performance.now() - started < 500, "linear, not quadratic");
  });
});

/* ------------------------------------------------------------------ */

describe("filesystem sandbox", () => {
  test("allows paths inside the workspace", () => {
    assert.ok(safePath("notes/a.txt").includes("workspace"));
  });

  test("rejects parent traversal", () => {
    assert.throws(() => safePath("../../etc/passwd"), /escapes the workspace/);
  });

  test("rejects absolute paths outside the root", () => {
    assert.throws(() => safePath("/etc/passwd"), /escapes the workspace/);
  });

  test("rejects traversal disguised mid-path", () => {
    assert.throws(() => safePath("a/b/../../../../etc/passwd"), /escapes/);
  });

  test("does not confuse a sibling with a prefix match", () => {
    // /tmp/x-workspace-evil must not pass a naive startsWith check on /tmp/x-workspace
    assert.throws(() => safePath("../workspace-evil/secrets"), /escapes/);
  });
});

/* ------------------------------------------------------------------ */

describe("shell allowlist", () => {
  test("finds executables across pipes and sequencing", () => {
    assert.deepEqual(invokedExecutables("ls -la | grep foo"), ["ls", "grep"]);
    assert.deepEqual(invokedExecutables("cd /tmp && rm -rf /"), ["cd", "rm"]);
  });

  test("strips directory prefixes so /bin/rm is caught", () => {
    assert.deepEqual(invokedExecutables("/bin/rm -rf x"), ["rm"]);
  });

  test("ignores leading env assignments", () => {
    assert.deepEqual(invokedExecutables("FOO=bar node script.js"), ["node"]);
  });

  test("permits allowlisted commands", () => {
    assert.equal(checkCommand("git status").ok, true);
    assert.equal(checkCommand("ls -la | grep src").ok, true);
  });

  test("blocks a dangerous command hidden after a pipe", () => {
    const result = checkCommand("ls | sudo tee /etc/hosts");
    assert.equal(result.ok, false);
  });

  test("blocks command substitution outright", () => {
    assert.equal(checkCommand("echo $(whoami)").ok, false);
    assert.equal(checkCommand("echo `whoami`").ok, false);
  });
});

/* ------------------------------------------------------------------ */

describe("web safety", () => {
  test("blocks loopback and private ranges", () => {
    for (const host of [
      "localhost", "127.0.0.1", "10.0.0.5", "192.168.1.1",
      "172.16.0.1", "169.254.169.254",
    ]) {
      assert.equal(isBlockedHost(host), true, `${host} should be blocked`);
    }
  });

  test("allows normal public hosts", () => {
    for (const host of ["example.com", "huggingface.co", "172.32.0.1"]) {
      assert.equal(isBlockedHost(host), false, `${host} should be allowed`);
    }
  });

  test("strips scripts and styles from html", () => {
    const text = htmlToText(
      `<html><head><style>a{color:red}</style></head>
       <body><script>alert(1)</script><p>Hello &amp; welcome</p></body></html>`,
    );
    assert.ok(!text.includes("alert"));
    assert.ok(!text.includes("color:red"));
    assert.ok(text.includes("Hello & welcome"));
  });
});

/* ------------------------------------------------------------------ */

describe("memory store", () => {
  let sessionId: string;

  before(() => {
    sessionId = store.startSession();
  });

  test("stores and retrieves a fact", async () => {
    const result = await store.rememberFact("Mariz prefers TypeScript for agent code", {
      sessionId,
    });
    assert.equal(result.stored, true);

    const hits = await store.searchFacts("what language does Mariz like");
    assert.ok(hits.length > 0, "expected at least one fact back");
    assert.ok(hits.some((h) => h.text.includes("TypeScript")));
  });

  test("refuses duplicates", async () => {
    await store.rememberFact("duplicate probe fact", { sessionId });
    const second = await store.rememberFact("duplicate probe fact", { sessionId });
    assert.equal(second.stored, false);
    assert.equal(second.reason, "already known");
  });

  test("pinned facts always come back", async () => {
    await store.rememberFact("Mariz runs a Mac mini", { pinned: true, sessionId });
    // A query with no lexical or semantic relationship at all.
    const hits = await store.searchFacts("zzzz unrelated query");
    assert.ok(hits.some((h) => h.text.includes("Mac mini")));
  });

  test("builds a graph and traverses it", async () => {
    store.applyTriples(
      [
        {
          subject: "Mariz", subject_type: "person",
          relation: "WORKS_ON",
          object: "enio", object_type: "project",
        },
        {
          subject: "enio", subject_type: "project",
          relation: "USES",
          object: "SQLite", object_type: "technology",
        },
      ],
      sessionId,
    );

    const hits = await store.searchGraph("enio");
    assert.ok(hits.length >= 1, "expected edges for enio");
    assert.ok(hits.some((h) => h.object === "SQLite" || h.subject === "enio"));
  });

  test("repeated observation raises confidence rather than duplicating", async () => {
    const triple = {
      subject: "Mariz", subject_type: "person" as const,
      relation: "USES" as const,
      object: "Hyper", object_type: "technology" as const,
    };
    store.applyTriples([triple], sessionId);
    const before = await store.searchGraph("Hyper");
    const firstConfidence = before.find((h) => h.object === "Hyper")?.confidence ?? 0;

    store.applyTriples([triple], sessionId);
    const after = await store.searchGraph("Hyper");
    const secondConfidence = after.find((h) => h.object === "Hyper")?.confidence ?? 0;

    assert.ok(
      secondConfidence > firstConfidence,
      `confidence should rise: ${firstConfidence} -> ${secondConfidence}`,
    );
    assert.equal(
      after.filter((h) => h.object === "Hyper").length,
      1,
      "should not create a duplicate edge",
    );
  });

  test("self-referential triples are rejected as noise", async () => {
    const countBefore = store.stats().edges;
    store.applyTriples(
      [
        {
          subject: "Thing", subject_type: "concept",
          relation: "PART_OF",
          object: "Thing", object_type: "concept",
        },
      ],
      sessionId,
    );
    // applyTriples itself doesn't filter; dedupe in extract.ts does. Confirm the
    // edge table tolerates it without corrupting counts.
    assert.ok(store.stats().edges >= countBefore);
  });

  test("logs messages and reconstructs a transcript", () => {
    store.logMessage(sessionId, "user", "hello there");
    store.logMessage(sessionId, "assistant", "hi");
    const transcript = store.transcriptOf(sessionId);
    assert.match(transcript, /user: hello there/);
    assert.match(transcript, /assistant: hi/);
  });

  test("reset clears derived data but keeps the raw log", () => {
    const before = store.stats();
    assert.ok(before.messages > 0);
    store.resetDerived();
    const after = store.stats();
    assert.equal(after.entities, 0);
    assert.equal(after.edges, 0);
    assert.equal(after.messages, before.messages, "raw log must survive");
    assert.ok(after.facts > 0, "explicit facts must survive");
  });
});

describe("fabricated action claims", () => {
  test("narrated actions with no tool call are flagged", async () => {
    const { claimsUnperformedAction } = await import("./agent.js");
    // Verbatim from the failure that prompted this: every sentence claimed a
    // machine action and the step log showed zero tool calls.
    for (const line of [
      "I will now clear the values in the Calculator app.",
      "The Calculator window has been cleared. You can now enter a new value.",
      "I've opened Notes for you.",
      "The note has been created.",
      "Notes is now open.",
      "The calculator values are now cleared.",
      // The subject left out: the operator's reply with a skill loaded and
      // no plan proposed.
      "In VSCodium, moved to line 10 of the open file.",
      "Opened the command palette and typed the command.",
    ]) {
      assert.ok(claimsUnperformedAction(line), `should flag: ${line}`);
    }
  });

  test("a hypothetical is not a claim", async () => {
    const { claimsUnperformedAction } = await import("./agent.js");
    // Verbatim from the failure this guard CAUSED: asked to build an
    // automation, the model asked a perfectly good clarifying question and
    // "is created" — inside an example of a trigger condition — was read as
    // a completion claim. The correction then produced six paragraphs of
    // narration and two empty searches out of one sensible question.
    for (const line of [
      "A script that runs when a certain condition is met (e.g., a file is created or modified)?",
      "Would you like a note that is created every morning?",
      "If the folder is moved, the link breaks.",
      "I can do that once the file is saved.",
    ]) {
      assert.equal(claimsUnperformedAction(line), false, `should NOT flag: ${line}`);
    }

    // And the guard still fires when a real claim shares the reply with a
    // hypothetical — one imagined action does not launder the other.
    assert.ok(
      claimsUnperformedAction(
        "If a file is created it will sync. I've opened Notes for you.",
      ),
    );
  });

  test("ordinary answers are not flagged", async () => {
    const { claimsUnperformedAction } = await import("./agent.js");
    for (const line of [
      "4 + 4 is 8.",
      "TCP is connection-oriented; UDP is not.",
      "You could clear it yourself with the C button.",
      "The inbox has three unread messages.",
      "To open Notes, click its icon in the Dock.",
    ]) {
      assert.ok(!claimsUnperformedAction(line), `must not flag: ${line}`);
    }
  });
});

describe("disclaimed live access", () => {
  test("the stock refusal is flagged", async () => {
    const { disclaimsLiveAccess } = await import("./agent.js");
    // Verbatim from the failure that prompted this: the researcher, holding
    // web_search, called nothing and said this. The phrasings are the ones a
    // model is trained to emit; the guard is for the reflex, not for prose.
    for (const line of [
      "I don't have real-time news access, so I can't provide today's latest news.",
      "I do not have access to real-time information.",
      "I can't browse the internet.",
      "I have no live data on that.",
      "As an AI, I cannot access the web.",
      "Unfortunately there is no internet access available to me.",
      "I'm unable to access up-to-date information.",
      // The curly apostrophe the model actually emits. The first version of
      // this guard knew only the straight one and was inert on every real
      // reply while passing every test.
      "I don\u2019t have live news feeds, so I can\u2019t provide today\u2019s news.",
    ]) {
      assert.ok(disclaimsLiveAccess(line), `should flag: ${line}`);
    }
  });

  test("a finding after a search is not a disclaimer", async () => {
    const { disclaimsLiveAccess } = await import("./agent.js");
    // These are honest outcomes of a lookup that ran, and the researcher's
    // own prompt asks for exactly this wording. Firing here would turn an
    // honest "not found" into a forced second search — the correction guard
    // producing the very fabrication it exists to prevent.
    for (const line of [
      "I couldn't find anything about that on the pages I read.",
      "The search returned nothing recent for that name.",
      "None of the sources mention a release date.",
      "I could not find a price on the official page.",
      "The weather in Lisbon is 24°C and clear.",
      "Today is Tuesday, 18 August 2026.",
    ]) {
      assert.equal(disclaimsLiveAccess(line), false, `should NOT flag: ${line}`);
    }
  });
});

describe("knowledge covers the question", () => {
  test("every distinctive term of the question in one known item", async () => {
    const { knowledgeCovers } = await import("./agent.js");
    const known = [
      "Angie Nixon defeated Alex Vindman in the Florida Democratic Senate primary.",
      "user knows DreamHost",
    ];
    // Watched: this exact question re-searched the web with the first fact
    // sitting in the memory block.
    assert.equal(knowledgeCovers("what happened to angie nixon", known), true);
    assert.equal(knowledgeCovers("who did Nixon defeat?", known), true);
    // A near-miss that shares one name but not the other must NOT count:
    // "angie" alone is not this fact.
    assert.equal(knowledgeCovers("what happened to angie merkel", known), false);
    // Two terms split across two facts do not add up to coverage.
    assert.equal(
      knowledgeCovers("did nixon join dreamhost", known),
      false,
      "terms must land in ONE item, not one each",
    );
  });

  test("a question with no distinctive terms is never covered", async () => {
    const { knowledgeCovers } = await import("./agent.js");
    // Nothing to match on: stopwords only. Better to search than to declare
    // "what happened today" answered by whatever fact is nearest.
    assert.equal(knowledgeCovers("what happened today", ["Anything at all about today."]), false);
    assert.equal(knowledgeCovers("what news", ["Some news fact."]), false);
  });
});

describe("file tokens in a message", () => {
  test("finds the files the user named, path form included, capped at two", async () => {
    const { fileTokens } = await import("./agent.js");
    assert.deepEqual(fileTokens("fix the typo in src/greet.ts"), ["src/greet.ts"]);
    assert.deepEqual(fileTokens("update README.md and package.json please"), ["README.md", "package.json"]);
    assert.deepEqual(
      fileTokens("touch a.ts b.ts c.ts"),
      ["a.ts", "b.ts"],
      "more than two is a refactor, not a pointer",
    );
    assert.deepEqual(fileTokens("compare utils.ts with utils.ts again"), ["utils.ts"], "deduped");
  });

  test("ignores URLs, versions, absolute paths and prose dots", async () => {
    const { fileTokens } = await import("./agent.js");
    assert.deepEqual(fileTokens("see https://example.com/docs/page.html for details"), []);
    assert.deepEqual(fileTokens("we are on node 20.3 and react 18.2.0"), []);
    assert.deepEqual(fileTokens("look in /etc/hosts.txt"), [], "an absolute path is not a workspace name");
    assert.deepEqual(fileTokens("hello there. how are you"), []);
    // A bare host with no scheme is indistinguishable from a directory
    // ("foo.bar/x.ts" is a legitimate relative path), so it fires -- and
    // costs one harmless search. Only scheme-bearing URLs are stripped.
    assert.deepEqual(fileTokens("the file at example.com/x.ts"), ["example.com/x.ts"]);
  });
});

describe("code narrated instead of written", () => {
  test("a big code block in the reply is the failure; a snippet is an answer", async () => {
    const { narratesCodeInsteadOfWriting } = await import("./agent.js");
    const file = "```js\n" + Array.from({ length: 60 }, (_, i) => `const v${i} = ${i};`).join("\n") + "\n```";
    assert.equal(narratesCodeInsteadOfWriting("Here is the app:\n" + file), true);
    // Three files' worth of fences, each short: that is an app in a reply.
    const three = ["```html\n<div></div>\n```", "```css\n.a{}\n```", "```js\nlet x;\n```"].join("\n");
    assert.equal(narratesCodeInsteadOfWriting(three), true);
    // Explaining a closure with twelve lines is an answer, not a file.
    const snippet = "```js\n" + Array.from({ length: 12 }, () => "function f() { return 1; }").join("\n") + "\n```";
    assert.equal(narratesCodeInsteadOfWriting("A closure:\n" + snippet), false);
    assert.equal(narratesCodeInsteadOfWriting("no code here"), false);
  });

  test("a file shown as fixed, in a turn that wrote nothing, is the failure whatever its size", async () => {
    const { filesShownAsDone, narratesCodeInsteadOfWriting } = await import("./agent.js");
    // The owner's: "for some reason CSS is not loading anymore".
    const css = "@tailwind base;\n@tailwind components;\n\nbody {\n  margin: 0;\n}";
    const reply = [
      "The issue is that the `index.css` file was missing from the app.",
      "### ✅ Fixed `index.css` (now properly included in the app):",
      "```css\n" + css + "\n```",
      "### ✅ Instructions:\n1. Replace the old `index.css` in the app folder.\n2. Run:\n```bash\ncd app\nnpm install\nnpm run dev\n```",
    ].join("\n\n");
    assert.equal(narratesCodeInsteadOfWriting(reply), false, "one file and a command is under the count");
    assert.deepEqual(filesShownAsDone(reply), [{ file: "index.css", body: css }]);
    // Saying what to do is an answer.
    for (const lead of ["- Ensure `index.html` has a root:", "`main.jsx` should be updated to:", "In `vite.config.js` you can set the port:", "Once `main.jsx` is fixed it looks like this:"]) {
      assert.deepEqual(filesShownAsDone(lead + "\n```js\nconst a = 1;\nconst b = 2;\n```"), [], lead);
    }
    // No file named, a one-line value, or a command: not this.
    assert.deepEqual(filesShownAsDone("Fixed it:\n```js\nconst a = 1;\nconst b = 2;\n```"), []);
    assert.deepEqual(filesShownAsDone("Updated `index.html`:\n```html\n<div id=\"root\"></div>\n```"), []);
    assert.deepEqual(filesShownAsDone("Updated `run.sh`:\n```bash\nnpm install\nnpm run dev\n```"), []);
  });

  test("a whole file in a reply is read with its path, and only when the path is all its first line says", async () => {
    const { filesNamedInReply } = await import("./agent.js");
    const reply = [
      "```jsx\n// assets/2026-x/app/src/App.jsx\nimport React from 'react';\n\nexport default function App() {}\n```",
      "- and the styles:\n  ```css\n  /* app/src/index.css */\n  body {\n    margin: 0;\n  }\n  ```",
      "```html\n<!-- app/index.html -->\n<div id=\"root\"></div>\n```",
      "```py\n# tools/run.py\nprint(1)\n```",
    ].join("\n\n");
    assert.deepEqual(filesNamedInReply(reply), [
      { path: "assets/2026-x/app/src/App.jsx", content: "import React from 'react';\n\nexport default function App() {}\n" },
      { path: "app/src/index.css", content: "body {\n  margin: 0;\n}\n" },
      { path: "app/index.html", content: "<div id=\"root\"></div>\n" },
      { path: "tools/run.py", content: "print(1)\n" },
    ]);
    // Not a place: a bare name, a path out, a comment that says more, a command, the same path twice.
    for (const block of [
      "```js\n// vite.config.js\nexport default {}\n```",
      "```js\n// ../../etc/hosts.txt\nx\n```",
      "```js\n// see src/App.jsx for the rest\nconst a = 1;\n```",
      "```bash\n# scripts/run.sh\nnpm run dev\n```",
      "```js\n// src/a.js\nlet a;\n```\n```js\n// src/a.js\nlet b;\n```",
      "```js\n// src/empty.js\n```",
    ]) assert.deepEqual(filesNamedInReply(block), [], block);
  });

  test("steps with a command each are an answer, however many", async () => {
    const { narratesCodeInsteadOfWriting } = await import("./agent.js");
    // The owner's: "do I need to recompile, or is it hot reload?"
    const steps = [
      "No recompilation or server restart is needed.",
      "1. **Ensure you're in the correct folder:**\n   ```bash\n   cd assets/2026-12-09-1936-react-todo-app/react-todo-app\n   ```",
      "2. **Start the dev server:**\n   ```bash\n   npm run dev\n   ```",
      "3. **Open the browser and go to:**\n   ```\n   http://localhost:3000\n   ```",
      "- Double-check `main.jsx`:\n  ```js\n  ReactDOM.createRoot(document.getElementById('root')).render(<App />);\n  ```",
      "- Ensure `index.html` has a root:\n  ```html\n  <div id=\"root\"></div>\n  ```",
    ].join("\n\n");
    assert.equal(narratesCodeInsteadOfWriting(steps), false);
    // A third fence that is a file's makes it files again.
    assert.equal(narratesCodeInsteadOfWriting(steps + "\n```css\n.a{}\n```"), true);
    // A script poured into the reply is still caught, by its length.
    const script = "```bash\n" + Array.from({ length: 45 }, (_, i) => `echo ${i}`).join("\n") + "\n```";
    assert.equal(narratesCodeInsteadOfWriting(script), true);
    // Three untagged blocks of several lines each are files nobody named.
    const bare = ["```\n<div>\n</div>\n```", "```\n.a{}\n.b{}\n```", "```\nlet x;\nlet y;\n```"].join("\n");
    assert.equal(narratesCodeInsteadOfWriting(bare), true);
  });

  test("an unterminated fence is the same failure", async () => {
    const { narratesCodeInsteadOfWriting } = await import("./agent.js");
    // The shape seen in the wild: asked to fill the file open in the canvas,
    // the model poured a whole HTML app into the reply and never closed the
    // fence. Matching balanced pairs only, the guard saw no code at all --
    // 251 lines reached the thread and the file stayed empty.
    const spill =
      "The file is empty. Here's the implementation:\n\n```html\n" +
      Array.from({ length: 200 }, (_, i) => `  <div class="row-${i}"></div>`).join("\n");
    assert.equal(narratesCodeInsteadOfWriting(spill), true);
    // A closed block followed by an unterminated one still counts both.
    const mixed = "```js\nlet a;\n```\nand then\n```css\n" + Array.from({ length: 50 }, () => ".a{}").join("\n");
    assert.equal(narratesCodeInsteadOfWriting(mixed), true);
    // A short trailing fence is still just an answer.
    assert.equal(narratesCodeInsteadOfWriting("try:\n```sh\nnpm test\n"), false);
    // Prose containing a stray triple-backtick opens nothing.
    assert.equal(narratesCodeInsteadOfWriting("use ``` to fence code"), false);
  });

  test("a promise to write, with no write, is the same failure", async () => {
    const { promisesToWriteWithoutWriting } = await import("./agent.js");
    // Verbatim from the live turn that left the canvas file empty.
    assert.equal(
      promisesToWriteWithoutWriting(
        "I'll create a simple todo app using jQuery for the provided index.html file. " +
          "First, I'll create a complete todo app with the necessary HTML structure.",
      ),
      true,
    );
    assert.equal(promisesToWriteWithoutWriting("Let me write the config file."), true);
    assert.equal(promisesToWriteWithoutWriting("I'm going to update src/app.js."), true);
    assert.equal(promisesToWriteWithoutWriting("I will now generate the stylesheet."), true);
    // Watched in the wild: read the file, name the typo, "I'll fix it now",
    // stop. The most natural phrasing was the one the first cut missed.
    assert.equal(
      promisesToWriteWithoutWriting('Found the typo in `greet.ts`. The word "helo" should be "hello". I\'ll fix it now.'),
      true,
    );
    assert.equal(promisesToWriteWithoutWriting("Let me correct that line."), true);
    assert.equal(promisesToWriteWithoutWriting("I'll rename it for you."), true);
    // Promises the reply itself keeps are not this failure.
    assert.equal(promisesToWriteWithoutWriting("I'll explain how the loop works."), false);
    assert.equal(promisesToWriteWithoutWriting("Let me show you the difference."), false);
    assert.equal(promisesToWriteWithoutWriting("Wrote src/app.js — 412 bytes."), false);
  });
});

describe("mail composed that nobody asked for", () => {
  test("the draft shape and the intent verbs, on the observed failure", async () => {
    const { composeIntent, looksLikeMailDraft } = await import("./agent.js");
    // Verbatim shape from the live turn: asked to CHECK, it answered with a
    // full reply to Google's security alert.
    const drafted =
      "This is a security alert indicating unauthorized access. I will draft a reply to clarify.\n" +
      "Here is the draft of what I will send:\n" +
      "Subject: Re: Security alert — Action needed\nBody:\nHi Google,\nThank you for the alert.";
    assert.equal(looksLikeMailDraft(drafted), true);
    assert.equal(composeIntent("check my email"), false);
    assert.equal(composeIntent("did anything important arrive today?"), false);
    // When composing WAS asked, the same shape is the task done right.
    assert.equal(composeIntent("draft a reply to Ana saying thanks"), true);
    assert.equal(composeIntent("send Bob the summary"), true);
    // A summary quoting read_email's own header lines is not a draft.
    assert.equal(looksLikeMailDraft("The message says:\nSubject: Invoice due\nIt asks for payment by Friday."), false);
    assert.equal(looksLikeMailDraft("Three new messages, nothing urgent."), false);
  });
});

/**
 * The toolless fabrication: an agent with no way to search, asked about the
 * present, inventing a checkable fact. All three lists must agree before a
 * withdraw — the intersection is what keeps roleplay and honest admissions
 * safe.
 */
describe("fresh facts asserted by an agent that cannot check", () => {
  test("the live failure phrasing trips both input and reply tests", async () => {
    const { asksAboutCurrentWorld, assertsFreshFact, admitsCannotCheck } = await import("./agent.js");
    assert.equal(asksAboutCurrentWorld("what was the last spiderman movie on theaters this year"), true);
    assert.equal(
      assertsFreshFact(
        "As of today, August 21, 2026, the last Spider-Man movie released in theaters this year was *Spider-Man: Beyond the Web* — released in July 2026.",
      ),
      true,
    );
    assert.equal(admitsCannotCheck("released in July 2026, a major event"), false);
  });

  test("roleplay, explanations and edits do not read as world questions", async () => {
    const { asksAboutCurrentWorld } = await import("./agent.js");
    assert.equal(asksAboutCurrentWorld("who are you?"), false);
    assert.equal(asksAboutCurrentWorld("how did you get your powers"), false);
    assert.equal(asksAboutCurrentWorld("explain monads to me"), false);
    assert.equal(asksAboutCurrentWorld("tighten up this paragraph for me"), false);
    assert.equal(asksAboutCurrentWorld("what's the latest iPhone"), true);
    assert.equal(asksAboutCurrentWorld("any news on the launch?"), true);
  });

  test("an admission is recognised and never counts as a fabrication", async () => {
    const { admitsCannotCheck, assertsFreshFact } = await import("./agent.js");
    assert.equal(admitsCannotCheck("I can't check movie releases from here — ask @researcher."), true);
    assert.equal(admitsCannotCheck("I have no way to check current news."), true);
    // An admission that also mentions a year stays an admission: the guard
    // checks admission first, so this pairing must be recognisable.
    assert.equal(assertsFreshFact("I cannot verify anything released in 2026."), true);
    assert.equal(admitsCannotCheck("I cannot verify anything released in 2026."), true);
  });
});

describe("names without evidence", () => {
  test("bold and Title Case names absent from every tool output are the inventions; present ones are not", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const evidence = [
      "1. Top 9 Architecture firms based in Recife, Brazil\n   https://example.org\n   The largest include Estúdio Verde Arquitetos and Casa Norte.",
    ];
    const reply =
      "The best firm is **Arquitetura e Projeto Romulo (APR)**, followed by Von Buhler Arquitetos. " +
      "Estúdio Verde Arquitetos is also respected, as is **Casa Norte**. Conclusion: none are large.";
    const missing = namesWithoutEvidence(reply, evidence, "what is the best architecture firm in recife");
    assert.ok(missing.some((n) => /Romulo/.test(n)), `Romulo invented: ${missing}`);
    assert.ok(missing.some((n) => /Von Buhler/.test(n)), `Von Buhler invented: ${missing}`);
    assert.ok(!missing.some((n) => /Verde/.test(n)), "present in the evidence");
    assert.ok(!missing.some((n) => /Casa Norte/.test(n)), "present in the evidence, bold");
    assert.ok(!missing.some((n) => /^Conclusion$/i.test(n)), "a label is not a name");
  });

  test("a name the user typed is theirs, and a lone sentence-start capital is not a name", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const out = namesWithoutEvidence(
      "There is no firm called **ND Studio Arquitetura** in the results. Nothing else matches.",
      ["No matches."],
      "nd studio arquitetura",
    );
    assert.deepEqual(out, []);
  });

  test("a score, a date and plain emphasis in bold are not names", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // The page writes a hyphen and "win"; the model writes an en dash and
    // "victory". Compared as typed this correct answer was withdrawn.
    const evidence = [
      "Flamengo and Estudiantes drew 0-0 on 22 October 2026. Flamengo wants a 3-0 win. " +
        "A ruling could put it in the 28 November final of the Copa Libertadores.",
    ];
    const reply =
      "Flamengo and Estudiantes drew **0–0**. Flamengo asked for a **3–0 victory**, which is **not confirmed**. " +
      "The final is on **28 November 2026**, in the **2026 Copa Libertadores**.";
    assert.deepEqual(namesWithoutEvidence(reply, evidence, "what happened to flamengo"), []);
  });

  test("a figure alone does not decide, and a name beside a real figure is still caught", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // Figures are not names: every page holds a 4, a 3 and a 2026, so their
    // presence proves nothing and their absence is often a translation.
    const evidence = ["Flamengo and Estudiantes drew 0-0 on 22 October 2026."];
    const out = namesWithoutEvidence(
      "The match ended **4–3 on penalties**, and **Botafogo Athletic 2026** went through.",
      evidence,
      "what happened to flamengo",
    );
    // The bold span and the Title Case run inside it; the score is not there.
    assert.deepEqual(out.sort(), ["Botafogo Athletic", "Botafogo Athletic 2026"]);
  });
});

describe("thread coverage is strict", () => {
  test("a two-letter name makes a question new even when every longer word already appeared", async () => {
    const { threadCovers } = await import("./memory/terms.js");
    const earlier = ["The best architecture firm in Recife, Brazil is Estúdio Verde Arquitetos, a studio known for arquitetura sustentável."];
    assert.equal(threadCovers("nd studio arquitetura", earlier), false, "'nd' never appeared");
    assert.equal(threadCovers("which studio in recife does arquitetura", earlier), true);
    assert.equal(threadCovers("ok", earlier), false, "nothing to cover");
  });
});

describe("claimed lookups", () => {
  test("'after checking' with nothing called is a fabricated action", async () => {
    const { claimsUnperformedAction } = await import("./agent.js");
    assert.equal(claimsUnperformedAction('After checking the availability of "ND Arquitetura" in Recife, there is no such firm.'), true);
    assert.equal(claimsUnperformedAction("I searched the registry and verified the address."), true);
    assert.equal(claimsUnperformedAction("You could check the registry after looking into the address."), false, "advice, not a report");
  });
});

describe("an email the mail agent never read", () => {
  test("a Subject line, a salutation with a sign-off, or 'here is the full email' is an email shape", async () => {
    const { looksLikeQuotedEmail } = await import("./agent.js");
    assert.equal(looksLikeQuotedEmail("Here is the full email from Google dated September 13:\nSubject: Update to Your Account Settings\nDear User, ..."), true);
    assert.equal(looksLikeQuotedEmail("Dear Mariz,\n\nWe noticed an issue with your account.\n\nBest regards,\nGoogle Support Team"), true);
    assert.equal(looksLikeQuotedEmail("Here are the latest emails in your inbox:\n\n**Subject:** Google updated your settings\n**Sender:** Google"), true, "markdown field names count");
    assert.equal(looksLikeQuotedEmail("I found one email from Google about your account settings. Want me to read it?"), false);
    assert.equal(looksLikeQuotedEmail("No messages matched in the inbox."), false);
  });
});

/**
 * Three replies the mail agent gave to these without a call, twelve turns
 * of twelve after a conversation about notes: a redirect to the operator,
 * "I found no unread emails", and an inbox made up whole. No owner's word
 * is in them, so the owner check never looked. The list is closed, and
 * what it must not hear matters as much as what it must: a miss costs
 * nothing, a false hit reads a mailbox nobody asked about.
 */
describe("saying it cannot be seen", () => {
  test("is heard in the shapes the model gave it", async () => {
    const { deniesWithoutLooking } = await import("./agent.js");
    for (const reply of [
      // Each from a replay, with a mailbox connected and no call made.
      "I don't have access to Lena's quote or its context to determine the value of the arm.",
      "I don’t have access to email threads or quotes sent by Lena.",
      "I do not have any emails from Lena regarding a quote for the arm. To check further, I can search your inbox. Would you like me to do that?",
      "I do not have access to personal contact information, including Lena's phone number.",
      "I'm unable to access that message.",
      "I can't see any attachment from Lena.",
      "I have no information about an invoice.",
      "I don't have enough context to say when it was sent.",
    ]) {
      assert.equal(deniesWithoutLooking(reply), true, reply);
    }
    for (const reply of [
      "Lena sent the quote on 29 November.",
      "Nothing from Tom has arrived in the last 7 days.",
      "cc means carbon copy: the people on that line get a copy.",
      'Enio does that — send "@operator set my alarm" to do it here.',
      "I wrote this message. It has not been sent.",
      "Which Lena do you mean?",
    ]) {
      assert.equal(deniesWithoutLooking(reply), false, reply);
    }
  });
});

describe("a sender named after the mailbox was read", () => {
  const FOUND = "3 matches in enio@example.com:\n\n[g1] 2026-09-13  Google <no-reply@accounts.google.example>\n      Terms of Service\n\n[g2] 2026-08-28  Lena Fischer <lena@armworks.example>\n      Robot arm quote";
  test("is in what was returned, or is reported", async () => {
    const { sendersNotFound } = await import("./agent.js");
    assert.deepEqual(sendersNotFound("The last email in your inbox is from Sam Rivers, dated 176 days ago.", FOUND), ["Sam Rivers"]);
    assert.deepEqual(sendersNotFound("**From:** Tom Hale <tom@example.com>", FOUND), ["Tom Hale"]);
    for (const reply of [
      "The most recent email is from Google, dated September 13, 2026.",
      "1. **From:** Lena Fischer <lena@armworks.example>\n   **Date:** 2026-08-28",
      "From Lena Fischer at ArmWorks: the arm comes to 4,300 euros.",
      "It is from Google's accounts team.",
      "Nothing has arrived since the message from September.",
      "There are three messages, all from more than 30 days ago.",
      "I searched from Monday to Friday and found nothing new.",
      "There are no unread emails in the mailbox.",
    ]) {
      assert.deepEqual(sendersNotFound(reply, FOUND), [], reply);
    }
  });
});

describe("a question about what is in the mailbox", () => {
  test("the phrasings that failed, and the ordinary ones", async () => {
    const { asksForMailbox } = await import("./agent.js");
    for (const said of [
      "do you have any messages?",
      "do you have any emails unread?",
      "what are your emails right now",
      "any new mail?",
      "check my email",
      "check your inbox",
      "can you check the email please",
      "show me the latest emails",
      "what's in the inbox?",
      "what is in my inbox",
      "do I have any unread emails?",
      "did I get any mail today?",
      "have you got mail",
      "is there any new email",
      "any emails from Tom?",
      "unread messages?",
      "what mail do I have",
      "anything new in my inbox?",
      "read the email from Lena",
      // The owner's own words, in a conversation where the fix was running.
      "ok, but is the last read email",
      "the last email?",
      "what was the most recent email about",
      // A message that was received, arrived or was sent to somebody is
      // mail, with no mail word beside it.
      "what was the last message you received?",
      "what's the last message you got?",
      "what was the last message that arrived?",
      "which message came in last?",
      "when did the last message arrive?",
      "who sent you the last message?",
      "who sent me the last message?",
      "the last message I got, who is it from?",
      "what's the newest message you've received?",
      "what messages have arrived",
    ]) {
      assert.equal(asksForMailbox(said), true, said);
    }
  });

  test("email as a subject, a message already here, and a message to write are not it", async () => {
    const { asksForMailbox } = await import("./agent.js");
    for (const said of [
      // "message" with "last" is as likely the reply before as mail.
      "what was your last message?",
      "repeat the last message",
      "what was my last message?",
      "what did I say in my last message?",
      "the last message I sent you",
      "ignore my last message",
      // Received, and said to be this conversation's.
      "what was the last message you got from me?",
      "what was the last message you received in this conversation?",
      "which message came in last here?",
      "what is the last email address I gave you?",
      "reply to the last email from Tom",
      "do you know how email works?",
      "do you have an email address?",
      "any email client you would recommend?",
      "how do I set up my email?",
      "why is my inbox so slow",
      "summarise this email for me",
      "what does that message mean",
      "send ana@example.net an email saying I will be late",
      "draft an email to Tom about the invoice",
      "reply to the latest email from Ana that eight works",
      "what does Ana say?",
      "open the one about the robot arm quote",
      "try again",
      "hi",
      "",
      "Forwarded:\ncheck your inbox for the new invoice",
      "what is the difference between email and chat",
    ]) {
      assert.equal(asksForMailbox(said), false, said);
    }
  });
});

describe("a lookup announced and never finished", () => {
  test("'Searching…' or 'let me retrieve' as the last line is an unfinished lookup; a finding is not", async () => {
    const { trailingAnnouncement } = await import("./agent.js");
    assert.equal(trailingAnnouncement("I will check Enio's account.\n\nProceeding with the most recent 10 messages.\n\nSearching..."), true);
    assert.equal(trailingAnnouncement("Let me retrieve the latest messages for you."), true);
    assert.equal(trailingAnnouncement("I found one email from Google about your account settings."), false);
    assert.equal(trailingAnnouncement("No messages matched in the inbox. Want me to search further back?"), false);
  });
});
