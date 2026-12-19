import { useCallback, useEffect, useState } from "react";
import { Check, KeyRound, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CLOUD_CHANGED, checkCloudKey, fetchCloud, saveAskWhenStuck, saveCloudKey, saveCloudModel, allowCloudEnvKey } from "@/lib/cloud";

/**
 * Where a cloud model's key is saved, and which model it is asked for.
 *
 * The agent has held these since the hand-off was built (cloud.ts), and
 * the window had nowhere to enter one: a key could only be exported in
 * the shell that started the app.
 *
 * A key goes one way. The field is a password field, it is cleared the
 * moment the key is saved, and nothing the agent sends back holds it, so
 * what is shown afterwards is only that one is saved. Nothing here sends
 * anything to a model: a hand-off is still a file you read and a button
 * you press, and a cloud model answering the conversation is turned on in
 * the model menu at the foot of the window, never by saving a key.
 *
 * One setting here does start a send: who is asked how a request is done
 * when Enio's own model is stuck on it, without waiting for a press. It is
 * off until picked, it says what leaves, and taking the key away turns it
 * off. What it starts is Learn how's one question, once for a request.
 */
export function CloudModelsPanel({ onError }) {
  const [targets, setTargets] = useState(null);
  const [drafts, setDrafts] = useState({}); // provider -> key being typed
  // Per provider: saving one must not grey out, or un-grey, another.
  const [busy, setBusy] = useState({});
  const [checks, setChecks] = useState({}); // provider -> { ok, models?, error? }
  // Who is asked by itself when Enio is stuck: a provider's id, or "" for nobody.
  const [stuck, setStuck] = useState("");
  const [settingStuck, setSettingStuck] = useState(false);

  const took = useCallback((data) => {
    setStuck(data.stuck?.id ?? "");
    setTargets(data.targets ?? []);
    window.dispatchEvent(new CustomEvent(CLOUD_CHANGED));
    return data.targets ?? [];
  }, []);
  useEffect(() => {
    fetchCloud()
      .then((d) => {
        setStuck(d.stuck?.id ?? "");
        setTargets(d.targets ?? []);
      })
      .catch((err) => {
        setTargets([]);
        onError?.(String(err?.message ?? err));
      });
  }, [onError]);

  const during = async (provider, work) => {
    setBusy((b) => ({ ...b, [provider]: true }));
    try {
      await work();
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy((b) => ({ ...b, [provider]: false }));
    }
  };
  const check = (provider) =>
    during(provider, async () => {
      let result;
      try {
        result = await checkCloudKey(provider);
      } catch (err) {
        result = { ok: false, error: String(err?.message ?? err) };
      }
      setChecks((c) => ({ ...c, [provider]: result }));
    });
  const forget = (provider) => setChecks((c) => ({ ...c, [provider]: undefined }));
  const save = (provider) => {
    const key = (drafts[provider] ?? "").trim();
    if (!key) return;
    onError?.("");
    during(provider, async () => {
      const now = took(await saveCloudKey(provider, key));
      // Out of the field and out of this window's memory as soon as it is saved.
      setDrafts((d) => ({ ...d, [provider]: "" }));
      forget(provider);
      if (now.find((t) => t.id === provider)?.canCheck) {
        const result = await checkCloudKey(provider).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
        setChecks((c) => ({ ...c, [provider]: result }));
      }
    });
  };
  const remove = (provider) => {
    onError?.("");
    during(provider, async () => {
      took(await saveCloudKey(provider, ""));
      // What was said about the key that is gone is not about the next one.
      forget(provider);
    });
  };
  const useEnv = (provider, use) => {
    onError?.("");
    during(provider, async () => {
      took(await allowCloudEnvKey(provider, use));
      forget(provider);
    });
  };
  const chooseModel = (provider, model) => {
    onError?.("");
    during(provider, async () => {
      took(await saveCloudModel(provider, model));
    });
  };

  // Read before the request, as the value is the event's and the select is
  // back at its old one by the time the answer arrives.
  const chooseStuck = async (provider) => {
    onError?.("");
    setSettingStuck(true);
    try {
      took(await saveAskWhenStuck(provider || null));
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setSettingStuck(false);
    }
  };

  if (targets === null) return <p className="p-3 text-xs text-muted-foreground">Loading…</p>;
  const apis = targets.filter((t) => t.kind === "api");
  const clis = targets.filter((t) => t.kind === "cli");

  return (
    <div className="space-y-2" data-testid="cloud-models">
      <p className="text-xs text-muted-foreground">
        For <span className="font-medium text-foreground">Ask a bigger model</span>: Enio writes the task up as a file, and
        you choose who to send it to. Nothing is sent on its own. A key saved here stays on this Mac, in a file only your
        account can read, and is used only by a press that names the provider. What the provider charges is billed to
        that key.
      </p>
      <p className="text-xs text-muted-foreground" data-testid="cloud-chat-note">
        A key for Claude, OpenAI or Gemini can also{" "}
        <span className="font-medium text-foreground">answer the conversation</span> in place of the model on this Mac.
        That is off until you turn it on in the model menu at the foot of the window. While it is on, each message and
        what Enio's tools return for it is sent to the provider, and every such reply is marked with the model's name.
        The arrow under a reply does the same for that one reply, with the setting left off: it lists the models that
        hold a key here.
      </p>
      <div className="rounded-md border">
        {apis.map((t) => {
          const checked = checks[t.id];
          const models = checked?.ok ? checked.models : [];
          const working = Boolean(busy[t.id]);
          return (
            <div key={t.id} className="space-y-2 border-b px-3 py-2.5 last:border-b-0" data-provider={t.id}>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`size-2 shrink-0 rounded-full ${t.available ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
                  title={t.available ? "A key is held" : "No key"}
                />
                <p className="text-sm font-medium">{t.name}</p>
                <span className="text-xs text-muted-foreground">{t.detail}</span>
                {t.keyFrom === "saved" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 gap-1 px-2 text-xs text-muted-foreground"
                    disabled={working}
                    onClick={() => remove(t.id)}
                  >
                    <Trash2 className="size-3.5" /> Remove key
                  </Button>
                )}
                {t.keyFrom === "env" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="ml-auto h-7 px-2 text-xs text-muted-foreground"
                    disabled={working}
                    onClick={() => useEnv(t.id, false)}
                  >
                    Stop using it
                  </Button>
                )}
              </div>

              {t.envOffered && (
                // An exported key is the person's, for their other tools.
                // Enio uses it only once they say so here.
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="cloud-env-offer">
                  <span>
                    A key is exported as <span className="font-mono">{t.envOffered}</span> in the environment Enio was started in. It
                    is not being used.
                  </span>
                  <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={working} onClick={() => useEnv(t.id, true)}>
                    Use that key
                  </Button>
                </p>
              )}

              <form
                className="flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  save(t.id);
                }}
              >
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${t.name} key`}
                  placeholder={t.keyFrom === "saved" ? "Paste a new key to replace the saved one" : "Paste your API key"}
                  value={drafts[t.id] ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, [t.id]: e.target.value }))}
                  className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <Button type="submit" size="sm" className="h-8 gap-1" disabled={working || !(drafts[t.id] ?? "").trim()}>
                  {working ? <Loader2 className="size-3.5 animate-spin" /> : <KeyRound className="size-3.5" />}
                  Save
                </Button>
              </form>

              {t.available && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label htmlFor={`cloud-model-${t.id}`} className="text-muted-foreground">
                    Model
                  </label>
                  <input
                    id={`cloud-model-${t.id}`}
                    list={`cloud-models-${t.id}`}
                    defaultValue={t.model}
                    key={t.model}
                    spellCheck={false}
                    autoComplete="off"
                    onBlur={(e) => e.target.value.trim() !== t.model && chooseModel(t.id, e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    className="h-7 w-56 rounded-md border bg-transparent px-2 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  />
                  <datalist id={`cloud-models-${t.id}`}>
                    {models.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  {t.model !== t.defaultModel && (
                    <button
                      type="button"
                      className="text-muted-foreground underline-offset-2 hover:underline"
                      onClick={() => chooseModel(t.id, "")}
                    >
                      back to {t.defaultModel}
                    </button>
                  )}
                  {t.canCheck && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="ml-auto h-7 gap-1 px-2 text-xs"
                      disabled={working}
                      onClick={() => check(t.id)}
                      title="Asks the provider which models this key can use. It costs nothing."
                    >
                      {working ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                      Check the key
                    </Button>
                  )}
                </div>
              )}
              {t.available && !t.canCheck && (
                <p className="text-xs text-muted-foreground">
                  This provider has no list of models to ask for, so the key cannot be checked here: it is first tried when you
                  send something. Type the model's name as the provider writes it.
                </p>
              )}
              {t.available && checked && (
                <p className={`text-xs ${checked.ok ? "text-emerald-600" : "text-destructive"}`} data-testid="cloud-check">
                  {!checked.ok
                    ? checked.error
                    : checked.models.includes(t.model)
                      ? `The key works, and it can use ${t.model}.`
                      : `The key works, but ${t.model} is not one of the ${checked.models.length} models it can use. Pick one in the Model box.`}
                </p>
              )}
              {!t.available && (
                <p className="text-xs text-muted-foreground">
                  A key is made in your account with the provider:{" "}
                  <span className="select-all font-mono">{String(t.keysAt ?? "").replace(/^https:\/\//, "")}</span>
                </p>
              )}
            </div>
          );
        })}
      </div>
      <div className="space-y-1.5 rounded-md border px-3 py-2.5" data-testid="cloud-stuck">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="cloud-stuck" className="text-sm font-medium">
            When Enio is stuck
          </label>
          <select
            id="cloud-stuck"
            value={stuck}
            disabled={settingStuck}
            onChange={(e) => chooseStuck(e.target.value)}
            className="ml-auto h-7 max-w-full rounded-md border bg-transparent px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="">Wait for me to ask</option>
            {apis
              .filter((t) => t.available || t.id === stuck)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  Ask {t.name} how, without waiting
                </option>
              ))}
          </select>
        </div>
        <p className="text-xs text-muted-foreground">
          Stuck means Enio's own model was asked to do something on this computer and proposed nothing, its plan failed
          when it ran, or the plan it wrote has a step Enio can tell is wrong before running it. A card under the reply
          then offers to ask a cloud model how it is done. Left on <span className="font-medium text-foreground">Wait for me</span>,
          nothing is sent until you press. Set to a provider, that first question is sent by itself, once for a request:
          your request as you typed it, what kind of computer this is, and the definition of Enio's plan tool. Not the
          conversation, no file, nothing a tool read. The answer is shown and never run, and any plan still waits for you.
          {apis.every((t) => !t.available) ? " Save a key above to be able to pick a provider." : ""}
        </p>
      </div>
      {clis.length > 0 && (
        <p className="text-xs text-muted-foreground">
          No key is needed for an agent you already have installed and signed in to:{" "}
          {clis.map((t, i) => (
            <span key={t.id}>
              {i > 0 && ", "}
              <span className={t.available ? "text-foreground" : ""}>{t.label}</span> ({t.available ? "installed" : "not installed"})
            </span>
          ))}
          . GitHub Copilot has no API key: it is used through its CLI.
        </p>
      )}
    </div>
  );
}
