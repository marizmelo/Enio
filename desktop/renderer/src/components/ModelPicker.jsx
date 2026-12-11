import { useCallback, useEffect, useState } from "react";
import { Cloud, KeyRound, LibraryBig } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentModel, switchModel } from "@/lib/recipes";
import { ModelsDialog } from "@/components/ModelsDialog";
import { CLOUD_CHANGED, fetchCloud, saveCloudChat } from "@/lib/cloud";

/**
 * Which model the machine runs, switchable from the window.
 *
 * The menu is only what is already downloaded, which is the whole point: those
 * switch on one click and cannot fail on a network. Anything that would have
 * to be fetched lives one item further down, in a dialog, because it is a
 * decision measured in gigabytes and minutes rather than in clicks.
 *
 * Switching restarts the model server underneath the agent while the agent —
 * and this window's session — stays up. The wait is real (a model is gigabytes
 * read off disk), so the picker says so instead of freezing.
 *
 * It is also where a cloud model is turned on for the conversation, and
 * where it is turned off: "which model answers me" is one question, and a
 * switch kept in a settings page would be a conversation leaving the
 * computer with nothing in sight saying so. While one is on, the name in
 * the bar is the cloud model's, with a cloud beside it. Turning it on is
 * one press and stays until it is turned off; the model on this computer
 * keeps running underneath, and is what answers again the moment it is.
 */
