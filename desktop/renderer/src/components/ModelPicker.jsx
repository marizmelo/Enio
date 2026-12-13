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
import { currentModel } from "@/lib/recipes";
import { MODEL_SWITCHED, MODEL_SWITCHING, MODEL_SWITCH_FAILED, switchLocalModel } from "@/lib/model-switch";
import { CLOUD_CHANGED, fetchCloud, saveCloudChat } from "@/lib/cloud";
import { modelName } from "@/lib/model-name";

// A group's heading and the one sentence under it: what a press there means.
const GROUP = "text-[11px] leading-snug font-normal whitespace-normal text-muted-foreground";

/**
 * Which model the machine runs, switchable from the window.
 *
 * The menu is only what is already downloaded, which is the whole point: those
 * switch on one click and cannot fail on a network. Anything that would have
 * to be fetched lives one item further down, in Connections under AI Models,
 * because it is a decision measured in gigabytes and minutes rather than in
 * clicks.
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
 *
 * So the menu is one list with one mark. It was two: "Who answers" with a
 * row for this computer and a row per provider, and under it the models on
 * disk with a mark of their own. The local model was named twice and two
 * rows were marked, and with a cloud model on the second mark read as the
 * one answering. Now a model on this computer is a row, a provider is a
 * row, and the mark is on whichever answers. Pressing a local model means
 * "this answers": the cloud model is turned off first, which is taking a
 * consent back and safe to do unasked, and then the model is loaded if it
 * is not the one already there. The local model that is loaded wears a
 * badge saying so whoever answers. It was drawn only while a cloud model
 * was on, where the mark is elsewhere, and the owner read its absence
 * after switching back as the model's name not having come up: which one
 * is loaded and which one answers are two facts, and with a cloud model on
 * they are two rows. Automations and schedules run on the loaded one, and
 * it is what a press returns to with no wait.
 */
