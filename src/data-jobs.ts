import { NothingToExport, exportTo, type Exported } from "./data-export.js";
import { FileMoved, NotAnExport, loadFrom, type Loaded } from "./data-load.js";

/**
 * The one export or load the window has running.
 *
 * Either can take minutes (assets, adapters), so a press starts it and is
 * answered at once, and the window reads how far it has got. One at a time
 * for the whole agent: an export read while a load replaces what it reads
 * would be a file of neither.
 *
 * Reached by its route and nothing else, as `lesson-jobs.ts` is.
 */

export interface DataJob {
  kind: "export" | "load";
  state: "running" | "done" | "failed";
  file: string;
  started: number;
  /** An export: bytes of the zip written so far. */
  written?: number;
  /** A load: files put in the scratch folder, of how many. */
  done?: number;
  total?: number;
  error?: string;
  exported?: Exported;
  loaded?: Loaded;
}

export class Busy extends Error {}

let job: DataJob | null = null;

export const dataJob = (): DataJob | null => job;

/** For a suite: a finished job is otherwise kept so the window can read how it ended. */
export function forgetDataJob(): void {
  if (job?.state !== "running") job = null;
}

/**
 * A sentence of ours is shown as it is. What the system said (a path, an
 * errno) goes to the log and the person is told what it means.
 */
function said(err: unknown, fallback: string): string {
  if (err instanceof NothingToExport || err instanceof NotAnExport || err instanceof FileMoved) return err.message;
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") return "The disk is full.";
  if (code === "EACCES" || code === "EPERM") return "Enio is not allowed to write there.";
  console.error(`[data] ${String((err as Error)?.stack ?? err)}`);
  return fallback;
}

function begin(kind: DataJob["kind"], file: string): DataJob {
  if (job?.state === "running") throw new Busy(job.kind === "export" ? "An export is being written. Wait for it to finish." : "A file is being loaded. Wait for it to finish.");
  job = { kind, state: "running", file, started: Date.now() };
  return job;
}

export function startExport(file: string, groups: string[]): DataJob {
  const mine = begin("export", file);
  void exportTo(file, groups, { onProgress: (written) => (mine.written = written) }).then(
    (exported) => {
      mine.exported = exported;
      mine.state = "done";
    },
    (err) => {
      mine.error = said(err, "The export could not be written.");
      mine.state = "failed";
    },
  );
  return mine;
}

/** `after` runs once the load is in place and before it is called done: the registry built again. */
export function startLoad(file: string, groups: string[], mark: string, after?: () => Promise<unknown>): DataJob {
  const mine = begin("load", file);
  void loadFrom(file, groups, mark, {
    onProgress: (done, total) => {
      mine.done = done;
      mine.total = total;
    },
  })
    .then(async (loaded) => {
      mine.loaded = loaded;
      try {
        await after?.();
      } catch (err) {
        console.error(`[data] after a load: ${String((err as Error)?.stack ?? err)}`);
      }
      mine.state = "done";
    })
    .catch((err) => {
      mine.error = said(err, "The file could not be loaded. Part of it may be in place; what was here before is in the exports folder of Enio's data folder.");
      mine.state = "failed";
    });
  return mine;
}
