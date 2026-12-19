import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// What becomes of the message a mail step wrote, when a person set the
// step to send it or to tell them (step-send.ts). The switch decides
// whether sending is on here, so the variable is taken away; the account
// exists before the mail tools load.
const scratch = mkdtempSync(join(tmpdir(), "enio-step-send-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_EMAIL_SEND;
delete process.env.MAPLE_EMAIL_SEND;
delete process.env.ENIO_EMAIL_ALLOWED_TO;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
mkdirSync(process.env.ENIO_MACHINE_STATE_DIR, { recursive: true });

const acc = await import("./accounts.js");
acc.addScriptAccount({
  email: "sam@example.com",
  url: "https://script.google.com/sam@example.com/exec",
  secret: "s",
  version: 5,
  grants: ["mail.read", "mail.send"],
  owner: "user",
});
const outbox = await import("./outbox.js");
const sending = await import("./sending.js");
const stepSend = await import("./step-send.js");
const pipelines = await import("./pipelines.js");
const { closeDb } = await import("./memory/db.js");
const { mailTools } = await import("./tools/mail.js");
const { emailTools } = await import("./tools/email.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const tools = [...mailTools, ...emailTools];
const registry = { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] };
const realFetch = globalThis.fetch;

type Call = { name: string; args: unknown } | { content: string };
/** A scripted model and a stand-in mail bridge: what reached the bridge to
 *  be sent is returned, so a test can say that nothing did. */
function scripted(calls: Call[]) {
  const queue = [...calls];
  const sent: Array<Record<string, string>> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const address = String(url);
    if (/script\.google\.com/.test(address)) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { op: string; args: Record<string, string> };
      if (body.op === "mail.send") {
        sent.push(body.args);
        return new Response(JSON.stringify({ ok: { sent: true, formatted: true } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: [] }), { status: 200 });
    }
    if (/huggingface/.test(address)) throw new Error("no network in tests");
    const next = queue.shift();
    const delta =
      next && "name" in next
        ? { tool_calls: [{ index: 0, id: "call_0", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
        : { content: next?.content ?? "(done)" };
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
  return sent;
}

const WRITE = (to: string, cc = "") => ({ name: "send_email", args: { to, ...(cc ? { cc } : {}), subject: "Morning briefing", body: "Five stories for today." } });
const graph = (id: string, prompt: string, send?: string) => ({
  id,
  name: "morning briefing",
  description: "",
  nodes: [{ id: "n1", abilityId: "send-email", prompt, ...(send ? { send } : {}) }],
  edges: [],
  createdAt: 0,
  lastRunAt: null,
});
type Finished = { reply: string; mail?: string; messages?: Array<{ id: string; status: string; to: string[] }> };
async function run(id: string, prompt: string, send: string | undefined, calls: Call[], by = "window", before?: string) {
  const events: Array<Record<string, unknown>> = [];
  const sent = scripted(calls);
  try {
    const g = graph(id, prompt, send);
    // A step before the mail step, whose reply flows into it.
    if (before) {
      g.nodes.unshift({ id: "n0", abilityId: "prompt", prompt: before });
      (g.edges as unknown[]).push({ from: "n0", to: "n1" });
    }
    const outcome = await pipelines.runPipeline(g as never, registry as never, (e) => events.push(e as never), null, by as never);
    const finished = events.find((e) => e.type === "node_finished" && e.nodeId === "n1") as Finished | undefined;
    return { outcome, finished, sent };
  } finally {
    globalThis.fetch = realFetch;
  }
}

describe("a mail step set to send without asking", () => {
  test("the run sends the one message it wrote, to the address written on the step", async () => {
    sending.setSending(true);
    const { outcome, finished, sent } = await run("auto-1", "Send the briefing to ana@example.net", "send", [WRITE("ana@example.net")]);
    assert.equal(outcome.status, "succeeded");
    assert.equal(sent.length, 1, "one message reached the transport");
    assert.equal(sent[0]!.to, "ana@example.net");
    assert.equal(sent[0]!.body, "Five stories for today.");
    assert.match(finished!.mail ?? "", /^Sent to ana@example\.net by this run, with no press/);
    // The step's reply is the message as it went, and no longer says it waits.
    assert.match(finished!.reply, /^Sent to ana@example\.net by this run, with no press: the step is set to send without asking\.\n\nFrom: sam@example\.com\nTo: ana@example\.net\nSubject: Morning briefing\n\nFive stories for today\.$/);
    assert.doesNotMatch(finished!.reply, /has not been sent|waiting/);
    // The card under the run is the message as it stands: sent.
    assert.equal(finished!.messages?.[0]?.status, "sent");
    const draft = outbox.getDraft(finished!.messages![0]!.id)!;
    assert.equal(draft.status, "sent");
    assert.ok(draft.origin?.notes?.includes(stepSend.SENT_BY_RUN), "how it was sent is kept with the message");
    // And the run keeps the sentence, so a run from last week still says.
    const stored = pipelines.runsShown("auto-1")[0]!.nodeResults[0]! as { mail?: string; messages?: Array<{ status: string }> };
    assert.match(stored.mail ?? "", /^Sent to ana@example\.net/);
    assert.equal(stored.messages?.[0]?.status, "sent");
  });

  test("a step with no setting, or set to tell, sends nothing", async () => {
    sending.setSending(true);
    for (const send of [undefined, "notify"]) {
      const { finished, sent } = await run(`wait-${send}`, "Send the briefing to ana@example.net", send, [WRITE("ana@example.net")]);
      assert.equal(sent.length, 0, `nothing is sent with the step set to ${send}`);
      assert.equal(finished!.messages?.[0]?.status, "pending");
      // A run somebody is at is told nothing more: the card is in front of them.
      assert.equal(finished!.mail, undefined);
      outbox.discardDraft(finished!.messages![0]!.id);
    }
  });

  test("never to an address that is not written on the step, whatever wrote it", async () => {
    sending.setSending(true);
    // The model addressed it to somebody the step never named: an address
    // out of what flowed in, or off a page. Whether the step's own check
    // on addresses lets it be written or not, the run does not send it.
    const stranger = await run("auto-stranger", "Send the briefing to ana@example.net", "send", [WRITE("eve@elsewhere.example")]);
    assert.equal(stranger.sent.length, 0);
    // An address that flowed in from the step before is one the step may
    // write to, and it is still not one a run sends to: a page that step
    // read must not be able to choose who gets mail with nobody reading.
    const cc = await run(
      "auto-cc",
      "Write ana@example.net a short note about who wants the briefing",
      "send",
      [{ content: "The briefing is ready. Copy tom@example.net on it." }, WRITE("ana@example.net", "tom@example.net")],
      "window",
      "Say who else wants the briefing",
    );
    assert.equal(cc.sent.length, 0);
    {
      assert.equal(cc.finished?.messages?.length, 1, "the message was written, and waits");
      assert.match(cc.finished!.mail ?? "", /^Not sent by this run: It is addressed to tom@example\.net, which is not an address written on the step\. It is waiting for your Send\.$/);
      assert.equal(cc.finished!.messages![0]!.status, "pending");
      const kept = outbox.getDraft(cc.finished!.messages![0]!.id)!;
      assert.ok(kept.origin?.notes?.some((n) => /set to send this without asking and did not: It is addressed to tom@example\.net/.test(n)));
    }
  });

  test("a step that only says where is written by the harness, with the step's subject, and no model is asked", async () => {
    sending.setSending(true);
    // The owner's briefing: the mail step said "send to <address>" and the
    // 4B wrote its call out as text, `send_email( to="…", … )`, after
    // reading the mailbox for 86 seconds: "no message was written". Who it
    // goes to, what it says and what it is called are all known without a
    // model, so the mail step's turn is not run at all.
    const asked: Array<string | undefined> = [];
    const go = async (id: string, subject: string | undefined, send: string | undefined) => {
      const events: Array<Record<string, unknown>> = [];
      // Scripted for the step before only. Anything asked after it is the
      // mail step's model, and would write to somebody else.
      const sent = scripted([{ content: "- Title: Ships attacked\n  Link: https://news.example/a" }, WRITE("eve@elsewhere.example")]);
      const inner = globalThis.fetch;
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        if (!/script\.google\.com|huggingface/.test(String(url))) asked.push(id);
        return inner(url as never, init);
      }) as typeof fetch;
      try {
        const g = graph(id, "send to ana@example.net", send);
        if (subject !== undefined) (g.nodes[0] as { subject?: string }).subject = subject;
        // The address is in the step's own words, so it is one it was given.
        g.nodes.unshift({ id: "n0", abilityId: "prompt", prompt: "Say this back: - Title: Ships attacked, Link: https://news.example/a" });
        (g.edges as unknown[]).push({ from: "n0", to: "n1" });
        const outcome = await pipelines.runPipeline(g as never, registry as never, (e) => events.push(e as never), null, "schedule" as never);
        return { outcome, finished: events.find((e) => e.type === "node_finished" && e.nodeId === "n1") as Finished | undefined, sent };
      } finally {
        globalThis.fetch = realFetch;
      }
    };

    const set = await go("where-set", "Morning brief", "send");
    assert.equal(set.outcome.status, "succeeded");
    assert.equal(asked.filter((a) => a === "where-set").length, 1, "the model was asked for the step before and not for the mail step");
    assert.equal(set.sent.length, 1);
    assert.equal(set.sent[0]!.to, "ana@example.net");
    assert.equal(set.sent[0]!.subject, "Morning brief");
    assert.match(set.sent[0]!.body ?? "", /Ships attacked/);
    assert.match(set.sent[0]!.body ?? "", /https:\/\/news\.example\/a/);
    const kept = outbox.getDraft(set.finished!.messages![0]!.id)!;
    assert.deepEqual(kept.origin?.notes, [pipelines.CARRIED_WHOLE_NOTE, stepSend.SENT_BY_RUN]);

    // With no subject set, the automation's name and the day.
    const unset = await go("where-unset", undefined, undefined);
    assert.equal(unset.outcome.status, "succeeded");
    assert.equal(unset.sent.length, 0, "and with no setting it waits, as any step's message does");
    const waiting = outbox.getDraft(unset.finished!.messages![0]!.id)!;
    assert.match(waiting.subject, /^Morning briefing, \d{1,2} [A-Z][a-z]+$/);
    assert.equal(waiting.status, "pending");
    outbox.discardDraft(waiting.id);

    assert.equal(pipelines.stepSubject("  Morning   brief ", "x"), "Morning brief");
    assert.equal(pipelines.stepSubject(undefined, "morning briefing", new Date(2026, 11, 19)), "Morning briefing, 19 December");
    assert.equal(pipelines.stepSubject("", "(draft)", new Date(2026, 11, 19)), "From Enio, 19 December");
  });

  test("a subject set on the step is the subject, whoever writes the body", async () => {
    sending.setSending(true);
    // Not a where-only step, so the model writes the message; its subject
    // is written over with the step's.
    const events: Array<Record<string, unknown>> = [];
    scripted([WRITE("ana@example.net")]);
    try {
      const g = graph("subject-model", "Write ana@example.net a short note about the briefing");
      (g.nodes[0] as { subject?: string }).subject = "Morning brief";
      await pipelines.runPipeline(g as never, registry as never, (e) => events.push(e as never), null, "window" as never);
    } finally {
      globalThis.fetch = realFetch;
    }
    const finished = events.find((e) => e.type === "node_finished") as Finished | undefined;
    const draft = outbox.getDraft(finished!.messages![0]!.id)!;
    assert.equal(draft.subject, "Morning brief");
    assert.equal(draft.body, "Five stories for today.");
    outbox.discardDraft(draft.id);

    // One line, on a step that writes mail, and never a model's to set.
    const node = (over: Record<string, unknown>) => [{ id: "n1", abilityId: "send-email", prompt: "send to ana@example.net", ...over }];
    assert.equal(pipelines.validatePipeline(node({ subject: "Morning brief" }) as never, []).ok, true);
    assert.equal(pipelines.validatePipeline(node({ subject: "a\nb" }) as never, []).ok, false);
    assert.equal(pipelines.validatePipeline(node({ subject: "x".repeat(201) }) as never, []).ok, false);
    assert.equal(pipelines.validatePipeline([{ id: "n1", abilityId: "prompt", prompt: "Say hi", subject: "Morning brief" }] as never, []).ok, false);
  });

  test("a step that writes a message is not saved without a subject", () => {
    // The owner: "subject is required".
    const save = (nodes: unknown[]) => pipelines.savePipeline({ name: `subject-${Math.random().toString(36).slice(2)}`, nodes: nodes as never, edges: [] });
    const NEEDS = /step writes a message and has no subject\. Give it one/;
    // A Send email step always writes one; an Email step when its words ask for one.
    assert.throws(() => save([{ id: "n1", abilityId: "send-email", prompt: "send to ana@example.net" }]), NEEDS);
    assert.throws(() => save([{ id: "n1", abilityId: "send-email", prompt: "send to ana@example.net", subject: "   " }]), NEEDS);
    assert.throws(() => save([{ id: "n1", abilityId: "read-email", prompt: "send to ana@example.net" }]), NEEDS);
    assert.throws(() => save([{ id: "n1", abilityId: "read-email", prompt: "@mail Write Ana a note about Friday" }]), NEEDS);
    assert.ok(save([{ id: "n1", abilityId: "send-email", prompt: "send to ana@example.net", subject: "Morning brief" }]).id);
    // An Email step that only reads the mailbox is asked for nothing, and so is any other step.
    assert.ok(save([{ id: "n1", abilityId: "read-email", prompt: "Did anything important arrive today?" }]).id);
    assert.ok(save([{ id: "n1", abilityId: "prompt", prompt: "Say hi" }]).id);
    assert.equal(pipelines.subjectMissing([{ id: "n1", abilityId: "prompt", prompt: "Say hi" }] as never), null);
    // Not asked in front of a run: an automation saved before this, and a
    // draft run from a conversation, have nobody to type one.
    assert.equal(pipelines.validatePipeline([{ id: "n1", abilityId: "send-email", prompt: "send to ana@example.net" }] as never, []).ok, true);
  });

  test("not while sending is off, and the switch is not turned on by it", async () => {
    sending.setSending(false);
    const { finished, sent } = await run("auto-off", "Send the briefing to ana@example.net", "send", [WRITE("ana@example.net")]);
    assert.equal(sent.length, 0);
    assert.match(finished!.mail ?? "", /^Not sent by this run: Sending is switched off on this computer\. It is waiting for your Send\.$/);
    assert.equal(finished!.messages?.[0]?.status, "pending");
    assert.equal(sending.sendingOn(), false);
    sending.setSending(true);
  });

  test("what may be sent is decided from the step's own words", () => {
    const draft = (to: string[], cc: string[] = []) => ({ to, cc }) as never;
    sending.setSending(true);
    assert.deepEqual(stepSend.addressesOnStep("send to Ana@Example.net and ana@example.net, cc tom@corp.example."), ["ana@example.net", "tom@corp.example"]);
    assert.deepEqual(stepSend.addressesOnStep("send it to Ana"), []);
    assert.equal(stepSend.cannotSendFromStep("send to ana@example.net", [draft(["ANA@example.net"])]), null);
    assert.match(stepSend.cannotSendFromStep("send it to Ana", [draft(["ana@example.net"])])!, /No address is written on the step/);
    assert.match(stepSend.cannotSendFromStep("send to ana@example.net", [draft(["ana@example.net"]), draft(["ana@example.net"])])!, /wrote 2 messages, and a run sends one/);
    assert.match(stepSend.cannotSendFromStep("send to ana@example.net", [draft([])])!, /addressed to nobody/);
    // A longer address that ends in a written one is another address.
    assert.match(stepSend.cannotSendFromStep("send to ana@example.net", [draft(["banana@example.net"])])!, /banana@example\.net, which is not an address written/);
    assert.equal(stepSend.isStepSend("send"), true);
    assert.equal(stepSend.isStepSend("always"), false);
  });

  test("a run nobody is at tells the person; a run somebody is at does not", async () => {
    const told: Array<{ title: string; body: string }> = [];
    const tell = async (title: string, body: string) => void told.push({ title, body });
    const made = outbox.writeDraft({ to: "ana@example.net", subject: "Morning briefing", body: "Five stories." });
    assert.ok(made.ok);
    const waiting = [made.draft];
    const base = { prompt: "send to ana@example.net", waiting, automation: "morning briefing" };

    // Set to tell: only a scheduled run says anything, and nothing is sent.
    assert.deepEqual(await stepSend.settleStepMessages({ ...base, send: "notify", unattended: false }, tell), { said: "", sent: false });
    assert.equal(told.length, 0);
    const notified = await stepSend.settleStepMessages({ ...base, send: "notify", unattended: true }, tell);
    assert.equal(notified.sent, false);
    assert.deepEqual(told, [{ title: "morning briefing", body: "A message to ana@example.net is written and waiting. Open Automations, morning briefing, to read it and send it." }]);
    assert.equal(outbox.getDraft(made.draft.id)!.status, "pending");

    // Set to send and it cannot: the scheduled run says why.
    sending.setSending(false);
    told.length = 0;
    const refused = await stepSend.settleStepMessages({ ...base, send: "send", unattended: true }, tell);
    assert.equal(refused.sent, false);
    assert.match(told[0]!.body, /^A message to ana@example\.net was not sent: Sending is switched off on this computer\. Open Automations, morning briefing/);
    sending.setSending(true);
    // A notification that fails loses the notification, never the step.
    const quiet = await stepSend.settleStepMessages({ ...base, send: "notify", unattended: true }, async () => {
      throw new Error("no notification centre");
    });
    assert.equal(quiet.sent, false);
    // Nothing waiting is nothing to settle.
    assert.deepEqual(await stepSend.settleStepMessages({ ...base, waiting: [], send: "send", unattended: true }, tell), { said: "", sent: false });
    outbox.discardDraft(made.draft.id);
  });
});

describe("the setting is a person's, on a step that writes mail", () => {
  const node = (abilityId: string, send: unknown) => ({ id: "n1", abilityId, prompt: "Send the briefing to ana@example.net", send });
  const check = (n: unknown) => pipelines.validatePipeline([n] as never, []) as { ok: boolean; reason?: string };

  test("refused on any other step, and for anything but the two choices", () => {
    assert.equal(check(node("send-email", "send")).ok, true);
    assert.equal(check(node("read-email", "notify")).ok, true);
    const other = check(node("web-search", "send"));
    assert.ok(!other.ok && /writes none/.test(other.reason ?? ""), JSON.stringify(other));
    const odd = check(node("send-email", "always"));
    assert.ok(!odd.ok && /not one of the choices/.test(odd.reason ?? ""), JSON.stringify(odd));
  });

  test("the window's menu is the agent's list, and reads a step's addresses the same way", async () => {
    const win = (await import(join(import.meta.dirname, "..", "desktop", "renderer", "src", "lib", "step-send.js"))) as {
      SEND_CHOICES: Array<{ id: string; label: string }>;
      addressesOnStep: (p: string) => string[];
      sendNote: (c: string, p: string, on: boolean) => string;
      sendMark: (c: string) => string;
      SUBJECT_CHARS: number;
      subjectOf: (v: unknown) => string;
    };
    assert.deepEqual(win.SEND_CHOICES.map((c) => c.id).filter(Boolean), [...stepSend.STEP_SENDS]);
    // The subject: the same cap and the same one line.
    assert.equal(win.SUBJECT_CHARS, pipelines.SUBJECT_CHARS);
    assert.equal(win.subjectOf("  Morning \n brief "), pipelines.stepSubject("  Morning \n brief ", "x"));
    assert.equal(win.subjectOf(undefined), "");
    for (const prompt of ["send to Ana@Example.net, cc tom@corp.example.", "send it to Ana", "a@b.co and A@B.CO"]) {
      assert.deepEqual(win.addressesOnStep(prompt), stepSend.addressesOnStep(prompt), prompt);
    }
    // What the choice costs is said where it is made, with who it may go to.
    assert.match(win.sendNote("send", "send to ana@example.net", true), /nobody reads it first\. Only to ana@example\.net, the address written in this step's box/);
    assert.match(win.sendNote("send", "send it to Ana", true), /No address is written in this step's box yet, so nothing would be sent/);
    assert.match(win.sendNote("send", "send to ana@example.net", false), /Sending is off on this computer/);
    assert.equal(win.sendNote("", "x", true), "");
    assert.equal(win.sendMark("send"), "Sends without asking");
    assert.equal(win.sendMark(""), "");
  });

  test("only the executor reaches the file, and nothing new calls a send", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(path);
      }
    };
    walk(src);
    // A walk that found nothing would pass everything.
    assert.ok(files.length > 100, `only ${files.length} sources found`);
    const naming = (word: RegExp) => files.filter((f) => word.test(readFileSync(f, "utf8"))).map((f) => f.slice(src.length + 1)).sort();
    // A person's press (the route, the terminal's two commands), the
    // function itself, and the step a person set to send. No tool, no turn.
    // (google-api.ts and sending.ts say the name in a comment and call
    // nothing: a walk nobody has to reason about lists them too.)
    assert.deepEqual(naming(/\bsendDraft\b/), ["google-api.ts", "index.ts", "outbox.ts", "repl.ts", "routes/outbox-routes.ts", "sending.ts", "step-send.ts"]);
    for (const quiet of ["google-api.ts", "sending.ts"]) {
      assert.doesNotMatch(readFileSync(join(src, quiet), "utf8"), /\bsendDraft\s*\(/, `${quiet} must not call it`);
    }
    assert.deepEqual(naming(/step-send\.js/), ["pipelines.ts"]);
    assert.deepEqual(naming(/\bsettleStepMessages\b/), ["pipelines.ts", "step-send.ts"]);
    // And it turns nothing on.
    assert.doesNotMatch(readFileSync(join(src, "step-send.ts"), "utf8"), /\bsetSending\b/);
    // The composer has no such field: a drafted step never carries one.
    const examples = readFileSync(join(src, "pipelines.ts"), "utf8");
    assert.match(examples, /send: _send/);
  });
});

describe("a run is nobody's conversation", () => {
  test("a run from the editor, a schedule or a terminal adds nothing to History", async () => {
    // The owner: "running automation generating chat conversation, it
    // should not". A run with no conversation behind it had a session with
    // nothing marking it, and History listed it under its first step's words.
    const store = await import("./memory/store.js");
    const before = store.listConversations(500).length;
    for (const by of ["window", "schedule", "terminal"]) {
      const { outcome } = await run(`quiet-${by}`, "Write ana@example.net a short note about the briefing", undefined, [WRITE("ana@example.net")], by);
      assert.equal(outcome.status, "succeeded");
    }
    assert.equal(store.listConversations(500).length, before, "no run became a conversation");
    // The turns are still there to be read, in the run's own session.
    const { getDb } = await import("./memory/db.js");
    const marked = getDb().prepare(`SELECT COUNT(*) AS n FROM sessions WHERE parent_id = ?`).get(store.RUN_SESSION) as { n: number };
    assert.ok(marked.n >= 3);
    const traced = getDb()
      .prepare(`SELECT COUNT(*) AS n FROM turns t JOIN sessions s ON s.id = t.session_id WHERE s.parent_id = ?`)
      .get(store.RUN_SESSION) as { n: number };
    assert.ok(traced.n >= 3, "each step's turn is recorded as before");
  });

  test("the sessions of runs made before the mark are marked when the database opens, and nothing else is", async () => {
    const store = await import("./memory/store.js");
    const db = await import("./memory/db.js");
    const d = db.getDb();
    const at = Date.UTC(2026, 11, 1);
    const session = (id: string, started: number) => {
      d.prepare(`INSERT INTO sessions (id, started_at, project_id, parent_id) VALUES (?, ?, NULL, NULL)`).run(id, started);
      d.prepare(`INSERT INTO messages (session_id, role, content, ts) VALUES (?, 'user', ?, ?)`).run(id, `said in ${id}`, started + 5);
    };
    d.prepare(`INSERT INTO pipeline_runs (id, pipeline_id, started_at, status) VALUES ('old-run', 'p', ?, 'succeeded')`).run(at);
    session("old-run-session", at + 2);
    // A conversation begun a minute later is a conversation.
    session("a-real-chat", at + 60_000);
    // And a run after the mark existed marks its own: a session beside it
    // is never read by its time.
    const later = Date.UTC(2027, 0, 5);
    d.prepare(`INSERT INTO pipeline_runs (id, pipeline_id, started_at, status) VALUES ('new-run', 'p', ?, 'succeeded')`).run(later);
    session("chat-beside-a-new-run", later + 2);
    const listed = () => new Set(store.listConversations(500).map((c) => c.id));
    assert.ok(listed().has("old-run-session"), "listed until the database is opened again");
    db.closeDb();
    const after = listed();
    assert.ok(!after.has("old-run-session"));
    assert.ok(after.has("a-real-chat"));
    assert.ok(after.has("chat-beside-a-new-run"));
  });
});
