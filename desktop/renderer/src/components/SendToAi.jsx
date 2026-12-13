import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ChevronDown, Loader2, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RememberPopover } from "@/components/RememberPopover";
import { fetchHandoffAnswer, cancelHandoff, fetchHandoffs, openSignin, runHandoff } from "@/lib/handoffs";
import { CLOUD_CHANGED } from "@/lib/cloud";

/**
 * The last step of a handoff, run rather than ferried.
 *
 * "Send to Claude" began as clipboard + open a browser. Users wanted the
 * task to stay inside enio: press the button, the handoff runs, the answer
 * comes back. The server does that through the provider's own CLI agent
 * (claude, codex, gemini) — already installed, already signed in as the
 * user, forced into non-interactive read-only mode — so enio still holds
 * no API keys and the reviewed file is still exactly what leaves.
 *
 * Only what can answer from here is offered: a CLI that is installed, or
 * a provider with a key saved. There was a third kind of line, "Copy for
 * Codex", for each CLI that was not installed: it copied the file and
 * opened the provider's website. The owner's word on it: with Gemini's key
 * saved, Gemini was offered a second time as a website, and a website is
 * not a way of asking from here. What is not set up is one line that opens
 * Connections, Cloud models, where every way is listed with what it needs.
 * The canvas still has Copy, for somebody who wants to paste the file
 * anywhere at all.
 *
 * A provider's API is a third way, for someone with a key and no CLI: the
 * key is saved under Connections, Cloud models, and the run is the same
 * job from here on. It is labeled "your key" because that is the
 * difference that matters: the provider bills it.
 *
 * The chosen agent is a habit, not policy: localStorage.
 */
const DEFAULT_KEY = "ai-provider";

let agentsCache = null;
async function agents() {
  agentsCache ??= (await fetchHandoffs().then((d) => d.agents).catch(() => [])) ?? [];
  return agentsCache;
}

