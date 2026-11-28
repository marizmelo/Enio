/**
 * Which notes a "write a note" request means: Enio's own, or the Notes app
 * on the Mac.
 *
 * Watched happen: "write a note with my grocery list: milk, eggs, bread"
 * came back as a plan to open the Notes app and type into it. Enio has
 * notes of its own, and nothing the router or the operator is shown says
 * so, because the request is almost word for word the example that sends
 * it to the operator. Which one the person meant is not something the
 * words hold, so it is not something to guess: it is asked, once, with the
 * two answers as buttons.
 *
 * Everything here is grammar, the same species as panels.ts. The model is
 * not asked whether a message is about a note or where it should go: a
 * short closed list of how a note is asked for, a closed list of how a
 * home is named, and a closed list of how the question is answered.
 *
 * "Note" is one of the most overloaded words a person types at this app
 * ("send Ana a note", "note that I prefer Portuguese", "the meeting
 * notes", "add a note in the README", "did I write a note about the
 * trip?"), so the grammar is narrow on purpose, and it was made narrower
 * by a review that ran it: the message has to OPEN with the making ("write
 * a note…", "can you jot down a note…", "I need a note…"), the note is
 * addressed to nobody, it is not a file, it is not somewhere another agent
 * works (a calendar, a draft, the code), and what it is to say is not
 * something that has to be looked up. A request this misses is routed as
 * it always was, which costs nothing; a request it wrongly claimed is
 * interrupted by a question about notes it never asked for, or worse,
 * written down by a model with no tools.
 */

export type NoteHome = "enio" | "app";

/** How the question starts. The reply before is recognised by it, which is
 *  what makes a typed "Enio" an answer rather than a new message. */
export const NOTE_HOME_LEAD = "Where should this note go?";

/** How the harness's own replies about a note start. They are kept out of
 *  what the model is shown when it writes the next one: shown "I wrote this
 *  in Enio's notes, as …" from two turns back, it wrote that sentence as
 *  the new note's title. */
export const NOTE_WROTE_LEAD = "I wrote this in Enio's notes";
export const NOTE_NOT_SAVED_LEAD = "I did not save a note";

/** Lines the window adds to a reopened conversation, above the cards that
 *  are still waiting (App.jsx, held to these words by a test). Nobody said
 *  them, and they are not the reply a short answer is answering: with one
 *  of them last, a typed "Enio" was read as a new message. */
export const RESTORED_LINE =
  /^(?:This is|These are) still waiting for your approval\.$|^(?:This message is|These messages are) still waiting for you to send (?:it|them)\.$/;

/**
 * A message the window tagged "@canvas" that is not about the open file.
 *
 * With a note open beside the chat the window tags every message, which
 * hands the turn to the coder with that note as the file to change. Asked
 * for another note, or answering where a note should go, the message is
 * not about the open one: left tagged, "make a note: call the dentist" was
 * written into the grocery list. Returns the message without the tag, or
 * null when the tag stands.
 */
export function notAboutTheCanvas(said: string, replyBefore: string): string | null {
  const untagged = said.replace(/\s*@canvas\s*$/i, "");
  if (untagged === said) return null;
  if (noteRequest(untagged) !== null) return untagged;
  return homeAnswer(untagged) !== null && replyBefore.startsWith(NOTE_HOME_LEAD) ? untagged : null;
}

const HOME_WORDS: Record<NoteHome, string> = {
  enio: "in Enio's notes",
  app: "in the Notes app",
};
// Exactly what withHome appends, at the very end: the answer to the
// question. It decides before anything else is read, or a request that
// named both homes could never be answered.
const ANSWERED: Record<NoteHome, RegExp> = {
  enio: /,\s*in Enio's notes\s*$/,
  app: /,\s*in the Notes app\s*$/,
};

/** A request this long is a document with the word "note" in it. */
const REQUEST_CHARS = 600;

