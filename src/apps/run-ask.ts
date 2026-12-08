/**
 * "Run Good Morning": an app's automation, asked for in the conversation.
 *
 * An app that does something could be run from its own page and by its
 * schedule and from nowhere else. Asked in chat to run it, the message went
 * to the router like any other: at best to the generalist, whose
 * run_pipeline takes an automation's exact name and only one that has
 * already run once; at worst to the coder, which has a shell and a verb to
 * match. Which app was meant is in the words, so it is read off them here
 * and no model is asked.
 *
 * A grammar, and a narrow one, because what follows a match is something
 * running. The whole message has to be the request: a way of asking, one
 * of three verbs, the app's name as it is written, and nothing after it but
 * "now" or "again". "Run Good Morning in Spanish", "how do I run Good
 * Morning?" and "don't run Good Morning" are all left to the model as
 * before, and a miss costs nothing.
 *
 * The verbs are run, trigger and execute. Not start, launch or open: those
 * are how a computer app is asked for ("start Music"), and an app of
 * Enio's called Music must not take them.
 *
 * A name of one word is matched only with "app" or "automation" said after
 * it, or from inside the app. An app called Tests would otherwise take "run
 * the tests" from the coder, and Backup would take "run backup": the words
 * people already use for other things are single words. The same holds
 * for an app whose name is also the name of an automation the person made
 * themselves: "run Digest" is then as likely theirs, so the app is run only
 * when "app" is said or the message was typed inside it.
 *
 * Pure: the apps arrive as an argument, so the tests need no folder.
 */

export interface Runnable {
  id: string;
  name: string;
}

/** Letters and digits only, lower case, accents folded: how a name is
 *  compared with what was typed. */
const plain = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** How a request opens, before its verb. Every part optional. */
const LEAD = /^(?:(?:hey|ok|okay) )?(?:enio )?(?:please )?(?:(?:can|could|would|will) you (?:please )?)?(?:go ahead and )?/;
const VERB = /^(?:run|trigger|execute)(?: |$)/;
/** What may follow the name and change nothing about which app it is. */
const TAIL = /(?: (?:right now|now|again|once|once more|for me|please|today))$/;
/** The words for the thing itself, said after a name. */
const KIND = /(?: (?:app|automation|routine))$/;
/** The one of them that says it is the app and not an automation of the
 *  same name. */
const APP_SAID = / app$/;
/** Inside an app, what means this one. */
const THIS = new Set(["", "it", "this", "that", "this one", "app", "the app", "this app", "automation", "the automation", "its automation", "this automation"]);

/**
 * The app whose automation the message asks to run, or null.
 *
 * `apps` are the apps that own an automation, `inside` is the id of the
 * app the message was typed in, when it was typed in one, and `others` are
 * the names of the automations no app owns.
 */
export function runAsk(text: string, apps: readonly Runnable[], inside: string | null = null, others: readonly string[] = []): Runnable | null {
  if (apps.length === 0 || text.length > 160 || /\n/.test(text.trim())) return null;
  let rest = plain(text);
  rest = rest.replace(LEAD, "");
  if (!VERB.test(rest)) return null;
  rest = rest.replace(VERB, "").trim();
  // "now", "again", "for me", in any order and number.
  for (let padded = ` ${rest}`; TAIL.test(padded); padded = ` ${rest}`) rest = padded.replace(TAIL, "").trim();

  const here = inside ? (apps.find((a) => a.id === inside) ?? null) : null;
  if (here && THIS.has(rest)) return here;

  // With and without "my" or "the" in front: an app may be called "The
  // Daily", and "run the daily" is then its name and not a determiner.
  const forms = [...new Set([rest, rest.replace(/^(?:my|the|that|this) /, "")])].filter(Boolean);
  // Tried as typed first: an app may be called "Morning routine".
  const whole = apps.filter((a) => forms.includes(plain(a.name)));
  const bares = forms.filter((f) => KIND.test(` ${f}`)).map((f) => ` ${f}`.replace(KIND, "").trim()).filter(Boolean);
  const byKind = apps.filter((a) => bares.includes(plain(a.name)));
  const matches = whole.length > 0 ? whole : byKind;
  // Two apps cannot share a name (nameIssues), but two names can come to
  // the same letters. Then nothing is run: this never guesses.
  if (matches.length !== 1) return null;
  const app = matches[0]!;
  if (app.id === inside) return app;
  const oneWord = !plain(app.name).includes(" ");
  if (oneWord && whole.length > 0) return null;
  const shared = others.some((name) => plain(name) === plain(app.name));
  if (shared && !forms.some((f) => APP_SAID.test(` ${f}`) && plain(app.name) !== f)) return null;
  return app;
}

export interface RanStep {
  status: "finished" | "failed" | "skipped";
  reply: string;
  error?: string;
}

/**
 * What a run asked for in the conversation is reported as: the harness's
 * account of what the executor did, with the last step's own reply under
 * it. Never a model's summary of the run, for the reason a plan's outcome
 * is not one (flowOutcome): asked to report, the model reports success.
 */
export function ranReply(appName: string, status: "succeeded" | "failed" | "cancelled" | "busy" | "gone", steps: readonly RanStep[], why = ""): string {
  if (status === "busy") return `${appName} is already running. Its result will be on the app's page when it finishes.`;
  if (status === "gone") return `${appName} has nothing to run: its automation is no longer there. It can be given one again under Automations.`;
  const finished = steps.filter((s) => s.status === "finished");
  const said = finished[finished.length - 1]?.reply.trim() ?? "";
  if (status === "succeeded") return said ? `I ran ${appName}. It said:\n\n${said}` : `I ran ${appName}. It finished and said nothing.`;
  const failure = steps.find((s) => s.status === "failed")?.error?.trim() || why.trim();
  const counted = steps.length > 1 ? ` ${finished.length} of ${steps.length} steps finished.` : "";
  if (status === "cancelled") return `${appName} was stopped before it finished.${counted}`;
  return `I ran ${appName} and it did not work${failure ? `: ${failure.replace(/\s+/g, " ").slice(0, 400)}` : "."}${failure && !/[.!?]$/.test(failure) ? "." : ""}${counted}`;
}
