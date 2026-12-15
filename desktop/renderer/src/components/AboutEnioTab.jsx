import { useCallback, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TipButton } from "@/components/TipButton";
import { addAboutEnio, fetchAboutEnio, forgetAboutEnio } from "@/lib/memory";

/**
 * About Enio: what the person writes about Enio himself, his tastes and
 * traits, as the end of a sentence that starts with his name.
 *
 * The page is the only way a line gets in. Nothing Enio does writes here,
 * which is why there is no "remember this about yourself" anywhere else,
 * and why a line that is refused says why in the agent's own words (a
 * line in the first person, one about who made him) instead of being
 * mended into something the person did not write.
 */
export function AboutEnioTab({ open, onError }) {
  const [view, setView] = useState(null);
  const [text, setText] = useState("");
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  const load = useCallback(async () => {
    try {
      setView(await fetchAboutEnio());
      onError("");
    } catch (err) {
      onError(String(err?.message ?? err));
    }
  }, [onError]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const add = async (e) => {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setSaid("");
    try {
      setView(await addAboutEnio(text.trim()));
      setText("");
    } catch (err) {
      setSaid(String(err?.message ?? err));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };
  const forget = (id) => async () => {
    try {
      setView(await forgetAboutEnio(id));
    } catch (err) {
      onError(String(err?.message ?? err));
    }
  };

  const name = view?.name ?? "Enio";
  const entries = view?.entries ?? [];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <p className="text-xs text-muted-foreground/70">
        What is true of {name}, in your words. A line comes into a reply when the message is about it.{" "}
        {name} never writes here.
      </p>
      <form onSubmit={add} className="mt-3 flex items-center gap-2" data-testid="about-enio-add">
        <span className="shrink-0 text-sm font-medium">{name}</span>
        <Input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="likes jazz"
          aria-label={`Finish the sentence: ${name} …`}
          className="h-8"
          maxLength={160}
        />
        <Button type="submit" size="sm" className="h-8" disabled={busy || !text.trim()}>
          Add
        </Button>
      </form>
      <p className="mt-1 min-h-4 text-xs text-destructive" aria-live="polite">
        {said}
      </p>
      {view && entries.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nothing yet. Try “likes jazz”, “is curious about space” or “’s favourite colour is green”.
        </p>
      )}
      {entries.length > 0 && (
        <ul className="mt-1 space-y-1">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start gap-2 rounded border px-2.5 py-1.5 text-sm">
              <span className="min-w-0 flex-1 break-words">{e.sentence}</span>
              {e.used > 0 && (
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums" title="Turns this line was put in front of the model">
                  ×{e.used}
                </span>
              )}
              <TipButton tip="Forget" className="size-6 shrink-0" onClick={forget(e.id)}>
                <Trash2 className="size-3" />
              </TipButton>
            </li>
          ))}
        </ul>
      )}
      {view && entries.length > view.asWhole && (
        // Where "tell me about yourself" stops is the agent's to say
        // (asWhole): it counts lines that fit, not a fixed number.
        <p className="mt-2 text-xs text-muted-foreground/70">
          Asked about {name} as a whole, the first {view.asWhole} come in, in this order. The rest come up
          when a message is near them.
        </p>
      )}
    </div>
  );
}
