import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { AccountsPanel } from "@/components/AccountsPanel";
import { DataPanel } from "@/components/DataPanel";
import { MachinePanel } from "@/components/MachinePanel";
import { PairedDevice } from "@/components/PairGate";
import { RemoteAccessPanel } from "@/components/RemoteAccessPanel";
import { hasBridge } from "@/lib/host";
import { getApps, invalidateApps, setEditor } from "@/lib/computer-apps";
import { getSending, setSending } from "@/lib/capabilities";

/**
 * Enio's own setup, as distinct from what the user connects for themselves.
 *
 * Accounts carry an owner, and the owner used to be a switch in the connect
 * form that asked "whose account is this?" every time. Answered wrong once,
 * it sends mail under the wrong name, so the question became a door: an
 * account connected here is Enio's own; one connected under Connections is
 * the user's. The flag and the resolver are unchanged — a row can still be
 * moved to the other side — only the asking moved.
 */
export function SettingsDialog({ open, onOpenChange, onChanged, initialView = "list", wake = null }) {
  // Only in the desktop window: the choice is the main process's to keep.
  const [appearance, setAppearance] = useState("");
  useEffect(() => {
    if (open) window.maple?.getAppearance?.().then((a) => setAppearance(a ?? ""));
  }, [open]);
  const [error, setError] = useState("");
  const [view, setView] = useState("list");
  // Which code editor Enio hands code to. Detected from what is installed;
  // one found is used as is, several is a choice made here or at the first
  // "Edit in…", none says what Enio looked for.
  const [apps, setApps] = useState(null);

  useEffect(() => {
    if (open) {
      setError("");
      setView(initialView);
      invalidateApps();
      getApps().then(setApps);
    }
  }, [open, initialView]);

  const chooseEditor = async (id) => {
    try {
      setApps(await setEditor(id || null));
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col gap-3 sm:max-w-lg">
        <DialogHeader className="shrink-0">
          {view === "computer" ? (
            <>
              <button
                type="button"
                onClick={() => setView("list")}
                className="mb-1 inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> Settings
              </button>
              <DialogTitle>This computer</DialogTitle>
              <DialogDescription>
                What Enio found here, and what it can do with each thing today.
              </DialogDescription>
            </>
          ) : view === "data" ? (
            <>
              <button
                type="button"
                onClick={() => setView("list")}
                className="mb-1 inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> Settings
              </button>
              <DialogTitle>Your data</DialogTitle>
              <DialogDescription>
                Take what Enio holds for you to one file, or put a file back.
              </DialogDescription>
            </>
          ) : view === "add-account" ? (
            <>
              <button
                type="button"
                onClick={() => setView("list")}
                className="mb-1 inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> Settings
              </button>
              <DialogTitle>Connect Enio's own account</DialogTitle>
              <DialogDescription>
                Its identity: the address it sends from, the calendar it can be invited to. Your own
                accounts connect under Connections.
              </DialogDescription>
            </>
          ) : (
            <>
              <DialogTitle>Settings</DialogTitle>
              <DialogDescription>
                Enio's own setup. What you let it reach — your accounts, MCP servers — lives under
                Connections.
              </DialogDescription>
            </>
          )}
        </DialogHeader>

        {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}

        {view === "computer" && (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <MachinePanel onError={setError} onChanged={onChanged} />
          </div>
        )}

        {/* Mounted only while it is the page shown: it reads the whole data
            folder to say what is here, and a file looked at is not kept. */}
        {view === "data" && (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <DataPanel onError={setError} />
          </div>
        )}

        <div className={view === "computer" || view === "data" ? "hidden" : "min-h-0 flex-1 space-y-4 overflow-y-auto"}>
          {view !== "add-account" && (
            <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Enio's account
            </h3>
          )}
          <AccountsPanel
            owner="agent"
            view={view === "add-account" ? "add" : "list"}
            onView={(v) => setView(v === "add" ? "add-account" : "list")}
            onError={setError}
          />

          {view === "list" && <SendingRow onError={setError} />}

          {view === "list" && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                This computer
              </h3>
              <button
                type="button"
                onClick={() => setView("computer")}
                className="flex w-full items-center justify-between gap-3 rounded-md border p-3 text-left hover:bg-muted/50"
              >
                <span>
                  <span className="block text-sm font-medium">What Enio found here</span>
                  <span className="block text-[11px] text-muted-foreground">
                    Your apps and accounts, job by job, and what Enio can do with each today.
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </section>
          )}

          {/* The Mac app only: the file is a path the window's own panel
              gives, and the agent refuses both to anything but its own key. */}
          {view === "list" && hasBridge() && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Your data
              </h3>
              <button
                type="button"
                onClick={() => setView("data")}
                className="flex w-full items-center justify-between gap-3 rounded-md border p-3 text-left hover:bg-muted/50"
              >
                <span>
                  <span className="block text-sm font-medium">Export, or load from a file</span>
                  <span className="block text-[11px] text-muted-foreground">
                    Your conversations, memory, automations, apps and files in one zip. You pick what goes in.
                  </span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </section>
          )}

          {/* The Mac app only: keeping Enio running is the main process's,
              and pairing is refused to anything but this computer's own key. */}
          {view === "list" && hasBridge() && <RemoteAccessPanel onError={setError} />}
          {/* The other end of it: a device that was paired says with what. */}
          {view === "list" && !hasBridge() && <PairedDevice />}

          {/* Null where the agent cannot score a wake word (no voice add-on,
              or an agent from before there was one): no switch is drawn. */}
          {view === "list" && wake && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Voice
              </h3>
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <label className="text-sm font-medium" htmlFor="wake-word">
                    Wake word
                  </label>
                  <Switch id="wake-word" checked={wake.on} onCheckedChange={(on) => wake.onChange(on)} />
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Say &ldquo;Hey Enio&rdquo; or just &ldquo;Enio&rdquo; and Enio listens and
                  answers aloud, then goes back to waiting. While this is on the microphone is open, and the
                  system&rsquo;s microphone light stays lit. What it hears is checked on this computer for the
                  phrase and nothing else, and is not kept.
                </p>
                <p className="text-[11px] text-muted-foreground">
                  It turns on by itself while the face is shown, where the same switch is under the face. Turned on
                  here, it also listens with the face hidden.
                </p>
                {wake.stop && (
                  <>
                    <div className="flex items-center justify-between gap-3 border-t pt-2">
                      <label className="text-sm font-medium" htmlFor="voice-stop">
                        Stop by voice
                      </label>
                      <Switch id="voice-stop" checked={wake.stop.on} onCheckedChange={(on) => wake.stop.onChange(on)} />
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      While Enio is answering aloud in a voice conversation or with the wake word on, say
                      &ldquo;stop&rdquo; or &ldquo;Enio&rdquo; and it stops. The microphone stays open while Enio
                      speaks to hear that one word; nothing else said then is used. Turn this off if Enio cuts
                      itself short. Esc stops it either way.
                    </p>
                  </>
                )}
              </div>
            </section>
          )}

          {view !== "add-account" && appearance && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Appearance
              </h3>
              <div className="flex items-center gap-3 rounded-md border p-3">
                <label className="text-sm font-medium" htmlFor="appearance">
                  Window
                </label>
                <select
                  id="appearance"
                  className="h-7 rounded-md border bg-background px-2 text-xs"
                  value={appearance}
                  onChange={async (e) => setAppearance(await window.maple.setAppearance(e.target.value))}
                >
                  <option value="system">Same as this computer</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </div>
            </section>
          )}

          {view !== "add-account" && apps && (
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Your apps
              </h3>
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-3">
                  <label className="text-sm font-medium" htmlFor="code-editor">
                    Code editor
                  </label>
                  <select
                    id="code-editor"
                    className="h-7 rounded-md border bg-background px-2 text-xs"
                    value={apps.choice === "set" ? apps.editor?.id ?? "" : ""}
                    onChange={(e) => chooseEditor(e.target.value)}
                  >
                    <option value="">
                      {apps.choice === "detected" && apps.editor
                        ? `${apps.editor.name} (the one found)`
                        : apps.choice === "ambiguous"
                          ? "Not chosen yet"
                          : "None"}
                    </option>
                    {apps.editors
                      .filter((e) => e.installed)
                      .map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.name}
                        </option>
                      ))}
                  </select>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {apps.editors.some((e) => e.installed)
                    ? `Enio hands code to this editor: Edit in it from a file, Open in it from a project folder, or say "open the project in ${apps.editor?.name ?? "my editor"}". Found: ${apps.editors.filter((e) => e.installed).map((e) => e.name).join(", ")}.`
                    : "No code editor was found. Enio looks for Cursor, Visual Studio Code, VSCodium, Zed, Sublime Text, Nova and BBEdit; files still open with the system's default app."}
                </p>
              </div>
            </section>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}


