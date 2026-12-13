import { useState } from "react";
import { Check, FileText, GraduationCap, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SendToAi } from "@/components/SendToAi";
import { saveExemplar } from "@/lib/conversations";
import { readTeaching, writeTeachFile } from "@/lib/teach";

/**
 * "Teach", under a reply the person was not satisfied with.
 *
 * Three presses, each its own: write the file, send it, keep the answer.
 * The file is the turn as Enio recorded it (the request, each step, the
 * instructions it was given), and it is written before anyone is asked so
 * that what leaves can be read first. The send is the hand-off's own
 * button, unchanged. What comes back is read by Enio, not by this window:
 * whether the fault was the model's or Enio's is the agent's sentence, and
 * an example is offered only when it was the model's, because an example
 * cannot give an agent a tool or an instruction it never had.
 *
 * The reply to keep is in a box that can be edited. What is kept is what
 * the person read, as with a remembered fact.
 */
const EXAMPLE_CAP = 2000;

export function TeachPanel({ question, answer, sessionId, onOpenArtifact, onClose }) {
  const [note, setNote] = useState("");
  const [file, setFile] = useState(null); // { path, turnId, agent }
  const [reading, setReading] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(false);
  const [error, setError] = useState("");

  const write = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const written = await writeTeachFile(sessionId, question, answer, note);
      setFile(written);
      onOpenArtifact?.(written.path);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const read = async (run) => {
    setError("");
    try {
      const got = await readTeaching(run.id);
      setReading(got);
      setText(got.answer ?? "");
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const keep = async () => {
    if (busy || kept) return;
    setBusy(true);
    setError("");
    try {
      await saveExemplar(reading.question ?? question, text.trim());
      setKept(true);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const tooLong = text.trim().length > EXAMPLE_CAP;

  return (
    <div className="mt-1 flex w-full max-w-[85%] flex-col gap-2 rounded-md border bg-background p-3 text-xs shadow-sm">
      <div className="flex items-center gap-2">
        <GraduationCap className="size-3.5 text-sky-600" />
        <span className="font-medium">
          {!file && "What was wrong with this reply?"}
          {file && !reading && "Read the file, then pick who to ask"}
          {reading && "What a bigger model would have done"}
        </span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={onClose} title="Close" aria-label="Close">
          <X className="size-3.5" />
        </button>
      </div>

      {!file && (
        <>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={1000}
            placeholder="Optional. For example: it should have looked in the file first."
            aria-label="What was wrong with this reply"
            className="w-full resize-y rounded border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <p className="text-muted-foreground">
            Nothing is sent yet. Enio writes a file with the request, what it did and the instructions it was
            given, for you to read first.
          </p>
          <div className="flex gap-2">
            <Button size="sm" className="h-7 text-xs" onClick={write} disabled={busy}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FileText className="size-3.5" />}
              Write the file
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {file && !reading && (
        <>
          <p className="text-muted-foreground">
            This file is what would leave this computer. It holds the request, each step Enio took and the
            instructions for that turn, which include whatever memory recalled for it.
          </p>
          <button
            type="button"
            onClick={() => onOpenArtifact?.(file.path)}
            className="inline-flex w-fit items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 hover:bg-muted"
          >
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="font-mono">{file.path.replace(/^.*\//, "")}</span>
          </button>
          <SendToAi path={file.path} onOpenArtifact={onOpenArtifact} onDone={read} />
        </>
      )}

      {reading && (
        <>
          <p>{reading.line}</p>
          {reading.remedy && <p className="text-muted-foreground">{reading.remedy}</p>}
          {reading.lesson && (
            <p className="text-muted-foreground">
              What {reading.who} would tell the model: <span className="text-foreground">{reading.lesson}</span>
            </p>
          )}
          {reading.canSaveExample && (
            <>
              {reading.caution && <p className="text-amber-700 dark:text-amber-400">{reading.caution}</p>}
              <textarea
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setKept(false);
                }}
                rows={6}
                aria-label="The reply to keep as an example"
                className="w-full resize-y rounded border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              <div className="flex items-center gap-2">
                <Button size="sm" className="h-7 text-xs" onClick={keep} disabled={busy || kept || tooLong || text.trim().length < 5}>
                  {kept ? <Check className="size-3.5" /> : busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  {kept ? "Kept as an example" : "Keep as an example"}
                </Button>
                <span className={tooLong ? "text-destructive" : "text-muted-foreground"}>
                  {text.trim().length} of {EXAMPLE_CAP} characters
                </span>
              </div>
              {/* The model's miss is the one a lesson can address: the
                  request goes to Train my model as an exercise, where a
                  cloud model does it and what it did is checked. */}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("enio:train", { detail: { task: reading.question ?? question } }))}
                className="w-fit text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                Show how in Train my model
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onOpenArtifact?.(reading.file)}
            className="w-fit text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            Open {reading.who}&apos;s answer as it came
          </button>
          <p className="text-muted-foreground">One answer about one reply. Take it as a pointer, not a measurement.</p>
        </>
      )}

      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}
