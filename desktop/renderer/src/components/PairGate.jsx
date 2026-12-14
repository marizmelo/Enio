import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { loadPairing, onPairing, pair, pairedWith, pairingScanner, unpair } from "@/lib/host";

const WHY = {
  shape: "That is not a pairing code. It comes from Enio on your computer: Settings, Remote access, Pair a phone.",
  address: "Nothing answered at that address. Check that this device is on your private network (Tailscale switched on), and that Enio is running on the computer.",
  key: "Enio answered and did not take that key. It may have been removed, or used up: pair again on the computer.",
};

/**
 * What a window with no bridge shows until it has been paired with an
 * Enio: the phone app's first screen, and a browser's.
 *
 * Nothing of the app is drawn under it. Every panel asks the agent for
 * something the moment it mounts, and before a pairing there is no agent
 * to ask, only this device's own loopback.
 */
export function PairGate({ children }) {
  // undefined while the store is read: neither screen is drawn for a
  // moment, so a paired phone does not flash the pairing form at launch.
  const [paired, setPaired] = useState(undefined);
  useEffect(() => {
    const stop = onPairing(setPaired);
    loadPairing().then(setPaired);
    return stop;
  }, []);
  if (paired === undefined) return null;
  return paired ? children : <PairScreen />;
}

function PairScreen() {
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [byHand, setByHand] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scan = pairingScanner();

  const submit = async (value) => {
    setBusy(true);
    setError("");
    const result = await pair(value);
    setBusy(false);
    // On success the gate hears of it and draws the app; nothing to do here.
    if (!result.ok) setError(WHY[result.why] ?? WHY.shape);
  };

  const scanned = async () => {
    setError("");
    let text = null;
    try {
      text = await scan();
    } catch {
      setError("The camera could not be used. Paste the code instead.");
      return;
    }
    if (text) submit(text);
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 p-6 pt-[max(1.5rem,env(safe-area-inset-top))]">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold">Pair with Enio</h1>
        <p className="text-sm text-muted-foreground">
          Enio runs on your computer. On it, open Settings, then Remote access, and press Pair a phone.
        </p>
      </header>

      {scan && (
        <Button disabled={busy} onClick={scanned}>
          Scan the code
        </Button>
      )}

      {byHand ? (
        <div className="space-y-2">
          <Input
            aria-label="Address"
            placeholder="https://your-mac.your-tailnet.ts.net"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            inputMode="url"
          />
          <Input
            aria-label="Key"
            placeholder="The device's key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            type="password"
            autoComplete="off"
          />
          <Button variant={scan ? "outline" : "default"} disabled={busy || !address.trim() || !key.trim()} onClick={() => submit({ base: address, key })}>
            {busy ? "Asking Enio…" : "Pair"}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <Textarea
            aria-label="Pairing code"
            placeholder="Or paste the code here"
            className="min-h-24 font-mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
          <Button variant={scan ? "outline" : "default"} disabled={busy || !code.trim()} onClick={() => submit(code.trim())}>
            {busy ? "Asking Enio…" : "Pair"}
          </Button>
        </div>
      )}

      <button type="button" className="w-fit text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setByHand((v) => !v)}>
        {byHand ? "Paste the code instead" : "Type the address and key instead"}
      </button>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </main>
  );
}

/**
 * Settings, on a device that was paired: which computer this is, and the
 * way to stop being paired with it.
 *
 * Forgetting throws the key away here and nowhere else. The computer still
 * lists this device until it is removed there (Settings, Remote access),
 * and only that makes the key useless to somebody who copied it. Said on
 * the button's own line, because "Forget" reads as if it did both.
 */
export function PairedDevice() {
  const [asking, setAsking] = useState(false);
  const paired = pairedWith();
  if (!paired) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">This device</h3>
      <div className="space-y-2 rounded-md border p-3">
        <p className="text-sm">
          Paired with Enio at <span className="break-all font-mono text-xs">{paired.base}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          Forgetting removes the key from this device. To stop the key working at all, also remove this device on
          the computer: Settings, Remote access.
        </p>
        {asking ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" autoFocus onClick={() => setAsking(false)}>
              Keep
            </Button>
            <Button size="sm" variant="destructive" onClick={() => unpair()}>
              Forget this computer
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
            Forget this computer…
          </Button>
        )}
      </div>
    </section>
  );
}
