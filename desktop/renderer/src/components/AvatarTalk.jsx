import { useEffect, useRef } from "react";
import { AudioLines, Check, ChevronDown, Ear, Loader2, Mic, MicOff, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { meterHeight, onVoiceLevel } from "@/lib/voice-meter";

/**
 * Talking to the face, from the face.
 *
 * This control used to sit in the message box between the speaker and the
 * dictation mic: three small icons in a row, two of which open the
 * microphone and mean different things. Dictating a prompt and holding a
 * conversation are not the same act — one fills the box for you to send,
 * the other is hands-off — and the conversation is with the face, so its
 * control lives on the face.
 *
 * Two buttons where the old one had a single button with two meanings: the
 * state pill interrupts (cuts speech, aborts the turn, goes back to
 * listening), and End leaves the mode. One control that exits or interrupts
 * depending on what it happens to say was learnable; it was not obvious.
 *
 * While listening, the pill shows the room's level. A mode that says
 * "listening…" and gives no sign of hearing is indistinguishable from one
 * that hears nothing — which is exactly what an open-but-silent microphone
 * looks like, and that case gets its own sentence.
 *
 * Under the button, while no conversation is open, is how the face is
 * talked to: it waits for the phrase, or it waits for a press. That is the
 * wake word's switch, put where its effect is seen. It was in Settings
 * alone, and the owner asked for it here: which of the two the face is
 * doing is the first thing anyone talking to it has to know.
 *
 * On the thumbnail there is no room for a second row: two unlabelled icons
 * under the button covered the chin and said nothing about which was which.
 * There the choice is a menu off the button's own end, where each way has
 * its name and a line saying what it does to the microphone.
 */
const MODES = [
  {
    id: "wake",
    label: "Wake word",
    Icon: Ear,
    does: 'Say "Hello Enio". The microphone stays open.',
    title: 'Wake word: the microphone stays open and Enio answers when you say "Hello Enio"',
  },
  {
    id: "talk",
    label: "Manual",
    Icon: Mic,
    does: "Press Talk. The microphone is closed until then.",
    title: "Manual: the microphone is closed until you press Talk",
  },
];

export function AvatarTalk({ voice, compact = false }) {
  const bars = useRef([]);
  const listening = voice?.state === "listening";

  useEffect(() => {
    if (!listening) return undefined;
    // Three bars off one level, each a little behind the last, so it reads
    // as a voice and not as a progress bar.
    const recent = [0, 0, 0];
    return onVoiceLevel((rms) => {
      recent.unshift(meterHeight(rms));
      recent.length = 3;
      recent.forEach((h, i) => {
        const el = bars.current[i];
        if (el) el.style.transform = `scaleY(${Math.max(0.12, h)})`;
      });
    });
  }, [listening]);

  if (!voice) return null;
  if (!voice.available) {
    return (
      <p className="pointer-events-none absolute inset-x-0 bottom-1 px-2 text-center text-[10px] text-muted-foreground">
        Set up voice from the mic in the message box to talk
      </p>
    );
  }

  const { state } = voice;
  const base =
    "pointer-events-auto flex items-center gap-1.5 rounded-full border bg-background/90 shadow-sm backdrop-blur transition-colors";

  // Waiting for the wake word looks like the conversation not having begun,
  // because it has not: the same button, which is now also the wake word
  // pressed. What differs is that the microphone is open, so it says so.
  if (!state || state === "armed") {
    const armed = state === "armed";
    const split = compact && !!voice.mode;
    const talk = (
      <button
        type="button"
        onClick={voice.onToggle}
        title={
          armed
            ? voice.dead
              ? "The microphone is open but no sound is reaching Enio"
              : 'Listening for "Hello Enio", "Hey Enio" or "Enio". Say it, or press to talk now.'
            : "Talk with Enio: speak, and it answers aloud"
        }
        className={cn(
          base,
          "hover:bg-muted",
          compact ? "h-7 px-2.5 text-[11px]" : "h-9 px-4 text-sm",
          split && "rounded-r-none border-r-0 pr-2",
          armed && voice.dead && "border-destructive/50 text-destructive",
        )}
      >
        {armed && voice.dead ? (
          <MicOff className={compact ? "size-3" : "size-4"} />
        ) : armed ? (
          <Ear className={compact ? "size-3" : "size-4"} />
        ) : (
          <Mic className={compact ? "size-3" : "size-4"} />
        )}
        {armed ? (voice.dead ? "no sound" : compact ? "Hello Enio" : 'Say "Hello Enio"') : "Talk"}
      </button>
    );
    if (split) {
      return (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex items-stretch justify-center">
          {talk}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="How to start talking"
                title="How to start talking: wake word or manual"
                className={cn(
                  base,
                  "h-7 justify-center rounded-l-none px-1.5 text-muted-foreground hover:bg-muted hover:text-foreground",
                  armed && voice.dead && "border-destructive/50",
                )}
              >
                <ChevronDown className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuLabel>How to start talking</DropdownMenuLabel>
              {MODES.map(({ id, label, does }) => (
                <DropdownMenuItem
                  key={id}
                  role="menuitemradio"
                  aria-checked={voice.mode === id}
                  className="items-start"
                  onSelect={() => voice.mode !== id && voice.onMode(id)}
                >
                  <Check className={cn("mt-0.5", voice.mode !== id && "invisible")} />
                  <span className="flex flex-col">
                    {label}
                    <span className="text-xs text-muted-foreground">{does}</span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      );
    }
    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-2 flex flex-col items-center gap-1">
        {talk}
        {voice.mode && (
          <div
            role="radiogroup"
            aria-label="How to start talking"
            className="pointer-events-auto flex items-center rounded-full border bg-background/90 p-0.5 shadow-sm backdrop-blur"
          >
            {MODES.map(({ id, label, Icon, title }) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={voice.mode === id}
                title={title}
                onClick={() => voice.mode !== id && voice.onMode(id)}
                className={cn(
                  "flex h-6 items-center gap-1 rounded-full px-2.5 text-[11px] transition-colors",
                  voice.mode === id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon className="size-3" />
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const busy = state === "thinking" || state === "speaking" || state === "transcribing";
  const label =
    state === "listening"
      ? voice.dead
        ? "no sound"
        : "listening"
      : state === "held"
        ? "paused"
        : state;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 flex flex-col items-center gap-1 px-2">
      {voice.dead && state === "listening" && !compact && (
        <p className="pointer-events-auto rounded bg-background/90 px-2 py-1 text-center text-[11px] leading-snug text-destructive shadow-sm">
          The microphone is open but no sound is reaching Enio. Check the input device and its mute switch, and
          Microphone access for Enio in System Settings.
        </p>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={busy ? voice.onInterrupt : undefined}
          disabled={!busy}
          title={
            busy
              ? voice.stopByVoice
                ? 'Interrupt: stop this and listen again. Saying "stop" or pressing Esc does the same.'
                : "Interrupt: stop this and listen again. Esc does the same."
              : voice.dead
                ? "The microphone is open but silent"
                : "Listening: just speak"
          }
          className={cn(
            base,
            compact ? "h-7 px-2.5 text-[11px]" : "h-9 px-4 text-sm",
            state === "listening" && !voice.dead && "border-primary/50 text-primary",
            state === "listening" && voice.dead && "border-destructive/50 text-destructive",
            busy && "hover:bg-muted",
          )}
        >
          {state === "listening" && !voice.dead && (
            <span className="flex h-3.5 items-center gap-[2px]" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  ref={(el) => (bars.current[i] = el)}
                  className="h-full w-[3px] origin-center rounded-full bg-primary transition-transform duration-75"
                  style={{ transform: "scaleY(0.12)" }}
                />
              ))}
            </span>
          )}
          {state === "listening" && voice.dead && <MicOff className={compact ? "size-3" : "size-4"} />}
          {(state === "thinking" || state === "transcribing") && (
            <Loader2 className={cn("animate-spin", compact ? "size-3" : "size-4")} />
          )}
          {state === "speaking" && <AudioLines className={cn("animate-pulse", compact ? "size-3" : "size-4")} />}
          {state === "held" && <Mic className={cn("opacity-50", compact ? "size-3" : "size-4")} />}
          {label}
        </button>
        <button
          type="button"
          onClick={voice.onToggle}
          title="End the conversation"
          className={cn(base, "justify-center hover:bg-muted", compact ? "size-7" : "size-9")}
        >
          <X className={compact ? "size-3" : "size-4"} />
        </button>
      </div>
    </div>
  );
}
