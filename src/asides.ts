/**
 * The notes a model puts under its own answer.
 *
 * Enio's own model closes a reply with a paragraph about the reply: "Note:
 * The above entries are derived directly from the provided news sources.",
 * "*Disclaimer: This information is based on publicly available data…*".
 * Over the owner's replies of three days, nine researcher answers in eleven
 * ended on one, and a step's went on into the message the next step sent.
 * Their word for it: "enio notes all over chat responses", and for where
 * the notes belong: with Enio, to be opened by whoever wants to know how a
 * reply came to be, and not in the reply.
 *
 * So a closing paragraph the model itself labelled a note is taken off the
 * reply and kept beside it (the `asides` step of the turn's trace, the line
 * under the reply in the window). A closed shape, read at the end only:
 * the label is the model's own mark that what follows is beside the answer.
 * Nothing here judges what a note says. One that mattered ("some links were
 * not accessible") is a press away, and a miss costs nothing: the reply
 * stands as it was written.
 */

/** A paragraph that opens with the label, emphasis or a bracket round it or
 *  not: "Note:", "**Note:**", "*Note: …*", "(Note: …)", "> Note:". */
const LABELLED = /^[\s>*_([]*(?:notes?|disclaimer|please note|important note|n\.b\.)[*_\s]*:[*_]*\s*\S/i;

/** No longer than a note is: past this a paragraph is part of the answer,
 *  whatever it opens with. */
const NOTE_CHARS = 700;
const NOTE_LINES = 6;
/** How many closing paragraphs may be notes. A reply that is mostly notes
 *  is not one this was written for. */
const MOST = 3;

const isNote = (paragraph: string): boolean =>
  paragraph.length <= NOTE_CHARS && paragraph.split("\n").length <= NOTE_LINES && LABELLED.test(paragraph);

/**
 * A reply without its closing notes, and the notes, in the order they stood.
 *
 * Only from the end, only whole paragraphs, and never the whole reply: an
 * answer that is nothing but a note is the answer. A paragraph inside a
 * code fence is never a note, and a fence left open by the cut means the
 * cut was wrong, so nothing is taken.
 */
export function closingAsides(reply: string): { reply: string; notes: string[] } {
  const text = String(reply ?? "");
  const paragraphs = text.trimEnd().split(/\n[ \t]*\n/);
  const notes: string[] = [];
  while (paragraphs.length > 1 && notes.length < MOST && isNote(paragraphs[paragraphs.length - 1]!.trim())) {
    notes.unshift(paragraphs.pop()!.trim());
  }
  if (notes.length === 0) return { reply: text, notes };
  const rest = paragraphs.join("\n\n").trimEnd();
  // What is left has to be an answer, and a whole one.
  if (!rest.trim() || (rest.match(/^\s*```/gm)?.length ?? 0) % 2 === 1) return { reply: text, notes: [] };
  return { reply: rest, notes };
}

/** A note as plain words, for where it is listed: the marks round it off. */
export const noteWords = (note: string): string =>
  note
    .replace(/\s+/g, " ")
    .replace(/^[\s>*_([]+/, "")
    .replace(/[\s*_)\]]+$/, "")
    .replace(/^((?:notes?|disclaimer|please note|important note|n\.b\.))[*_\s]*:[*_]*\s*/i, "$1: ")
    .trim();
