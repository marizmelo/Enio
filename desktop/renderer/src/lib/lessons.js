/** Train my model: lessons, practice conversations and the check. Every
 *  call here is a press; nothing in it sends to a cloud model. */

import { agentBase, agentToken } from "./host.js";

async function call(path, init = {}) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
  return data;
}

const post = (path, body = {}) => call(path, { method: "POST", body: JSON.stringify(body) });

/** { model, areas, lessons, job } */
export const fetchLessons = () => call("/lessons");
export const fetchJob = () => call("/lessons/job").then((d) => d.job);
export const stopJob = () => call("/lessons/job", { method: "DELETE" }).then((d) => d.job);
export const fetchPractice = () => call("/lessons/practice").then((d) => d.practice);
/** Records a new conversation as an exercise. The task is sent by the person. */
export const startPractice = (area, task, variations) => post("/lessons/practice", { area, task, variations });
export const fetchReplies = () => call("/lessons/replies").then((d) => d.replies);
export const lessonFromReply = (turnId) => post("/lessons/from", { turnId }).then((d) => d.lesson);
export const saveVariations = (id, variations) =>
  call(`/lessons/${id}/variations`, { method: "PUT", body: JSON.stringify({ variations }) }).then((d) => d.lesson);
export const setLessonStatus = (id, status) => post(`/lessons/${id}/status`, { status }).then((d) => d.lesson);
export const switchLesson = (id, off) => post(`/lessons/${id}/switch`, { off }).then((d) => d.lesson);
export const checkLesson = (id) => post(`/lessons/${id}/check`).then((d) => d.job);
/** A check on other requests of a lesson's kind. The agent keeps them with
 *  the lesson only if the check finds it helps; otherwise it is as it was. */
export const widenLesson = (id, variations) => post(`/lessons/${id}/widen`, { variations }).then((d) => d.job);
export const scoreModel = (area) => post("/lessons/score", { area }).then((d) => d.job);

// The maintainer's: one of their lessons made one that comes with Enio.
// The agent offers it to Enio's own key, on a checkout, with a switch that
// is turned on from a terminal; everywhere else `maintainer` is false and
// the window draws none of it.
/** { maintainer, name?, variations? }: whether it is offered, and what the form opens on. */
export const fetchShip = (id = "") => call(`/lessons/ship${id ? `?id=${encodeURIComponent(id)}` : ""}`);
/** Checks it on other requests. Nothing is written. */
export const startShip = (id, name, variations) => post("/lessons/ship", { id, name, variations }).then((d) => d.job);
/** The second press: the lesson just checked, written into the checkout. */
export const writeShip = () => post("/lessons/ship/write").then((d) => d.job);

/** What an area is called in the window. The ids are the agent's
 *  (LESSON_AREAS in src/lessons.ts); an id not here is shown as it is. */
export const AREA_NAMES = {
  web: "The web",
  code: "Files and code",
  mail: "Mail",
  planning: "Calendar and todos",
  computer: "This computer",
  apps: "Apps",
};

/** Where a lesson that is shown appears, in a sentence. */
export function shownWhere(lesson) {
  const forms = lesson.forms.map((f) => `“${f}”`);
  // One with nothing to be checked on was learned in a conversation
  // (Learn how) and is shown for the sentence it was learned on.
  const learned = lesson.variations.length === 0;
  const what =
    forms.length > 0 && learned
      ? `this sentence, and ${forms.join(" or ")} with another number`
      : forms.length > 0
        ? `the requests it was checked on, and ${forms.join(" or ")} with another value`
        : learned
          ? "this sentence, word for word"
          : "the requests it was checked on, word for word";
  return `Shown to the ${lesson.owner} for ${what}.`;
}

/** What is known of a lesson on the model that is running, in words. */
export function foundText(lesson) {
  // Learn how: tried on its own request in a conversation, which is not a
  // check on another request of its kind.
  // Kept with a script the person saved: their own model wrote the steps
  // with no example, and has not been asked with this one shown.
  // Where the plan was a cloud model's, nothing was seen of the person's
  // own model, and the count says so (0 of 0 without as well).
  if (lesson.script && lesson.verdict === "helps" && lesson.variations.length === 0 && lesson.runs?.with?.[1] === 0 && lesson.runs?.without?.[1] === 0) {
    return `Kept with a script you saved: a cloud model wrote these steps and they ran. Your own model has not yet been asked with them shown${lesson.forms.length > 0 ? ". Not checked with another number" : ""}`;
  }
  if (lesson.script && lesson.verdict === "helps" && lesson.variations.length === 0 && lesson.runs?.with?.[1] === 0) {
    return `Kept with a script you saved: your own model wrote these steps and they ran${lesson.forms.length > 0 ? ". Not checked with another number" : ""}`;
  }
  if (lesson.learned && lesson.verdict === "helps" && lesson.variations.length === 0) {
    // Kept from steps that ran which your own model did not write: a cloud
    // model's own, or ones put on the plan by hand. It has not been asked
    // with the lesson shown, and the count says so (0 of 0).
    if (lesson.runs && lesson.runs.with?.[1] === 0) {
      return `Learned in a conversation: not done without it. The steps ran, and your own model has not yet been asked with them shown${lesson.forms.length > 0 ? ". Not checked with another number" : ""}`;
    }
    return `Learned in a conversation: not done without it, done with it, on its own sentence${lesson.forms.length > 0 ? ". Not checked with another number" : ""}`;
  }
  if (lesson.verdict === "unmeasured") return lesson.reported ? `Not checked here (somebody reports ${lesson.reported.replace("_", " ")})` : "Not checked on this model";
  const runs = lesson.runs && lesson.runs.with?.[1] > 0 ? `: ${lesson.runs.without[0]} of ${lesson.runs.without[1]} without it, ${lesson.runs.with[0]} of ${lesson.runs.with[1]} with` : "";
  const word = { known: "The model does it unaided", helps: "Helps", no_help: "Does not help" }[lesson.verdict] ?? lesson.verdict;
  return `${word}${runs}`;
}
