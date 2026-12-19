import { useCallback, useEffect, useState } from "react";
import { Mail, Pencil, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { agentBase, agentToken } from "@/lib/host";
import { setSending } from "@/lib/capabilities";
import { renderMarkdownish } from "@/lib/markdown";
import { openExternal } from "@/lib/outside";

/**
 * A message Enio wrote, waiting for a person to send it.
 *
 * Enio cannot send mail: the tool writes a draft and stops, and this card
 * is where it leaves from. So the card is not a preview of something that
 * already happened. Send is the act, and it sends the stored message, not
 * the text in the reply above it -- which is why the card asks the server
 * what the message is now instead of trusting the props it was drawn
 * with: it may have been edited in another window, replaced by a newer
 * version, or sent from a terminal.
 *
 * Every edit is saved to the stored message before anything is sent, and
 * a send names the revision that was on screen. What was read is what
 * goes.
 *
 *   enio:outbox-changed  any card → every card: look again
 *   enio:flow-outcome    this card → thread: the reply to append
 */
export function MailWidget({ id, sessionId = null, showBody = false, ...first }) {
  const [draft, setDraft] = useState({ status: "pending", ...first });
  const [open, setOpen] = useState(false);
  // The sheet shows the message as it will be read; the text it is written
  // in, marks and all, is one press away. A message is read far more often
  // than it is changed, and the owner read "**Title**:" on the card as
  // markdown about to be sent.
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  // The sheet's own copy, so typing is not a request per key.
  const [form, setForm] = useState(null);

  const api = useCallback(async (path, init) => {
    const token = await agentToken();
    const res = await fetch(`${agentBase()}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    // A refusal can carry the draft as it now stands (a failed send does):
    // show that, or the next press would name a revision that has moved.
    if (data?.draft) setDraft(data.draft);
    if (!res.ok) throw new Error(data?.error?.message ?? `Failed (${res.status})`);
    return data;
  }, []);

  const refresh = useCallback(() => {
    api(`/outbox/${id}`).catch(() => {
      /* The card keeps what it was drawn with; a press will say why. */
    });
  }, [api, id]);

  useEffect(() => {
    refresh();
    // A newer version of this message may just have been written: the
    // older card has to stop offering to send.
    window.dispatchEvent(new CustomEvent("enio:outbox-changed", { detail: { from: id } }));
    const onChanged = (e) => {
      if (e.detail?.from !== id) refresh();
    };
    window.addEventListener("enio:outbox-changed", onChanged);
    // The switch Send is held to was pressed, here or in Settings.
    window.addEventListener("enio:sending-changed", refresh);
    return () => {
      window.removeEventListener("enio:outbox-changed", onChanged);
      window.removeEventListener("enio:sending-changed", refresh);
    };
  }, [id, refresh]);

  const waiting = draft.status === "pending";
  const to = draft.to ?? [];
  const cc = draft.cc ?? [];
  const dirty =
    form !== null &&
    (form.to !== to.join(", ") ||
      form.cc !== cc.join(", ") ||
      form.subject !== draft.subject ||
      form.body !== draft.body);

  const openSheet = () => {
    setEditing(false);
    setForm({ to: to.join(", "), cc: cc.join(", "), subject: draft.subject ?? "", body: draft.body ?? "" });
    setError("");
    setOpen(true);
  };

  /** Write the sheet's text to the stored message. Returns the revision a
   *  send should name, or null when the edit was refused. */
  const save = async () => {
    if (!dirty) return draft.revision;
    const data = await api(`/outbox/${id}`, {
      method: "PUT",
      body: JSON.stringify({ revision: draft.revision, ...form }),
    });
    setForm({
      to: data.draft.to.join(", "),
      cc: data.draft.cc.join(", "),
      subject: data.draft.subject,
      body: data.draft.body,
    });
    return data.draft.revision;
  };

  const settle = (data) => {
    setForm(null);
    window.dispatchEvent(new CustomEvent("enio:outbox-changed", { detail: { from: id } }));
    if (data.reply && (data.draft?.sessionId ?? sessionId)) {
      window.dispatchEvent(
        new CustomEvent("enio:flow-outcome", {
          detail: { sessionId: data.draft?.sessionId ?? sessionId, reply: data.reply },
        }),
      );
    }
    setOpen(false);
  };

  const run = async (what, work) => {
    if (busy) return false;
    setBusy(what);
    setError("");
    try {
      await work();
      return true;
    } catch (err) {
      setError(String(err?.message ?? err));
      // A refusal means the card is behind (edited, sent or discarded
      // somewhere else): look again, so the next press names what is there.
      refresh();
      return false;
    } finally {
      setBusy("");
    }
  };

  const send = () =>
    run("send", async () => {
      // Edits go first, wherever the button is: text typed in the sheet
      // and not yet saved is still what the person last read.
      const revision = dirty ? await save() : draft.revision;
      settle(await api(`/outbox/${id}/send`, { method: "POST", body: JSON.stringify({ revision }) }));
    });

  // Closing the sheet keeps what was typed: saved to the stored message,
  // so the card's Send cannot send the text from before the edit. If the
  // save is refused the sheet stays open with the reason.
  const closeSheet = async (next) => {
    if (next) return setOpen(true);
    if (dirty && waiting) {
      const saved = await run("save", save);
      if (!saved) return;
    }
    setOpen(false);
    setForm(null);
  };
  const discard = () =>
    run("discard", async () => settle(await api(`/outbox/${id}/discard`, { method: "POST", body: "{}" })));
  // Turns the switch on and sends nothing: the message waits for its own
  // Send, which this makes work. Two presses, and the second names who it
  // goes to.
  const turnSendingOn = () =>
    run("sending", async () => {
      await setSending(true);
      refresh();
    });

  const whom = to.length === 1 ? to[0] : `${to.length} people`;
  const status = {
    pending: draft.edited ? "Not sent · you changed it" : "Not sent · waiting for you",
    sending: "Sending…",
    sent: "Sent",
    discarded: "Discarded · nothing was sent",
    replaced: "Replaced by a newer version below",
  }[draft.status];
  const sendLabel = busy === "send" ? "Sending…" : `Send to ${whom}`;
  // Said before the press, not after it.
  const off = draft.sendingOn === false;

  return (
    <>
      <div className="my-2 rounded-md border px-3 py-2">
        {/* The message and its state get the whole width; the buttons sit
            under them. Side by side, "Send to ana@example.net" and two
            more buttons left the state line room for "Not s…". */}
        <div className="flex items-start gap-3">
          <Mail className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{draft.subject}</p>
            <p className="text-xs text-muted-foreground">
              To {to.join(", ")}
              {cc.length > 0 ? ` · cc ${cc.join(", ")}` : ""} · {status}
            </p>
          </div>
          {!waiting && (
            <Button size="sm" variant="ghost" onClick={openSheet}>
              View
            </Button>
          )}
        </div>
        {waiting && (
          <div className="mt-2 flex flex-wrap items-center gap-1 pl-7">
            <Button size="sm" disabled={off || busy !== ""} onClick={send}>
              <Send className="mr-1 size-3.5" />
              {sendLabel}
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== ""} onClick={openSheet}>
              <Pencil className="mr-1 size-3.5" />
              Edit
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== ""} onClick={discard}>
              <X className="mr-1 size-3.5" />
              Discard
            </Button>
          </div>
        )}
        {/* Where no reply above the card shows the message (a run's panel),
            the card does, drawn: what is read here is what Send sends. */}
        {showBody && draft.body && <Drawn html={draft.html} text={draft.body} className="mt-2 max-h-72 overflow-y-auto" />}
        {waiting && off && <SendingOff fromEnv={draft.sendingFromEnv === true} busy={busy} onTurnOn={turnSendingOn} />}
        {waiting && draft.ccNote && (
          <p className="mt-1.5 text-xs text-amber-600">{draft.ccNote}</p>
        )}
        <HowWritten notes={draft.origin?.notes} />
        {waiting && draft.lastError && (
          <p className="mt-1.5 text-xs text-destructive">{draft.lastError}</p>
        )}
        {/* Not when it is the reason already shown above: a failed send
            comes back both as the request's error and on the draft. */}
        {!open && error && error !== draft.lastError && (
          <p className="mt-1.5 text-xs text-destructive">{error}</p>
        )}
      </div>

      <Sheet open={open} onOpenChange={closeSheet}>
        <SheetContent className="w-full sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>{waiting ? "Send this message?" : status}</SheetTitle>
            <SheetDescription>
              From {draft.sender ?? draft.from}
              {waiting ? ". What you see here is what will be sent." : ""}
            </SheetDescription>
          </SheetHeader>

          {form && (
            <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4">
              {[
                ["to", "To"],
                ["cc", "Cc"],
                ["subject", "Subject"],
              ].map(([key, label]) => (
                <label key={key} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="w-14 shrink-0">{label}</span>
                  <input
                    value={form[key]}
                    readOnly={!waiting}
                    spellCheck={key === "subject"}
                    onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                    className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm text-foreground"
                  />
                </label>
              ))}
              {editing ? (
                <textarea
                  value={form.body}
                  readOnly={!waiting}
                  autoFocus
                  aria-label="The message's text"
                  onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
                  className="min-h-[240px] w-full flex-1 resize-y rounded-md border bg-background px-3 py-2 text-sm leading-relaxed outline-none"
                />
              ) : (
                <Drawn html={form.body === draft.body ? draft.html : null} text={form.body} className="min-h-[240px] flex-1 overflow-y-auto" />
              )}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {waiting && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-xs"
                    disabled={busy !== ""}
                    // Back to reading saves what was typed first: the
                    // drawing is the agent's, of the stored message.
                    onClick={() => (editing && dirty ? run("save", async () => { await save(); setEditing(false); }) : setEditing((e) => !e))}
                    data-testid="mail-edit-text"
                  >
                    {editing ? "Show as it will be read" : "Edit the text"}
                  </Button>
                )}
                <span>
                  {editing
                    ? "Marks such as ** and - are not sent as typed: they become bold and lists."
                    : "Shown as it will be read. Where only plain text can be sent, it goes without the formatting."}
                </span>
              </div>
              {draft.result && !waiting && (
                <p className="text-xs text-muted-foreground">{draft.result}</p>
              )}
              {waiting && draft.ccNote && <p className="text-xs text-amber-600">{draft.ccNote}</p>}
              <HowWritten notes={draft.origin?.notes} inSheet />
              {waiting && draft.lastError && (
                <p className="text-xs text-destructive">{draft.lastError}</p>
              )}
              {waiting && off && <SendingOff fromEnv={draft.sendingFromEnv === true} busy={busy} onTurnOn={turnSendingOn} inSheet />}
              {error && error !== draft.lastError && <p className="text-sm text-destructive">{error}</p>}
            </div>
          )}

          <SheetFooter className="flex-row flex-wrap items-center gap-2">
            {waiting ? (
              <>
                <Button disabled={off || busy !== ""} onClick={send}>
                  <Send className="mr-1 size-3.5" />
                  {sendLabel}
                </Button>
                <Button
                  variant="outline"
                  disabled={!dirty || busy !== ""}
                  onClick={() => run("save", save)}
                >
                  {busy === "save" ? "Saving…" : "Save changes"}
                </Button>
                <Button variant="ghost" disabled={busy !== ""} onClick={discard}>
                  <X className="mr-1 size-3.5" />
                  Discard
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => closeSheet(false)}>
                Close
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}

/**
 * Said under a waiting message while sending is off on this computer, with
 * the switch that turns it on. The switch sends nothing: Send is still the
 * person's own press, on the message they read. With ENIO_EMAIL_SEND set
 * the variable decides for this run and the switch would change nothing,
 * so it is not offered.
 */
/**
 * How the message came to say what it says: the agent's own sentences,
 * kept with the message and sent to nobody. Shut until asked for, because
 * the card is about the message; drawn as they came, since each is a
 * sentence the agent wrote.
 */
function HowWritten({ notes, inSheet = false }) {
  if (!Array.isArray(notes) || notes.length === 0) return null;
  return (
    <details className={`${inSheet ? "" : "mt-1.5 pl-7 "}text-xs text-muted-foreground`} data-testid="mail-notes">
      <summary className="cursor-pointer select-none">How this was written (not part of the message)</summary>
      <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-4">
        {notes.map((note, i) => (
          <li key={i}>{String(note)}</li>
        ))}
      </ul>
    </details>
  );
}

/**
 * The message as it will be read: bold as bold, a list as a list, an
 * address as a link. `html` is the agent's own drawing of the stored
 * message, the one a send carries (mailHtml, which escapes everything
 * before it writes a tag). Where there is none, an agent from before it
 * or text not saved yet, the window's renderer draws the same marks. A
 * link opens in the person's browser, never in this window.
 */
function Drawn({ html = null, text, className = "" }) {
  return (
    <div
      // The window's stylesheet takes the numbers and bullets off every
      // list; a mail client does not, so they are put back here.
      className={`rounded-md border bg-background px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] [&_ol]:list-decimal [&_ul]:list-disc ${className}`}
      data-testid="mail-drawn"
      onClick={(e) => {
        const link = e.target.closest?.("a[href]");
        if (!link) return;
        e.preventDefault();
        const href = link.getAttribute("href") ?? "";
        if (/^(?:https?:\/\/|mailto:)/i.test(href)) openExternal(href);
      }}
      dangerouslySetInnerHTML={{ __html: typeof html === "string" && html ? html : renderMarkdownish(String(text ?? "")) }}
    />
  );
}

function SendingOff({ fromEnv, busy, onTurnOn, inSheet = false }) {
  if (fromEnv) {
    return (
      <p className={`${inSheet ? "" : "mt-1.5 "}text-xs text-muted-foreground`}>
        Sending is switched off on this computer: ENIO_EMAIL_SEND is set for this run and decides it.
        Until then this stays here as a draft.
      </p>
    );
  }
  return (
    <div className={`${inSheet ? "" : "mt-1.5 pl-7 "}flex flex-wrap items-center gap-x-2 gap-y-1`} data-testid="sending-off">
      <p className="min-w-0 flex-[1_1_14rem] text-xs text-muted-foreground">
        Sending is off on this computer, so this stays here as a draft. Turning it on makes Send work
        for every message Enio writes; nothing is sent until you press Send.
      </p>
      <Button size="sm" variant="outline" className="shrink-0" disabled={busy !== ""} onClick={onTurnOn} data-testid="sending-turn-on">
        {busy === "sending" ? "Turning on…" : "Turn sending on"}
      </Button>
    </div>
  );
}
