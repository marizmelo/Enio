/**
 * What may put a notification on the person's screen, said once.
 *
 * A notification was a function (`notifyDesktop` in heartbeat.ts) and two
 * callers, and nothing said so: asked in the window to "send me a
 * notification with the hello message", Enio had no answer, and somebody
 * reading the code had to grep to learn who could raise one. So the
 * callers are rows, and notices.test.ts walks the sources: a file that
 * names the function without a row here fails, which is what makes a third
 * notifier a decision somebody wrote down instead of a line somebody added.
 *
 * No tool raises one and no model decides to. Each row is the harness
 * telling the person about work that ran with nobody watching, or, for an
 * alarm, at the moment the person named: a notification a model could ask
 * for is an interruption at a time it chose, and what it would say is the
 * judgement call this model size gets wrong.
 * A step of an automation that asks for one is a design of its own
 * (DECISIONS.md).
 *
 * A leaf: it imports nothing, so the reference can read it.
 */
export interface Notice {
  readonly id: string;
  /** The source file that raises it, from the repo root. */
  readonly from: string;
  /** What has to have happened, as a sentence. */
  readonly when: string;
  /** What it says, and who wrote that. */
  readonly says: string;
}

export const NOTICES: readonly Notice[] = [
  {
    id: "watch",
    from: "src/heartbeat.ts",
    when: "A watch was checked for the first time, or a later check found something new.",
    says: "The watch's own report, cut to fit.",
  },
  {
    id: "app-run",
    from: "src/tasks.ts",
    when: "An automation that an app owns ran on its schedule. Not for Run now, and not for an automation no app owns.",
    says: "What the run's last step replied, or that it did not work, under the app's name. Written by the harness (runNotice in src/apps/owner.ts).",
  },
  {
    id: "alarm",
    from: "src/alarms.ts",
    when: "An alarm or timer of Enio's own came due. One that came due while Enio was not running, or the computer was asleep, is said once as missed.",
    says: "Alarm or Timer, with its label and its time, written by the harness from the row. The person set the time; no model chose it.",
  },
  {
    id: "step-message",
    from: "src/step-send.ts",
    when: "An automation ran on its schedule and a mail step of it left a message waiting: a step the person set to tell them, or set to send without asking when the run could not send it.",
    says: "The automation's name, who the message is to, and where to send it from, or why it was not sent. Written by the harness; the person chose the setting on the step.",
  },
];

/** Where the function itself lives. macOS only; nothing happens elsewhere. */
export const NOTIFIER = { file: "src/heartbeat.ts", name: "notifyDesktop" } as const;
