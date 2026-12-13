import { useEffect, useState } from "react";

import { PipelinesDialog } from "@/components/PipelinesDialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { fetchCapabilities } from "@/lib/capabilities";
import { CLOUD_CHANGED } from "@/lib/cloud";

/** Whether this page was opened as the editor's window (desktop/main.js). */
export const IS_AUTOMATIONS_WINDOW = typeof window !== "undefined" && window.location.hash === "#automations";

/**
 * The Automations editor with a window to itself.
 *
 * It is the dialog the main window used to open, drawn to the edges of
 * its own window: one component, so there is one editor. What it is
 * opened on (a draft from a reply, a plan's steps) comes from the main
 * window through the main process, and steps go back the same way.
 *
 * Nothing here hears what changes in the main window while it is open: a
 * cloud model turned on for chat, an account connected. So what the
 * editor reads of those is read again each time this window is come back
 * to.
 */
export function AutomationsWindow() {
  const [capabilities, setCapabilities] = useState({});
  const [draft, setDraft] = useState(null);

  useEffect(() => {
    document.title = "Automations";
    let on = true;
    const read = () => fetchCapabilities().then((caps) => on && setCapabilities(caps ?? {}), () => {});
    read();
    window.maple?.automationsDraft?.().then((d) => on && d && setDraft(d), () => {});
    const off = window.maple?.onAutomationsDraft?.((d) => d && setDraft({ ...d, nonce: Date.now() }));
    const back = () => {
      read();
      window.dispatchEvent(new Event(CLOUD_CHANGED));
    };
    window.addEventListener("focus", back);
    return () => {
      on = false;
      off?.();
      window.removeEventListener("focus", back);
    };
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
      <PipelinesDialog
        windowed
        open
        // Closing the editor is closing its window. The next one opens on
        // the list, as the dialog did after it was closed.
        onOpenChange={(next) => {
          if (!next) window.close();
        }}
        draft={draft}
        abilities={capabilities.abilities ?? []}
        categories={capabilities.abilityCategories ?? []}
        showRecipes={navigator.userAgent.includes("Mac")}
      />
    </TooltipProvider>
  );
}
