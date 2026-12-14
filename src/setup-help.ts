import type { Account, Grant } from "./accounts.js";
import { panelLink, type Panel, type PanelView } from "./panels.js";

/**
 * "How do I connect Google Calendar?", answered by the harness: the steps,
 * and a way into the panel they describe.
 *
 * Watched happen: asked to explain how to connect Google Calendar, the
 * model wrote steps in prose, about a window it has never been shown, with
 * nothing to press. Asked to *do* the same thing ("connect my gmail") the
 * panel grammar had always opened the place. The model knows nothing about
 * Enio's own panels and is not told: what is in them is a fact the harness
 * holds, so the answer is written here, from a closed table, and the way in
 * is a link of panels.ts on a line of its own, which the window draws as a
 * button and the terminal says as the place in words.
 *
 * A question gets the explanation and the button; it does not open the
 * panel, because a dialog over the answer hides the answer. The button
 * opens a panel and nothing else: connecting is done there, by the person.
 *
 * The grammar reads only what it is sure of. A question it misses is
 * routed as before and costs nothing; one it took wrongly would answer
 * "how do I add an event to my calendar" with how to connect an account,
 * so the thing asked about must be the object of the verb, and nothing may
 * follow it but "to Enio".
 */

/** What the harness knows that an answer may say. Passed in, never read
 *  here, so the table is a function of the question and these facts. */
export interface SetupFacts {
  accounts: ReadonlyArray<Pick<Account, "email" | "owner" | "label" | "grants">>;
  /** Whether an app is registered with Google, which is what decides the
   *  two ways the connect panel offers. */
  client: boolean;
}

/** A place a button leads: a row of panels.ts, and what the button says,
 *  in the panel's own words for the act. */
interface Door {
  panel: Panel;
  view?: string;
  link: string;
}
const door = <P extends Panel>(panel: P, view: PanelView<P> | undefined, press: string): Door => ({
  panel,
  ...(view ? { view } : {}),
  link: panelLink(panel, view, press),
});

export interface SetupTopic {
  id: string;
  /** What is done, as a question says it: a closed alternation. */
  verbs: string;
  /** What it is done to, as a question names it: a closed alternation. */
  things: string;
  /** Where the button leads, given what is already set up. */
  door(facts: SetupFacts): Door;
  /** The steps, written from what the panel says and the facts. `asked`
   *  is the thing as the question named it. */
  answer(asked: string, facts: SetupFacts): string;
}

const CONNECT =
  String.raw`(?:(?:connect(?:ing)?|link(?:ing)?|add(?:ing)?|set(?:ting)?\s?up|hook(?:ing)?\s+up|configur(?:e|ing)|integrat(?:e|ing)|sync(?:ing)?|authori[sz](?:e|ing)|sign(?:ing)?\s+in(?:to)?|log(?:ging)?\s?in(?:to)?)(?:\s+(?:enio|you)\s+(?:to|with)|\s+to|\s+with)?` +
  String.raw`|(?:giv(?:e|ing)|grant(?:ing)?|allow(?:ing)?)\s+(?:you|enio)\s+access\s+to` +
  String.raw`|let(?:ting)?\s+(?:you|enio)\s+(?:read|see|access|use))`;

/** What an account brings. A bare "drive" is not read: it is as often a
 *  disk. */
const SERVICE = String.raw`(?:g\s?mail|google\s?mail|e-?mails?|mail|inbox|mailbox|google\s+calendars?|g\s?cal|calendars?|google\s+drive|g\s?drive|google\s+workspace|google|accounts?)`;
const SORT = String.raw`(?:(?:new|second|other|own|personal|work|private|business|google)\s+)*`;

type Kind = "calendar" | "mail" | "drive" | "account";
/** Which of them a question named. Two of them is the account. */
function kindOf(asked: string): Kind {
  const named: Kind[] = [];
  if (/cal/.test(asked)) named.push("calendar");
  if (/mail|inbox/.test(asked)) named.push("mail");
  if (/drive/.test(asked)) named.push("drive");
  return named.length === 1 ? named[0]! : "account";
}

