import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ranReply, runAsk } from "./apps/run-ask.js";

/**
 * "Run Good Morning", read off the words. What follows a match is an
 * automation running, so the list that matters here is the second one: what
 * must be left to the model. Add the sentence to it before widening the
 * grammar.
 */
const APPS = [
  { id: "good_morning", name: "Good Morning Multilingual" },
  { id: "tests", name: "Tests" },
  { id: "routine", name: "Morning routine" },
  { id: "daily", name: "The Daily" },
  { id: "digest", name: "Weekly digest" },
  { id: "cafe", name: "Café órdenes" },
];
const ask = (text: string, inside: string | null = null, others: string[] = []): string | null => runAsk(text, APPS, inside, others)?.id ?? null;

describe("an app's automation asked for by name", () => {
  test("the whole message is the request", () => {
    for (const text of [
      "run Good Morning Multilingual",
      "Run good morning multilingual.",
      "run my Good Morning Multilingual app",
      "please run the Good Morning Multilingual app now",
      "can you run Good Morning Multilingual?",
      "Hey Enio, could you please run good-morning multilingual again",
      "trigger Good Morning Multilingual",
      "execute the good morning multilingual automation right now",
      "run good morning multilingual for me please",
    ]) {
      assert.equal(ask(text), "good_morning", text);
    }
    assert.equal(ask("run Morning routine"), "routine", "a name may end in a word for the thing");
    assert.equal(ask("run the morning routine app"), "routine");
    assert.equal(ask("run the daily"), "daily", "a name may begin with the");
    assert.equal(ask("run cafe ordenes"), "cafe", "accents are not what tells two names apart");
  });

  test("what is left to the model", () => {
    for (const text of [
      // More than the request.
      "run Good Morning Multilingual in Spanish",
      "run Good Morning Multilingual every day at 9",
      "run Good Morning Multilingual and email me the result",
      // A question, a refusal, a mention.
      "how do I run Good Morning Multilingual?",
      "don't run Good Morning Multilingual",
      "did Good Morning Multilingual run today?",
      "when does Good Morning Multilingual run",
      "I want to run Good Morning Multilingual later, remind me",
      // Verbs that ask for a computer app, or for something else.
      "start Good Morning Multilingual",
      "open Good Morning Multilingual",
      "launch Good Morning Multilingual",
      "delete Good Morning Multilingual",
      "stop Good Morning Multilingual",
      // Part of a name, or nearly a name.
      "run Good Morning",
      "run the multilingual app",
      "run Good Morning Multilingual 2",
      // Nothing named.
      "run",
      "run it",
      "run now",
      "run the app",
      // Two lines are not one request.
      "run Good Morning Multilingual\nthen tell me a joke",
    ]) {
      assert.equal(ask(text), null, text);
    }
  });

  test("a name of one word needs the word app, or to be typed inside it", () => {
    // "Run the tests" is the coder's, whatever an app is called.
    for (const text of ["run tests", "run the tests", "run my tests now", "please run tests again"]) assert.equal(ask(text), null, text);
    assert.equal(ask("run the tests app"), "tests");
    assert.equal(ask("run tests automation"), "tests");
    assert.equal(ask("run tests", "tests"), "tests");
  });

  test("inside an app, this one", () => {
    for (const text of ["run", "run it", "run it now", "run now", "run this", "run this app", "run the automation again", "please run it"]) {
      assert.equal(ask(text, "good_morning"), "good_morning", text);
    }
    // Another app named from inside this one is that app.
    assert.equal(ask("run Morning routine", "good_morning"), "routine");
    // Inside an app that owns nothing, "run it" names nothing.
    assert.equal(ask("run it", "contacts"), null);
    // And inside or not, more than the request is not it.
    assert.equal(ask("run it in French", "good_morning"), null);
  });

  test("a name the person's own automation has too is the app's only when app is said", () => {
    const theirs = ["Weekly Digest", "Something else"];
    assert.equal(ask("run Weekly digest", null, theirs), null);
    assert.equal(ask("run the weekly digest automation", null, theirs), null);
    assert.equal(ask("run the weekly digest app", null, theirs), "digest");
    assert.equal(ask("run weekly digest", "digest", theirs), "digest");
    assert.equal(ask("run Weekly digest", null, ["Something else"]), "digest");
  });

  test("with no app that runs anything, nothing is read", () => {
    assert.equal(runAsk("run Good Morning Multilingual", []), null);
  });

  test("two names that come to the same letters run neither", () => {
    const twins = [
      { id: "a", name: "Good-Morning Hello" },
      { id: "b", name: "good morning hello" },
    ];
    assert.equal(runAsk("run good morning hello", twins), null);
  });
});

describe("what the conversation is told about the run", () => {
  test("the last step's own words, under the harness's sentence", () => {
    assert.equal(ranReply("Good Morning", "succeeded", [{ status: "finished", reply: "  Bom dia!\n(Portuguese)  " }]), "I ran Good Morning. It said:\n\nBom dia!\n(Portuguese)");
    assert.equal(
      ranReply("Digest", "succeeded", [
        { status: "finished", reply: "three pages read" },
        { status: "finished", reply: "The summary." },
      ]),
      "I ran Digest. It said:\n\nThe summary.",
    );
    assert.equal(ranReply("Good Morning", "succeeded", [{ status: "finished", reply: "" }]), "I ran Good Morning. It finished and said nothing.");
  });

  test("a run that did not work is never said to have", () => {
    const failed = ranReply("Good Morning", "failed", [{ status: "failed", reply: "", error: "the step called none of the tools that are its work" }]);
    assert.equal(failed, "I ran Good Morning and it did not work: the step called none of the tools that are its work.");
    assert.equal(ranReply("Good Morning", "failed", [], "This pipeline is already running."), "I ran Good Morning and it did not work: This pipeline is already running.");
    assert.equal(ranReply("Good Morning", "failed", []), "I ran Good Morning and it did not work.");
    const partly = ranReply("Digest", "failed", [
      { status: "finished", reply: "read" },
      { status: "failed", reply: "", error: "no message was written" },
      { status: "skipped", reply: "" },
    ]);
    assert.equal(partly, "I ran Digest and it did not work: no message was written. 1 of 3 steps finished.");
    assert.ok(!/It said/.test(partly), "an earlier step's reply is not the run's result");
    assert.equal(ranReply("Digest", "cancelled", [{ status: "finished", reply: "read" }, { status: "skipped", reply: "" }]), "Digest was stopped before it finished. 1 of 2 steps finished.");
  });

  test("already running, and nothing to run", () => {
    assert.match(ranReply("Good Morning", "busy", []), /^Good Morning is already running\./);
    assert.match(ranReply("Good Morning", "gone", []), /^Good Morning has nothing to run/);
  });
});
