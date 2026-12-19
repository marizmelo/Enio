import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import assert from "node:assert/strict";

// Config reads these at module load, and the model URL points at a port
// nothing listens on: the last test wants a model that cannot answer.
const dir = mkdtempSync(join(tmpdir(), "enio-followup-"));
process.env.ENIO_DATA_DIR = join(dir, "data");
process.env.ENIO_WORKSPACE = join(dir, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(dir, "machine");
process.env.ENIO_MCP_CONFIG = join(dir, "none.json");
process.env.ENIO_BUILTIN_SKILLS = join(dir, "skills");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";

const { acceptRewrite, searchWords, seedQuery, threadBefore } = await import("./followup.js");

const CUP_THREAD =
  "weren't there games for the Brazilian Cup yesterday?\n" +
  "No games took place for the Brazilian Cup on 25 November 2026. The final is between Palmeiras and Grêmio.";

describe("a follow-up's search query is completed from the thread", () => {
  test("words the thread holds may be added to the question", () => {
    assert.deepEqual(
      acceptRewrite("What happened to Flamengo?", "what happened to Flamengo Brazilian Cup 2026", CUP_THREAD),
      ["brazilian", "2026"],
    );
  });

  test("a word the conversation never held refuses the whole rewrite", () => {
    // The model reaching for what it remembers is the failure the seeded
    // search exists to prevent; a query is the last place to let it back in.
    assert.equal(
      acceptRewrite("What happened to Flamengo?", "what happened to Flamengo Libertadores final", CUP_THREAD),
      null,
    );
  });

  test("the subject the user typed may not be swapped for the thread's", () => {
    assert.equal(
      acceptRewrite("who won the formula race in interlagos", "who won the Brazilian Cup", CUP_THREAD),
      null,
    );
  });

  test("a word that stands for something earlier may be replaced by it", () => {
    const thread = "tell me about the new iphone\nThe iPhone 18 Pro was announced in September.";
    assert.deepEqual(acceptRewrite("how much does that cost", "how much does the iPhone 18 Pro cost", thread), ["iphone"]);
    assert.deepEqual(acceptRewrite("what do they think of it", "what do reviewers think of the iPhone", thread), null, "reviewers is not in the thread");
  });

  test("a rewrite that adds nothing, or is not one line of query, is not a rewrite", () => {
    assert.equal(acceptRewrite("What happened to Flamengo?", "what happened to flamengo", CUP_THREAD), null);
    assert.equal(acceptRewrite("What happened to Flamengo?", "Flamengo Brazilian\nCup", CUP_THREAD), null);
    assert.equal(acceptRewrite("What happened to Flamengo?", "Flamengo " + "cup ".repeat(80), CUP_THREAD), null);
  });
});

describe("what counts as the thread", () => {
  test("the question being asked is not its own context, and harness notes are not the user's", () => {
    const thread = threadBefore([
      { role: "system", content: "You are the researcher." },
      { role: "user", content: "were there cup games yesterday?" },
      { role: "assistant", content: "No, none were played." },
      { role: "user", content: "(Only two tool calls remain for this turn.)" },
      { role: "user", content: "what happened to Flamengo?" },
    ]);
    assert.deepEqual(thread.questions, ["were there cup games yesterday?"]);
    assert.equal(thread.reply, "No, none were played.");
    assert.ok(!thread.text.includes("Flamengo"));
  });
});

describe("the seeded query never fails a turn", () => {
  test("a first question is searched as typed, without asking the model", async () => {
    const out = await seedQuery("  who won the cup?  ", [
      { role: "system", content: "x" },
      { role: "user", content: "who won the cup?" },
    ]);
    assert.deepEqual(out, { query: "who won the cup?", via: "words", added: [] });
  });

  test("a model that cannot be reached leaves the user's own words", async () => {
    const out = await seedQuery("what happened to Flamengo?", [
      { role: "system", content: "x" },
      { role: "user", content: "were there cup games yesterday?" },
      { role: "assistant", content: "No, none were played." },
      { role: "user", content: "what happened to Flamengo?" },
    ]);
    assert.deepEqual(out, { query: "what happened to Flamengo?", via: "words", added: [] });
  });
});

describe("what is searched for is the question, not who was asked or the word search", () => {
  test("a step's template is taken off: the owner's four runs", async () => {
    // As the Automations editor sent them. Searched whole, each came back
    // with pages about searching and an answer that Sacramento has no
    // Ragdoll breeders.
    assert.equal(
      searchWords("@researcher Search the web for ragdoll cats in sacramento, where can I buy them?\nshow me websites where I can reserve them"),
      "ragdoll cats in sacramento, where can I buy them? show me websites where I can reserve them",
    );
    assert.equal(searchWords("@researcher Search the web for ragdooll cats in sacramento"), "ragdooll cats in sacramento");
    const out = await seedQuery("@researcher Search the web for ragdoll cats in sacramento, where can I buy them?\n", [
      { role: "user", content: "@researcher Search the web for ragdoll cats in sacramento, where can I buy them?\n" },
    ]);
    assert.deepEqual(out, { query: "ragdoll cats in sacramento, where can I buy them?", via: "words", added: [] });
  });

  test("other ways of saying search", () => {
    for (const [asked, words] of [
      ["Search the web for what changed in the newest macOS update", "what changed in the newest macOS update"],
      ["please search online for standing desk reviews", "standing desk reviews"],
      ["Can you look up the Lisbon marathon date?", "the Lisbon marathon date?"],
      ["google: best budget laptop", "best budget laptop"],
      ["search for flights to Porto", "flights to Porto"],
      ["@researcher Find the best current price for AirPods Pro", "Find the best current price for AirPods Pro"],
    ] as const) assert.equal(searchWords(asked), words, asked);
  });

  test("a question that is not a request to search is as typed", () => {
    for (const asked of [
      "what happened to Flamengo?",
      "who won the search engine wars?",
      "is Google down right now?",
      "why does my web search return nothing?",
      "search engines compared",
      "look at what the web says about ragdolls",
      "mail me at ana@example.com about the web",
    ]) assert.equal(searchWords(asked), asked, asked);
  });

  test("nothing is never searched", () => {
    assert.equal(searchWords("@researcher Search the web for "), "Search the web for");
    assert.equal(searchWords("@researcher"), "@researcher");
  });
});

describe("the day's news, asked for with no subject", () => {
  test("is searched for as that", async () => {
    const { daysNews, NEWS_QUERY, seedQuery } = await import("./followup.js");
    for (const asked of [
      // The owner's step, as the editor stores it.
      "Search the web for Create a briefing with the important news for the day from the most trusted news outlets (top 5).\n\ncreate a summary \n\n-title\n-short description\n- link to the news",
      "@researcher Search the web for today's top news",
      "what's in the news today?",
      "What is happening in the news today",
      "Give me the latest headlines",
      "the main news stories of the day, with a link to each",
      "Daily news briefing: 5 items, title and short description",
      "Find me the 10 most important news stories today from trusted sources",
    ]) {
      assert.equal(daysNews(asked), NEWS_QUERY, asked);
    }
    const seeded = await seedQuery("what's in the news today?", []);
    assert.deepEqual(seeded, { query: NEWS_QUERY, via: "news", added: [] });
  });

  test("one word of a subject, and the request is searched as typed", async () => {
    const { daysNews, seedQuery } = await import("./followup.js");
    for (const asked of [
      "latest news on the eu ai act",
      "what's the news about Tesla today?",
      "sports news today",
      "today's news in Sacramento",
      "top world news today",
      "find the latest news from Reuters",
      "Search the web for ragdoll cats in sacramento",
      // No day, or no news.
      "what are the most trusted news outlets?",
      "what is the weather today?",
      "the latest",
      "",
      // What flowed in from an earlier step is a subject.
      "Search the web for the latest news\n\nResults from the previous steps:\n\nLuigi Mangione was sentenced.",
    ]) {
      assert.equal(daysNews(asked), null, asked);
    }
    const typed = await seedQuery("latest news on the eu ai act", []);
    assert.equal(typed.via, "words");
    assert.equal(typed.query, "latest news on the eu ai act");
  });
});
