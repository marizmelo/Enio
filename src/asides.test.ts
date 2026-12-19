import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { closingAsides, noteWords } from "./asides.js";

describe("the notes a model puts under its own answer", () => {
  const ANSWER = "- Title: Ships attacked\n  Link: https://news.example/a\n\n- Title: Suspect identified\n  Link: https://news.example/b";

  test("a closing paragraph the model labelled a note is taken off, and kept", () => {
    // Each of these ended a reply of the owner's.
    for (const note of [
      "Note: The above entries are derived directly from the provided news sources. Each news item includes specific names, organisations, and factual details as mentioned.",
      "*Note: All listed titles and summaries are derived directly from the provided search results. No additional or fabricated information is included.*",
      "Note: Some links were not accessible (HTTP 404), but the core news summaries and reporting remain consistent across BBC and CNN.",
      "*Disclaimer: This information is based on publicly available data as of December 2026.*",
      "**Note:** this list is limited to key events.",
      "(Note: links may change.)",
      "> Please note: availability changes daily.",
    ]) {
      assert.deepEqual(closingAsides(`${ANSWER}\n\n${note}`), { reply: ANSWER, notes: [note] }, note);
      assert.deepEqual(closingAsides(`${ANSWER}  \n\n${note}\n`), { reply: ANSWER, notes: [note] }, note);
    }
    // Two of them, in the order they stood.
    const two = closingAsides(`${ANSWER}\n\nNote: Reservations need an application.  \n\n*Disclaimer: As of December 2026.*`);
    assert.equal(two.reply, ANSWER);
    assert.deepEqual(two.notes, ["Note: Reservations need an application.", "*Disclaimer: As of December 2026.*"]);
  });

  test("anything else stands as it was written", () => {
    for (const reply of [
      ANSWER,
      "",
      // The whole reply: an answer that is a note is the answer.
      "Note: I could not find that file.",
      // Not at the end.
      `Note: prices are in dollars.\n\n${ANSWER}`,
      // Not labelled: a sentence that mentions a note, a noun, a heading.
      `${ANSWER}\n\nI left a note on your desk: call Tom.`,
      `${ANSWER}\n\nNotes app: nothing new.`,
      `${ANSWER}\n\nNoteworthy: the second story is developing.`,
      `${ANSWER}\n\nSources: BBC News, CNN.`,
      // A label with nothing after it, and one inside a line.
      `${ANSWER}\n\nNote:`,
      `${ANSWER}\n- Note: see the first link.`,
      // Long enough to be part of the answer, whatever it opens with.
      `${ANSWER}\n\nNote: ${"a long passage of the answer itself. ".repeat(30)}`,
      `${ANSWER}\n\nNote: line\nline\nline\nline\nline\nline\nline`,
      // Inside a code block, which a cut would leave open.
      "Here is the file:\n\n```\nfirst line\n\nNote: keep this comment.\n```",
      "Here is the file:\n\n```\nfirst line\n\nNote: keep this comment.",
    ]) {
      assert.deepEqual(closingAsides(reply), { reply, notes: [] }, reply);
    }
    // No more than three: a reply that is mostly notes is left alone past them.
    const many = closingAsides(`A.\n\nNote: one.\n\nNote: two.\n\nNote: three.\n\nNote: four.`);
    assert.equal(many.reply, "A.\n\nNote: one.");
    assert.equal(many.notes.length, 3);
  });

  test("a note is listed as its words", () => {
    assert.equal(noteWords("*Note: All listed titles are derived directly\nfrom the results.*"), "Note: All listed titles are derived directly from the results.");
    assert.equal(noteWords("**Note:** this list is limited."), "Note: this list is limited.");
    assert.equal(noteWords("(Disclaimer: as of December.)"), "Disclaimer: as of December.");
  });
});
