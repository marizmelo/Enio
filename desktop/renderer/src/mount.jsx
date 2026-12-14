import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { AutomationsWindow, IS_AUTOMATIONS_WINDOW } from "@/components/AutomationsWindow";
import { PairGate } from "@/components/PairGate";
import { hasBridge } from "@/lib/host";

/**
 * Draws the page. A function, and not the entry file's own top level, so
 * the phone app's entry can say where a pairing is kept and how a code is
 * scanned before anything is drawn, and then call the same thing
 * (mobile/src/main.js). React is imported here and never there: the phone
 * build has no React of its own to import a second copy of.
 *
 * One page, two windows: the main process opens this file a second time
 * with "#automations" for the editor's own window (desktop/main.js).
 *
 * With no bridge (the phone app, a browser) nothing is drawn until the page
 * has been paired with an Enio: lib/host.js.
 */
export function mount() {
  const page = IS_AUTOMATIONS_WINDOW ? <AutomationsWindow /> : <App />;
  createRoot(document.getElementById("root")).render(hasBridge() ? page : <PairGate>{page}</PairGate>);
}
