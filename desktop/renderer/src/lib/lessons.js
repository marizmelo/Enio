/** Train my model: lessons, practice conversations and the check. Every
 *  call here is a press; nothing in it sends to a cloud model. */

const AGENT_BASE = "http://127.0.0.1:8787";

async function call(path, init = {}) {
  const token = await window.maple?.getToken();
  const res = await fetch(`${AGENT_BASE}${path}`, {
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
export const scoreModel = (area) => post("/lessons/score", { area }).then((d) => d.job);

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
  if (lesson.learned && lesson.verdict === "helps" && lesson.variations.length === 0) {
    return `Learned in a conversation: not done without it, done with it, on its own sentence${lesson.forms.length > 0 ? ". Not checked with another number" : ""}`;
  }
  if (lesson.verdict === "unmeasured") return lesson.reported ? `Not checked here (somebody reports ${lesson.reported.replace("_", " ")})` : "Not checked on this model";
  const runs = lesson.runs && lesson.runs.with?.[1] > 0 ? `: ${lesson.runs.without[0]} of ${lesson.runs.without[1]} without it, ${lesson.runs.with[0]} of ${lesson.runs.with[1]} with` : "";
  const word = { known: "The model does it unaided", helps: "Helps", no_help: "Does not help" }[lesson.verdict] ?? lesson.verdict;
  return `${word}${runs}`;
}
