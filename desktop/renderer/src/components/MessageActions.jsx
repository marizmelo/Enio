import { useState } from "react";
import { ArrowUpRight, Brain, Check, Copy, Cpu, Globe, GraduationCap, ListTree, Plus, Square, ThumbsUp, Volume2 } from "lucide-react";
import { TipButton } from "@/components/TipButton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { speakAll, stopSpeaking } from "@/lib/speech";
import { copyText } from "@/lib/outside";

/**
 * What to do with an answer once it has arrived.
 *
 * Under the message rather than beside it: these act on a finished reply, and
 * putting them inline would put them in the way of reading it.
 */
export function MessageActions({ content, canSpeak = true, onAskBigger, askable = [], onAskCloud, onCloudSetup, installed = [], onAskLocal, gap = false, upgrade, onTryUpgrade, onRemember, remembering = false, onGoodAnswer, onTeach, teaching = false, onSteps, stepsOpen = false }) {
  const [copied, setCopied] = useState(false);
  const [playing, setPlaying] = useState(false);
  // The menu is drawn whenever a cloud model could be asked or set up: it
  // lists the ones that hold a key, and its last cloud line opens the place
  // a key is saved, so with one set up (or none) the way to another is here.
  const local = onAskLocal ? installed : [];
  const asks = Boolean(onAskCloud) && (askable.length > 0 || local.length > 0 || Boolean(onCloudSetup));

  const copy = async () => {
    try {
      await copyText(content);
      setCopied(true);
      // Reverts on its own: a tick that stays forever stops meaning "just now".
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* Clipboard refused. Nothing useful to say about it. */
    }
  };

  return (
    <div className="flex items-center gap-1 opacity-60 transition-opacity hover:opacity-100">
      <TipButton tip={copied ? "Copied" : "Copy"} className="size-7" onClick={copy}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </TipButton>
      {/* A speaker, not a microphone. Under an answer the obvious question is
          "read this to me", and a mic here read as "talk to it" -- which is
          what the composer's button is already for. */}
      {canSpeak && (
      <TipButton
        tip={playing ? "Stop" : "Read aloud"}
        className="size-7"
        onClick={async () => {
          if (playing) {
            stopSpeaking();
            setPlaying(false);
            return;
          }
          setPlaying(true);
          try {
            await speakAll(content);
          } finally {
            // In a finally because speak() can resolve early -- if a drain is
            // already running the new text is queued and returns at once, and
            // without this the button would sit on "Stop" forever with nothing
            // left to stop.
            setPlaying(false);
          }
        }}
      >
        {playing ? <Square className="size-3.5" /> : <Volume2 className="size-3.5" />}
      </TipButton>
      )}
      {/* The opposite of the escape hatch: an answer worth keeping. Memory
          otherwise fills only with what the model decided mattered, and it
          decided `sky PREFERS being blue` once; a person pressing this is
          the better signal. Distilled and previewed before anything lands. */}
      {/* "More like this": saves question and answer as a worked example,
          injected into future prompts when a similar question arrives. The
          CLI's /good has done this for months; the desktop, where most
          answers happen, had no way to say it. Distinct from Remember,
          which keeps FACTS -- this keeps a SHAPE of answer. */}
      {onGoodAnswer && (
        <GoodAnswerButton onGoodAnswer={onGoodAnswer} />
      )}
      {onRemember && (
        <TipButton
          tip={remembering ? "Choosing what to keep…" : "Remember this — add to memory"}
          className={`size-7 ${remembering ? "text-emerald-600" : ""}`}
          onClick={onRemember}
        >
          <Brain className="size-3.5" />
        </TipButton>
      )}
      {/* The opposite of Good answer, and not the escape hatch beside it.
          The arrow gets this question answered by something bigger; this
          asks what Enio should have done, and whether the miss was the
          model's or Enio's, so that the next one like it goes better. */}
      {onTeach && (
        <TipButton
          tip={teaching ? "Teaching…" : "Not right — ask a bigger model what should have happened"}
          className={`size-7 ${teaching ? "text-sky-600" : ""}`}
          onClick={onTeach}
        >
          <GraduationCap className="size-3.5" />
        </TipButton>
      )}
      {/* What the turn did, step by step. Beside Teach because it is the
          question before it: what happened, then what should have. */}
      {onSteps && (
        <TipButton
          tip={stepsOpen ? "Hide the steps" : "How this reply was made: each step, what it was asked and what came back"}
          className={`size-7 ${stepsOpen ? "text-sky-600" : ""}`}
          onClick={onSteps}
        >
          <ListTree className="size-3.5" />
        </TipButton>
      )}
      {/* The escape hatch for a disappointing answer. On every reply, not
          just failures, because "not what I wanted" is the user's judgement
          -- the one call the local model must never make about itself.

          Two escalations exist and they differ in the fact that matters
          most, privacy direction -- so when this machine can genuinely run
          something bigger (the server computed that, not a guess) the arrow
          opens a choice. When it cannot, the item is withheld rather than
          greyed and the arrow goes straight to the cloud handoff. */}
      {/* After a gap — the harness said nothing in memory, files or the
          web was behind this answer — the escape hatch says so, and is the
          one button on the row that is not dimmed. Same action; the
          pre-filled handoff prompt already carries the question. */}
      {/* With a cloud model set up, the arrow asks it: this request again,
          answered by that model in this conversation, for this one turn.
          Each item names who is asked and what leaves, because the press
          on it is the send. Writing the task up as a file is still there
          under it, for an AI that has no key here. */}
      {asks && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className={`size-7 ${gap ? "text-amber-700 opacity-100 dark:text-amber-400" : ""}`}
              title="Ask a cloud model"
              data-testid="ask-cloud"
            >
              <ArrowUpRight className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-w-80">
            {askable.map((p) => (
              <DropdownMenuItem key={p.id} onSelect={() => onAskCloud(p)} data-testid={`ask-cloud-${p.id}`}>
                <Globe className="size-3.5" />
                <span className="flex flex-col">
                  <span>
                    Ask {p.name}
                    {p.model ? ` (${p.model})` : ""}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Sends this conversation and what its tools read to {p.name}, for this one reply. What it does here
                    still waits for you.
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
            {/* An AI the person has installed and is signed in to (Claude
                Code). It has no key here and cannot be handed Enio's tools,
                so it is sent the conversation as a file and its answer
                comes back as one. */}
            {local.map((a) => (
              <DropdownMenuItem key={a.id} onSelect={() => onAskLocal(a)} data-testid={`ask-local-${a.id}`}>
                <Cpu className="size-3.5" />
                <span className="flex flex-col">
                  <span>Ask {a.name}, installed here</span>
                  <span className="text-[11px] text-muted-foreground">
                    Sends this conversation, written up as a file, to {a.name} through its app on this computer. It
                    answers; it cannot do anything here.
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
            {askable.length === 0 && local.length === 0 && (
              <div className="px-2 py-1.5 text-[11px] text-muted-foreground" data-testid="ask-cloud-none">
                No cloud model is set up yet.
              </div>
            )}
            {onCloudSetup && (
              <DropdownMenuItem onSelect={onCloudSetup} data-testid="ask-cloud-setup">
                <Plus className="size-3.5" />
                <span className="flex flex-col">
                  <span>{askable.length === 0 && local.length === 0 ? "Set up a cloud model…" : "Add another cloud model…"}</span>
                  <span className="text-[11px] text-muted-foreground">opens Connections, AI Models</span>
                </span>
              </DropdownMenuItem>
            )}
            {(askable.length > 0 || onCloudSetup) && (onAskBigger || (upgrade && onTryUpgrade)) && <DropdownMenuSeparator />}
            {onAskBigger && (
              <DropdownMenuItem onSelect={onAskBigger}>
                <Globe className="size-3.5" />
                <span className="flex flex-col">
                  <span>{askable.length === 0 ? "Write it up as a file" : "Write it up as a file instead"}</span>
                  <span className="text-[11px] text-muted-foreground">nothing leaves until you send or paste it</span>
                </span>
              </DropdownMenuItem>
            )}
            {upgrade && onTryUpgrade && (
              <DropdownMenuItem onSelect={onTryUpgrade}>
                <Cpu className="size-3.5" />
                <span className="flex flex-col">
                  <span>Try {upgrade.label} locally</span>
                  <span className="text-[11px] text-muted-foreground">stays private</span>
                </span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {!asks && onAskBigger && !(upgrade && onTryUpgrade) && (
        <TipButton
          tip={gap ? "Nothing in memory covered this — ask a bigger model" : "Ask a bigger model — package this for a cloud AI"}
          className={`size-7 ${gap ? "text-amber-700 opacity-100 dark:text-amber-400" : ""}`}
          onClick={onAskBigger}
        >
          <ArrowUpRight className="size-3.5" />
        </TipButton>
      )}
      {!asks && onAskBigger && upgrade && onTryUpgrade && (
        <DropdownMenu>
          {/* A plain Button, not TipButton: the tooltip's root would swallow
              the slotted trigger props and the menu would never open. */}
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="ghost" className="size-7" title="Ask a bigger model">
              <ArrowUpRight className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem onSelect={onAskBigger}>
              <Globe className="size-3.5" />
              <span className="flex flex-col">
                <span>Package for a cloud AI</span>
                <span className="text-[11px] text-muted-foreground">
                  most capable — nothing leaves until you paste it
                </span>
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onTryUpgrade}>
              <Cpu className="size-3.5" />
              <span className="flex flex-col">
                <span>Try {upgrade.label} locally</span>
                <span className="text-[11px] text-muted-foreground">
                  {upgrade.tokensPerSecond
                    ? `~${upgrade.tokensPerSecond} tok/s on this machine — stays private`
                    : "stays private"}
                </span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

function GoodAnswerButton({ onGoodAnswer }) {
  const [state, setState] = useState("idle"); // idle | saving | saved
  return (
    <TipButton
      tip={state === "saved" ? "Saved as an example" : "Good answer — save as an example to imitate"}
      className={`size-7 ${state === "saved" ? "text-emerald-600" : ""}`}
      onClick={async () => {
        if (state !== "idle") return;
        setState("saving");
        try {
          await onGoodAnswer();
          setState("saved");
        } catch {
          setState("idle");
        }
      }}
    >
      {state === "saved" ? <Check className="size-3.5" /> : <ThumbsUp className="size-3.5" />}
    </TipButton>
  );
}