export function ModelPicker({ backendReady }) {
  const [current, setCurrent] = useState(null);
  const [available, setAvailable] = useState([]);
  const [switching, setSwitching] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [highlight, setHighlight] = useState(null);
  const [error, setError] = useState("");
  // Why this Enio cannot switch, in the agent's own sentence, or null.
  const [fixed, setFixed] = useState(null);
  // Who answers the conversation in place of the model above, or null;
  // and the providers that could.
  const [cloud, setCloud] = useState(null);
  const [providers, setProviders] = useState([]);

  // The escalation menu under a reply lives across the window from this
  // picker; an event is the door between them. Opening resets nothing else,
  // and the highlight names the model the recommendation was about.
  useEffect(() => {
    const onBrowse = (e) => {
      setHighlight(e.detail?.highlight ?? null);
      setBrowsing(true);
    };
    window.addEventListener("enio:browse-models", onBrowse);
    return () => window.removeEventListener("enio:browse-models", onBrowse);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await currentModel();
      setCurrent(data.current);
      setAvailable(data.available ?? []);
      setFixed(data.cannotSwitch ?? null);
    } catch {
      setCurrent(null);
    }
    // On its own try: a cloud listing that fails must not take the local
    // model's name out of the bar. Not read is shown as off only where
    // nothing was known before; a cloud model that is on stays drawn.
    try {
      const data = await fetchCloud();
      setCloud(data.chat ?? null);
      setProviders((data.targets ?? []).filter((t) => t.canChat));
    } catch {
      /* as it was */
    }
  }, []);

  // A key saved or cleared in Connections changes who can be picked, and
  // clearing the key of the provider in use turns it off.
  useEffect(() => {
    window.addEventListener(CLOUD_CHANGED, refresh);
    return () => window.removeEventListener(CLOUD_CHANGED, refresh);
  }, [refresh]);

  const answerWith = async (provider) => {
    setError("");
    try {
      const data = await saveCloudChat(provider);
      setCloud(data.chat ?? null);
      setProviders((data.targets ?? []).filter((t) => t.canChat));
      window.dispatchEvent(new CustomEvent(CLOUD_CHANGED));
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  useEffect(() => {
    if (backendReady) refresh();
  }, [backendReady, refresh]);

  if (!current) return null;

  const shortName = (id) => (id === "maple" ? "Maple" : id.split("/").pop());

  const pick = async (id) => {
    if (id === current || switching) return;
    setSwitching(true);
    setError("");
    try {
      await switchModel(id);
      setCurrent(id);
      // The dialog switches through here too, so the menu behind it cannot be
      // left naming the model that stopped running a minute ago.
      await refresh();
      // Whoever derives state from the running model (the upgrade
      // recommendation under replies) re-reads on this.
      window.dispatchEvent(new CustomEvent("enio:model-switched"));
    } catch (err) {
      setError(String(err?.message ?? err));
      throw err;
    } finally {
      setSwitching(false);
    }
  };

  return (
    <>
      {/* Refetched at every open: the dialog behind this menu deletes and
          downloads models, and a list fetched once at boot kept naming
          weights that were no longer on disk. One small request per open
          buys a menu that is never stale. */}
      <DropdownMenu onOpenChange={(open) => open && refresh()}>
        <DropdownMenuTrigger
          // min-w-0 and a truncating span: in a narrow window the name is
          // what gives, not the buttons beside it.
          className="flex min-w-0 items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted [-webkit-app-region:no-drag]"
          disabled={switching}
          title={
            error ||
            (cloud
              ? `${cloud.model} through the ${cloud.name} answers this conversation. Messages are sent to the provider.`
              : shortName(current)) ||
            undefined
          }
          data-testid="model-trigger"
        >
          {cloud && <Cloud className="size-3 shrink-0" data-testid="model-cloud-on" />}
          <span className="truncate">{switching ? "switching…" : cloud ? cloud.model : shortName(current)}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {/* Who answers the conversation. First, because while a cloud
              model is on it is the thing to know and the thing to undo. */}
          <DropdownMenuLabel className="max-w-64 text-xs font-normal whitespace-normal">
            <span className="block font-medium">Who answers</span>
            {cloud
              ? `A cloud model. Each message, and what Enio's tools return for it, is sent to the provider and billed to your key.`
              : "The model on this computer. Nothing leaves it."}
          </DropdownMenuLabel>
          <DropdownMenuItem className="text-xs" onClick={() => answerWith(null)} data-testid="answer-local">
            <span className="w-3">{cloud ? "" : "•"}</span>
            This computer ({shortName(current)})
          </DropdownMenuItem>
          {providers
            .filter((t) => t.available || t.id === cloud?.id)
            .map((t) => (
              <DropdownMenuItem key={t.id} className="text-xs" onClick={() => answerWith(t.id)} data-testid={`answer-${t.id}`}>
                <span className="w-3">{cloud?.id === t.id ? "•" : ""}</span>
                <Cloud className="size-3" />
                {t.name}
                {t.model ? <span className="text-muted-foreground">{t.model}</span> : null}
              </DropdownMenuItem>
            ))}
          {!providers.some((t) => t.available) && (
            <DropdownMenuItem
              className="text-xs"
              onClick={() => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"))}
              data-testid="answer-add-key"
            >
              <span className="w-3" />
              <KeyRound className="size-3" />
              Add a key to use a cloud model…
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {/* A model server Enio did not start, or a model fixed at launch:
              the models on disk are not offered, because picking one saved
              a choice this Enio would not act on. The reason stands where
              the list was. */}
          {fixed ? (
            <DropdownMenuLabel className="max-w-64 text-xs font-normal whitespace-normal" data-testid="model-fixed">
              <span className="block font-medium">{shortName(current)}</span>
              {fixed}
            </DropdownMenuLabel>
          ) : (
            <>
              <DropdownMenuLabel className="text-xs">
                Model — switching reloads the weights (a minute or so)
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {available.map((id) => (
                <DropdownMenuItem
                  key={id}
                  disabled={switching}
                  onClick={() => pick(id)}
                  className="text-xs"
                >
                  <span className="w-3">{id === current ? "•" : ""}</span>
                  {shortName(id)}
                </DropdownMenuItem>
              ))}
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-xs"
            onClick={() => setBrowsing(true)}
          >
            <LibraryBig className="size-3" />
            Other models…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ModelsDialog
        open={browsing}
        onOpenChange={(next) => {
          setBrowsing(next);
          if (!next) setHighlight(null);
        }}
        onSwitched={pick}
        highlight={highlight}
      />
    </>
  );
}
