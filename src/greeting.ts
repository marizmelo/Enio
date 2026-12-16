/**
 * A message that is a greeting or an acknowledgement and nothing else.
 *
 * Closed and short on purpose, and kept in a file of its own so that
 * anything may ask it without importing what asked it first. Two callers
 * with opposite costs of a miss: the coder reads a code project's files for
 * any message this does not recognise (made-project.ts: reading for
 * "thanks" costs a second, not reading for "fix it" is an edit made blind),
 * and an app's routing example that this recognises is not a routing
 * example (apps/keeper.ts: "good morning" for an app that greets in the
 * morning sent every "how are you?" to the keeper).
 */
export function onlyGreets(text: string): boolean {
  return /^\s*(?:hi|hello|hey|yo|thanks|thank you|thx|ty|ok|okay|great|nice|cool|good|perfect|awesome|got it|bye|good (?:morning|afternoon|evening|night))(?:\s+(?:there|enio|again|a lot|so much|very much))?\s*[.!]*\s*$/i.test(
    text,
  );
}