export function ModelPicker({ backendReady }) {
  const [current, setCurrent] = useState(null);
  const [available, setAvailable] = useState([]);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  // Why this Enio cannot switch, in the agent's own sentence, or null.
  const [fixed, setFixed] = useState(null);
  // The catalogue, for what each model is called. Kept from the last
  // listing that was read, so a failed refresh does not rename the bar.
  const [catalogue, setCatalogue] = useState([]);
  // Who answers the conversation in place of the model above, or null;
  // and the providers that could.
  const [cloud, setCloud] = useState(null);
  const [providers, setProviders] = useState([]);

  const refresh = useCallback(async () => {
    try {
      const data = await currentModel();
      setCurrent(data.current);
      setAvailable(data.available ?? []);
      setFixed(data.cannotSwitch ?? null);
      if (Array.isArray(data.catalogue)) setCatalogue(data.catalogue);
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

  // Says whether it took, so a press that goes on to load a model does not
  // do so behind a cloud model that is still answering.
  const answerWith = async (provider) => {
    setError("");
    try {
      const data = await saveCloudChat(provider);
      setCloud(data.chat ?? null);
      setProviders((data.targets ?? []).filter((t) => t.canChat));
      window.dispatchEvent(new CustomEvent(CLOUD_CHANGED));
      return true;
    } catch (err) {
      setError(String(err?.message ?? err));
      return false;
    }
  };

  useEffect(() => {
    if (backendReady) refresh();
  }, [backendReady, refresh]);

  // A switch is the window's, not this menu's: the list of local models in
  // Connections starts one too, and the name in the bar must not go on
  // naming the model that stopped running a minute ago. So the menu hears
  // every switch the same way, its own included.
  useEffect(() => {
    const started = () => {
      setSwitching(true);
      setError("");
    };
    const done = () => {
      setSwitching(false);
      refresh();
    };
    const failed = (e) => {
      setSwitching(false);
      setError(String(e.detail?.message ?? ""));
      // The agent put the old model back; read which one runs.
      refresh();
    };
    window.addEventListener(MODEL_SWITCHING, started);
    window.addEventListener(MODEL_SWITCHED, done);
    window.addEventListener(MODEL_SWITCH_FAILED, failed);
    return () => {
      window.removeEventListener(MODEL_SWITCHING, started);
      window.removeEventListener(MODEL_SWITCHED, done);
      window.removeEventListener(MODEL_SWITCH_FAILED, failed);
    };
  }, [refresh]);

  if (!current) return null;

  const shortName = (id) => modelName(id, catalogue);

  const pick = async (id) => {
    if (id === current || switching) return;
    // What the bar shows while it loads and after is set by the events
    // above. Whoever derives state from the running model (the upgrade
    // recommendation under replies) re-reads on the same one.
    await switchLocalModel(id);
  };

  // The models on this computer that can be pressed. With the model fixed,
  // only the one that runs; and the one that runs is always among them,
  // whatever the listing of what is on disk says.
  const locals = fixed ? [current] : available.includes(current) ? available : [current, ...available];

  // "This one answers." The cloud model goes first: left on, the model
  // would load behind it and the conversation would still be leaving.
  const answerHere = async (id) => {
    if (switching) return;
    if (cloud && !(await answerWith(null))) return;
    // The trigger's title carries the error, set by the failed switch itself.
    if (id !== current) await pick(id).catch(() => {});
  };

  return (
    <>
      {/* Refetched at every open: the list in Connections deletes and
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
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel className="text-xs">Who answers</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className={GROUP}>
            <span className="block font-medium text-foreground">On this computer</span>
            Nothing leaves it.
            {!fixed && locals.length > 1 ? " Another model takes a minute or so to load." : ""}
          </DropdownMenuLabel>
          {locals.map((id) => {
            const loaded = id === current;
            return (
              <DropdownMenuItem
                key={id}
                disabled={switching}
                onClick={() => answerHere(id)}
                className="text-xs"
                data-testid={loaded ? "answer-local" : "answer-local-other"}
              >
                <span className="w-3 shrink-0" data-testid={loaded && !cloud ? "answers" : undefined}>
                  {loaded && !cloud ? "•" : ""}
                </span>
                <span className="truncate">{shortName(id)}</span>
                {loaded ? (
                  <span
                    className="ml-auto shrink-0 rounded-full bg-emerald-500/10 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                    title={
                      cloud
                        ? "Still loaded on this computer. Automations and schedules run on it."
                        : "Loaded on this computer."
                    }
                    data-testid="local-loaded"
                  >
                    loaded
                  </span>
                ) : null}
              </DropdownMenuItem>
            );
          })}
          {/* A model server Enio did not start, or a model fixed at launch:
              the other models on disk are not offered, because picking one
              saved a choice this Enio would not act on. The reason stands
              where the list was. */}
          {fixed ? (
            <DropdownMenuLabel className={GROUP} data-testid="model-fixed">
              {fixed}
            </DropdownMenuLabel>
          ) : null}
          {/* Each group ends on its own way to more. It was one line at the
              foot of the menu, "Other models…", which opened the models to
              download: under a list that also names cloud models the owner
              looked there for those. They are not the same act (a download
              that has to fit this machine, a key and a conversation that
              leaves it), so each line lands on its own side of the AI
              Models tab in Connections. */}
          <DropdownMenuItem
            className="text-xs"
            onClick={() => window.dispatchEvent(new CustomEvent("enio:browse-models", { detail: {} }))}
            data-testid="other-local-models"
          >
            <span className="w-3 shrink-0" />
            <LibraryBig className="size-3" />
            Other local models…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {/* Said whether or not one is on: it is what a press here starts. */}
          <DropdownMenuLabel className={GROUP}>
            <span className="block font-medium text-foreground">Cloud</span>
            Each message, and what Enio&apos;s tools return for it, is sent to the provider and billed to your key.
          </DropdownMenuLabel>
          {providers
            .filter((t) => t.available || t.id === cloud?.id)
            .map((t) => (
              <DropdownMenuItem key={t.id} className="text-xs" onClick={() => answerWith(t.id)} data-testid={`answer-${t.id}`}>
                <span className="w-3 shrink-0" data-testid={cloud?.id === t.id ? "answers" : undefined}>
                  {cloud?.id === t.id ? "•" : ""}
                </span>
                <Cloud className="size-3 shrink-0" />
                <span className="shrink-0">{t.name}</span>
                {t.model ? <span className="truncate text-muted-foreground">{t.model}</span> : null}
              </DropdownMenuItem>
            ))}
          {/* Always there, in the words the menu under a reply uses: with
              a key saved it was missing, and the only way to a second
              provider was to know where Connections keeps them. It opens a
              panel and sends nothing. */}
          <DropdownMenuItem
            className="text-xs"
            onClick={() => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"))}
            data-testid="answer-add-key"
          >
            <span className="w-3 shrink-0" />
            <KeyRound className="size-3" />
            {providers.some((t) => t.available) ? "Add another cloud model…" : "Set up a cloud model…"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
