import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Loader2, Maximize2, Minimize2, RotateCcw, ScanFace, X } from "lucide-react";
import { TipButton } from "@/components/TipButton";
import { cn } from "@/lib/utils";
import { clearSpeechSink, onSpeaking, setSpeechSink } from "@/lib/speech";
import { createAvatarSink } from "@/lib/avatar-sink";
import { createTalkingHead, disposeTalkingHead } from "@/lib/avatar-head";
import { loadAvatarModel } from "@/lib/avatar-assets";
import { createPhotoHead, loadPhotoFace } from "@/lib/avatar-photo";
import { PANEL_DEFAULT_ZOOM, atCap, isZoomed, keepFaceZoom, readFaceZoom, zoomAfterWheel, zoomShare } from "@/lib/face-zoom";
import { AvatarTalk } from "@/components/AvatarTalk";
import { AvatarFaces } from "@/components/AvatarFaces";

/**
 * Enio's face.
 *
 * A view, not a source of truth: the director in App decides what the face
 * does from the events the window already receives, and this component
 * carries the commands out on the head held in a ref. It is mounted outside
 * the message list on purpose -- every bubble re-renders per token, and a
 * WebGL scene must not.
 *
 * There are two kinds of head and a person picks which (the Faces menu):
 * the 3D one, a TalkingHead instance, and a photo face (lib/avatar-photo).
 * Both answer to the same few calls, so the director and the speech sink
 * are the same for either.
 *
 * While mounted, spoken sentences are routed through the head (see
 * speech.js), so the mouth and the sound share one clock. On unmount the
 * player falls back to its element; a sentence in flight is cut, the rest
 * of the reply is still said.
 *
 * Degrades to nothing: a model that fails to load, a GPU that refuses, a
 * route that 404s -- the words still arrive as text and audio, and a broken
 * face is worse than no face.
 *
 * A photo face in the panel can be zoomed: a wheel, or two fingers on a
 * trackpad, over the pane (lib/face-zoom). It is this window's and is kept
 * by face; the thumbnail is never zoomed by it, and the 3D head not at all.
 * Every face opens a little nearer than it is kept at, by the same amount.
 */
const VIEW = { pip: "head", panel: "upper" };

function gaze(head, target) {
  // eyesRotateX is the library's composite over eyesLookUp/eyesLookDown. A
  // fixed value wins over its own animations, which is why looking at the
  // camera or ahead must release it first.
  if (target === "up") head.setFixedValue("eyesRotateX", -0.35);
  else if (target === "down") head.setFixedValue("eyesRotateX", 0.4);
  else {
    head.setFixedValue("eyesRotateX", null);
    if (target === "camera") head.lookAtCamera(1000);
    else head.lookAhead(1000);
  }
}

