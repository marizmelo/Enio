// The pictures a face is made from, for somebody who has no photographs:
// what the face looks like is described in a few words, Enio writes a prompt
// for the portrait and one for each other picture, and they are copied into
// any image tool. With a key saved in Enio for a provider that makes
// pictures, a press sends one from here and the picture lands in its place.
//
// The prompts are Enio's and not this page's: what is shown is exactly what
// a press would send, because a press sends the same words about the face to
// the same function.

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Square, WandSparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import * as enio from "./enio.js";

// The portrait as it is sent to be changed: a face needs no more than this,
// and it is what the provider is billed for reading.
const SENT_LONGEST = 1024;

/**
 * Text put on the clipboard without asking for a permission this window
 * refuses. The text is handed to the copy itself, and not left to whatever
 * is selected: the dialog keeps the keyboard, so a box made to hold the
 * text for a moment is not where the selection is.
 */
function copyText(text) {
  const put = (event) => {
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };
  document.addEventListener("copy", put);
  let done = false;
  try {
    done = document.execCommand("copy");
  } catch {
    done = false;
  }
  document.removeEventListener("copy", put);
  if (!done) navigator.clipboard?.writeText(text).catch(() => {});
}

function CopyButton({ text, label = "Copy", ...props }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={!text}
      onClick={() => {
        copyText(text);
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      }}
      {...props}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : label}
    </Button>
  );
}

/** The portrait, smaller, as base64 with nothing in front of it. */
async function portraitToSend(image) {
  const k = Math.min(1, SENT_LONGEST / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * k));
  canvas.height = Math.max(1, Math.round(image.height * k));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/jpeg", 0.92);
  return url.slice(url.indexOf(",") + 1);
}

/**
 * @param {object} props
 * @param {boolean} props.open
 * @param {(open: boolean) => void} props.onOpenChange
 * @param {Record<string, string>} props.traits what is said about the face, kept by the page so closing loses nothing
 * @param {(traits: Record<string, string>) => void} props.onTraits
 * @param {Record<string, {image: HTMLCanvasElement}>} props.pictures the pictures the face has now
 * @param {Record<string, string>} props.labels each kind of picture, by name
 * @param {(role: string, blob: Blob) => Promise<void>} props.onPicture a picture that was made, to be read like a picked file
 */
