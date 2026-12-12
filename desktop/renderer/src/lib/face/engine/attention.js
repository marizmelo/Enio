// Whose the eyes are. Left alone a face looks about; spoken with, it looks
// at the person, and goes on looking for a while after the last word before
// its eyes wander off again. A face that glances at the wall while it is
// answering reads as one that is not listening.
//
// Pure, like the rest of the engine: given when the talking began and ended,
// it says how much of the eyes the person has at any moment.

/**
 * How a face behaves when nothing is asked of it: a closed list a person
 * picks from. Each is one of idle life's moods, with channels switched off
 * where the manner has none of them.
 */
export const IDLE_MANNERS = Object.freeze({
  wandering: { label: "Looking around", preset: "natural_calm" },
  attentive: { label: "Attentive", preset: "attentive_listening" },
  bored: { label: "Bored", preset: "sleepy_bored" },
  still: { label: "Still", preset: "natural_calm", gaze: 0, yaw: 0, pitch: 0, roll: 0 },
});
export const DEFAULT_MANNER = "wandering";

export const ATTENTION = Object.freeze({
  /** How long after the last word the eyes stay on the person. */
  holdMs: 10_000,
  /** Eyes come to a person quickly and leave slowly. */
  arriveMs: 220,
  leaveMs: 1800,
  /** How much of the head's own wandering is given up with the eyes'. */
  head: 0.6,
});

/**
 * @param talk `from`: when talking last began, or null if it never has;
 *   `to`: when it ended, or null while it goes on
 * @returns 0 when the eyes are idle life's, 1 when they are the person's
 */
export function attentionAt(now, talk, holdMs = ATTENTION.holdMs) {
  if (!talk || talk.from == null || now < talk.from) return 0;
  const arrive = Math.min(1, (now - talk.from) / ATTENTION.arriveMs);
  const arrived = arrive * arrive * (3 - 2 * arrive);
  if (talk.to == null || now <= talk.to) return arrived;
  const since = now - talk.to - Math.max(0, holdMs);
  if (since <= 0) return arrived;
  const leave = Math.min(1, since / ATTENTION.leaveMs);
  return arrived * (1 - leave * leave * (3 - 2 * leave));
}

/**
 * Idle life's values with the eyes given to the person by `a`. The head
 * keeps some of its own movement: a head held rigid reads as a photograph.
 */
export function attend(life, a) {
  if (!(a > 0)) return life;
  const head = 1 - ATTENTION.head * a;
  return { ...life, gazeX: life.gazeX * (1 - a), gazeY: life.gazeY * (1 - a), yaw: life.yaw * head, roll: life.roll * head };
}

/** The options idle life takes for a manner; an unknown one is the default. */
export function mannerOptions(name) {
  const options = { ...IDLE_MANNERS[Object.hasOwn(IDLE_MANNERS, name) ? name : DEFAULT_MANNER] };
  delete options.label;
  return options;
}