export const AvatarPane = forwardRef(function AvatarPane(
  { mode = "pip", capability, director, speakReplies, voice = null, onExpand, onCollapse, onClose, onInstall, onFacesChanged, className },
  ref,
) {
  const nodeRef = useRef(null);
  const headRef = useRef(null);
  const sinkRef = useRef(null);
  const installed = Boolean(capability?.installed);
  const body = capability?.body ?? "M";
  // The photo face to show, when that is the kind picked. Its revision is
  // part of what it is: saved again in the builder, it is loaded again.
  const photoId = capability?.kind === "photo" ? (capability.photo?.id ?? null) : null;
  const photoRev = photoId ? capability.photo.rev : 0;
  const usable = installed || Boolean(photoId);
  const [phase, setPhase] = useState(usable ? "loading" : "setup");
  const [setup, setSetup] = useState(null); // null | "installing" | "failed"
  // The panel's zoom of a photo face, as the head holds it. Kept here only
  // so the way back to the size it opens at shows when there is one to take.
  const zoomable = Boolean(photoId) && mode === "panel";
  const [zoom, setZoom] = useState(PANEL_DEFAULT_ZOOM);
  const keepRef = useRef(0);
  const resetZoom = () => {
    const head = headRef.current;
    if (!zoomable || !head?.setZoom) return;
    // A write still waiting from the scroll before must not land after this one.
    clearTimeout(keepRef.current);
    keepRef.current = 0;
    setZoom(head.setZoom(PANEL_DEFAULT_ZOOM));
    keepFaceZoom(photoId, PANEL_DEFAULT_ZOOM);
  };

  const apply = (cmd) => {
    const head = headRef.current;
    if (!head) return;
    try {
      // A photo face carries commands out itself.
      if (head.apply) head.apply(cmd);
      else if (!head.armature) return;
      else if (cmd.cmd === "mood") head.setMood(cmd.mood);
      else if (cmd.cmd === "gesture") head.playGesture(cmd.name, 2);
      else if (cmd.cmd === "gaze") gaze(head, cmd.target);
      else if (cmd.cmd === "listening") {
        head.setValue("browInnerUp", cmd.on ? 0.25 : 0, 400);
        if (cmd.on) head.lookAtCamera(800);
      }
    } catch {
      // A face that cannot do one thing keeps doing the rest.
    }
  };
  useImperativeHandle(ref, () => ({ apply }));

  useEffect(() => {
    if (!nodeRef.current) return undefined;
    if (!usable) {
      // The face that was showing is gone (deleted, or the 3D head picked
      // with none set up): back to the card that offers one.
      setPhase("setup");
      return undefined;
    }
    let cancelled = false;
    setPhase("loading");
    setZoom(PANEL_DEFAULT_ZOOM);
    let head;
    try {
      head = photoId ? createPhotoHead(nodeRef.current, { compact: mode === "pip", zoom: zoomable ? readFaceZoom(photoId) : 1 }) : createTalkingHead(nodeRef.current, { view: VIEW[mode] ?? "head", rotate: mode === "panel" });
    } catch (err) {
      // No WebGL to draw on. The words still arrive.
      console.error("[avatar]", err);
      setPhase("error");
      return undefined;
    }
    headRef.current = head;
    (async () => {
      try {
        if (photoId) {
          const loaded = await loadPhotoFace(photoId, photoRev);
          if (cancelled) return;
          head.showFace(loaded);
          // What was remembered, as this face allows it today: its size may
          // have been changed in the builder since.
          if (zoomable) setZoom(head.zoom);
        } else {
          const { url } = await loadAvatarModel();
          // avatarIgnoreCamera: the library's "look at the camera" folds the
          // camera's own rotation and the pose chain into a head turn, which in
          // a small embedded canvas left the face yawed to one side. Looking
          // straight out of the canvas is looking at the person.
          await head.showAvatar({ url, body, avatarMood: "neutral", lipsyncLang: "en", avatarIgnoreCamera: true });
        }
        if (cancelled) return;
        head.start();
        const sink = createAvatarSink(head);
        sinkRef.current = sink;
        setSpeechSink(sink);
        for (const cmd of director?.snapshot?.() ?? []) apply(cmd);
        // Being shown is activity: without this a face asked for after
        // hours away would doze off on its first idle tick.
        for (const cmd of director?.handle?.({ type: "shown" }, Date.now()) ?? []) apply(cmd);
        setPhase("ready");
      } catch (err) {
        if (cancelled) return;
        console.error("[avatar]", err);
        setPhase("error");
      }
    })();
    // The render loop stops with the window hidden; speech keeps playing,
    // since the library paces it off audio events, not frames.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") head.stop();
      else head.start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // Only a visible face needs to doze off.
    const clock = setInterval(() => {
      for (const cmd of director?.tick?.(Date.now()) ?? []) apply(cmd);
    }, 15_000);
    // The person being here is activity: a pointer moving over the window,
    // a key, the window taking focus, the voice speaking. Without these the
    // idle clock counted only turns, and the face fell asleep in front of
    // someone who was reading its last answer. Pointer moves are frequent,
    // so they report at most once a second.
    let lastPresence = 0;
    const presence = () => {
      const now = Date.now();
      if (now - lastPresence < 1000) return;
      lastPresence = now;
      for (const cmd of director?.handle?.({ type: "activity" }, now) ?? []) apply(cmd);
    };
    window.addEventListener("pointermove", presence);
    window.addEventListener("pointerdown", presence);
    window.addEventListener("keydown", presence);
    window.addEventListener("focus", presence);
    const offSpeaking = onSpeaking((on) => {
      if (on) presence();
    });
    // On the pane and not the canvas, as the pointer is: the buttons drawn
    // over the face are part of it. Not passive, because the event is taken:
    // a pinch is a wheel with the control key down, and left alone it would
    // zoom the whole window. The zoom is written a moment after the last
    // event, not at each one of a scroll's sixty a second.
    const pane = nodeRef.current.parentElement;
    const wheeled = (e) => {
      if (!zoomable || !head.setZoom || !head.look) return;
      e.preventDefault();
      const next = head.setZoom(zoomAfterWheel(head.zoom, e, head.look));
      setZoom(next);
      clearTimeout(keepRef.current);
      keepRef.current = setTimeout(() => {
        keepRef.current = 0;
        keepFaceZoom(photoId, next);
      }, 250);
    };
    if (zoomable) pane?.addEventListener("wheel", wheeled, { passive: false });
    return () => {
      cancelled = true;
      clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", presence);
      window.removeEventListener("pointerdown", presence);
      window.removeEventListener("keydown", presence);
      window.removeEventListener("focus", presence);
      offSpeaking();
      pane?.removeEventListener("wheel", wheeled);
      if (keepRef.current) {
        clearTimeout(keepRef.current);
        keepRef.current = 0;
        keepFaceZoom(photoId, head.zoom);
      }
      if (sinkRef.current) {
        clearSpeechSink(sinkRef.current);
        sinkRef.current.dispose();
        sinkRef.current = null;
      }
      if (photoId) head.dispose();
      else disposeTalkingHead(head);
      headRef.current = null;
    };
    // apply reads refs only, and director is a stable ref-held object, so
    // neither is a dependency.
  }, [usable, body, mode, photoId, photoRev]);

  // Shown only by an agent that knows of photo faces.
  const faces = capability?.faces ? <AvatarFaces capability={capability} onChanged={onFacesChanged} /> : null;

  // A face that failed to load used to render nothing, on the reasoning
  // that a broken face is worse than no face. That still holds for the
  // face — but this window is now also where the conversation is started
  // and ended, and vanishing would take the only control for an open
  // microphone with it.
  if (phase === "error") {
    return (
      <div className={cn("group relative overflow-hidden rounded-lg border bg-background shadow-sm", className)}>
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground">
          <ScanFace className="size-6" />
          <p>The face could not load. You can still talk.</p>
        </div>
        <div className="absolute right-1 top-1 flex gap-0.5">
          {faces}
          {onClose && (
            <TipButton tip="Hide" className="size-6" onClick={onClose}>
              <X className="size-3" />
            </TipButton>
          )}
        </div>
        <AvatarTalk voice={voice} compact={mode === "pip"} />
      </div>
    );
  }

  return (
    <div className={cn("group relative overflow-hidden rounded-lg border bg-background shadow-sm", className)}>
      <div ref={nodeRef} className={cn("h-full w-full", phase !== "ready" && "invisible")} />
      {phase === "loading" && (
        <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
        </div>
      )}
      {phase === "setup" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground">
          <ScanFace className="size-6" />
          <p>Enio has no face yet.</p>
          {onInstall && (
            <button
              className={cn("rounded border px-2 py-1 hover:bg-muted", setup === "failed" && "text-destructive")}
              disabled={setup === "installing"}
              title="Downloads the default head once; or bring your own: enio avatar use <file.glb>"
              onClick={async () => {
                if (setup === "installing") return;
                setSetup("installing");
                const ok = await onInstall();
                setSetup(ok ? null : "failed");
              }}
            >
              {setup === "installing" ? "Setting up…" : setup === "failed" ? "Setup failed — see the dialog" : "Set up the default head"}
            </button>
          )}
          <p className="text-[10px]">or: enio avatar use &lt;file.glb&gt;</p>
          {capability?.faces && <p className="text-[10px]">or make one from a photo, in the Faces menu above</p>}
        </div>
      )}
      {/* Kept showing while its menu is open (focus is inside it then), and
          for a keyboard, which has no hover. */}
      <div className="absolute right-1 top-1 flex gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
        {faces}
        {zoomable && phase === "ready" && isZoomed(zoom) && (
          <TipButton tip={`Reset zoom (${Math.round(zoomShare(zoom) * 100)}%${atCap(zoom, headRef.current?.look) ? ", as far as it goes" : ""})`} className="size-6" onClick={resetZoom}>
            <RotateCcw className="size-3" />
          </TipButton>
        )}
        {mode === "pip" && onExpand && (
          <TipButton tip="Expand" className="size-6" onClick={onExpand}>
            <Maximize2 className="size-3" />
          </TipButton>
        )}
        {mode === "panel" && onCollapse && (
          <TipButton tip="Shrink" className="size-6" onClick={onCollapse}>
            <Minimize2 className="size-3" />
          </TipButton>
        )}
        {onClose && (
          <TipButton tip="Hide" className="size-6" onClick={onClose}>
            <X className="size-3" />
          </TipButton>
        )}
      </div>
      {phase === "ready" && !speakReplies && !voice?.state && (
        <p
          className={cn(
            "pointer-events-none absolute inset-x-0 text-center text-[10px] text-muted-foreground",
            // The panel has the way-to-talk switch under its button; the thumbnail keeps one row.
            mode === "panel" && voice?.mode ? "bottom-20" : "bottom-11",
          )}
        >
          Turn on Read replies aloud to hear it
        </p>
      )}
      {/* Present in every phase but loading: talking needs the voice, not
          the head, and a face still being set up can already be spoken to. */}
      {phase !== "loading" && <AvatarTalk voice={voice} compact={mode === "pip"} />}
    </div>
  );
});
