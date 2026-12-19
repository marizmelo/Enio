import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUp, AudioLines, Ear, Loader2, Mic, MicOff, Square, Video, VideoOff, Volume2, VolumeX } from "lucide-react";
import { TipButton } from "@/components/TipButton";
import { Textarea } from "@/components/ui/textarea";
import { AttachMenu } from "@/components/AttachMenu";
import { ProjectFilesDialog } from "@/components/ProjectFilesDialog";
import { SlashPalette } from "@/components/SlashPalette";
import { AttachmentChips } from "@/components/AttachmentChips";
import { startRecording, transcribe } from "@/lib/dictation";
import { stopSpeaking } from "@/lib/speech";
import { MentionPalette } from "@/components/MentionPalette";
import {
  appendMention,
  applySlash,
  attachedFiles,
  completeMention,
  mentionQuery,
  removeMention,
  slashQuery,
} from "@/lib/capabilities";
import { hasBridge } from "@/lib/host";
import { CameraView, useCamera } from "@/components/CameraView";
import { canOpenCamera, closeCamera, openCamera } from "@/lib/camera";

/**
 * Input row. Enter sends, shift-Enter inserts a newline -- and the send button
 * stays reachable because a virtual keyboard has no reliable modifier.
 */
export const Composer = forwardRef(function Composer({
  value,
  onChange,
  onSend,
  onStop,
  disabled,
  streaming,
  // As many messages are waiting as may: the next is kept in the box.
  queueFull = false,
  capabilities = {},
  sessionFiles = [],
  conversationId = null,
  onAttached = () => {},
  conversationAttachments = [],
  placeholder = "Message Enio…",
  onAttachStanding = () => {},
  onManageConnections = () => {},
  speakReplies = false,
  onToggleSpeak = () => {},
  speaking = false,
  onStopSpeaking = () => {},
  voiceState = null,
  voiceInAvatar = false,
  // The conversation's state is being drawn on the face: not here as well.
  voiceOnFace = false,
  voiceDead = false,
  onDictating = () => {},
  onToggleVoice = () => {},
  onVoiceInterrupt = () => {},
  onInstallVoice = null,
}, handle) {
  const ref = useRef(null);
  // The mic before voice is installed: null (idle) | "installing" | "failed".
  const [voiceSetup, setVoiceSetup] = useState(null);
  // Waiting for the wake word is an open microphone and not a conversation:
  // the speaker, the dictation mic and the message box are all the person's
  // to use as they were. Only a conversation takes them over.
  const armed = voiceState === "armed";
  // The camera (lib/camera.js): a person's switch, here because this is
  // where a message is sent from and a picture rides on each one.
  const camera = useCamera();
  const inVoice = !!voiceState && !armed;

  // Grow with the content up to a ceiling, then scroll inside the box.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  // Take the keyboard when the box becomes usable and after each answer,
  // but only when nothing else holds it. The box used to be switched off
  // for the length of a reply and lost the caret, so every turn ended with
  // it nowhere. It stays on now (a message sent meanwhile waits its turn),
  // and a reply that ends while somebody types in the terminal or a form
  // must not pull the keyboard out from under them.
  useEffect(() => {
    if (streaming || disabled) return;
    const held = document.activeElement;
    if (!held || held === document.body) ref.current?.focus();
  }, [streaming, disabled]);

  const [recording, setRecording] = useState(false);
  // Said to the window, which mutes the wake word for as long: what is
  // dictated is for the message box, "Enio" at its start included.
  useEffect(() => {
    onDictating(recording);
    return () => onDictating(false);
  }, [recording]);
  // The project file browser. A modal rather than a submenu: an attached
  // folder can hold hundreds of files, which a menu can only truncate.
  const [projectFilesOpen, setProjectFilesOpen] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const recorderRef = useRef(null);

  // Available while dictating too, even before any text has arrived: pressing
  // it is how you finish a sentence, so requiring text first would mean
  // stopping the recording just to enable the button that stops the recording.
  // While a reply is being written a message can still be sent: it waits
  // its turn (lib/message-queue.js). Dictation is the one thing that does
  // not start then, so only typed text counts.
  const canSend = streaming
    ? !disabled && !queueFull && value.trim().length > 0
    : !disabled && (recording || transcribing || value.trim().length > 0);

  // Files attached during this session. capabilities.files is fetched once at
  // startup, so anything pasted or picked since then is not in it -- without
  // this, a file attached a second ago is not recognised as a file and gets no
  // chip. Still only a *known* name becomes a chip: "@researcher" is an agent
  // and "@notafile" is ordinary text the server will leave alone.
  const known = useMemo(
    () => [
      ...new Set([
        ...(capabilities.files ?? []),
        // Attachments are listed apart from workspace files so they stay out
        // of the file menu, but a mention naming one still has to become a
        // chip -- otherwise reopening a conversation shows its attachments as
        // plain text.
        ...(capabilities.attachments ?? []),
        ...sessionFiles,
      ]),
    ],
    [capabilities.files, capabilities.attachments, sessionFiles],
  );
  const attached = attachedFiles(value, known);

  // The palette is a hint list, not a focus trap: the caret stays in the
  // textarea the whole time, so cmdk never receives a keystroke and its own
  // arrow-key navigation would be dead. Enter takes the top match instead,
  // which is what the list is showing anyway.
  const slash = slashQuery(value);
  const slashMatches =
    slash === null
      ? []
      : (capabilities.skills ?? []).filter((s) =>
          s.name.toLowerCase().startsWith(slash),
        );

  // Agents lead the @ palette. They are the smallest set and the one a user
  // reaches for deliberately -- files are usually picked from the menu, where
  // there is room to show a long path.
  const at = mentionQuery(value);
  const mentionGroups = [];
  if (at !== null) {
    const agents = (capabilities.agents ?? [])
      .filter((a) => a.name.toLowerCase().startsWith(at))
      .map((a) => ({ token: a.name, hint: a.description }));
    const servers = (capabilities.servers ?? [])
      .filter((s) => s.toLowerCase().startsWith(at))
      .map((s) => ({ token: s, hint: "MCP connection" }));
    const files = (capabilities.files ?? [])
      .filter((f) => f.toLowerCase().startsWith(at))
      .slice(0, 8)
      .map((f) => ({ token: f, hint: null }));

    if (agents.length) mentionGroups.push({ heading: "Agents", items: agents });
    if (servers.length) mentionGroups.push({ heading: "Connections", items: servers });
    if (files.length) mentionGroups.push({ heading: "Files", items: files });
  }
  const firstMention = mentionGroups[0]?.items[0]?.token ?? null;

  const insertMention = (token) => {
    onChange(appendMention(value, token));
    ref.current?.focus();
  };

  const insertSkill = (name) => {
    onChange(applySlash(value, name));
    ref.current?.focus();
  };

  // Replaces the half-typed "@wor" rather than appending, which is what the
  // menu does — the menu has nothing half-typed to replace.
  const pickMention = (token) => {
    onChange(completeMention(value, token));
    ref.current?.focus();
  };

  // Everything below funnels into the same place: a file the agent can read is
  // a file inside the workspace, so anything from outside is copied in and then
  // referenced by name. The mention is the only thing the server ever sees.
  const attachAll = (names) => {
    let next = value;
    for (const name of names) next = appendMention(next, name);
    onAttached(names);
    onChange(next);
    ref.current?.focus();
  };

  // Recording and transcribing are separate waits: one ends when the speaker
  // says so, the other when whisper finishes. Separate state so the button can
  // say which is happening.
  // What was already in the box when dictation started. Every interim pass
  // rewrites the dictated part, so the typed part has to be held separately or
  // it gets overwritten by the first partial.
  const baseTextRef = useRef("");
  const partialBusyRef = useRef(false);

  /** Stop, transcribe once more, and return the finished text. */
  const finishDictation = async () => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    if (!recorder) return null;

    setTranscribing(true);
    try {
      const text = (await transcribe(await recorder.stop())).trim();
      const base = baseTextRef.current;
      return text ? (base ? `${base.replace(/\s+$/, "")} ${text}` : text) : base;
    } catch (err) {
      console.error("dictation failed:", err);
      return baseTextRef.current || null;
    } finally {
      setTranscribing(false);
    }
  };

  // Interim passes while recording. Whisper is not a streaming recogniser, so
  // each pass re-transcribes everything said so far -- which is why the text
  // can revise itself mid-sentence rather than only extending. Skipped while a
  // pass is already in flight, because they take longer than the interval as
  // the clip grows and would otherwise queue up behind each other.
  useEffect(() => {
    if (!recording) return undefined;

    const id = setInterval(async () => {
      const recorder = recorderRef.current;
      if (!recorder || partialBusyRef.current) return;

      partialBusyRef.current = true;
      try {
        const text = (await transcribe(recorder.snapshot(), { fast: true })).trim();
        // Checked again after the await: the recording may have been stopped
        // while this was in flight, and overwriting the final text with a
        // stale partial would undo it.
        if (text && recorderRef.current) {
          const base = baseTextRef.current;
          onChange(base ? `${base.replace(/\s+$/, "")} ${text}` : text);
        }
      } catch {
        // A failed partial is not worth surfacing; the final pass still runs.
      } finally {
        partialBusyRef.current = false;
      }
    }, 900);

    return () => clearInterval(id);
  }, [recording, onChange]);

  const toggleDictation = async () => {
    if (recording) {
      const text = await finishDictation();
      if (text !== null) onChange(text);
      ref.current?.focus();
      return;
    }

    try {
      // Talking over the answer is the one thing pressing the microphone
      // clearly does not mean. Cut it off before the mic opens, so the reply
      // being read aloud does not end up in the recording either.
      stopSpeaking();
      baseTextRef.current = value;
      recorderRef.current = await startRecording();
      setRecording(true);
    } catch (err) {
      // Denied, or no microphone. The OS prompt has already said everything
      // there is to say.
      console.error("microphone unavailable:", err);
    }
  };

  /**
   * Send, finishing dictation first if it is running.
   *
   * So the send button works mid-sentence: stop talking and press it, or press
   * it while still talking, and the last words still make it into the message
   * rather than being cut off at whatever the most recent partial happened to
   * catch.
   */
  const submit = async () => {
    if (recording || transcribing) {
      const text = await finishDictation();
      if (text?.trim()) {
        onChange(text);
        onSend(text);
      }
      return;
    }
    onSend();
  };

  useImperativeHandle(handle, () => ({
    startDictation: () => {
      if (!recording && !transcribing) toggleDictation();
    },
    // The launcher prefills and hands the caret over; typing continues the
    // template rather than starting over.
    focus: () => ref.current?.focus(),
  }));

  const pickFiles = async () => {
    // The project's attached roots go with the request so a file already
    // inside one comes back as its alias path rather than a copy.
    const roots = capabilities.project?.attachments ?? [];
    const names = (await window.maple?.pickFiles(conversationId, roots)) ?? [];
    if (names.length > 0) attachAll(names);
  };

  /** Image bytes with no path: a paste, or a drag from a browser. */
  const saveImageBlob = async (file) => {
    const buffer = await file.arrayBuffer();
    let binary = "";
    const bytes = new Uint8Array(buffer);
    // Chunked because String.fromCharCode(...bytes) blows the argument limit on
    // anything larger than a small icon.
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return window.maple?.saveImage(file.name || "pasted.png", btoa(binary), conversationId);
  };

  const handlePaste = async (e) => {
    const images = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    e.preventDefault();
    const names = (await Promise.all(images.map(saveImageBlob))).filter(Boolean);
    if (names.length > 0) attachAll(names);
  };

  const handleDrop = async (e) => {
    const dropped = [...e.dataTransfer.files];
    if (dropped.length === 0) return;
    e.preventDefault();
    // A dragged file has a real path; only pasted bytes need the base64 route.
    const paths = dropped.map((f) => window.maple?.filePath?.(f) ?? null);
    const names = [];
    for (let i = 0; i < dropped.length; i++) {
      names.push(
        paths[i]
          ? await window.maple?.importFile(paths[i], conversationId)
          : await saveImageBlob(dropped[i]),
      );
    }
    const usable = names.filter(Boolean);
    if (usable.length > 0) attachAll(usable);
  };

  return (
    <footer className="relative flex shrink-0 items-end gap-2 border-t p-3">
      {/* The self-view: on screen for as long as the camera is open. */}
      <CameraView />

      {attached.length > 0 && slashMatches.length === 0 && mentionGroups.length === 0 && (
        <AttachmentChips
          names={attached}
          onRemove={(name) => {
            onChange(removeMention(value, name));
            ref.current?.focus();
          }}
        />
      )}

      {slashMatches.length > 0 && (
        <SlashPalette matches={slashMatches} onPick={insertSkill} />
      )}

      {slashMatches.length === 0 && mentionGroups.length > 0 && (
        <MentionPalette groups={mentionGroups} onPick={pickMention} />
      )}

      <ProjectFilesDialog
        open={projectFilesOpen}
        onOpenChange={setProjectFilesOpen}
        project={capabilities.project}
        files={capabilities.files ?? []}
        onPick={(path) => attachAll([path])}
      />

      <AttachMenu
        capabilities={capabilities}
        onInsertMention={insertMention}
        onInsertSkill={insertSkill}
        conversationAttachments={conversationAttachments}
          onAttachStanding={onAttachStanding}
          onManageConnections={onManageConnections}
          onPickFiles={hasBridge() ? pickFiles : undefined}
        onBrowseProject={() => setProjectFilesOpen(true)}
        disabled={disabled || streaming}
      />

      <Textarea
        ref={ref}
        rows={1}
        value={value}
        placeholder={streaming ? "Message Enio: it is sent when this reply is done" : placeholder}
        className="max-h-[200px] min-h-[40px] resize-none"
        onPaste={handlePaste}
        onDrop={handleDrop}
        onDragOver={(e) => e.preventDefault()}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // While the palette is open the arrow keys and Enter belong to it,
          // not to the box -- otherwise Enter sends "/comm" as a message
          // instead of picking the skill it is clearly the prefix of.
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (slashMatches.length > 0) {
              insertSkill(slashMatches[0].name);
              return;
            }
            if (firstMention) {
              pickMention(firstMention);
              return;
            }
            if (canSend) submit();
          }
        }}
      />

      {/* The camera. Offered only where the agent can read a picture and
          this window can open a camera: a paired phone's window is told
          neither (fromAfar). Off at every launch; the press is the consent,
          and the self-view above is what says it is on. */}
      {capabilities.camera && canOpenCamera() && (
        <TipButton
          tip={
            camera.on
              ? "Turn the camera off"
              : camera.error
                ? camera.error
                : capabilities.camera.model
                  ? "Turn the camera on: Enio sees a picture from it with each message you send"
                  : "Turn the camera on: with no vision model installed, Enio reads only text held up to it"
          }
          onClick={() => (camera.on || camera.opening ? closeCamera() : openCamera())}
          disabled={disabled}
          aria-pressed={camera.on}
          data-testid="camera-toggle"
          className={camera.on ? "text-primary" : camera.error ? "text-destructive" : "text-muted-foreground"}
        >
          {camera.opening ? <Loader2 className="size-4 animate-spin" /> : camera.on ? <Video className="size-4" /> : <VideoOff className="size-4" />}
        </TipButton>
      )}

      {/* While something is being read this is the stop button, wherever the
          reading started: the one under a message disappears with the hover
          that showed it, and a long answer outlives that hover. Stopping does
          not switch read-aloud off; the next reply still speaks. */}
      <TipButton
        tip={
          inVoice
            ? "Voice conversation is using the speaker"
            : speaking
              ? "Stop reading (Esc)"
              : speakReplies
                ? "Stop reading replies aloud"
                : "Read replies aloud"
        }
        onClick={speaking && !inVoice ? onStopSpeaking : onToggleSpeak}
        disabled={inVoice}
        className={speaking || speakReplies ? "text-foreground" : "text-muted-foreground"}
      >
        {speaking && !inVoice ? (
          <Square className="size-4" />
        ) : speakReplies ? (
          <Volume2 className="size-4" />
        ) : (
          <VolumeX className="size-4" />
        )}
      </TipButton>

      {/* Voice conversation: one control, two meanings, disambiguated by the
          state it displays. During speaking/thinking/transcribing a click
          INTERRUPTS (cuts speech, aborts the turn, back to listening);
          during listening/held it EXITS the mode. Visible while streaming —
          barging in is precisely a mid-turn act. Needs both halves of the
          voice stack: something to hear with and something to speak with.
          Only when there is no face: with one, this control lives on it
          (AvatarTalk), and this row is the prompt's alone — a mic that
          dictates into the box and a button that sends it. Two microphone
          icons side by side that meant different things was the confusion. */}
      {/* Waiting for the wake word. Drawn wherever the face is not drawing
          it, face available or not: the microphone is open, and something
          on screen has to say so for as long as it is. A press is the wake
          word; the switch that closes the microphone is in Settings. */}
      {armed && !voiceOnFace && (
        <button
          type="button"
          onClick={onToggleVoice}
          title={
            voiceDead
              ? "The microphone is open but no sound is reaching Enio"
              : 'Listening for "Hey Enio" · click to talk now · turn off in Settings'
          }
          className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs ${
            voiceDead ? "border-destructive/50 text-destructive" : "text-muted-foreground hover:bg-muted"
          }`}
        >
          {voiceDead ? <MicOff className="size-3" /> : <Ear className="size-3" />}
          {voiceDead ? "no sound" : "Hey Enio"}
        </button>
      )}

      {capabilities.voice?.transcription && capabilities.voice?.speech && !armed && (!voiceInAvatar || (inVoice && !voiceOnFace)) && (
        inVoice ? (
          <button
            type="button"
            onClick={
              voiceState === "listening" || voiceState === "held"
                ? onToggleVoice
                : onVoiceInterrupt
            }
            title="Click to interrupt · click while listening to exit"
            className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs ${
              voiceState === "listening"
                ? "border-primary/50 text-primary"
                : "bg-muted text-foreground"
            }`}
          >
            {voiceState === "listening" && (
              <span className="relative flex size-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
            )}
            {voiceState === "thinking" && <Loader2 className="size-3 animate-spin" />}
            {voiceState === "speaking" && <AudioLines className="size-3 animate-pulse" />}
            {voiceState === "transcribing" && <Loader2 className="size-3 animate-spin" />}
            {voiceState === "held" ? "paused" : `${voiceState}…`}
          </button>
        ) : (
          <TipButton
            tip="Voice conversation — talk, and enio answers aloud"
            onClick={onToggleVoice}
            className="text-muted-foreground"
          >
            <AudioLines className="size-4" />
          </TipButton>
        )
      )}

      {capabilities.voice?.transcription && !streaming && !inVoice && (
        <TipButton
          tip={recording ? "Stop and transcribe" : "Dictate"}
          variant={recording ? "destructive" : "ghost"}
          onClick={toggleDictation}
          disabled={disabled || transcribing}
        >
          {transcribing ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Mic className="size-4" />
          )}
        </TipButton>
      )}

      {/* Voice before it is installed: the mic stays visible with a setup
          meaning instead of vanishing — a hidden control reads as "enio has
          no voice", and nothing on screen said one install away. The click
          IS the consent: the tip names the cost, and the app runs the voice
          add-on behind it. On success the capabilities refetch upstream
          swaps this button for the real controls. */}
      {!capabilities.voice?.transcription && !streaming && onInstallVoice && (
        <TipButton
          tip={
            voiceSetup === "installing"
              ? "Setting up voice input…"
              : voiceSetup === "failed"
                ? "Voice setup failed — check the terminal that launched enio, or run: enio addons add voice"
                : "Voice input — click to set up (one-time; the speech model downloads on first use)"
          }
          onClick={async () => {
            if (voiceSetup === "installing") return;
            setVoiceSetup("installing");
            const ok = await onInstallVoice();
            setVoiceSetup(ok ? null : "failed");
          }}
          disabled={disabled}
          className={voiceSetup === "failed" ? "text-destructive" : "text-muted-foreground opacity-60"}
        >
          {voiceSetup === "installing" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Mic className="size-4" />
          )}
        </TipButton>
      )}

      {streaming ? (
        <>
          {value.trim().length > 0 && (
            <TipButton
              tip={queueFull ? "Ten messages are waiting already" : "Send when this reply is done"}
              variant="default"
              onClick={submit}
              disabled={!canSend}
              data-testid="queue-send"
            >
              <ArrowUp className="size-4" />
            </TipButton>
          )}
          <TipButton tip="Stop generating" variant="secondary" onClick={onStop}>
            <Square className="size-4" />
          </TipButton>
        </>
      ) : (
        <TipButton tip="Send" variant="default" onClick={submit} disabled={!canSend}>
          <ArrowUp className="size-4" />
        </TipButton>
      )}
    </footer>
  );
});