const WHAT: Record<Kind, { lead: string; read: Grant | null; reading: string }> = {
  calendar: { lead: "Your calendar comes with your Google account", read: "calendar.read", reading: "reading its calendar" },
  mail: { lead: "Your mail comes with your Google account", read: "mail.read", reading: "reading its mail" },
  drive: { lead: "Google Drive comes with your Google account", read: "drive.read", reading: "reading its Drive files" },
  account: { lead: "A Google account of yours brings your mail, calendar and Drive", read: null, reading: "" },
};

const named = (a: Pick<Account, "email" | "label">): string => (a.label ? `${a.label} (${a.email})` : a.email);

/** The two ways the connect panel offers, under the names it gives them:
 *  with no app registered the sign-in is behind "Register an app". */
const ways = (facts: SetupFacts): string =>
  [
    "- **Deploy a script**: Enio gives you a script to paste into your own Google account. Nothing to register, and its access is all or nothing.",
    facts.client
      ? "- **Sign in with Google**: the ordinary Google sign-in, where you tick what Enio may do. Reading is ticked from the start; changing things is yours to tick."
      : "- **Register an app**: the ordinary Google sign-in, where you tick what Enio may do. It needs an app of your own registered with Google first, once.",
  ].join("\n");

/**
 * One row for each thing a person can ask how to set up. Adding a panel is
 * adding a row: what the question calls it, the door, and the steps. The
 * first row that reads the question answers it, so the narrower comes
 * first.
 */
export const SETUP_TOPICS: readonly SetupTopic[] = [
  {
    // Enio's own account is another door (Settings), and the one who has it
    // is said in the question: "your", "Enio's", "for Enio".
    id: "enio-account",
    verbs: CONNECT,
    things:
      String.raw`(?:(?:your|enio'?s)\s+(?:own\s+)?${SORT}(?:${SERVICE}|address|identity)(?:\s+accounts?)?` +
      String.raw`|(?:an?|the)\s+${SORT}(?:accounts?|address|e-?mail|inbox|mailbox|calendar)\s+(?:for|of)\s+(?:you|enio|yourself)(?:\s+itself)?)`,
    door: (facts) => door("settings", "add", facts.accounts.some((a) => a.owner === "agent") ? "Add another account" : "Connect Enio's account"),
    answer(_asked, facts) {
      const own = facts.accounts.filter((a) => a.owner === "agent");
      return [
        "Enio's own account is its identity: the address it sends from and the calendar it can be invited to. You connect it yourself, under Settings (the gear in the status bar)." +
          // No address ships with Enio, and the panel cannot make one:
          // without this line the steps start at a form asking for an
          // account the person has not been told to create.
          (own.length > 0 ? ` Enio already has one: ${own.map(named).join(", ")}.` : " None comes with Enio: make a new Google account for it first, apart from yours."),
        `There are two ways, and the panel has the steps for each:\n${ways(facts)}`,
        "Nothing is connected until you finish it there. Your own accounts are connected under Connections.",
      ].join("\n\n");
    },
  },
  {
    id: "account",
    verbs: CONNECT,
    things:
      String.raw`(?:(?:my|a|an|the|another|our|one\s+of\s+my)\s+)?${SORT}${SERVICE}(?:\s+accounts?)?` +
      String.raw`(?:\s*(?:,|and|&|\+)\s*(?:(?:my|the)\s+)?${SORT}${SERVICE}(?:\s+accounts?)?)*`,
    // An account whose owner was never set is shown with the person's, as
    // the panel shows it.
    door: (facts) => door("accounts", "add", facts.accounts.some((a) => a.owner !== "agent") ? "Add another account" : "Connect a Google account"),
    answer(asked, facts) {
      const what = WHAT[kindOf(asked)];
      const mine = facts.accounts.filter((a) => a.owner !== "agent");
      const has = what.read ? mine.filter((a) => a.grants.includes(what.read!)) : [];
      const already =
        mine.length === 0
          ? ""
          : has.length > 0
            ? ` You already have one connected: ${has.map(named).join(", ")}, and ${what.reading} is among what Enio may do with it. Another is added the same way.`
            : ` You already have one connected: ${mine.map(named).join(", ")}. Connections lists what Enio may do with it, and another is added the same way.`;
      return [
        `${what.lead}, and you connect that yourself, in Connections (the plug in the status bar). Google is the only provider so far.${already}`,
        `There are two ways, and the panel has the steps for each:\n${ways(facts)}`,
        "Nothing is connected until you finish it there. Enio's own account, the address it sends from, is connected under Settings instead.",
      ].join("\n\n");
    },
  },
];

