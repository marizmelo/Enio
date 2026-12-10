import { Pencil, X } from "lucide-react";
import { Button } from "./ui/button.jsx";
import { QUEUE_LIMIT } from "../lib/message-queue.js";

/**
 * The messages waiting for the reply before them. Drawn over the message
 * box and not in the thread: the thread scrolls, and what is about to be
 * sent has to stay where it can be taken back.
 */
export function MessageQueue({ queue, onRemove, onEdit, onResume, onClear }) {
  if (queue.items.length === 0) return null;
  const n = queue.items.length;
  return (
    <section className="shrink-0 px-4 pb-2" aria-label="Messages waiting to be sent" data-testid="message-queue">
      <div className="rounded-lg border bg-muted/40 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1" role="status" aria-live="polite">
            {queue.held
              ? `Paused: the last reply was stopped or did not finish. ${n === 1 ? "1 message is" : `${n} messages are`} waiting.`
              : `${n === 1 ? "1 message" : `${n} messages`} waiting. ${n === 1 ? "It is" : "They are"} sent when this reply is done${n === 1 ? "" : ", in this order"}.`}
            {n >= QUEUE_LIMIT ? " That is as many as can wait." : ""}
          </span>
          {queue.held && (
            <Button size="sm" variant="secondary" className="h-6 px-2 text-xs" onClick={onResume} data-testid="queue-resume">
              Resume
            </Button>
          )}
          {(queue.held || n > 1) && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={onClear} data-testid="queue-clear">
              Clear all
            </Button>
          )}
        </div>
        <ol className="mt-1.5 flex max-h-40 flex-col gap-1 overflow-y-auto">
          {queue.items.map((m, i) => (
            <li key={m.id} className="flex items-center gap-2 text-sm" data-testid="queue-item">
              <span className="w-4 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate" title={m.text}>{m.text}</span>
              <button
                className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
                onClick={() => onEdit(m)}
                title="Edit: back to the message box"
                aria-label={`Edit waiting message ${i + 1}`}
              >
                <Pencil className="size-3" />
              </button>
              <button
                className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
                onClick={() => onRemove(m)}
                title="Remove"
                aria-label={`Remove waiting message ${i + 1}`}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
