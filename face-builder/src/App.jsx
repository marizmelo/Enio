// The face builder: a portrait, the other pictures of the same face that
// its teeth and eyelids are borrowed from, and the face moving as it will in
// Enio.
//
// It runs the same loop Enio's window runs (player/live-face.js), so what is
// seen here is what is saved. Served by Enio it can save a face and make it
// the one Enio wears; opened on its own it is a preview and says so.

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Crosshair, WandSparkles, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { IDLE_MANNERS } from "@face/engine/attention.js";
import { buildFace } from "@face/engine/face.js";
import { KEY_ROLES, LOOSE_FIT, attachKeys, buildKey, roleOfName } from "@face/engine/keys.js";
import { COMPACT_ZOOM, DEFAULT_LOOK, PACK_FORMAT, TEETH_APART_MOST, packPoints, sameFaceName, sharedNames, takenName, unpackPoints } from "@face/engine/pack.js";
import { MOUTH_REACH, mouthAt, speechLife } from "@face/engine/visemes.js";
import { createLiveFace } from "@face/player/live-face.js";
import { drawDots } from "@face/player/dots-renderer.js";
import { findFace } from "./landmarks.js";
import { readTones, toneGain } from "./tones.js";
import { localVoices, speak } from "./speak.js";
import { enioVoice, speakAsEnio } from "./enio-voice.js";
import * as enio from "./enio.js";
import LandmarkEditor from "./LandmarkEditor.jsx";
import PictureMaker from "./PictureMaker.jsx";

// What the face is drawn on here. Enio draws it on whatever its pane is.
const STAGE = 1024;
// A picture is drawn afresh at no more than this on its longer side before
// anything else is done with it. That bounds what is kept, and it leaves
// behind whatever a camera wrote into the file beside the picture.
const LONGEST = 2048;

const LINE = "Hello, I am Enio. It is nice to meet you. Ask me anything, and watch my mouth while I answer.";
// The choice that is Enio's own voice, among the computer's.
const ENIO = "enio";
const HEARD = {
  enio: "Speaking with Enio's voice. The lips are timed as they are in Enio: by an estimate of where each word falls.",
  fetching: "Asking Enio for the voice…",
  waiting: "Starting the voice…",
  words: "Speaking. The lips follow each word as the voice starts it.",
  estimate: "Speaking. This voice does not say when its words begin, so the lips are timed by estimate.",
  silent: "No voice on this computer could be used, so the lips are moving without sound.",
};

const MANUAL = { blink: 0, mouthOpen: 0, lipUp: 0, smile: 0, pucker: 0, brow: 0, gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0 };
const MANUAL_RANGE = {
  blink: [0, 1], mouthOpen: [-1, 1], lipUp: [0, 1], smile: [-0.5, 1.2], pucker: [0, 1], brow: [-1, 1.5],
  gazeX: [-1, 1], gazeY: [-0.9, 0.9], yaw: [-20, 20], pitch: [-15, 15], roll: [-15, 15],
};
const MANUAL_LABEL = {
  blink: "Eyes closed", mouthOpen: "Mouth open", lipUp: "Upper lip", smile: "Smile", pucker: "Pucker", brow: "Brows",
  gazeX: "Look left / right", gazeY: "Look up / down", yaw: "Turn", pitch: "Nod", roll: "Tilt",
};
const LOOK = { headSize: DEFAULT_LOOK.headSize, feather: DEFAULT_LOOK.feather, idle: DEFAULT_LOOK.idle, holdSeconds: DEFAULT_LOOK.holdSeconds, followPointer: DEFAULT_LOOK.followPointer, teethApart: DEFAULT_LOOK.teethApart, mouthReach: DEFAULT_LOOK.mouthReach, compactZoom: DEFAULT_LOOK.compactZoom };
const PICTURES = "image/png,image/jpeg,image/webp";