/** How a question about doing something opens. Closed: a sentence that
 *  opens another way is not read. */
const LEAD =
  String.raw`(?:(?:hi|hey|hello|ok|okay|so|and|but|please|enio)[,!.]?\s+)*(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?` +
  String.raw`(?:(?:explain|tell\s+me|show\s+me|describe|teach\s+me|walk\s+me\s+through|help\s+me\s+understand|i\s+(?:want|need|would\s+like|'d\s+like)\s+to\s+(?:know|understand|learn)|do\s+you\s+know|i\s+wonder|i'm\s+wondering)\s+(?:to\s+me\s+)?)?`;
const ASKS = [
  String.raw`how\s+(?:do|can|could|would|should|might)\s+(?:i|we|you|one)\s+(?:go\s+about\s+)?`,
  String.raw`how\s+(?:i|we|you|one)\s+(?:(?:can|could|would|should|might)\s+)?`,
  String.raw`how\s+to\s+`,
  String.raw`where\s+(?:do|can|could|would|should)\s+(?:i|we)\s+(?:go\s+to\s+)?`,
  String.raw`where\s+(?:i|we)\s+(?:(?:can|could|would|should)\s+)?`,
  String.raw`what(?:'s|\s+is|\s+are)\s+the\s+(?:way|steps?|process|procedure)\s+(?:to|for)\s+`,
  String.raw`what\s+(?:do|would|should)\s+(?:i|we)\s+(?:need|have)\s+to\s+do\s+to\s+`,
  String.raw`(?:the\s+)?steps\s+(?:to|for)\s+`,
  String.raw`(?:can|could|may)\s+(?:i|we)\s+`,
  String.raw`is\s+(?:it\s+possible|there\s+(?:a|any)\s+way)\s+to\s+`,
].join("|");
/** All that may follow the thing: where it is being connected, when that
 *  is here. "…to Outlook", "…with a 3pm meeting" and "…on my phone" are
 *  other questions. */
const HERE = String.raw`(?:\s+(?:to|with|in|into|on|inside|for|from)\s+(?:enio|you|this(?:\s+app)?|the\s+app|here))?(?:\s+please)?\s*[.?!]*`;

const READERS = SETUP_TOPICS.map((topic) => ({
  topic,
  reads: new RegExp(`^${LEAD}(?:${ASKS})${topic.verbs}\\s+(${topic.things})${HERE}$`, "i"),
}));

export interface SetupAnswer {
  topic: string;
  panel: Panel;
  view: string | null;
  /** The steps, then the way in on a line of its own. */
  reply: string;
}

/** The answer to a question about setting something up, or null. One
 *  sentence only: the same words inside a longer message are about that
 *  message. */
export function setupQuestion(text: string, facts: SetupFacts): SetupAnswer | null {
  const t = text.trim().replace(/[‘’]/g, "'").replace(/\s+/g, " ");
  if (t.length === 0 || t.length > 160) return null;
  for (const { topic, reads } of READERS) {
    const m = reads.exec(t);
    if (!m) continue;
    const way = topic.door(facts);
    return {
      topic: topic.id,
      panel: way.panel,
      view: way.view ?? null,
      reply: `${topic.answer(m[1]!.toLowerCase(), facts)}\n\n${way.link}`,
    };
  }
  return null;
}
