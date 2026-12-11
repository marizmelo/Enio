import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-cloud-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];

const cloud = await import("./cloud.js");

after(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * Sending a handoff to a frontier model.
 *
 * DECISIONS rejected a frontier key wired in as an *automatic fallback* --
 * "quiet is the problem, since data leaving the machine is exactly the
 * decision that must stay loud". The capability was never the objection, the
 * quietness was, so what has to hold here is that every send stays a
 * deliberate act: nothing configured by default, no tool able to reach it,
 * and a key that goes in and never comes back out.
 *
 * A cloud model answering the conversation itself is the other thing a key
 * can do, and it is held in cloud-chat.test.ts: off until a person turns
 * it on, never a fallback, never a tool. What this file holds is unchanged
 * by it.
 */
describe("cloud targets", () => {
  test("nothing is set up until someone says so", () => {
    assert.equal(cloud.cloudTarget(), null);
    assert.equal(cloud.cloudConfigured(), false);
  });

  test("a send with no target set is refused rather than guessed at", async () => {
    const result = await cloud.sendToCloud("some handoff");
    assert.equal(result.ok, false);
    assert.match((result as { error: string }).error, /No cloud target/);
  });

  test("detection reports what is installed without running anything", async () => {
    const targets = await cloud.cloudTargets();
    const ids = targets.map((t) => t.id);
    // A closed list: an unknown binary's flags cannot be guessed, and a wrong
    // guess hangs a send inside an interactive prompt.
    assert.deepEqual(ids, ["claude", "gemini", "codex", "copilot", "anthropic", "openai", "google", "xai"]);
    for (const t of targets) {
      assert.ok(t.detail, `${t.id} should say why it is or is not available`);
    }
    // With no key and no env var, the API targets are unavailable.
    assert.equal(targets.find((t) => t.id === "anthropic")!.available, false);
  });

  test("an unknown target is refused", () => {
    assert.throws(() => cloud.setCloudTarget("wizard"), /Unknown target/);
    assert.throws(() => cloud.setCloudKey("wizard", "sk-x"), /Unknown provider/);
  });
});

describe("keys", () => {
  test("a saved key makes its provider available, and is never listed", async () => {
    cloud.setCloudKey("anthropic", "sk-ant-secret");
    const targets = await cloud.cloudTargets();
    const anthropic = targets.find((t) => t.id === "anthropic")!;
    assert.equal(anthropic.available, true);
    assert.equal(anthropic.detail, "key saved");
    // The whole listing must not carry the credential anywhere in it.
    assert.ok(!JSON.stringify(targets).includes("sk-ant-secret"), "the key leaked into the listing");
  });

  test("the key file is owner-only", () => {
    const mode = statSync(cloud.cloudSettingsFile()).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0600, got ${mode.toString(8)}`);
  });

  test("clearing a key also drops it as the target, so the state stays honest", () => {
    cloud.setCloudTarget("anthropic");
    assert.equal(cloud.cloudTarget(), "anthropic");
    cloud.setCloudKey("anthropic", "");
    assert.equal(cloud.cloudTarget(), null, "a target with no key would fail confusingly later");
    assert.ok(!readFileSync(cloud.cloudSettingsFile(), "utf8").includes("sk-ant-secret"));
  });

  test("an exported key is offered, and used only once the person says so", async () => {
    // Counted at once, starting Enio from a shell that exports a key for
    // other tools put a billed "Ask Claude API" on the hand-off button
    // with nothing chosen and nothing to remove.
    process.env.ANTHROPIC_API_KEY = "sk-ant-from-env";
    const offered = (await cloud.cloudTargets()).find((t) => t.id === "anthropic")!;
    assert.equal(offered.available, false);
    assert.equal(offered.envOffered, "ANTHROPIC_API_KEY");
    assert.deepEqual(cloud.apiProviders(), []);
    assert.match(((await cloud.askProvider("anthropic", "x")) as { error: string }).error, /No API key/);

    cloud.setCloudEnv("anthropic", true);
    const used = (await cloud.cloudTargets()).find((t) => t.id === "anthropic")!;
    assert.equal(used.available, true);
    assert.equal(used.keyFrom, "env");
    assert.match(used.detail, /ANTHROPIC_API_KEY/);
    assert.equal(used.envOffered, null);
    assert.deepEqual(cloud.apiProviders().map((p) => p.id), ["anthropic"]);
    // Used, and still not copied into the file.
    assert.ok(!readFileSync(cloud.cloudSettingsFile(), "utf8").includes("sk-ant-from-env"));

    cloud.setCloudEnv("anthropic", false);
    assert.deepEqual(cloud.apiProviders(), []);
    assert.throws(() => cloud.setCloudEnv("wizard", true), /Unknown provider/);
    delete process.env.ANTHROPIC_API_KEY;
  });

  test("a held key that is not one unbroken string is not used, and is never quoted", async () => {
    // It can only come from the environment or a hand-edited file. Sent as
    // a header it made the request fail with an error that quoted it whole.
    process.env.ANTHROPIC_API_KEY = "sk-ant-LEGACYSECRET\nsecond-line";
    cloud.setCloudEnv("anthropic", true);
    const target = (await cloud.cloudTargets()).find((t) => t.id === "anthropic")!;
    assert.equal(target.available, false);
    for (const out of [await cloud.checkCloudKey("anthropic"), await cloud.askProvider("anthropic", "x")]) {
      assert.equal(out.ok, false);
      assert.ok(!JSON.stringify(out).includes("LEGACYSECRET"), JSON.stringify(out));
      assert.match((out as { error: string }).error, /not usable/);
    }
    cloud.setCloudEnv("anthropic", false);
    delete process.env.ANTHROPIC_API_KEY;
  });
});

/** A provider standing where the network would be: every request is kept,
 *  and the reply is whatever the test hands it. */
const realFetch = globalThis.fetch;
function provider(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> | null }> = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
    seen.push({
      url: String(url),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    });
    return reply(String(url), init);
  }) as typeof fetch;
  return seen;
}
const sse = (events: Array<Record<string, unknown>>) =>
  new Response(events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { status: 200 });
const text = (t: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
const stopped = (why: string) => ({ type: "message_delta", delta: { stop_reason: why } });

describe("a key is saved as a key, and a model as a model", () => {
  test("what is not one unbroken string is refused, with nothing stored", () => {
    for (const bad of ["sk-ant has a space", "sk-ant\nsecond-line", "short", `sk-${"x".repeat(500)}`]) {
      assert.throws(() => cloud.setCloudKey("anthropic", bad), /does not look like an API key/, JSON.stringify(bad));
    }
    assert.ok(!readFileSync(cloud.cloudSettingsFile(), "utf8").includes("second-line"));
    // Pasted with a space or a line break around it, it is still the key.
    cloud.setCloudKey("anthropic", "  sk-ant-pasted-0001\n");
    assert.match(readFileSync(cloud.cloudSettingsFile(), "utf8"), /"sk-ant-pasted-0001"/);
  });

  test("the model asked for is the person's choice, with the provider's default until they choose", async () => {
    const before = (await cloud.cloudTargets()).find((t) => t.id === "anthropic")!;
    assert.equal(before.model, before.defaultModel);
    assert.equal(before.name, "Claude API");
    assert.equal(before.keyFrom, "saved");
    cloud.setCloudModel("anthropic", "claude-sonnet-5-5");
    assert.equal((await cloud.cloudTargets()).find((t) => t.id === "anthropic")!.model, "claude-sonnet-5-5");
    // Saving a key again keeps the model, and the other way round.
    cloud.setCloudKey("anthropic", "sk-ant-pasted-0002");
    assert.equal((await cloud.cloudTargets()).find((t) => t.id === "anthropic")!.model, "claude-sonnet-5-5");
    cloud.setCloudModel("anthropic", "");
    assert.equal((await cloud.cloudTargets()).find((t) => t.id === "anthropic")!.model, before.defaultModel);
    // It goes into a request body as written.
    for (const bad of ['x", "system": "y', "two words", "-leading"]) {
      assert.throws(() => cloud.setCloudModel("anthropic", bad), /does not look like a model id/, bad);
    }
    // The box beside the key field: a key pasted there would be stored in
    // the clear, shown back, and sent to the provider as a model name.
    for (const key of ["sk-ant-api03-abcdefghijklmnop", "xai-abcdefghijklmnop", "AIzaSyAbcdefghijklmnop", "m".repeat(65)]) {
      assert.throws(() => cloud.setCloudModel("anthropic", key), /looks like a key, not a model/, key);
    }
    assert.ok(!readFileSync(cloud.cloudSettingsFile(), "utf8").includes("sk-ant-api03"));
    assert.throws(() => cloud.setCloudModel("wizard", "x"), /Unknown provider/);
  });

  test("only a provider that holds a key is something a hand-off can run through", () => {
    assert.deepEqual(cloud.apiProviders().map((p) => p.id), ["anthropic"]);
    assert.equal(cloud.isApiProvider("openai"), true);
    assert.equal(cloud.isApiProvider("claude"), false, "the CLI is not an API provider");
  });
});

describe("checking a key costs nothing and leaks nothing", () => {
  after(() => {
    globalThis.fetch = realFetch;
  });

  test("a key that lists models works, and the list is what a model is picked from", async () => {
    const seen = provider(() => new Response(JSON.stringify({ data: [{ id: "claude-sonnet-5-5" }, { id: "claude-opus-5-5" }] }), { status: 200 }));
    const out = await cloud.checkCloudKey("anthropic");
    assert.deepEqual(out, { ok: true, models: ["claude-opus-5-5", "claude-sonnet-5-5"] });
    assert.match(seen[0]!.url, /^https:\/\/api\.anthropic\.com\/v1\/models/);
    assert.equal(seen[0]!.headers["x-api-key"], "sk-ant-pasted-0002");
    assert.equal(seen[0]!.body, null, "a listing, not a message: nothing is spent");
  });

  test("a refused key is said plainly, and an error that echoes the key does not carry it out", async () => {
    provider(() => new Response("invalid x-api-key", { status: 401 }));
    assert.deepEqual(await cloud.checkCloudKey("anthropic"), { ok: false, error: "Anthropic API did not accept the key." });
    provider(() => new Response("upstream said: key sk-ant-pasted-0002 is over quota", { status: 500 }));
    const out = (await cloud.checkCloudKey("anthropic")) as { ok: false; error: string };
    assert.ok(!out.error.includes("sk-ant-pasted-0002"), out.error);
    assert.match(out.error, /returned 500/);
    // The runtime's own error can quote a header, and so the key.
    provider(() => {
      throw new Error('Headers.append: "sk-ant-pasted-0002" is an invalid header value.');
    });
    for (const failed of [await cloud.checkCloudKey("anthropic"), await cloud.askProvider("anthropic", "x")]) {
      assert.match((failed as { error: string }).error, /Could not reach Anthropic API/);
      assert.ok(!(failed as { error: string }).error.includes("sk-ant-pasted-0002"));
    }
    assert.match(((await cloud.checkCloudKey("openai")) as { error: string }).error, /No API key for OpenAI API/);
  });
});

describe("a send says what came back", () => {
  after(() => {
    globalThis.fetch = realFetch;
  });

  test("the answer is the text that was streamed, asked of the model the person chose", async () => {
    cloud.setCloudModel("anthropic", "claude-sonnet-5-5");
    const seen = provider(() => sse([{ type: "message_start" }, text("The answer "), text("is 42."), stopped("end_turn"), { type: "message_stop" }]));
    assert.deepEqual(await cloud.askProvider("anthropic", "the handoff"), { ok: true, output: "The answer is 42." });
    assert.equal(seen[0]!.body!.model, "claude-sonnet-5-5");
    assert.equal(seen[0]!.body!.stream, true);
    assert.deepEqual(seen[0]!.body!.messages, [{ role: "user", content: "the handoff" }]);
    cloud.setCloudModel("anthropic", "");
  });

  test("a model that declined, or ran out of room, is not saved as a whole answer", async () => {
    provider(() => sse([stopped("refusal")]));
    assert.deepEqual(await cloud.askProvider("anthropic", "x"), { ok: false, error: "Anthropic API declined this request." });
    provider(() => sse([text("Half an ans"), stopped("max_tokens")]));
    const cut = (await cloud.askProvider("anthropic", "x")) as { ok: true; output: string };
    assert.match(cut.output, /^Half an ans\n\n\[The answer was cut off here/);
    provider(() => sse([{ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]));
    assert.deepEqual(await cloud.askProvider("anthropic", "x"), { ok: false, error: "Anthropic API stopped with an error: Overloaded" });
    provider(() => sse([stopped("end_turn")]));
    assert.deepEqual(await cloud.askProvider("anthropic", "x"), { ok: false, error: "Anthropic API returned nothing." });
  });

  test("a refusal by the provider is a sentence, not its raw body", async () => {
    provider(() => new Response('{"error":{"message":"rate limited"}}', { status: 429 }));
    assert.match(((await cloud.askProvider("anthropic", "x")) as { error: string }).error, /rate limiting this key, or it has no credit left/);
    provider(() => new Response('{"error":{"message":"model: claude-nope"}}', { status: 404 }));
    assert.match(((await cloud.askProvider("anthropic", "x")) as { error: string }).error, /does not know that model\. It said: .*claude-nope/);
  });

  test("a send that is stopped says so, and is not reported as a network fault", async () => {
    provider((_url, init) => new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))));
    const control = new AbortController();
    const pending = cloud.askProvider("anthropic", "x", control.signal);
    control.abort();
    assert.deepEqual(await pending, { ok: false, error: "cancelled" });
  });

  test("a stream that just ends is not a whole answer", async () => {
    provider(() => sse([text("The first half")]));
    const cut = (await cloud.askProvider("anthropic", "x")) as { ok: true; output: string };
    assert.match(cut.output, /^The first half\n\n\[The answer stopped here before it was finished\.\]$/);
    provider(() => sse([{ type: "message_start" }]));
    assert.deepEqual(await cloud.askProvider("anthropic", "x"), { ok: false, error: "Anthropic API stopped before it answered." });
    // Out of room before a word of the answer: said as that, not as "nothing".
    provider(() => sse([stopped("max_tokens")]));
    assert.match(((await cloud.askProvider("anthropic", "x")) as { error: string }).error, /reached its length limit before it wrote any of the answer/);
  });

  test("an event split across chunks, mid-character, is still one event", async () => {
    const whole = new TextEncoder().encode(`data: ${JSON.stringify(text("café, naïve"))}\r\n\r\ndata: ${JSON.stringify(stopped("end_turn"))}`);
    const cutAt = whole.indexOf(0xc3) + 1; // inside the two bytes of "é"
    provider(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(whole.slice(0, cutAt));
              c.enqueue(whole.slice(cutAt));
              c.close();
            },
          }),
          { status: 200 },
        ),
    );
    assert.deepEqual(await cloud.askProvider("anthropic", "x"), { ok: true, output: "café, naïve" });
  });

  const chat = (delta: Record<string, unknown>, finish: string | null = null) => ({ choices: [{ delta, finish_reason: finish }] });

  test("chat completions: OpenAI, and Google for an AI Studio key, each at its own address", async () => {
    cloud.setCloudKey("openai", "sk-openai-test-0001");
    cloud.setCloudKey("google", "AIzaSy-test-key-0001");
    for (const [id, url, key] of [
      ["openai", "https://api.openai.com/v1/chat/completions", "sk-openai-test-0001"],
      ["google", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "AIzaSy-test-key-0001"],
    ] as const) {
      const seen = provider(() => sse([chat({ content: "Done" }), chat({ content: "." }, "stop")]));
      assert.deepEqual(await cloud.askProvider(id, "the handoff"), { ok: true, output: "Done." }, id);
      assert.equal(seen[0]!.url, url);
      assert.equal(seen[0]!.headers.Authorization, `Bearer ${key}`);
      assert.equal(seen[0]!.body!.stream, true, "streamed: a silent connection is dropped at five minutes");
    }
    // Cut off at the length limit, or declined: neither is saved as a whole answer.
    provider(() => sse([chat({ content: "Half" }, "length")]));
    assert.match(((await cloud.askProvider("openai", "x")) as { output: string }).output, /cut off here/);
    provider(() => sse([chat({ content: "" }, "content_filter")]));
    assert.deepEqual(await cloud.askProvider("openai", "x"), { ok: false, error: "OpenAI API declined this request." });
    provider(() => sse([chat({ refusal: "I can't help with that." }, "stop")]));
    assert.deepEqual(await cloud.askProvider("openai", "x"), { ok: false, error: "OpenAI API declined this request." });
  });

  test("the model list is kept to models that can be asked this way", async () => {
    provider(() => new Response(JSON.stringify({ data: [{ id: "whisper-1" }, { id: "gpt-4o" }, { id: "text-embedding-3-large" }, { id: "o3" }] }), { status: 200 }));
    assert.deepEqual(await cloud.checkCloudKey("openai"), { ok: true, models: ["gpt-4o", "o3"] });
    // Google's list names them "models/<id>"; the request takes the id.
    provider(() => new Response(JSON.stringify({ data: [{ id: "models/gemini-4-hydrogen" }, { id: "models/embedding-001" }] }), { status: 200 }));
    assert.deepEqual(await cloud.checkCloudKey("google"), { ok: true, models: ["gemini-4-hydrogen"] });
    cloud.setCloudKey("openai", "");
    cloud.setCloudKey("google", "");
  });

  test("the Responses form (Grok): the finished response where an event carries one, the deltas where none does", async () => {
    cloud.setCloudKey("xai", "xai-test-key-0000001");
    const done = { object: "response", status: "completed", output: [{ type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: "303." }] }] };
    const seen = provider(() => sse([{ type: "response.output_text.delta", delta: "30" }, { type: "response.completed", response: done }]));
    assert.deepEqual(await cloud.askProvider("xai", "the handoff"), { ok: true, output: "303." });
    assert.equal(seen[0]!.url, "https://api.x.ai/v1/responses");
    assert.equal(seen[0]!.body!.input, "the handoff");
    assert.equal(seen[0]!.headers.Authorization, "Bearer xai-test-key-0000001");
    // Deltas alone, with no word that it finished: kept, and marked.
    provider(() => sse([{ type: "response.output_text.delta", delta: "Half " }, { type: "response.output_text.delta", delta: "an answer" }]));
    assert.match(((await cloud.askProvider("xai", "x")) as { output: string }).output, /^Half an answer\n\n\[The answer stopped here/);
    provider(() => sse([{ type: "response.incomplete", response: { status: "incomplete", output: [{ type: "message", content: [{ type: "output_text", text: "Part" }] }] } }]));
    assert.match(((await cloud.askProvider("xai", "x")) as { output: string }).output, /cut off here/);
    // No list of models is documented, so nothing is asked and it says why.
    const before = seen.length;
    assert.match(((await cloud.checkCloudKey("xai")) as { error: string }).error, /has no list of models to ask for/);
    assert.equal((await cloud.cloudTargets()).find((t) => t.id === "xai")!.canCheck, false);
    assert.equal(seen.length, before);
    cloud.setCloudKey("xai", "");
  });

  // A provider answers 200 and then says what went wrong inside the stream,
  // and what it says can quote the key. That sentence was cut to 200
  // characters before the key was looked for, so a key lying across the cut
  // was shown as far as the cut: 31 of 38 characters in one run.
  test("an error inside a stream never carries a piece of the key, wherever the key falls", async () => {
    const pieceShown = (shown: string, key: string): string => {
      for (let i = 0; i + 8 <= key.length; i++) if (shown.includes(key.slice(i, i + 8))) return key.slice(i, i + 8);
      return "";
    };
    // Each style's own way of saying an error, as its reader takes it.
    const styles: Array<{ id: string; key: string; events: Array<(message: string) => Record<string, unknown>> }> = [
      { id: "anthropic", key: "sk-ant-CUTTEST-abcdefghijklmnopqrstuvw", events: [(message) => ({ type: "error", error: { type: "invalid_request_error", message } })] },
      { id: "openai", key: "sk-openai-CUTTEST-0123456789abcdefghij", events: [(message) => ({ error: { message } }), (message) => ({ error: message })] },
      { id: "google", key: "AIzaSy-CUTTEST-zyxwvutsrqponmlkjihgfed", events: [(message) => ({ error: { message } })] },
      { id: "xai", key: "xai-CUTTEST-ABCDEFGHIJKLMNOPQRSTUVWXYZ0", events: [(message) => ({ type: "error", error: { message } }), (message) => ({ type: "error", message })] },
    ];
    // Around the old cut (200 into what the provider said) and the one made
    // now (240 into the whole sentence), and at the very start.
    const offsets = [0, ...Array.from({ length: 141 }, (_, i) => 130 + i)];
    for (const { id, key, events } of styles) {
      cloud.setCloudKey(id, key);
      for (const event of events) {
        for (const at of offsets) {
          provider(() => sse([event(`${".".repeat(at)}${key} is not a valid key. ${"Check it and try again. ".repeat(4)}`)]));
          const out = await cloud.askProvider(id, "x");
          assert.equal(out.ok, false);
          const shown = (out as { error: string }).error;
          assert.equal(pieceShown(shown, key), "", `${id}, key at ${at}: ${shown}`);
          assert.ok(shown.length <= 240, `${id}, key at ${at}: ${shown.length} characters`);
          assert.match(shown, / stopped with an error: /);
          if (at === 0) assert.match(shown, /stopped with an error: \[key\] is not a valid key\./);
        }
      }
      cloud.setCloudKey(id, id === "anthropic" ? "sk-ant-pasted-0002" : "");
    }
    // What is shown is still cut: a provider's page of text is not the reply.
    provider(() => sse([{ type: "error", error: { message: "Overloaded. ".repeat(500) } }]));
    const long = (await cloud.askProvider("anthropic", "x")) as { error: string };
    assert.equal(long.error.length, 240);
    assert.match(long.error, /^Anthropic API stopped with an error: Overloaded\. Overloaded\. /);
  });
});

describe("the shell tool is kept away from the keys", () => {
  test("a command that names a credential file is refused, whatever the allowlist says", async () => {
    // A guard against the obvious line, not a wall: the shell runs as the
    // person. What it stops is `cat ~/.enio/cloud.json` putting a key in
    // the model's context, the transcript and the trace.
    const { checkCommand } = await import("./tools/shell.js");
    const dataDir = process.env.ENIO_DATA_DIR!;
    for (const command of [`cat ${dataDir}/cloud.json`, "cat ~/.enio/cloud.json", `jq -r .keys ${dataDir}/cloud.json`, "cat ~/.enio/token", `cat ${dataDir}/token`]) {
      const out = checkCommand(command);
      assert.equal(out.ok, false, command);
      assert.match((out as { reason: string }).reason, /holds a credential/);
    }
    process.env.ENIO_ALLOW_ANY_COMMAND = "1";
    assert.equal(checkCommand("cat ~/.enio/cloud.json").ok, false, "with the allowlist switched off too");
    delete process.env.ENIO_ALLOW_ANY_COMMAND;
    // Files that only look alike are not refused for it.
    for (const command of ["cat tokenizer.json", "cat src/token.ts", "ls ~/.enio", "cat package.json"]) {
      assert.doesNotMatch(JSON.stringify(checkCommand(command)), /credential/, command);
    }
  });

  test("the variables a key is exported as are the ones left out of what a command runs in", () => {
    assert.deepEqual([...cloud.CLOUD_KEY_ENVS], ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]);
  });
});

describe("the model cannot escalate on its own", () => {
  test("no tool reaches the cloud path", async () => {
    // The structural half of the DECISIONS rule: the model packages a
    // handoff, a person sends it. If a tool ever appears here, escalation
    // becomes something the model can talk itself into — or be talked into
    // by a page it read.
    const { buildRegistry } = await import("./tools/index.js");
    const names = (await buildRegistry()).all.map((t) => t.name);
    for (const name of names) {
      assert.ok(!/cloud|frontier|escalat/i.test(name), `${name} looks like a cloud escape hatch`);
    }
  });
});