// How a message opens when it asks for something to be done: nothing, or a
// polite lead. "how do I…", "did I…", "don't…", "I want to delete…" do
// not open this way, which is the point.
const POLITE = String.raw`(?:(?:hey|ok|okay|hi)[,\s]+)?(?:enio[,:\s]+)?(?:please\s+)?`;
const LEAD = String.raw`^\s*${POLITE}(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?`;
const ASKS_YOU = new RegExp(String.raw`^\s*${POLITE}(?:can|could|would|will)\s+you\b`, "i");
const ONE_NOTE = String.raw`(?:an?|another|one)\s+(?:(?:new|quick|short|little|brief)\s+){0,2}note\b(?!s)`;
// "write a note", "jot down a quick note", "make me a note".
const WRITES_A_NOTE = new RegExp(
  `${LEAD}(?:write|make|create|take|jot|start|save|draft|keep)(?:\\s+(?:down|up|me|myself|us))?\\s+${ONE_NOTE}`,
  "i",
);
// "I need a note", "I'd like a note".
const WANTS_A_NOTE = new RegExp(`${LEAD}(?:i\\s+(?:need|want)|i(?:'d|’d|\\s+would)\\s+like)\\s+${ONE_NOTE}`, "i");
// "put that in a note", "save this as a note".
const INTO_A_NOTE = new RegExp(`${LEAD}(?:put|save|keep|write)\\s+[^.?!:\\n]{1,60}?\\s+(?:in|into|as|to)\\s+${ONE_NOTE}`, "i");
// "note: buy stamps", "new note - ideas".
const STARTS_AS_A_NOTE = /^\s*(new\s+note|note)\s*(?::|[-–—])\s+(?=\S)/i;

// "note that I prefer…": something to remember. "a note of it": the idiom
// for the same, which "a note of books to read: …" is not. "a note to
// Pedro", "a note for my landlord": a message. "a note I wrote last week":
// one that exists.
const THEN_NOT_A_NOTE =
  /^\s+(?:that\b|of\s+(?:it|that|this|them|these|those)\b|(?:i|you|we|he|she|they)\b|(?:to|for)\s+(?!self\b|myself\b|me\b|later\b|tomorrow\b|today\b|tonight\b|next\b|the\s+(?:trip|week|weekend|morning)\b))/i;

// What the words before the note's own text may not hold. Each line is a
// place another agent works, or a note that is really something else.
const ELSEWHERE: RegExp[] = [
  // A message: "…and email it to Ana", "a note I can send", "telling Pedro".
  /\b(?:send|sending|email|e-mail|mail|text|message|forward|slack|whatsapp|telegram|post|tweet|share|reply)\b|\btelling\s+\p{L}/iu,
  // A file, or the code.
  // (Not the bare word "code": a door code and a wifi code are notes.)
  /\b(?:markdown|document|doc|file|pdf|spreadsheet|function|readme|repo|commit)\b|\b(?:in|to)\s+the\s+code\b|\.(?:md|txt|ts|js|py|json)\b/i,
  // Somewhere in something that exists: a draft, a page, the top of a file.
  /\b(?:at|to|on|in)\s+the\s+(?:end|top|bottom|start|beginning|margin)\b|\b(?:above|below|underneath)\b/i,
  // The planner's: a calendar, an event, a task.
  /\b(?:on|in|to|for|into)\s+(?:my\s+|the\s+|that\s+|this\s+)?(?:\S+\s+)?(?:calendar|agenda|schedule|meeting|event|appointment|invite|task|todo|invoice|ticket|issue)\b/i,
  // Another notes app: neither of the two homes there are.
  /\b(?:in|into|on|to|with|using)\s+(?:notion|obsidian|bear|evernote|onenote|google\s+keep|keep|simplenote|craft|drafts|stickies|word|pages|google\s+docs?)\b/i,
  // A note of a kind that belongs to something else.
  /\b(?:meeting|release|patch|lecture|class|sticky|voice|thank[- ]you|cover)\s+notes?\b/i,
  // What it is to say has to be looked up or read: a turn with tools, or two agents.
  /\bwhat(?:'s|’s|\s+is|\s+are|\s+was)\s+(?:on|in|at|the)\b|\b(?:latest|current|currently|unread|headlines?|news|weather|forecast|price|prices|stock|score|scores)\b|\btoday(?:'s|’s)\b|https?:\/\/|\bwww\.|\bsummar\w+|\bcontents?\s+of\b|\b(?:search|look\s+up|google|find)\b|\bfrom\s+(?:the\s+|my\s+|this\s+)?(?:web|internet|page|site|article|pdf|inbox|mailbox)\b/i,
];

const SAYS_APP =
  /\b(?:notes\s+app|apple\s+notes|notes\.app|on\s+(?:my|the|this)\s+mac\b|in(?:to)?\s+(?:the\s+)?notes\b(?!\s+(?:of|from|about|on)\b))/i;