const mmss = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function SendToAi({ path, onOpenArtifact, onDone = undefined, initialRun = null }) {
  // "Remember what it found": the bigger model's answer, distilled into
  // facts the user ticks, each stamped with the provider as its origin —
  // the expert becomes a source the ledger can count.
  const [remembering, setRemembering] = useState(null); // { text, provider } | null
  const [list, setList] = useState([]);
  const [defaultId, setDefaultId] = useState(
    () => localStorage.getItem(DEFAULT_KEY) ?? "claude",
  );
  // A run somebody else started for this file (the arrow under a reply)
  // is taken up where it stands.
  const [run, setRun] = useState(initialRun);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [now, setNow] = useState(Date.now());
  const pollRef = useRef(null);

  useEffect(() => {
    agents().then(setList);
    // A key saved or removed changes who can be asked. The list was read
    // once per window, so a key saved a moment ago was not on it.
    const again = () => {
      agentsCache = null;
      agents().then(setList);
    };
    window.addEventListener(CLOUD_CHANGED, again);
    return () => window.removeEventListener(CLOUD_CHANGED, again);
  }, []);

  // One-second heartbeat while a run is live: the elapsed clock and the
  // status poll ride the same tick.
  useEffect(() => {
    if (run?.status !== "running") return undefined;
    pollRef.current = setInterval(async () => {
      setNow(Date.now());
      try {
        const { runs } = await fetchHandoffs();
        const mine = runs.find((r) => r.id === run.id);
        if (mine && mine.status !== "running") {
          setRun(mine);
          // Whoever drew this button for a purpose of its own (Teach) reads
          // the answer when there is one. The run is theirs to read once.
          if (mine.status === "done") onDone?.(mine);
        }
      } catch {
        /* next tick retries; the run is server-side either way */
      }
    }, 1000);
    return () => clearInterval(pollRef.current);
  }, [run?.id, run?.status]);

  if (list.length === 0) return null;
  const runnable = list.filter((a) => a.available);
  const chosen = runnable.find((a) => a.id === defaultId) ?? runnable[0] ?? null;
  const setUp = () => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"));

  const start = async (agent) => {
    setError("");
    localStorage.setItem(DEFAULT_KEY, agent.id);
    setDefaultId(agent.id);
    try {
      const { run: started } = await runHandoff(path, agent.id);
      setRun(started);
      setNow(Date.now());
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const running = run?.status === "running";
  const done = run?.status === "done";
  const failed = run?.status === "failed";
  const agentName = (id) => list.find((a) => a.id === id)?.name ?? id;

  return (
    <div className="flex max-w-[85%] flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <div className="inline-flex overflow-hidden rounded-md border">
          {done ? (
            <>
              <button
                type="button"
                onClick={() => onOpenArtifact?.(run.answerFile)}
                className="inline-flex items-center gap-1.5 bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
              >
                <Check className="size-3.5" />
                Open {agentName(run.provider)}&apos;s answer
              </button>
              <button
                type="button"
                title="Remember what it found — distilled into facts you approve, sourced to this agent"
                onClick={async () => {
                  if (remembering) {
                    setRemembering(null);
                    return;
                  }
                  try {
                    const a = await fetchHandoffAnswer(run.id);
                    setRemembering({ text: a.text, provider: a.provider });
                  } catch (err) {
                    setError(String(err?.message ?? err));
                  }
                }}
                className="inline-flex items-center gap-1.5 border-l bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
              >
                Remember
              </button>
            </>
          ) : running ? (
            <button
              type="button"
              title="Stop"
              onClick={() => cancelHandoff(run.id).catch(() => {})}
              className="inline-flex items-center gap-1.5 bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <Loader2 className="size-3.5 animate-spin" />
              {agentName(run.provider)} · {mmss(now - run.startedAt)}
              <X className="size-3 opacity-60" />
            </button>
          ) : chosen ? (
            <button
              type="button"
              onClick={() => start(chosen)}
              title={
                chosen.kind === "api"
                  ? `Send the handoff to ${chosen.name} (${chosen.model}) with your key — the answer comes back as a file`
                  : `Run the handoff with your ${chosen.name} CLI — the answer comes back as a file`
              }
              className="inline-flex items-center gap-1.5 bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <ArrowUpRight className="size-3.5" />
              {copied || `Ask ${chosen.name}`}
            </button>
          ) : (
            // Nothing on this machine can answer yet: the button is the way
            // to where that is set up, never a website.
            <button
              type="button"
              onClick={setUp}
              title="Nothing is set up to answer a hand-off yet. Opens Connections, Cloud models."
              data-testid="handoff-setup"
              className="inline-flex items-center gap-1.5 bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
            >
              <ArrowUpRight className="size-3.5" />
              {copied || "Set up an AI to ask…"}
            </button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Choose an AI"
                className="inline-flex items-center border-l bg-muted/40 px-1.5 hover:bg-muted"
              >
                <ChevronDown className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {runnable.map((a) => (
                <DropdownMenuItem key={a.id} onSelect={() => start(a)}>
                  Ask {a.name}
                  <span className="ml-auto pl-3 text-[10px] text-muted-foreground">
                    {a.kind === "api" ? "your key" : "runs here"}
                  </span>
                </DropdownMenuItem>
              ))}
              {runnable.length === 0 && (
                <DropdownMenuLabel className="text-[10px] font-normal text-muted-foreground">
                  Nothing is set up to answer yet
                </DropdownMenuLabel>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={setUp} data-testid="handoff-more">
                {runnable.length === 0 ? "Set one up…" : "Add or review…"}
                <span className="ml-auto pl-3 text-[10px] text-muted-foreground">Connections</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {failed && (
        <p className="flex items-center gap-2 text-xs text-destructive" title={run.error}>
          <span>
            {agentName(run.provider)} failed: {run.error?.slice(0, 120)}
          </span>
          {/did not accept the key|No API key|does not know that model|is not usable/i.test(run.error ?? "") && (
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"))}
              className="shrink-0 rounded border px-1.5 py-0.5 text-foreground hover:bg-muted"
            >
              Cloud model keys…
            </button>
          )}
          {/* The one interactive step, delegated to the real Terminal: a
              .command file runs the CLI's own sign-in flow there. Once is
              enough; after that every run is headless. */}
          {/not signed in/i.test(run.error ?? "") && list.find((a) => a.id === run.provider)?.kind !== "api" && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await openSignin(run.provider);
                  setRun(null);
                  setCopied("Terminal opened — sign in there, then try again");
                  setTimeout(() => setCopied(""), 6000);
                } catch (err) {
                  setError(String(err?.message ?? err));
                }
              }}
              className="shrink-0 rounded border px-1.5 py-0.5 text-foreground hover:bg-muted"
            >
              Sign in…
            </button>
          )}
        </p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
      {remembering && (
        <RememberPopover
          question={`What ${agentName(remembering.provider)} found for ${path.replace(/^.*\//, "")}`}
          answer={remembering.text}
          sessionId={null}
          origin={`handoff:${remembering.provider}`}
          onClose={() => setRemembering(null)}
        />
      )}
    </div>
  );
}
