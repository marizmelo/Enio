import { ArrowLeft, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppIcon } from "@/components/AppIcon";

/** The ids that tie a tab to the panel it shows. The panels are not drawn
 *  here (they are the app's own list and row, and the conversation's
 *  column), so each carries its half of the pair itself. */
export const tabId = (pane) => `app-tab-${pane}`;
export const paneId = (pane) => `app-pane-${pane}`;
/** What a panel wears while the tabs are up, so a screen reader hears it as
 *  the tab's panel; nothing when they are not. */
export const paneProps = (pane, tabbed) => (tabbed ? { id: paneId(pane), role: "tabpanel", "aria-labelledby": tabId(pane) } : {});

/**
 * An app in a window too narrow for two columns: its list, the row that is
 * open, and the conversation, as tabs.
 *
 * Two panels that do not fit lie one over the other (the open row over the
 * list, in AppSurface). Three is where that stops working: a row over a list
 * over a conversation is a stack a person has to unwind to get back to what
 * they were saying. Tabs keep all three one press away and all three as
 * they were: the row stays open while the person talks, so "change her
 * role" still means that row; the list keeps its search; the conversation
 * keeps its place. The row's tab exists only while a row is open and wears
 * the row's name.
 *
 * The tab list is Radix's, for what it gives a keyboard and a screen
 * reader: arrow keys move between tabs, one tab stop for the whole list.
 */
export function AppTabs({ app, row = null, pane, onPane, onLeave, unread = false }) {
  const trigger = (id, label, icon, mark = null) => (
    <TabsTrigger
      key={id}
      value={id}
      id={tabId(id)}
      aria-controls={paneId(id)}
      data-testid={tabId(id)}
      // basis-0 and min-w-0: three equal tabs whatever their names, and a
      // long row name is cut short instead of pushing Chat off the screen.
      className="min-w-0 basis-0 pointer-coarse:min-h-10"
    >
      {icon}
      <span className="truncate">{label}</span>
      {mark}
    </TabsTrigger>
  );
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5" data-testid="app-tabs">
      <Button
        size="icon"
        variant="ghost"
        className="size-8 shrink-0 pointer-coarse:size-10"
        onClick={onLeave}
        title="Leave the app"
        aria-label="Leave the app"
      >
        <ArrowLeft className="size-4" />
      </Button>
      <Tabs value={pane} onValueChange={onPane} className="min-w-0 flex-1 gap-0">
        <TabsList className="h-auto w-full" aria-label={app?.name ?? "App"}>
          {trigger("list", app?.name ?? "App", <AppIcon name={app?.icon} className="size-4" />)}
          {row !== null && trigger("row", row || "Row", null)}
          {trigger(
            "chat",
            "Chat",
            <MessageSquare className="size-4" />,
            // A reply that came while another tab was in front. Said to a
            // screen reader in words: a dot is nothing to it.
            unread && pane !== "chat" ? (
              <span className="size-1.5 shrink-0 rounded-full bg-primary" data-testid="app-tab-chat-unread">
                <span className="sr-only">, new reply</span>
              </span>
            ) : null,
          )}
        </TabsList>
      </Tabs>
    </div>
  );
}