const SAYS_ENIO =
  /\b(?:(?:in|into|to|inside)\s+enio\b|enio(?:'s|’s|s)\s+(?:own\s+)?notes?\b|(?:in|into|to|inside)\s+your\s+(?:own\s+)?notes?\b|in\s+this\s+app\b)/i;

/** The request without the answer the question added to it: what the note
 *  is written from, and what its length and its home are read off. Only
 *  the exact phrase withHome appends, at the end. */
export function withoutHome(request: string): string {
  return request.replace(ANSWERED.enio, "").replace(ANSWERED.app, "").trim();
}

/**
 * A request in two: the words that ask, and what the note is to say. The
 * note's text starts after a leading "note:" / "note -", or after the
 * first colon or dash that has a space behind it ("10:30" and "to-do" are
 * neither). What the note is to say is never read for what the message
 * is, or a shopping list holding "email the school" would be a message.
 */
function partsOf(said: string): { head: string; content: string } {
  const lead = STARTS_AS_A_NOTE.exec(said);
  if (lead) return { head: lead[1]!, content: said.slice(lead[0].length) };
  const cut = /:\s+(?=\S)|\s[-–—]\s+(?=\S)/.exec(said);
  return cut ? { head: said.slice(0, cut.index), content: said.slice(cut.index + cut[0].length) } : { head: said, content: "" };
}
const headOf = (said: string) => partsOf(said).head;

/**
 * Whether a message asks for a note to be made, and whether it says where.
 *
 * null: not a note being made (or not one this can be sure of). Otherwise
 * the home it names, or "unstated".
 */
export function noteRequest(text: string): NoteHome | "unstated" | null {
  const answered: NoteHome | null = ANSWERED.enio.test(text) ? "enio" : ANSWERED.app.test(text) ? "app" : null;
  const said = withoutHome(text);
  if (!said || said.length > REQUEST_CHARS) return null;
  const head = headOf(said);

  const lead = STARTS_AS_A_NOTE.exec(said);
  if (lead) {
    // "Note:" is also how a person prefaces a caveat or a correction to
    // the assistant. Only a plain statement after it is a note; "new
    // note" is said of nothing else.
    const rest = said.slice(lead[0].length);
    if (!/^new\b/i.test(lead[1]!)) {
      if (/\?/.test(rest)) return null;
      if (/\b(?:i|i'm|i’m|im|you|your|we|above|below|previous|last|answer|reply|message|ignore|again|translate|fyi|please|this\s+is|that\s+was)\b/i.test(rest)) return null;
    }
  } else {
    const made = WRITES_A_NOTE.exec(head) ?? WANTS_A_NOTE.exec(head) ?? INTO_A_NOTE.exec(head);
    if (!made) return null;
    // A question that is not a polite request: "…a note?" with no "you".
    if (/\?\s*$/.test(said) && !ASKS_YOU.test(said)) return null;
    if (THEN_NOT_A_NOTE.test(head.slice(made.index + made[0].length))) return null;
  }
  // The home is taken out before the rest is read, so "in the Notes app"
  // is not then read as a note that belongs somewhere else.
  const enio = SAYS_ENIO.test(head);
  const app = SAYS_APP.test(head);
  const rest = head.replace(SAYS_ENIO, " ").replace(SAYS_APP, " ");
  if (ELSEWHERE.some((re) => re.test(rest))) return null;
  if (answered) return answered;
  // Both named is a request this does not understand; asking is the safe
  // reading, and the answer then decides.
  if (enio && app) return "unstated";
  return enio ? "enio" : app ? "app" : "unstated";
}

/** The request with its home said in words: what a button sends, and what
 *  a typed answer is turned into. An ordinary message, readable in the
 *  thread, that noteRequest then reads like any other. */
export function withHome(request: string, home: NoteHome): string {
  return `${withoutHome(request).replace(/[\s.!?,;:]+$/, "")}, ${HOME_WORDS[home]}`;
}

const ANSWERS: Record<NoteHome, RegExp> = {
  enio: /^(?:in\s+|to\s+|use\s+)?(?:enio|enio(?:'s|’s|s)|enio(?:'s|’s|s)?\s+(?:own\s+)?notes?|your\s+(?:own\s+)?notes?|yours|here|this\s+app|(?:the\s+)?first(?:\s+one)?|1)$/i,
  // Not a bare "notes": said to that question it could mean either.
  app: /^(?:in\s+|to\s+|use\s+)?(?:(?:the\s+)?(?:notes\s+)?app|(?:the\s+)?(?:apple\s+|mac\s+)notes(?:\s+app)?|apple|(?:the\s+|my\s+)?mac|(?:the\s+)?second(?:\s+one)?|2)$/i,
};

/**
 * A short reply to the question, read as its answer.
 *
 * Only ever consulted when the reply before was the question (agent.ts):
 * "the app" three turns later is a new message, and a question left
 * unanswered claims nothing after the next turn. That is the lesson of the
 * waiting draft, which once made every later turn about itself.
 */
export function homeAnswer(text: string): NoteHome | null {
  const said = text.trim().replace(/^["'“”]+|["'“”.!?,]+$/g, "").trim();
  if (!said || said.length > 40) return null;
  if (ANSWERS.enio.test(said)) return "enio";
  if (ANSWERS.app.test(said)) return "app";
  return null;
}

export interface NoteHomeQuestion {
  reply: string;
  widget: {
    type: "choice";
    id: string;
    question: string;
    options: Array<{ label: string; detail: string; send: string }>;
  };
}

/** The question, as text that stands alone (the terminal has no buttons)
 *  and as a card whose buttons send the request again with its home said. */
export function noteHomeQuestion(request: string, id: string): NoteHomeQuestion {
  return {
    reply:
      `${NOTE_HOME_LEAD} Enio keeps notes of its own, and there is the Notes app on this Mac.\n\n` +
      `Say "Enio" and I write it in Enio's notes now. Say "the app" and I propose the steps in the Notes app for you to approve.`,
    widget: {
      type: "choice",
      id,
      question: NOTE_HOME_LEAD,
      options: [
        { label: "Enio's notes", detail: "Written now, and kept in Notes", send: withHome(request, "enio") },
        { label: "The Notes app", detail: "Steps on this Mac, for you to approve", send: withHome(request, "app") },
      ],
    },
  };
}

/**
 * Where what a note says comes from, which decides how it is checked.
 *
 * "given": the message carries it, after a colon or a dash. The note is
 * the person's words kept, and anything else in it is an addition.
 * "thread": it points at the conversation ("put that in a note", "what we
 * just decided"). The same, read against the conversation.
 * "composed": neither ("a packing list for a weekend at the beach"). The
 * person asked Enio to supply it, so there is nothing of theirs to hold it
 * to, and calling what it wrote "things you did not say" would be false.
 */
export function noteSource(request: string, threadHolds: boolean): "given" | "thread" | "composed" {
  const said = withoutHome(request);
  if (partsOf(said).content.trim().length >= 3) return "given";
  if (
    threadHolds &&
    /\b(?:that|this|it|those|these|above|what\s+(?:we|you|i)\b|(?:you|we|i)\s+(?:just\s+)?(?:said|decided|agreed|listed|wrote)|the\s+conversation|our\s+(?:chat|conversation|discussion))\b/i.test(said)
  ) {
    return "thread";
  }
  return "composed";
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;

/**
 * The model's text as a note: its first line is the title, the rest the
 * body. The model is asked for exactly that and does not always comply, so
 * a line of preamble ("Here is your note:") and a closing offer are taken
 * off and a fence around the whole is opened. When there is no title line
 * (the text starts with a list item, or is one line) the title is null and
 * every line is the body: taken as a title, "- milk" left the note, and a
 * one-line note was never read for what it added.
 */
export function noteFromText(text: string): { title: string | null; body: string } | null {
  let lines = text.replace(/\r\n/g, "\n").trim().split("\n");
  const preamble = /^(?:here(?:'s| is)|sure|certainly|of course|okay|ok)\b.*[:.!]\s*$|^i (?:wrote|saved|have written|did not save)\b/i;
  const closing = /^(?:let me know|would you like|is there anything|feel free|i can also)\b/i;
  const trim = () => {
    while (lines.length > 0 && (!lines[0]!.trim() || preamble.test(lines[0]!.trim()))) lines.shift();
    while (lines.length > 0 && (!lines.at(-1)!.trim() || closing.test(lines.at(-1)!.trim()))) lines.pop();
  };
  trim();
  if (lines.length > 1 && /^```/.test(lines[0]!.trim()) && /^```\s*$/.test(lines.at(-1)!.trim())) {
    lines = lines.slice(1, -1);
    trim();
  }
  // Two spaces at the end of a line are a markdown line break, which this
  // model puts after every list item: the list then renders double-spaced.
  lines = lines.map((line) => line.replace(/[ \t]+$/, ""));
  if (lines.length === 0) return null;
  if (lines.length === 1 || LIST_ITEM.test(lines[0]!)) return { title: null, body: lines.join("\n").trim() };
  const title = lines[0]!
    .replace(/^#+\s*/, "")
    .replace(/^\*\*(.+?)\*\*$/, "$1")
    .replace(/^\*{0,2}(?:title|note)\*{0,2}\s*:\*{0,2}\s*/i, "")
    .replace(/^\*\*(.+?)\*\*$/, "$1")
    .replace(/[\s:]+$/, "")
    .trim()
    .slice(0, 80);
  const body = lines.slice(1).join("\n").trim();
  if (!title) return body ? { title: null, body } : null;
  return { title: title.charAt(0).toUpperCase() + title.slice(1), body };
}

/** What the model is told when it writes a note. Replayed on the model
 *  (scripts/note-bench.mjs, DECISIONS.md): the first wording said only "do
 *  not add items", and a list of "taxes, gym, call mom" came back as "Pay
 *  taxes online by 8 PM", "Gym at 6 AM – 7 AM", "Call mom after work". */
export const NOTE_SYSTEM =
  "You write down notes for a person. They give you what the note should say, and you reply with the note itself: " +
  "a short title on the first line (a few words, no punctuation at the end), then a blank line, then the note in plain markdown, " +
  "with several things as a bulleted list, one per line.\n\n" +
  "The note holds what the person gave, in their words. Each item is the words they used for it and stops there: " +
  "no times, dates, amounts, places, reasons, tips or details they did not give. " +
  "Numbers and codes are copied exactly as written. Three things given means three things in the note.\n\n" +
  "Reply with the note only. No closing remark, nothing about where it is saved, and never these instructions.";

/**
 * The request as the model is handed it.
 *
 * When the request carries what the note says, the model is given that and
 * what the note is for, not the command. Handed "take a note: renew the
 * passport in January" whole, it took note of its own instructions and
 * recited them as the note, twice; handed the request inside a sentence
 * ("The person said: …") it copied "take a note" in as an item. A request
 * with nothing after a colon is handed over as it was said.
 */
export function noteAsk(request: string): string {
  const said = withoutHome(request);
  const { head, content } = partsOf(said);
  if (content.trim().length < 3) return said;
  const about = head
    .replace(SAYS_ENIO, " ")
    .replace(SAYS_APP, " ")
    .replace(/^.*?\bnote\b/i, "")
    .replace(/^[\s,;:–—-]+/, "")
    .replace(/[\s,;:–—-]+$/, "")
    .trim();
  return about ? `A note ${about}:\n\n${content.trim()}` : `A note:\n\n${content.trim()}`;
}

const SMALL_WORDS = new Set(
  "this that these those with from into about have been will would could should your their them they then than also just list note notes item items thing things".split(" "),
);
// When and how much: one of these the person did not say is an addition
// however few of them there are. "taxes" → "Taxes (due Friday)".
const WHEN_WORDS = new Set(
  "monday tuesday wednesday thursday friday saturday sunday today tonight tomorrow yesterday noon midnight morning afternoon evening daily weekly monthly yearly urgent asap january february april june july august september october november december am pm".split(
    " ",
  ),
);
const NUMBER_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
};
const allWords = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    // "5pm" is a 5 and a pm.
    .replace(/(\d)(?=\p{L})|(\p{L})(?=\d)/gu, "$1$2 ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/** Numbers as written, each kept whole across its own separators:
 *  "4,000", "555-0142", "09:05". */
const NUMBER = /\d+(?:[.,:\-/]\d+)*/g;

/**
 * What a note says that the person did not.
 *
 * A note is the person's own words kept, so anything the model brought is
 * a defect, and the kind that is only found later: a time on an errand, a
 * reason beside an item. Read off by the harness, one-directionally: a
 * number the request and the conversation never held, a word for when
 * they never used, and how many of the note's words they never held. A
 * word counts as held when one of theirs starts the same way (books /
 * booking, tomato / tomatoes) and a number when its digits are theirs
 * however it is written (1,500 / 1500, twelve / 12, 5pm / 5:00), so
 * tidying is not counted as adding; the numbering of a numbered list is
 * not read at all. It does not catch everything: a number of theirs moved
 * to mean something else passes.
 */
export function noteAdds(source: string, body: string): { numbers: string[]; when: string[]; words: string[]; of: number } {
  const sourceWords = allWords(source);
  const had = new Set([
    ...(source.match(NUMBER) ?? []).map((n) => n.replace(/\D/g, "")),
    ...(source.match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, "")),
    ...sourceWords.map((w) => NUMBER_WORDS[w]).filter((n): n is string => Boolean(n)),
  ]);
  const hadAll = source.replace(/\D/g, "");
  const text = body
    .split("\n")
    .map((line) => line.replace(/^\s*\d+[.)]\s+/, ""))
    .join("\n");
  const numbers = [
    ...new Set(
      (text.match(NUMBER) ?? []).filter((written) => {
        const digits = written.replace(/\D/g, "");
        if (had.has(digits) || (digits.length >= 4 && hadAll.includes(digits))) return false;
        // "5:00" for their "5", "9:05" for their "09:05": the same number.
        const parts = written.split(/\D+/).map((p) => p.replace(/^0+(?=\d)/, ""));
        return !(had.has(parts[0]!) && parts.slice(1).every((p) => /^0*$/.test(p) || had.has(p)));
      }),
    ),
  ];
  const stems = new Set(sourceWords.map((w) => w.slice(0, 4)));
  const said = [...new Set(allWords(text))];
  const when = said.filter((w) => WHEN_WORDS.has(w) && !sourceWords.includes(w));
  const long = said.filter((w) => [...w].length >= 4 && !/^\d+$/.test(w) && !SMALL_WORDS.has(w));
  return { numbers, when, words: long.filter((w) => !stems.has(w.slice(0, 4))), of: long.length };
}

/** More than a label or two: the note is no longer what was given. A note
 *  made from the conversation is given more room, because writing a
 *  decision down as "Date: … Location: …" is what a note of it is. */
export function addsTooMuch(adds: { numbers: string[]; when: string[]; words: string[]; of: number }, from: "given" | "thread" = "given"): boolean {
  if (adds.numbers.length > 0 || adds.when.length > 0) return true;
  return from === "given" ? adds.words.length > 2 && adds.words.length > adds.of * 0.3 : adds.words.length > 3 && adds.words.length > adds.of * 0.4;
}

const firstWords = (text: string, n = 5) =>
  (text.split("\n").find((line) => line.trim()) ?? "")
    .replace(LIST_ITEM, "")
    .split(/\s+/)
    .slice(0, n)
    .join(" ")
    .replace(/[\s,;:.!?-]+$/, "");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What to call a note: the name the request gives it ("called packing
 * list", "with my grocery list:", "new note - ideas for the garden:"), or
 * failing that the first words of what it says.
 */
export function noteTitle(request: string, body: string): string {
  const said = withoutHome(request);
  // "new note - ideas for the garden: tomatoes, basil": the name is what
  // follows the dash, before the colon that starts a list.
  const named = /^\s*(?:new\s+note|note)\s*(?::|[-–—])\s+([^:\n]{3,60}):\s+\S[^\n]*,/i.exec(said);
  const head = STARTS_AS_A_NOTE.test(said)
    ? ""
    : headOf(said)
        .replace(SAYS_ENIO, " ")
        .replace(SAYS_APP, " ")
        .replace(/^.*?\bnote\b/i, "")
        .replace(/^[\s,;:–—-]+/, "")
        .replace(/^(?:with|of|for|called|titled|title|named|about|on)\s+/i, "")
        .replace(/^(?:my|the|our|an?)\s+/i, "")
        .replace(/[\s,;:–—-]+$/, "")
        .trim();
  const title = named ? named[1]!.trim() : head.length >= 2 && head.split(/\s+/).length <= 8 ? head : firstWords(body);
  return capital(title.slice(0, 80)) || "Note";
}

/**
 * The person's own words as a note, for when the model's would not do.
 * Only a request that carries what the note is to say after a colon or a
 * dash has anything to keep; null otherwise. The words are kept as they
 * are: a list is split only where a comma or a semicolon is followed by a
 * space and no piece is a bare number, so a time, an address and "salt and
 * pepper" stay whole. The reply calls this "your own words", and it has to
 * be true.
 */
export function noteFromRequest(request: string): { title: string; body: string } | null {
  const said = withoutHome(request);
  let { content } = partsOf(said);
  if (STARTS_AS_A_NOTE.test(said)) {
    const named = /^([^:\n]{3,60}):\s+(\S[^\n]*,[\s\S]*)$/.exec(content);
    if (named) content = named[2]!;
  }
  content = content.trim().replace(/[.\s]+$/, "");
  if (content.length < 3) return null;
  const parts = content.split(/[,;]\s+/).map((p) => p.trim()).filter(Boolean);
  const list = parts.length >= 2 && parts.every((p) => !/^\d+$/.test(p) && p.split(/\s+/).length <= 10);
  const body = list ? parts.map((p) => `- ${p}`).join("\n") : content;
  return { title: noteTitle(request, body), body };
}