/**
 * Whether a person's Send works on this computer, under the account Enio
 * sends from. It was an environment variable and a restart; the owner met
 * it as a sentence on a message card and asked for a switch here.
 *
 * It sends nothing. A message Enio wrote still waits for its own Send, and
 * this is what makes that press work. The agent turns it on for its own
 * key only, so from a paired phone the press answers with the reason,
 * which is shown as it came. Drawn as nothing until the agent has said
 * how it stands: a switch drawn off and then flipping on is a false "off".
 */
function SendingRow({ onError }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const look = () => getSending().then((s) => alive && setState(s));
    look();
    window.addEventListener("enio:sending-changed", look);
    return () => {
      alive = false;
      window.removeEventListener("enio:sending-changed", look);
    };
  }, []);
  if (!state) return null;
  const flip = async (on) => {
    setBusy(true);
    onError?.("");
    try {
      await setSending(on);
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-2" data-testid="settings-sending">
      <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Sending mail</h3>
      <div className="flex items-start justify-between gap-3 rounded-md border p-3">
        <label htmlFor="sending-mail" className="min-w-0">
          <span className="block text-sm font-medium">Let Send work</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {state.enabled
              ? "Send works on a message Enio wrote. Each message waits for your Send, except from a mail step of an automation that you set to send without asking."
              : "Off: a message Enio writes is kept as a draft, and Send does nothing. Turning this on sends nothing."}
            {state.fromEnv && " ENIO_EMAIL_SEND is set for this run and decides it."}
          </span>
        </label>
        <Switch id="sending-mail" checked={state.enabled} disabled={busy || state.fromEnv} onCheckedChange={flip} />
      </div>
    </section>
  );
}