export default function PictureMaker({ open, onOpenChange, traits, onTraits, pictures, labels, onPicture }) {
  const [written, setWritten] = useState(null); // { traits, hints, prompts, negative, makers }
  const [told, setTold] = useState("");
  const [by, setBy] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState("");
  const [said, setSaid] = useState({}); // role -> what came of the last press
  const stop = useRef(null);
  // The first asking does not wait for typing to pause.
  const asked = useRef(false);

  // Asked again a moment after the last key: the prompts are written by Enio.
  useEffect(() => {
    if (!open) return undefined;
    let gone = false;
    const timer = setTimeout(
      async () => {
        try {
          const answer = await enio.prompts(traits);
          if (gone) return;
          setWritten(answer);
          setTold("");
        } catch (err) {
          if (!gone) setTold(err.message);
        }
      },
      asked.current ? 250 : 0,
    );
    asked.current = true;
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [open, traits]);

  const makers = written?.makers ?? [];
  const maker = makers.find((m) => m.id === by) ?? makers[0] ?? null;
  useEffect(() => {
    if (maker && maker.id !== by) setBy(maker.id);
  }, [maker, by]);
  // The model shown is the one that provider would be asked for.
  useEffect(() => {
    setModel(maker?.model ?? "");
  }, [maker?.id, maker?.model]);

  const make = async (role) => {
    if (!maker || busy) return;
    const control = new AbortController();
    stop.current = control;
    setBusy(role);
    setSaid((s) => ({ ...s, [role]: "" }));
    try {
      const portrait = role === "neutral" ? undefined : await portraitToSend(pictures.neutral.image);
      const blob = await enio.generate({ by: maker.id, role, traits, model: model.trim() || undefined, portrait }, control.signal);
      await onPicture(role, blob);
      setSaid((s) => ({ ...s, [role]: `Made by ${maker.name}. It is in its place; look at it before saving the face.` }));
    } catch (err) {
      setSaid((s) => ({ ...s, [role]: control.signal.aborted ? "Stopped. Nothing was made." : (err?.message ?? String(err)) }));
    } finally {
      stop.current = null;
      setBusy("");
    }
  };

  const halt = () => {
    // Enio is told as well: the request to the provider is its, not this page's.
    enio.stopGenerate().catch(() => {});
    stop.current?.abort();
  };

  const roles = written ? Object.keys(written.prompts) : [];
  const all = written ? roles.map((role) => `## ${labels[role] ?? role} (${role})\n${written.prompts[role]}`).join("\n\n") : "";

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? null : onOpenChange(next))}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="border-b px-5 py-4">
          <DialogTitle>Pictures from an image model</DialogTitle>
          <DialogDescription>
            Describe the face. Enio writes a prompt for the portrait and one for each other picture, worded so the head stays where it is. Copy them into any image tool: the portrait first, then give
            that portrait back with each of the others.
          </DialogDescription>
        </DialogHeader>
        {/* A plain scrolling box, not the scroll area the page uses: that one is as tall as
            its parent says, and a dialog says only how tall it may get, so it never scrolled. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="space-y-4 px-5 py-4">
            <div className="grid grid-cols-2 gap-x-4 gap-y-3">
              {Object.entries(written?.hints ?? {}).map(([key, hint]) => (
                <div key={key} className="space-y-1">
                  <Label htmlFor={`trait-${key}`} className="text-xs">
                    {hint.label}
                  </Label>
                  <Input id={`trait-${key}`} value={traits[key] ?? ""} maxLength={80} placeholder={hint.example} onChange={(e) => onTraits({ ...traits, [key]: e.target.value })} />
                </div>
              ))}
            </div>
            {told ? <p className="text-xs text-destructive">{told}</p> : null}

            <Separator />
            {maker ? (
              <div className="space-y-2">
                <div className="flex items-end gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Made by</Label>
                    <Select value={maker.id} onValueChange={setBy} disabled={Boolean(busy)}>
                      <SelectTrigger size="sm" className="w-40" aria-label="Made by">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {makers.map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <Label htmlFor="picture-model" className="text-xs">
                      Model
                    </Label>
                    <Input id="picture-model" value={model} maxLength={64} placeholder={maker.defaultModel} disabled={Boolean(busy)} onChange={(e) => setModel(e.target.value)} />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Each Generate is one request to {maker.name}, billed to your key. It sends the prompt shown, and for every picture but the portrait it also sends the portrait, because that is the
                  picture being changed. Nothing else leaves this computer, and nothing is kept until you save the face.
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                To have them made here, save a key for OpenAI, Google or Grok in Enio under Connections → Cloud models, then open this again. Without one the prompts are still yours to copy.
              </p>
            )}

            <Separator />
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Prompts</h3>
              <CopyButton text={all} label="Copy all" />
            </div>
            <ul className="space-y-3">
              {roles.map((role) => {
                const needsPortrait = role !== "neutral" && !pictures.neutral;
                return (
                  <li key={role} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <span className="font-medium">{labels[role] ?? role}</span> <span className="text-[11px] text-muted-foreground">{role}</span>
                      </div>
                      {pictures[role] ? <Badge variant="secondary">Has a picture</Badge> : null}
                      <CopyButton text={written.prompts[role]} aria-label={`Copy the prompt for ${labels[role] ?? role}`} />
                      {maker ? (
                        busy === role ? (
                          <Button type="button" variant="outline" size="sm" onClick={halt}>
                            <Square />
                            Stop
                          </Button>
                        ) : (
                          <Button type="button" size="sm" disabled={Boolean(busy) || needsPortrait} onClick={() => make(role)} aria-label={`Generate ${labels[role] ?? role} with ${maker.name}`}>
                            <WandSparkles />
                            {pictures[role] ? "Generate again" : "Generate"}
                          </Button>
                        )
                      ) : null}
                    </div>
                    <p className="rounded-md bg-muted px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap select-text">{written.prompts[role]}</p>
                    {busy === role ? (
                      <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                        <Spinner className="size-3" />
                        Asking {maker?.name}. This can take a minute or two.
                      </p>
                    ) : said[role] ? (
                      <p className="text-xs text-muted-foreground" role="status">
                        {said[role]}
                      </p>
                    ) : needsPortrait && maker ? (
                      <p className="text-xs text-muted-foreground">Needs the portrait first: it is made by changing it.</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            {written ? (
              <>
                <Separator />
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Leave out</h3>
                    <CopyButton text={written.negative} aria-label="Copy what to leave out" />
                  </div>
                  <p className="text-xs text-muted-foreground">For a tool with a box for what to leave out of the portrait. Not sent by Generate.</p>
                  <p className="rounded-md bg-muted px-3 py-2 text-xs leading-relaxed select-text">{written.negative}</p>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