/** When a face was saved, as short as tells it from the others: the time today, the day as well before that. */
function when(ms) {
  if (!ms) return "";
  const at = new Date(ms);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString([], { day: "numeric", month: "short" })} ${time}`;
}
// What each picture is called where one is picked.
const PICTURE_LABELS = { neutral: "Portrait", ...Object.fromEntries(Object.entries(KEY_ROLES).map(([role, spec]) => [role, spec.label])) };
// The value of the choice that is no saved face: a menu item cannot be empty.
const NEW = "new";

/** A setting on a line: its name, a slider, and the number it stands at. */
function Range({ label, value, range, onChange, digits = 2 }) {
  const id = useId();
  return (
    <div className="grid min-h-7 grid-cols-[7rem_1fr_2.25rem] items-center gap-2">
      <Label id={id} className="font-normal">
        {label}
      </Label>
      <Slider aria-labelledby={id} min={range[0]} max={range[1]} step={(range[1] - range[0]) / 200} value={[value]} onValueChange={([n]) => onChange(n)} />
      <output className="text-right text-xs text-muted-foreground tabular-nums">{value.toFixed(digits)}</output>
    </div>
  );
}

/** A setting on a line that is one of a list. */
function Pick({ label, value, onChange, options, disabled = false, placeholder = "" }) {
  const id = useId();
  return (
    <div className="grid min-h-7 grid-cols-[7rem_1fr] items-center gap-2">
      <Label id={id} className="font-normal">
        {label}
      </Label>
      <Select value={value || undefined} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger size="sm" className="w-full min-w-0" aria-labelledby={id}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map(([key, text]) => (
            <SelectItem key={key} value={key}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Toggle({ label, checked, onChange }) {
  const id = useId();
  return (
    <div className="flex min-h-7 items-center justify-between gap-2">
      <Label htmlFor={id} className="font-normal">
        {label}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** A button that opens the file dialog: the input itself is never drawn. */
function FileButton({ children, multiple = false, onFiles, ...props }) {
  const input = useRef(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        tabIndex={-1}
        multiple={multiple}
        accept={PICTURES}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // Emptied, so the same file can be picked again after it is removed.
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
      <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} {...props}>
        {children}
      </Button>
    </>
  );
}

function IconButton({ label, children, ...props }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function Heading({ children }) {
  return <h2 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">{children}</h2>;
}

const Hint = ({ className, ...props }) => <p className={cn("text-xs text-muted-foreground", className)} {...props} />;

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That file could not be read as a picture."));
    image.src = src;
  });
}

/** The picture drawn afresh, on white, no larger than a face needs. */
async function prepare(src) {
  const image = await loadImage(src);
  const k = Math.min(1, LONGEST / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * k));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const bytesOf = (canvas) =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("That picture could not be saved."))), "image/jpeg", 0.95);
  });

export default function App() {
  const glCanvas = useRef(null);
  const dotCanvas = useRef(null);
  const live = useRef(null);
  const tones = useRef(null);
  // What the loop reads each frame, kept out of state so a slider being
  // dragged does not rebuild anything.
  const now = useRef({ manual: MANUAL, dots: false, speech: null, built: null, keys: [] });

  const [status, setStatus] = useState("Choose a portrait to begin.");
  const [failed, setFailed] = useState(false);
  // role -> { image, landmarks, name, file? }: the portrait is "neutral".
  const [pictures, setPictures] = useState({});
  const [notes, setNotes] = useState({});
  const [look, setLook] = useState(LOOK);
  const [stats, setStats] = useState(null);
  const [manual, setManual] = useState(MANUAL);
  const [idleOn, setIdleOn] = useState(true);
  // Drawn as Enio's compact avatar draws it: for this page only, to set the zoom by eye.
  const [compact, setCompact] = useState(false);
  const [dots, setDots] = useState(false);
  const [photo, setPhoto] = useState(true);
  const [line, setLine] = useState(LINE);
  const [voices, setVoices] = useState([]);
  const [voiceName, setVoiceName] = useState("");
  const [rate, setRate] = useState(1);
  const [talking, setTalking] = useState(false);
  const [heard, setHeard] = useState("");
  const [voiceTold, setVoiceTold] = useState("");
  const stopSpeaking = useRef(null);
  // Empty until the person names it: a name filled in for them was a list of
  // saves all called "My face".
  const [name, setName] = useState("");
  const [saved, setSaved] = useState(null); // { id, rev }
  const [faces, setFaces] = useState({ faces: [], active: null });
  // The face as it was last opened or saved, to tell whether there is anything to save.
  const [clean, setClean] = useState(null); // { pictures, look, name }
  const [saving, setSaving] = useState("");
  const [told, setTold] = useState("");
  const [asking, setAsking] = useState(false);
  const [tab, setTab] = useState("pictures");
  // The picture whose points are being put right by hand, if one is.
  const [editing, setEditing] = useState(null);
  // What is said about the face for an image model, kept here so that
  // closing the dialog loses none of it.
  const [describing, setDescribing] = useState(false);
  // Whether the other pictures are shown: one portrait is a face, so not until asked for.
  const [more, setMore] = useState(false);
  const [traits, setTraits] = useState({});
  const loaded = Boolean(pictures.neutral);

  // The one loop, made when the canvas is there.
  useEffect(() => {
    try {
      live.current = createLiveFace(glCanvas.current, {
        mouth: (t) => {
          // Enio's voice has the mouth while it is the one speaking.
          const clip = now.current.clip ? enioVoice().mouth() : null;
          if (clip) return clip;
          const sp = now.current.speech;
          if (!sp) return null;
          const ms = t - sp.origin;
          const end = sp.steps.length ? sp.steps[sp.steps.length - 1].at : 0;
          return { say: mouthAt(sp.steps, ms), nod: speechLife(sp.steps, ms), talking: !sp.over || ms < end };
        },
        extra: () => now.current.manual,
        onFrame: (pose, view, frame) => {
          const s = now.current;
          const ctx = dotCanvas.current?.getContext("2d");
          if (ctx) {
            if (s.dots && s.built) drawDots(ctx, s.built, pose, { view });
            else ctx.clearRect(0, 0, STAGE, STAGE);
          }
          s.spent = (s.spent ?? 0) + frame.ms;
          s.frames = (s.frames ?? 0) + 1;
          const at = performance.now();
          s.since ??= at;
          if (at - s.since > 1000) {
            setStats({ frameMs: s.spent / s.frames, fps: (s.frames * 1000) / (at - s.since) });
            s.spent = 0;
            s.frames = 0;
            s.since = at;
          }
        },
      });
      live.current.start();
    } catch (err) {
      setFailed(true);
      setStatus(err.message);
    }
    return () => {
      live.current?.dispose();
      live.current = null;
    };
  }, []);

  useEffect(() => {
    Object.assign(now.current, { manual, dots });
  }, [manual, dots]);
  useEffect(() => {
    live.current?.setIdle(idleOn);
  }, [idleOn]);
  useEffect(() => {
    live.current?.setCompact(compact);
  }, [compact]);
  useEffect(() => {
    live.current?.showPhoto(photo);
  }, [photo, pictures]);
  useEffect(() => {
    live.current?.setLook(look);
  }, [look]);

  // The moving face, built again whenever a picture changes. A key image
  // that does not line up is left out and said so beside its name; the
  // others, and the portrait, are unaffected.
  useEffect(() => {
    const portrait = pictures.neutral;
    if (!portrait || !live.current) return;
    try {
      const face = buildFace(portrait.landmarks, portrait.image.width, portrait.image.height);
      const said = {};
      const keys = [];
      const keyImages = [];
      for (const role of Object.keys(KEY_ROLES)) {
        const picture = pictures[role];
        if (!picture) continue;
        try {
          const key = buildKey(face, role, picture.landmarks, picture.image.width, picture.image.height);
          key.gain = toneGain(portrait.image, face, picture.image, key);
          keys.push(key);
          keyImages.push(picture.image);
          said[role] = key.off > LOOSE_FIT ? "In use. The head is at a slightly different angle than in the portrait, so it may not blend cleanly." : "";
        } catch (err) {
          said[role] = `Not in use. ${err.message}`;
        }
      }
      attachKeys(face, keys);
      tones.current = readTones(portrait.image, face);
      now.current.built = face;
      now.current.keys = keys;
      live.current.setFace(face, portrait.image, keyImages, { ...look, ...tones.current });
      live.current.showPhoto(photo);
      setNotes(said);
      setFailed(false);
      setStatus("");
    } catch (err) {
      setFailed(true);
      setStatus(err?.message ?? String(err));
    }
    // The look and the photo switch are applied by their own effects:
    // building the face again for a slider would be waste.
  }, [pictures]);

  const take = useCallback(async (role, src, fileName) => {
    const image = await prepare(src);
    const found = await findFace(image);
    // `base` is where the points were when the picture came in: what a move by hand is counted against.
    setPictures((p) => ({ ...p, [role]: { image, landmarks: found.landmarks, base: found.landmarks, name: fileName } }));
  }, []);

  /** Pictures picked together: each file's name says what it is. */
  const takeFiles = useCallback(
    async (files, only = null) => {
      setFailed(false);
      const unknown = [];
      for (const file of files) {
        const role = only ?? roleOfName(file.name) ?? (files.length === 1 && !now.current.built ? "neutral" : null);
        if (!role) {
          unknown.push(file.name);
          continue;
        }
        setStatus(`Reading ${file.name}…`);
        try {
          await take(role, URL.createObjectURL(file), file.name);
        } catch (err) {
          setFailed(true);
          setStatus(`${file.name}: ${err?.message ?? err}`);
          return;
        }
      }
      setStatus(
        unknown.length
          ? `Not used, because the name does not say what it is: ${unknown.join(", ")}. Name a file neutral, mouth-ah, eyes-closed and so on, or use Add beside each kind.`
          : "",
      );
      setFailed(unknown.length > 0);
    },
    [take],
  );

  // A picture named in the address is opened at once, so the page can be
  // tried without a file dialog.
  useEffect(() => {
    const sample = new URLSearchParams(location.search).get("sample");
    if (sample && /^[A-Za-z0-9._-]{1,80}$/.test(sample)) {
      take("neutral", `sample/${sample}`, sample).catch((err) => {
        setFailed(true);
        setStatus(err?.message ?? String(err));
      });
    }
  }, [take]);

  // The list of voices arrives after the page does.
  useEffect(() => {
    const synth = globalThis.speechSynthesis;
    const read = () => {
      const found = localVoices();
      setVoices(found);
      setVoiceName((n) => (n === ENIO || found.some((v) => v.name === n) ? n : (found.find((v) => v.default) ?? found.find((v) => /samantha/i.test(v.name)) ?? found[0])?.name ?? ""));
    };
    read();
    synth?.addEventListener?.("voiceschanged", read);
    return () => {
      synth?.removeEventListener?.("voiceschanged", read);
      stopSpeaking.current?.();
    };
  }, []);

  const say = () => {
    stopSpeaking.current?.();
    setTalking(true);
    setHeard("");
    setVoiceTold("");
    if (voiceName === ENIO) {
      now.current.speech = null;
      now.current.clip = true;
      setHeard("fetching");
      stopSpeaking.current = speakAsEnio(line, {
        onStart: () => setHeard("enio"),
        onEnd: (problem) => {
          now.current.clip = false;
          setTalking(false);
          stopSpeaking.current = null;
          if (problem) setVoiceTold(problem);
        },
      });
      return;
    }
    now.current.clip = false;
    now.current.speech = { steps: [], origin: performance.now(), over: false };
    stopSpeaking.current = speak(line, {
      voice: voices.find((v) => v.name === voiceName) ?? null,
      rate,
      onPlan: (plan) => {
        now.current.speech = { steps: plan.steps, origin: plan.origin, over: false };
        setHeard(plan.heard);
      },
      onEnd: () => {
        if (now.current.speech) now.current.speech.over = true;
        setTalking(false);
        stopSpeaking.current = null;
      },
    });
  };

  // --- Enio's own faces, when this page is served by Enio
  const refresh = useCallback(async () => {
    if (!enio.IN_ENIO) return;
    try {
      const listed = await enio.listFaces();
      setFaces(listed);
      // Enio's voice is what a face is for, so it is the one tried first.
      if (listed.speech) setVoiceName((n) => (n === ENIO || !now.current.pickedVoice ? ENIO : n));
    } catch (err) {
      setTold(err.message);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const openSaved = async (id) => {
    setAsking(false);
    setEditing(null);
    setTold("");
    if (!id) {
      setPictures({});
      setNotes({});
      setSaved(null);
      setClean(null);
      setName("");
      setLook(LOOK);
      now.current.built = null;
      now.current.keys = [];
      setStatus("Choose a portrait to begin.");
      return;
    }
    setStatus("Opening the face…");
    try {
      const pack = await enio.readFace(id);
      const next = {};
      for (const image of pack.images) {
        // It keeps the file it already is: saved again it would be worn a little each time.
        const landmarks = unpackPoints(image.points);
        next[image.role] = { image: await prepare(enio.imageUrl(id, image.file)), landmarks, base: landmarks, name: image.role, file: image.file, home: id };
      }
      const opened = { ...LOOK, ...Object.fromEntries(Object.keys(LOOK).filter((k) => pack.look?.[k] !== undefined).map((k) => [k, pack.look[k]])) };
      setLook(opened);
      setName(pack.name);
      setSaved({ id, rev: pack.rev });
      setPictures(next);
      setClean({ pictures: next, look: JSON.stringify(opened), name: pack.name });
    } catch (err) {
      setFailed(true);
      setStatus(err.message);
    }
  };

  // The builder opens on the face Enio wears: closed and opened again, that
  // is the face a person came back to go on with. Once, when the list first
  // arrives, and never over a picture already on the page.
  const openedWorn = useRef(false);
  useEffect(() => {
    if (openedWorn.current || !faces.active) return;
    openedWorn.current = true;
    const wornId = faces.active.kind === "photo" ? faces.active.face?.id : null;
    if (wornId && !saved && !pictures.neutral && !new URLSearchParams(location.search).get("sample")) openSaved(wornId);
  });

  /**
   * Save what is on the page. A face of the person's own is saved again as
   * itself, under the id it has. `asNew` keeps that one as it was and saves a
   * face of its own beside it; a face never saved, and one made from the face
   * that comes with Enio, are always new: that one is not written.
   */
  const save = async (wear, asNew = false) => {
    if (!pictures.neutral || !name.trim() || saving) return;
    const again = Boolean(saved) && !shipped && !asNew;
    setSaving(asNew ? "new" : wear ? "wear" : "save");
    setTold("");
    let made = null;
    try {
      // A new folder starts with the pictures of the face it was made from,
      // as they are kept.
      const from = saved?.id ?? null;
      const id = again ? saved.id : (await enio.createFace(from)).id;
      if (!again) made = id;
      const images = [];
      const kept = [];
      const gains = Object.fromEntries(now.current.keys.map((key) => [key.role, key.gain]));
      for (const role of ["neutral", ...Object.keys(KEY_ROLES)]) {
        const picture = pictures[role];
        // A key image that is not in use is not part of the face.
        if (!picture || (role !== "neutral" && !gains[role])) continue;
        // A picture the folder already holds stays the file it is: sent
        // again it would be worn a little each save.
        const file = from && picture.home === from && picture.file ? picture.file : (await enio.putImage(id, await bytesOf(picture.image))).file;
        kept.push([picture, file]);
        images.push({
          role,
          file,
          width: picture.image.width,
          height: picture.image.height,
          points: packPoints(picture.landmarks),
          ...(gains[role] ? { gain: gains[role] } : {}),
        });
      }
      const t = tones.current;
      const result = await enio.saveFace(id, {
        format: PACK_FORMAT,
        name: name.trim(),
        // The revision this page last saw: a face saved from somewhere else since is not written over.
        rev: again ? saved.rev : 0,
        images,
        look: { ...look, background: Array.from(t.background), teeth: Array.from(t.teeth), flesh: Array.from(t.flesh) },
      });
      // Remembered on the picture itself, not through state: a new state
      // would build the face again and start its idle life over. Only now,
      // so a save that failed part way leaves nothing pointing at its folder.
      // A picture the save left out is no longer in that folder, and must be
      // sent again if it comes back into use.
      const held = new Map(kept);
      for (const picture of Object.values(pictures)) {
        if (held.has(picture)) {
          picture.file = held.get(picture);
          picture.home = id;
        } else {
          delete picture.file;
          delete picture.home;
        }
      }
      made = null;
      setSaved({ id, rev: result.rev });
      // The name as it was kept, so the field shows what the list will.
      setName(name.trim());
      setClean({ pictures, look: JSON.stringify(look), name: name.trim() });
      if (wear) await enio.useFace(id);
      const said = [!again && saved ? "Saved as a new face." : "Saved."];
      if (again && worn) said.push("Enio shows it now.");
      else if (wear) said.push("This is now Enio's face.");
      // A copy: the face it was made from was not written.
      if (!again && saved && clean) said.push(`“${clean.name}” is as it was.`);
      setTold(said.join(" "));
      await refresh();
    } catch (err) {
      setTold(err.issues?.length ? err.issues.join(" ") : err.message);
      // A new face Enio refused (a name already taken, a picture it will not
      // take) leaves a folder that is no face: it is taken away now, so a few
      // refusals do not count toward the faces there is room for. A face
      // saved again was not written, and is left as it is.
      if (made) enio.deleteFace(made).catch(() => {});
      // The list as it is now: a refusal for a name already taken is then
      // said under the name field too, and Save waits for another name.
      refresh();
    } finally {
      setSaving("");
    }
  };

  /** Put a saved face on as it is, with nothing saved. */
  const wearSaved = async () => {
    if (!saved) return;
    try {
      await enio.useFace(saved.id);
      setTold("This is now Enio's face.");
      await refresh();
    } catch (err) {
      setTold(err.message);
    }
  };

  const remove = async () => {
    if (!saved) return;
    // What is left when a face goes is the face Enio came with, not an empty
    // page: in the builder, and on Enio when the one deleted was the one it
    // wore. Put on first, so Enio never shows the 3D head in between. Where
    // that face is missing from this machine, it is as it was before there
    // was one: an empty page, and the 3D head.
    const home = faces.faces.find((f) => f.shipped && f.id !== saved.id)?.id ?? "";
    const wasWorn = faces.active?.kind === "photo" && faces.active.face?.id === saved.id;
    try {
      if (home && wasWorn) await enio.useFace(home);
      await enio.deleteFace(saved.id);
      await refresh();
      await openSaved(home);
      setTold(home && wasWorn ? "Deleted. Enio wears the face it came with." : "Deleted.");
    } catch (err) {
      setAsking(false);
      setTold(err.message);
    }
  };

  const drop = (role) => {
    setEditing((e) => (e === role ? null : e));
    setPictures((p) => {
      const next = { ...p };
      delete next[role];
      return next;
    });
  };

  /** A picture's points as a person has put them; the face is built again from them. */
  const setPoints = useCallback((role, landmarks) => {
    setPictures((p) => (p[role] ? { ...p, [role]: { ...p[role], landmarks } } : p));
  }, []);

  const pointer = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    live.current?.setPointer({ x: ((e.clientX - rect.left) * STAGE) / rect.width, y: ((e.clientY - rect.top) * STAGE) / rect.height });
  };

  const worn = faces.active?.kind === "photo" && faces.active.face?.id === saved?.id;
  const changed = !saved || !clean || pictures !== clean.pictures || name !== clean.name || JSON.stringify(look) !== clean.look;
  const openFace = faces.faces.find((f) => f.id === saved?.id);
  const savedWhen = openFace?.saved;
  // The face that comes with Enio is opened like any other and never written:
  // what is changed on this page is kept only as a face of the person's own.
  const shipped = Boolean(openFace?.shipped);
  // A face of the person's own, which a save writes again as itself.
  const own = Boolean(saved) && !shipped;
  const twins = sharedNames(faces.faces);
  // What a face cannot be saved without, said in words while it is missing:
  // a button that is only switched off does not say why.
  const needs = [loaded ? "" : "choose a portrait", name.trim() ? "" : "give the face a name"].filter(Boolean);
  // A name is one face. A face saved again keeps its own, so it is asked of
  // the others; Enio refuses at the save by the same rule, and it is said
  // here so the reason is on the page before the press.
  const twin = changed && loaded ? takenName(own ? faces.faces.filter((f) => f.id !== saved.id) : faces.faces, faces.reserved, name) : null;
  const canSave = !needs.length && !twin;
  // Under another name the open face can also be left as it was, and this kept beside it.
  const canCopy = own && Boolean(clean) && canSave && !sameFaceName(name, clean.name);
  const editable = editing && pictures[editing] ? editing : null;
  const extras = Object.keys(KEY_ROLES).filter((role) => pictures[role]).length;
  // A face that has some is shown with them: a picture in use and out of sight
  // would change the face with nothing on the page saying why. Shut again for
  // a face with none, which is the one portrait it was meant to be.
  const hasExtras = extras > 0;
  useEffect(() => setMore(hasExtras), [hasExtras]);
  const voiceOptions = [...(faces.speech ? [[ENIO, "Enio's voice"]] : []), ...voices.map((v) => [v.name, v.name])];
  const heardNow = voiceTold
    ? `${voiceTold} Pick one of the computer's voices to try the mouth without it.`
    : talking && heard
      ? HEARD[heard]
      : voiceName === ENIO
        ? "This is the voice Enio speaks with."
        : faces.speech
          ? "One of the computer's own voices, standing in for Enio's."
          : "The computer's own voice stands in for Enio's on this page.";

  return (
    <TooltipProvider delayDuration={400}>
      {/* The face and its options share the window by a handle a person drags, as
          the canvas does in Enio's own window, and the split is remembered while
          the window is open. The group is always the same two panels, so the
          moving face's canvas is never made again by a drag. */}
      {/* The group is as tall as what holds it (the library says so in its own
          style), so the window's height is given by a box round it. */}
      <div className="h-dvh">
      <ResizablePanelGroup direction="horizontal" autoSaveId="face-builder">
        <ResizablePanel id="stage" order={1} defaultSize={70} minSize={40}>
        <main className="flex h-full min-w-0 gap-4 bg-muted/40 p-4">
          {editable ? <LandmarkEditor pictures={pictures} labels={PICTURE_LABELS} role={editable} onRole={setEditing} onChange={setPoints} findPoints={findFace} onDone={() => setEditing(null)} /> : null}
          {/* The moving face stays where it is in the tree, so its canvas is
              never made again: beside the points it is small, alone it fills
              the stage. */}
          <div className={editable ? "flex w-52 shrink-0 flex-col gap-2" : "flex min-w-0 flex-1 flex-col items-center justify-center gap-3"}>
            <div
              className={cn("relative aspect-square", editable ? "w-full" : "h-full max-h-full max-w-full", loaded ? "" : "hidden")}
              onPointerMove={pointer}
              onPointerLeave={() => live.current?.setPointer(null)}
            >
              <canvas ref={glCanvas} width={STAGE} height={STAGE} className="absolute inset-0 size-full rounded-md" aria-label="The face, moving" />
              <canvas ref={dotCanvas} width={STAGE} height={STAGE} className="absolute inset-0 size-full rounded-md" aria-hidden="true" />
            </div>
            {editable ? <Hint>The face with these points. Hold a pose under Try it, By hand, to see a part move.</Hint> : null}
            {status ? (
              <p className={failed ? "text-destructive" : "text-muted-foreground"} role="status">
                {status}
              </p>
            ) : null}
          </div>
        </main>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="options" order={2} defaultSize={30} minSize={24} maxSize={60}>
        <aside className="flex h-full min-w-0 flex-col bg-background">
          <header className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2">
            <h1 className="text-sm font-semibold">Face builder</h1>
            {enio.IN_ENIO ? (
              <Select value={saved?.id ?? NEW} onValueChange={(v) => openSaved(v === NEW ? "" : v)}>
                <SelectTrigger size="sm" className="min-w-0 max-w-64 flex-1" aria-label="Face">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NEW}>New face</SelectItem>
                  {faces.faces.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                      {/* A name is one face, so it says enough; the hour is only for faces saved under one name before that was so. */}
                      {f.shipped ? <span className="text-muted-foreground"> · comes with Enio</span> : twins.has(f.id) && f.saved ? <span className="text-muted-foreground"> · {when(f.saved)}</span> : null}
                      {faces.active?.kind === "photo" && faces.active.face?.id === f.id ? " (Enio's face)" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </header>

          <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
            <div className="px-4 pt-3">
              <TabsList className="w-full">
                <TabsTrigger value="pictures">Portrait</TabsTrigger>
                <TabsTrigger value="enio">In Enio</TabsTrigger>
                <TabsTrigger value="try">Try it</TabsTrigger>
              </TabsList>
            </div>
            {/* A plain scrolling box, not the scroll area: that one lays its content
                out as a table, which is as wide as its longest line, so a picture's
                long name pushed every button in the panel out of its right edge. */}
            <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
              <TabsContent value="pictures" className="space-y-3 p-4">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">
                      Portrait
                      {loaded ? null : <span className="ml-1.5 text-xs font-normal text-muted-foreground">needed to save</span>}
                    </div>
                    <Hint className={shipped ? undefined : "truncate"}>{shipped ? "Enio's own, not replaced." : pictures.neutral ? pictures.neutral.name : "Straight on, mouth closed, eyes open."}</Hint>
                  </div>
                  {loaded ? (
                    <IconButton label="Adjust the portrait's points" onClick={() => setEditing("neutral")}>
                      <Crosshair />
                    </IconButton>
                  ) : null}
                  {/* The face that comes with Enio keeps its picture, on the page as well as on disk:
                      another portrait is another face, and New face is where one starts. */}
                  <FileButton disabled={shipped} onFiles={(files) => takeFiles([files[0]], "neutral")}>
                    {loaded ? "Replace…" : "Choose…"}
                  </FileButton>
                </div>
                {enio.IN_ENIO ? (
                  <div className="flex items-center gap-2">
                    <Hint className="min-w-0 flex-1">
                      {shipped
                        ? "For a face from a picture of your own, or from a prompt, pick New face in the list above."
                        : "No photograph? Describe the face and get a prompt for its portrait, to copy or to have made here."}
                    </Hint>
                    <Button type="button" variant="outline" size="sm" disabled={shipped} onClick={() => setDescribing(true)}>
                      <WandSparkles />
                      Prompt…
                    </Button>
                  </div>
                ) : null}
                <Hint>The portrait is all a face needs: the blink, the mouth and the teeth are drawn from it.</Hint>
                <Separator />
                {/* Shut until asked for: one portrait is the face, and these only add to it.
                    Open by itself for a face that already has some, so they are not hidden. */}
                <details className="group/more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
                    <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-open/more:rotate-90" />
                    <Heading>Advanced: more pictures of the same face</Heading>
                    <span className="ml-auto text-[11px] text-muted-foreground">{extras ? `${extras} added` : "optional"}</span>
                  </summary>
                  <div className="space-y-3 pt-3">
                <Hint>
                  Other pictures of the same head with one part changed (a mouth open, the eyes shut) lend the face real teeth and lids where the portrait has none. Each is optional and none is needed.
                </Hint>
                <div className="flex items-center gap-2">
                  <Hint className="min-w-0 flex-1">Several at once: each file's name says what it is (mouth-ah, eyes-closed, …). Or add one beside its kind.</Hint>
                  {/* A file named for the portrait is the other way a portrait comes in, and is passed over for Enio's face. */}
                  <FileButton multiple disabled={!loaded} onFiles={(files) => takeFiles(shipped ? files.filter((file) => roleOfName(file.name) !== "neutral") : files)}>
                    Add several…
                  </FileButton>
                </div>
                <ul className="space-y-1">
                  {Object.entries(KEY_ROLES).map(([role, spec]) => {
                    const off = notes[role]?.startsWith("Not");
                    return (
                      <li key={role}>
                        <div className="flex min-h-9 items-center gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{spec.label}</div>
                            <div className="text-[11px] text-muted-foreground">{role}</div>
                          </div>
                          {pictures[role] ? (
                            <>
                              <Badge variant={off ? "destructive" : "secondary"}>{off ? "Not in use" : "In use"}</Badge>
                              <IconButton label={`Adjust the points for ${spec.label}`} onClick={() => setEditing(role)}>
                                <Crosshair />
                              </IconButton>
                              <IconButton label={`Remove the picture for ${spec.label}`} onClick={() => drop(role)}>
                                <X />
                              </IconButton>
                            </>
                          ) : (
                            <FileButton disabled={!loaded} aria-label={`Add a picture for ${spec.label}`} onFiles={(files) => takeFiles([files[0]], role)}>
                              Add
                            </FileButton>
                          )}
                        </div>
                        {pictures[role] && notes[role] ? <Hint className="pb-1">{notes[role].replace(/^(Not in use|In use)\.\s*/, "")}</Hint> : null}
                      </li>
                    );
                  })}
                </ul>
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer text-foreground">What makes a good set</summary>
                  <p className="mt-2">
                    Take them in one sitting: same camera position, light, hair and background, the head straight on and all of it in the frame. Change only the part named. The two that matter most are
                    mouth-ah and mouth-ee, which are where the teeth come from, then eyes-closed.
                  </p>
                </details>
                  </div>
                </details>
                <Separator />
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer text-foreground">When a point is in the wrong place</summary>
                  <p className="mt-2">
                    The points are found on the picture, and now and then one lands badly: a lip corner in a shadow, an eyelid under a fringe. Press the target beside the portrait to see its points and
                    drag any of them to where it belongs.
                  </p>
                </details>
              </TabsContent>

              <TabsContent value="enio" className="space-y-2 p-4">
                <Range label="Head size" value={look.headSize} range={[0.15, 1]} onChange={(n) => setLook((l) => ({ ...l, headSize: n }))} />
                <Range label="Compact zoom" value={look.compactZoom} range={COMPACT_ZOOM} onChange={(n) => setLook((l) => ({ ...l, compactZoom: Math.round(n * 20) / 20 }))} />
                <Toggle label="Show as compact" checked={compact} onChange={setCompact} />
                <Hint className="pb-1">How many times bigger the head is in Enio's small avatar than in the panel: 1.50 is half as big again. Turn on Show as compact to see it here while you set it; that switch is for this page only.</Hint>
                <Range label="Edge fade" value={look.feather} range={[0, 0.4]} onChange={(n) => setLook((l) => ({ ...l, feather: n }))} />
                <Pick label="While idle" value={look.idle} onChange={(idle) => setLook((l) => ({ ...l, idle }))} options={Object.entries(IDLE_MANNERS).map(([key, manner]) => [key, manner.label])} />
                <Range label="Eyes on you (s)" value={look.holdSeconds} range={[0, 30]} digits={0} onChange={(n) => setLook((l) => ({ ...l, holdSeconds: Math.round(n) }))} />
                <Hint className="pb-1">While it talks, and for this many seconds after, it looks straight at you.</Hint>
                <Toggle label="Eyes follow the pointer" checked={look.followPointer} onChange={(followPointer) => setLook((l) => ({ ...l, followPointer }))} />
                <Hint className="pb-1">When the pointer is over the face and nobody is being spoken with.</Hint>
                <Range label="Teeth up / down" value={look.teethApart} range={[-TEETH_APART_MOST, TEETH_APART_MOST]} onChange={(n) => setLook((l) => ({ ...l, teethApart: Math.abs(n) < 0.004 ? 0 : n }))} />
                <Hint className="pb-1">To the right the top teeth go up and the bottom teeth go down, by the same amount; to the left they come together. The same control is under Try it, By hand, beside the one that opens the mouth.</Hint>
                <Range label="Lip movement" value={look.mouthReach} range={MOUTH_REACH} onChange={(n) => setLook((l) => ({ ...l, mouthReach: Math.abs(n - 1) < 0.02 ? 1 : n }))} />
                <Hint>How far the lips move for each sound. Turn it down when talking pulls the lips thin or wide; press Speak under Try it to hear and see it.</Hint>
              </TabsContent>

              <TabsContent value="try" className="space-y-3 p-4">
                <Heading>Speak</Heading>
                <Textarea aria-label="What to say" rows={3} value={line} onChange={(e) => setLine(e.target.value)} />
                <Pick
                  label="Voice"
                  value={voiceOptions.some(([key]) => key === voiceName) ? voiceName : ""}
                  onChange={(v) => {
                    now.current.pickedVoice = true;
                    setVoiceName(v);
                  }}
                  options={voiceOptions}
                  disabled={!voiceOptions.length}
                  placeholder="None found"
                />
                {voiceName === ENIO ? null : <Range label="Pace" value={rate} range={[0.6, 1.6]} onChange={setRate} />}
                <div className="flex gap-2">
                  <Button type="button" size="sm" onClick={say} disabled={!line.trim() || !loaded}>
                    {talking ? "Say it again" : "Speak"}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => stopSpeaking.current?.()} disabled={!talking}>
                    Stop
                  </Button>
                </div>
                <Hint role="status">{heardNow}</Hint>
                <Separator />
                <Heading>Show</Heading>
                <div>
                  <Toggle label="Idle life" checked={idleOn} onChange={setIdleOn} />
                  <Toggle label="Photo" checked={photo} onChange={setPhoto} />
                  <Toggle label="Landmark dots" checked={dots} onChange={setDots} />
                  {/* The one switch here that is the face's own: the same setting as under In Enio. */}
                  <Toggle label="Eyes follow the pointer" checked={look.followPointer} onChange={(followPointer) => setLook((l) => ({ ...l, followPointer }))} />
                </div>
                <Hint>Following the pointer is kept with the face. The other three are for this page only.</Hint>
                {stats && loaded ? (
                  <Hint>
                    A frame takes {stats.frameMs.toFixed(2)} ms, drawn {Math.round(stats.fps)} times a second.
                  </Hint>
                ) : null}
                <Separator />
                <div className="flex items-center justify-between">
                  <Heading>By hand</Heading>
                  <Button type="button" size="xs" variant="outline" onClick={() => setManual(MANUAL)}>
                    Reset
                  </Button>
                </div>
                <div>
                  {Object.keys(MANUAL).map((key) => (
                    <Range key={key} label={MANUAL_LABEL[key]} value={manual[key]} range={MANUAL_RANGE[key]} onChange={(n) => setManual((s) => ({ ...s, [key]: n }))} />
                  ))}
                  {/* Not a pose: where this face's teeth sit, kept with the face, and
                      here because this is where the mouth is opened to see them. */}
                  <Range label="Teeth up / down" value={look.teethApart} range={[-TEETH_APART_MOST, TEETH_APART_MOST]} onChange={(n) => setLook((l) => ({ ...l, teethApart: Math.abs(n) < 0.004 ? 0 : n }))} />
                </div>
                <Hint>Teeth up / down moves the top teeth up and the bottom teeth down by the same amount, and is kept with the face. The rest are for trying a pose, and Reset puts them back.</Hint>
              </TabsContent>
            </div>
          </Tabs>

          <footer className="space-y-2 border-t p-4">
            {enio.IN_ENIO ? (
              <>
                <div className="grid grid-cols-[3rem_1fr] items-center gap-2">
                  <Label htmlFor="name" className="font-normal">
                    Name
                  </Label>
                  <Input id="name" className="h-8" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Needed to save" required aria-invalid={loaded && (!name.trim() || Boolean(twin))} aria-describedby={canSave ? undefined : "needs"} />
                </div>
                <div className="flex flex-wrap gap-2">
                  {shipped ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => save(false, true)} disabled={!canSave || Boolean(saving) || !changed}>
                      {saving === "new" ? "Saving…" : "Save as new face"}
                    </Button>
                  ) : (
                    <Button type="button" size="sm" variant={worn ? "default" : "outline"} onClick={() => save(false)} disabled={!canSave || Boolean(saving) || !changed}>
                      {saving === "save" ? "Saving…" : "Save"}
                    </Button>
                  )}
                  {canCopy ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => save(false, true)} disabled={Boolean(saving)}>
                      {saving === "new" ? "Saving…" : "Save as new face"}
                    </Button>
                  ) : null}
                  {worn && !shipped ? null : changed ? (
                    // From the face that comes with Enio this too is a new face: that one is not written.
                    <Button type="button" size="sm" onClick={() => save(true)} disabled={!canSave || Boolean(saving)}>
                      {saving === "wear" ? "Saving…" : "Save and use in Enio"}
                    </Button>
                  ) : worn ? null : (
                    // A saved face with nothing changed is put on as it is.
                    <Button type="button" size="sm" onClick={wearSaved} disabled={Boolean(saving)}>
                      Use in Enio
                    </Button>
                  )}
                  {own ? (
                    <Button type="button" size="sm" variant="ghost" className="ml-auto text-destructive hover:text-destructive" onClick={() => setAsking(true)}>
                      Delete…
                    </Button>
                  ) : null}
                </div>
                {canSave ? null : (
                  <Hint id="needs" className="text-foreground">
                    {needs.length
                      ? `To save, ${needs.join(" and ")}.`
                      : shipped
                        ? `“${twin.name}” comes with Enio and is not changed. To keep what you changed, give it another name: it is saved as a face of your own.`
                        : twin.reserved
                          ? `“${twin.name}” is the name of the face that comes with Enio. To save, give this one another name.`
                          : `Another face is already called “${twin.name}”. To save, give this one another name.`}
                  </Hint>
                )}
                <Hint>
                  {worn ? (shipped ? "This is Enio's face. " : "This is Enio's face. A save shows in Enio at once. ") : ""}
                  {shipped
                    ? "This face comes with Enio and stays as it is on every computer. What you change here is kept only as a face of your own, under another name."
                    : own
                      ? "Save writes this face. Under another name, Save as new face keeps this one as it was and saves the changes beside it."
                      : "A name is one face. Once saved, it can be opened here, changed and saved again."}
                </Hint>
                {/* Not beside the line about the name: after a refusal the two say one thing. */}
                {told && !twin ? <Hint role="status">{told}</Hint> : null}
              </>
            ) : (
              <Hint>Opened on its own, this page is a preview. Open it from Enio's avatar to save a face.</Hint>
            )}
          </footer>
        </aside>
        </ResizablePanel>

        {enio.IN_ENIO ? (
          <PictureMaker
            open={describing && !shipped}
            onOpenChange={setDescribing}
            traits={traits}
            onTraits={setTraits}
            pictures={pictures}
            labels={PICTURE_LABELS}
            onPicture={(role, blob) => take(role, URL.createObjectURL(blob), `Made by an image model (${role})`)}
          />
        ) : null}

        {/* The close cross is left out so the keyboard lands on Keep. */}
        <Dialog open={asking} onOpenChange={setAsking}>
          <DialogContent showCloseButton={false} className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle>Delete {name.trim() || "this face"}?</DialogTitle>
              <DialogDescription>
                {savedWhen ? `This is the one saved ${when(savedWhen)}. ` : ""}It and its pictures are deleted from this computer{worn ? (faces.faces.some((f) => f.shipped) ? ", and Enio wears the face it came with" : ", and Enio goes back to its 3D head") : ""}. Other faces stay. This
                cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAsking(false)}>
                Keep
              </Button>
              <Button type="button" variant="destructive" onClick={remove}>
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </ResizablePanelGroup>
      </div>
    </TooltipProvider>
  );
}
