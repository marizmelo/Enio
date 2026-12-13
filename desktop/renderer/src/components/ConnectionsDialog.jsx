import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AccountsPanel } from "@/components/AccountsPanel";
import { McpServersPanel } from "@/components/McpServersPanel";
import { AiModelsTab } from "@/components/AiModelsTab";

// Where each way in lands. The names on the left are the views the window's
// doors pass (`openPanel` in App.jsx, and the links a reply may carry); the
// agent holds the same names for connections in `PANEL_VIEWS`.
const LANDS = {
  list: { tab: "integrations" },
  "add-account": { tab: "integrations", connect: true },
  mcp: { tab: "mcp" },
  add: { tab: "mcp", adding: true },
  models: { tab: "models", side: "local" },
  cloud: { tab: "models", side: "cloud" },
};

// A tab that is not in front is hidden, never taken away: a server's
// command half typed, or a key, is still there after a look at another tab.
const TAB = "min-h-0 overflow-y-auto pr-1 data-[state=inactive]:hidden";

/**
 * Connections: what the person lets Enio reach, in three tabs.
 *
 * - Integrations: their accounts (Google today).
 * - MCP servers: the same ~/.enio/mcp.json the CLI edits.
 * - AI Models: the models on this computer and the providers a key was
 *   saved for.
 *
 * It was one scroll of accounts, cloud keys and MCP servers, with the local
 * models in a dialog of their own behind the model menu. The owner looked
 * for cloud models there, and after the menu and the titles were patched
 * asked for the structure itself: Connections is the one place, a tab for
 * each kind. Two things stayed where they were on purpose. Enio's own
 * account is under Settings, which is for what is Enio's own. And which
 * model answers the conversation is picked in the model menu in the bar,
 * beside the conversation: this dialog holds what there is to pick from.
 *
 * Connecting an account is still a task with steps, not a form under a
 * list: it takes the dialog over under its own title, with Back.
 */
export function ConnectionsDialog({ open, onOpenChange, onChanged, initialView = "list", highlight = null }) {
  const [error, setError] = useState("");
  const [tab, setTab] = useState("integrations");
  const [side, setSide] = useState("local");
  const [connect, setConnect] = useState(false);
  const [adding, setAdding] = useState(false);
  // Bumped when the connect flow is left, so the list of accounts under the
  // tabs is read again: it stays mounted behind the flow, where it used to
  // be drawn afresh.
  const [accountsRound, setAccountsRound] = useState(0);

  // Where this opening lands, settled while rendering and not in an effect:
  // the panels inside mount on the same pass, and one that read last
  // time's "open on the add form" would open on it again.
  const asked = open ? initialView : null;
  const [landed, setLanded] = useState(null);
  if (asked !== landed) {
    setLanded(asked);
    if (asked) {
      const land = LANDS[asked] ?? LANDS.list;
      setError("");
      setTab(land.tab);
      setConnect(!!land.connect);
      setAdding(!!land.adding);
      if (land.side) setSide(land.side);
    }
  }

  const leaveConnect = (still) => {
    setConnect(still);
    if (!still) setAccountsRound((n) => n + 1);
  };

  // An error is about the tab it was raised on.
  const go = (next) => {
    setError("");
    setTab(next);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[80vh] max-w-[calc(100%-2rem)] flex-col gap-3 sm:max-w-2xl" data-testid="connections">
        <DialogHeader className="shrink-0">
          {connect ? (
            <>
              <button
                type="button"
                onClick={() => leaveConnect(false)}
                className="mb-1 inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-3.5" /> Connections
              </button>
              <DialogTitle>Connect your Google account</DialogTitle>
              <DialogDescription>
                Access to your mail and calendar, in your name. Enio's own account — the address it
                sends from — connects under Settings.
              </DialogDescription>
            </>
          ) : (
            <>
              <DialogTitle>Connections</DialogTitle>
              <DialogDescription>
                What you let Enio reach: your accounts, MCP servers and AI models. Changes take
                effect immediately, with no restart.
              </DialogDescription>
            </>
          )}
        </DialogHeader>

        {error && <p className="shrink-0 text-xs text-destructive" role="alert">{error}</p>}

        {connect && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <AccountsPanel
              owner="user"
              view="add"
              onView={(v) => leaveConnect(v === "add")}
              onError={setError}
            />
          </div>
        )}

        {/* Hidden while an account is being connected, for the reason a tab
            not in front is. */}
        <Tabs value={tab} onValueChange={go} className={connect ? "hidden" : "min-h-0 flex-1"}>
          <TabsList className="w-full shrink-0">
            <TabsTrigger value="integrations">Integrations</TabsTrigger>
            <TabsTrigger value="mcp">MCP servers</TabsTrigger>
            <TabsTrigger value="models">AI Models</TabsTrigger>
          </TabsList>

          <TabsContent value="integrations" forceMount className={TAB}>
            <section className="space-y-2">
              <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Your Google accounts
              </h3>
              <AccountsPanel
                key={accountsRound}
                owner="user"
                view="list"
                onView={(v) => setConnect(v === "add")}
                onError={setError}
              />
              <p className="text-xs text-muted-foreground">
                Enio's own account, the address it sends from, lives under Settings.
              </p>
            </section>
          </TabsContent>

          <TabsContent value="mcp" forceMount className={TAB}>
            <McpServersPanel startAdding={adding} onError={setError} onChanged={onChanged} />
          </TabsContent>

          <TabsContent value="models" forceMount className={TAB}>
            <AiModelsTab
              active={open && !connect && tab === "models"}
              side={side}
              onSide={setSide}
              highlight={highlight}
              onError={setError}
            />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
