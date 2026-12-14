import { useEffect, useMemo, useState } from "react";
import { Smartphone, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ago, getDevices, pairDevice, qrRows, removeDevice, setAddress } from "@/lib/devices";

/**
 * Using Enio away from this computer: kept running with the window closed,
 * and the phones that were paired with it.
 *
 * Drawn in the Mac app only. Both halves are this computer's to decide: the
 * first is kept by the main process, and pairing is refused by the agent to
 * anything but the main key, which a phone is never given.
 *
 * A pairing's code is on screen until Done and in this component's state
 * and nowhere else. It holds a key, so it is not kept, not logged, and gone
 * when the dialog closes.
 */
function QrCode({ text }) {
  const rows = useMemo(() => qrRows(text), [text]);
  // Four squares of white all round: a scanner finds the code by its edge.
  const quiet = 4;
  const size = rows.length + quiet * 2;
  const path = rows
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + quiet} ${y + quiet}h1v1h-1z` : "")))
    .join("");
  return (
    // Black on white whatever the window's colours are: a camera reads
    // contrast, and a dark theme's code is one many will not read.
    <svg viewBox={`0 0 ${size} ${size}`} className="size-56 rounded-md bg-white" role="img" aria-label="Pairing code" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

export function RemoteAccessPanel({ onError }) {
  const [background, setBackground] = useState(null);
  const [state, setState] = useState(null);
  const [address, setAddressText] = useState("");
  const [name, setName] = useState("");
  const [pairing, setPairing] = useState(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      const next = await getDevices();
      setState(next);
      setAddressText((typed) => typed || next.address || next.suggested || "");
    } catch (err) {
      onError?.(String(err?.message ?? err));
    }
  };

  useEffect(() => {
    window.maple?.getBackground?.().then(setBackground);
    refresh();
    // Once, when the section is first drawn.
  }, []);

  const guarded = async (work) => {
    setBusy(true);
    onError?.("");
    try {
      await work();
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const saveAddress = () =>
    guarded(async () => {
      const saved = await setAddress(address.trim());
      setAddressText(saved.address ?? "");
      await refresh();
    });

  const pair = () =>
    guarded(async () => {
      // The address in the box is the one the code will hold: saved first,
      // so a person who typed it and pressed Pair is not told to save it.
      if (address.trim() !== (state?.address ?? "")) await setAddress(address.trim());
      const made = await pairDevice(name.trim());
      setPairing(made);
      setName("");
      await refresh();
    });

  const remove = (id) =>
    guarded(async () => {
      await removeDevice(id);
      await refresh();
    });

  const devices = state?.devices ?? [];

  return (
    <section className="space-y-2">
      <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Remote access</h3>

      {background && (
        <div className="space-y-2 rounded-md border p-3">
          <div className="flex items-center justify-between gap-3">
            <label className="text-sm font-medium" htmlFor="keep-running">
              Keep Enio running in the background
            </label>
            <Switch
              id="keep-running"
              checked={background.on}
              onCheckedChange={async (on) => setBackground(await window.maple.setBackground(on))}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            Enio goes on answering with this window closed, is started again if it stops, and keeps this computer
            from sleeping. It is in the menu bar; Quit Enio there stops it.
            {background.atLogin
              ? " It also starts when you log in."
              : " This is not the installed app, so it will not start when you log in."}
          </p>
          <p className="text-[11px] text-muted-foreground">
            A locked screen still needs you: Enio can run commands behind it, and cannot see or click what is on it.
          </p>
        </div>
      )}

      <div className="space-y-3 rounded-md border p-3">
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="pairing-address">
            Where a phone reaches this computer
          </label>
          <div className="flex gap-2">
            <Input
              id="pairing-address"
              className="h-8 font-mono text-xs"
              placeholder="https://your-mac.your-tailnet.ts.net"
              value={address}
              onChange={(e) => setAddressText(e.target.value)}
              spellCheck={false}
              autoCapitalize="off"
            />
            <Button size="sm" variant="outline" disabled={busy || address.trim() === (state?.address ?? "")} onClick={saveAddress}>
              Save
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            The https address this computer has on your own private network (Tailscale). Enio does not set that up
            and is not put on the internet: the Remote access page of the docs has the steps.
            {state?.suggested && !state.address ? " The one filled in is what Tailscale on this computer reports." : ""}
          </p>
        </div>

        {devices.length > 0 && (
          <ul className="divide-y rounded-md border">
            {devices.map((device) => (
              <li key={device.id} className="flex items-center gap-2 px-2.5 py-1.5">
                <Smartphone className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{device.name}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    Paired {ago(device.made) ?? "at some point"}
                    {device.seen ? `, last here ${ago(device.seen)}` : ", not used yet"}
                  </span>
                </span>
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7 shrink-0"
                  title={`Remove ${device.name}`}
                  aria-label={`Remove ${device.name}`}
                  disabled={busy}
                  onClick={() => remove(device.id)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {pairing ? (
          <div className="space-y-2 rounded-md border bg-muted/30 p-3">
            <p className="text-sm font-medium">Scan this with Enio on {pairing.device.name}</p>
            <QrCode text={JSON.stringify(pairing.pairing)} />
            <p className="text-[11px] text-muted-foreground">
              It holds a key for that one device and is shown this once. Anyone who scans it can use Enio as you can,
              so show it to your own phone only. If the phone is lost, remove it from the list above.
            </p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setPairing(null)}>
                Done
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => window.maple?.copyText?.(JSON.stringify(pairing.pairing))}
                title="For a device with no camera: paste it into Enio there"
              >
                Copy the code
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Input
              className="h-8 text-xs"
              placeholder="A name for the phone"
              aria-label="A name for the phone"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
            <Button size="sm" disabled={busy || !address.trim()} onClick={pair}>
              Pair a phone
            </Button>
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">
          A paired phone can do what this window can: ask Enio for anything, approve a plan, and turn desktop control
          on. It cannot pair or remove a device.
        </p>
      </div>
    </section>
  );
}
