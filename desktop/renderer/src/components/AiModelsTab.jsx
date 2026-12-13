import { cn } from "@/lib/utils";
import { LocalModelsPanel } from "@/components/LocalModelsPanel";
import { CloudModelsPanel } from "@/components/CloudModelsPanel";

const SIDES = [
  ["local", "Local"],
  ["cloud", "Cloud"],
];

/**
 * The AI Models tab of Connections: the models on this computer, and the
 * providers a key was saved for. One is shown at a time.
 *
 * They were two places. The models to download were a dialog the model menu
 * opened, the keys a section of Connections, and the owner looked for cloud
 * models in the first. They are one category of what Enio reaches, so they
 * are one tab; they are not one list, because the local one is a dozen rows
 * long and the keys would sit under it, and because a download that has to
 * fit this machine and a key for a conversation that leaves it should not
 * read as rows of the same thing.
 *
 * Both sides stay mounted and the one not shown is hidden: a key half typed
 * survives a look at the local list. The local list reads and polls only
 * while it is the side in front (`active`).
 *
 * What is not here: which model answers the conversation. That is picked in
 * the model menu in the bar, where it is said beside the conversation. This
 * tab is what there is to pick from.
 */
export function AiModelsTab({ active, side, onSide, highlight, onError }) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="ai-models">
      <div className="flex gap-1 self-start rounded-md border p-1" role="group" aria-label="Where the model runs" data-testid="ai-models-side">
        {SIDES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={side === id}
            className={cn(
              "rounded px-3 py-1 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:h-10",
              side === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50",
            )}
            onClick={() => onSide(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <section className={cn("min-w-0", side === "local" ? "" : "hidden")} aria-hidden={side !== "local"}>
        <h3 className="text-sm font-medium">Local AI Models</h3>
        <LocalModelsPanel active={active && side === "local"} highlight={highlight} />
      </section>

      <section className={cn("min-w-0 space-y-2", side === "cloud" ? "" : "hidden")} aria-hidden={side !== "cloud"}>
        <h3 className="text-sm font-medium">Cloud AI Models</h3>
        <CloudModelsPanel onError={onError} />
      </section>
    </div>
  );
}
