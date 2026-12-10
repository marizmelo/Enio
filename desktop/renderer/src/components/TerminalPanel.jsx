import { useCallback, useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ChevronDown, ExternalLink, MessageSquareShare, Plus, SquareTerminal, X } from "lucide-react";
import { TipButton } from "@/components/TipButton";
import { cn } from "@/lib/utils";
import { fitHeight, forMessage, MIN_HEIGHT, maxHeight, setTerminalState, storeHeight, storedHeight, tabTitle, themeNow } from "@/lib/terminal";

/**
 * One shell, drawn.
 *
 * The shell is asked for only once the terminal is on the page and knows
 * its size: started first, its prompt would arrive with nothing listening
 * and be drawn for a width it does not have.
 */
function TermView({ tab, front, theme, sinks, readers, pasters, onStarted, onEnded, onFault, onNote }) {
  const box = useRef(null);
  const live = useRef(null);

  useEffect(() => {
    const term = new Terminal({
      fontFamily: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      cursorBlink: true,
      scrollback: 5000,
      theme: themeNow(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    // Ctrl+` puts the panel away, and it must do so from inside the shell,
    // which otherwise takes every key.
    term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.code === "Backquote"));
    try {
      fit.fit();
    } catch {
      /* not drawn yet: the first show fits it */
    }
    live.current = { term, fit };
    // What "Send to Enio" takes: what the person selected, and otherwise
    // the end of what is on the screen and above it.
    readers.current.set(tab.key, () => {
      const picked = term.getSelection();
      if (picked.trim()) return picked;
      const buffer = term.buffer.active;
      const lines = [];
      for (let i = Math.max(0, buffer.length - 200); i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
      return lines.join("\n");
    });

    let id = null;
    let gone = false;
    // A command from a reply, put at the prompt for the person to run
    // (lib/terminal.js). Pasted, so a shell that marks pastes shows it as
    // one, and never followed by a line end. One that arrives before the
    // shell has started waits for it and a moment more, for the prompt.
    let waiting = "";
    const put = (text, tries = 0) => {
      // A block of several lines stays at the prompt only in a shell that
      // marks a paste (zsh does). Anywhere else each line end is a Return,
      // and the block would run as it arrived: waited for a moment, in
      // case the shell is still starting, and then not put at all.
      if (text.includes("\n") && !term.modes.bracketedPasteMode) {
        if (tries < 20) setTimeout(() => !gone && put(text, tries + 1), 150);
        else onNote("This shell would run each line of that block as it arrived, so it was not put at the prompt. Copy it instead.");
        return;
      }
      onNote("");
      term.paste(text);
      term.focus();
    };
    pasters.current.set(tab.key, (text) => {
      if (id) put(text);
      else waiting = text;
    });
    window.maple.terminalOpen({ cwd: tab.cwd, cols: term.cols, rows: term.rows }).then((res) => {
      if (gone) {
        if (res?.id) window.maple.terminalClose(res.id);
        return;
      }
      if (!res?.id) {
        onFault(tab.key, res?.error ?? "The shell could not be started.");
        return;
      }
      id = res.id;
      sinks.current.set(id, {
        write: (data) => term.write(data),
        end: (code) => {
          sinks.current.delete(id);
          id = null;
          term.write(`\r\n\x1b[2m[ended${code ? `, code ${code}` : ""}]\x1b[0m\r\n`);
          onEnded(tab.key, code);
        },
      });
      // Sized again now that there is a shell to tell: the panel may have
      // been dragged while it started.
      window.maple.terminalResize(id, term.cols, term.rows);
      onStarted(tab.key, res);
      if (waiting) {
        const text = waiting;
        waiting = "";
        setTimeout(() => !gone && id && put(text), 700);
      }
    });
    const typed = term.onData((data) => id && window.maple.terminalInput(id, data));
    const sized = term.onResize(({ cols, rows }) => id && window.maple.terminalResize(id, cols, rows));
    return () => {
      gone = true;
      typed.dispose();
      sized.dispose();
      if (id) {
        sinks.current.delete(id);
        window.maple.terminalClose(id);
      }
      readers.current.delete(tab.key);
      pasters.current.delete(tab.key);
      term.dispose();
      live.current = null;
    };
    // One shell for the life of the tab: nothing it is handed may start another.
  }, []);

  useEffect(() => {
    if (live.current) live.current.term.options.theme = theme;
  }, [theme]);

  // Fitted whenever its box changes, and only while it has one: a tab that
  // is not in front measures nothing, and fitting to nothing is two columns.
  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const fitNow = () => {
      if (!live.current || el.offsetWidth === 0 || el.offsetHeight === 0) return;
      try {
        live.current.fit.fit();
      } catch {
        /* mid-layout; the observer calls again */
      }
    };
    const seen = new ResizeObserver(fitNow);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // Not on the next frame: a window that is covered is given no frames,
  // and the keyboard then stayed where it was until the window was looked
  // at, with what was typed meanwhile going to the message box.
  useEffect(() => {
    if (front) live.current?.term.focus();
  }, [front]);

  // The padding is on a box round the one the terminal is drawn in. The
  // fit measures the box it is drawn in and takes its whole height for
  // rows: with the padding on that same box the rows were counted over
  // it, and the last line was cut off at the bottom of the window.
  return (
    <div data-testid="terminal-view" className={cn("h-full min-h-0 w-full px-2 pb-2 pt-1", !front && "hidden")}>
      <div ref={box} className="h-full w-full" />
    </div>
  );
}

/**
 * The terminal panel: the person's own shells along the bottom of the
 * window, one per tab.
 *
 * Put away is hidden, not closed: a dev server started in a tab is still
 * running when the panel comes back, with what it printed. A tab's × is
 * what ends a shell. Nothing here is the model's: no tool types into a
 * terminal or reads one (desktop/terminal.js).
 */
export function TerminalPanel({ shown, onShow, onHide, onBusy }) {
  const [tabs, setTabs] = useState([]);
  const [active, setActive] = useState(null);
  const [theme, setTheme] = useState(() => themeNow());
  // What was asked for and what the window has room for are kept apart: a
  // window that was small for a moment (it is, while it opens) must not
  // leave the panel short for good.
  const [wanted, setWanted] = useState(() => storedHeight());
  const [windowHeight, setWindowHeight] = useState(() => window.innerHeight);
  const height = fitHeight(wanted, windowHeight);
  const [fault, setFault] = useState("");
  const sinks = useRef(new Map());
  const readers = useRef(new Map());
  const pasters = useRef(new Map());
  const made = useRef(0);
  // What runs in each shell, by its id: looked up by the main process
  // (desktop/terminal-watch.js) and asked for while there is a tab to ask
  // about, shown or not, because a server goes on running behind a panel
  // that was put away.
  const [running, setRunning] = useState({});
  const [asking, setAsking] = useState(null);
  const some = tabs.length > 0;
  useEffect(() => {
    if (!some || typeof window.maple.terminalState !== "function") {
      setRunning({});
      setTerminalState([]);
      return undefined;
    }
    let live = true;
    const look = async () => {
      const state = (await window.maple.terminalState().catch(() => [])) ?? [];
      if (!live) return;
      setTerminalState(state);
      setRunning(Object.fromEntries(state.map((t) => [t.id, t])));
    };
    look();
    const timer = setInterval(look, 2500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [some]);
  const busy = tabs.filter((t) => running[t.id]?.running).length;
  useEffect(() => {
    onBusy?.(busy);
  }, [busy, onBusy]);

  const add = useCallback((cwd) => {
    const key = `tab-${++made.current}`;
    setTabs((all) => [...all, { key, cwd: cwd || "", title: cwd ? tabTitle(cwd) : "…", ended: false }]);
    setActive(key);
    setFault("");
  }, []);

  const close = useCallback((key) => {
    setTabs((all) => {
      const at = all.findIndex((t) => t.key === key);
      const rest = all.filter((t) => t.key !== key);
      setActive((now) => (now === key ? (rest[Math.min(at, rest.length - 1)]?.key ?? null) : now));
      return rest;
    });
  }, []);

  // Output for every shell arrives on one line from the main process.
  useEffect(() => {
    return window.maple.onTerminal(
      ({ id, data }) => sinks.current.get(id)?.write(data),
      ({ id, code }) => sinks.current.get(id)?.end(code),
    );
  }, []);

  // Asked for at a folder, from a reply or an asset.
  useEffect(() => {
    const onAsk = (e) => {
      add(e.detail?.cwd);
      onShow?.();
    };
    window.addEventListener("enio:terminal", onAsk);
    return () => window.removeEventListener("enio:terminal", onAsk);
  }, [add, onShow]);

  // A command from a reply, for the prompt. Into the tab in front when it
  // is at its prompt; a tab with a program in it would take the text as
  // that program's input, so then, and with no tab, a new one. A tab made
  // here is counted before the panel is shown, so showing it does not
  // start a second.
  const tabsNow = useRef([]);
  tabsNow.current = tabs;
  const runningNow = useRef({});
  runningNow.current = running;
  const activeNow = useRef(null);
  activeNow.current = active;
  useEffect(() => {
    const onPaste = (e) => {
      const text = e.detail?.text;
      if (!text) return;
      const tab = tabsNow.current.find((t) => t.key === activeNow.current);
      const free = tab && tab.id && !tab.ended && !runningNow.current[tab.id]?.running;
      // After the panel is drawn, and for a new tab after it is made: a
      // terminal that is not shown takes no focus, and one not made yet
      // takes nothing.
      const hand = (key, tries = 0) => {
        const paste = pasters.current.get(key);
        if (paste) paste(text);
        else if (tries < 30) setTimeout(() => hand(key, tries + 1), 50);
      };
      if (free) {
        onShow?.();
        setTimeout(() => hand(tab.key), 60);
        return;
      }
      const key = `tab-${++made.current}`;
      setTabs((all) => [...all, { key, cwd: "", title: "…", ended: false }]);
      setActive(key);
      setFault("");
      onShow?.();
      setTimeout(() => hand(key), 60);
    };
    window.addEventListener("enio:terminal-paste", onPaste);
    return () => window.removeEventListener("enio:terminal-paste", onPaste);
  }, [onShow]);

  // Shown with nothing in it: a shell where the work is. On being shown,
  // and not whenever it is empty: the last tab closed puts the panel away,
  // and a shell started in that moment is one running behind nothing.
  const count = useRef(0);
  count.current = tabs.length;
  useEffect(() => {
    if (shown && count.current === 0) add("");
  }, [shown, add]);

  // The window follows the system's appearance, and so does this.
  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setTheme(themeNow());
    dark.addEventListener("change", onChange);
    return () => dark.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onResize = () => setWindowHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const started = useCallback((key, res) => {
    setTabs((all) => all.map((t) => (t.key === key ? { ...t, id: res.id, cwd: res.cwd, title: tabTitle(res.cwd) } : t)));
  }, []);
  // A tab with a program in it is asked about first: its × ends the
  // program too, and a dev server is not something to lose to a slip.
  const askClose = (t) => (running[t.id]?.running ? setAsking(t.key) : close(t.key));
  const front = tabs.find((t) => t.key === active);
  const frontState = front ? running[front.id] : null;
  // Into the message box, not to the model: what leaves is read first.
  const sendToEnio = () => {
    const text = forMessage(readers.current.get(active)?.() ?? "", {
      folder: front?.cwd,
      running: frontState?.running,
      ports: frontState?.ports,
    });
    if (text) window.dispatchEvent(new CustomEvent("enio:compose", { detail: { text } }));
  };
  // A shell that ended cleanly was left on purpose and its tab goes. One
  // that failed stays, because what it printed last is why.
  const ended = useCallback(
    (key, code) => {
      if (!code) close(key);
      else setTabs((all) => all.map((t) => (t.key === key ? { ...t, ended: true } : t)));
    },
    [close],
  );
  const faulted = useCallback(
    (key, message) => {
      close(key);
      setFault(message);
    },
    [close],
  );

  // The last tab closed puts the panel away; a fault keeps it, to be read.
  const had = useRef(0);
  useEffect(() => {
    if (had.current > 0 && tabs.length === 0 && !fault) onHide?.();
    had.current = tabs.length;
  }, [tabs.length, fault, onHide]);

  const drag = useRef(null);
  const onGrab = (e) => {
    drag.current = { y: e.clientY, height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onDrag = (e) => {
    if (!drag.current) return;
    const next = fitHeight(drag.current.height + (drag.current.y - e.clientY), window.innerHeight);
    drag.current.last = next;
    setWanted(next);
  };
  const onDrop = () => {
    if (!drag.current) return;
    if (drag.current.last) storeHeight(drag.current.last);
    drag.current = null;
  };
  const onNudge = (e) => {
    const step = e.key === "ArrowUp" ? 24 : e.key === "ArrowDown" ? -24 : 0;
    if (!step) return;
    e.preventDefault();
    const next = fitHeight(height + step, window.innerHeight);
    storeHeight(next);
    setWanted(next);
  };

  return (
    <section
      aria-label="Terminal"
      data-testid="terminal-panel"
      className={cn("flex shrink-0 flex-col border-t bg-background", !shown && "hidden")}
      style={{ height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Terminal height"
        aria-valuemin={MIN_HEIGHT}
        aria-valuemax={maxHeight(windowHeight)}
        aria-valuenow={height}
        tabIndex={0}
        onPointerDown={onGrab}
        onPointerMove={onDrag}
        onPointerUp={onDrop}
        onPointerCancel={onDrop}
        onKeyDown={onNudge}
        className="-mt-1 h-2 shrink-0 cursor-row-resize outline-none focus-visible:bg-ring/40"
      />
      <div className="flex h-7 shrink-0 items-center gap-1 px-2">
        <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <div
              key={t.key}
              className={cn(
                "flex shrink-0 items-center rounded-md text-[11px]",
                t.key === active ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={t.key === active}
                title={t.cwd || undefined}
                onClick={() => setActive(t.key)}
                className="max-w-40 truncate py-1 pl-2 pr-1 font-mono"
              >
                {running[t.id]?.running && <span aria-hidden className="mr-1.5 inline-block size-1.5 rounded-full bg-emerald-500 align-middle" />}
                {t.title}
                {t.ended ? " (ended)" : ""}
                {running[t.id]?.running && (
                  <span className="text-muted-foreground">
                    {" · "}
                    {running[t.id].running}
                    {running[t.id].ports.length > 0 ? ` :${running[t.id].ports[0]}` : ""}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label={`Close terminal ${t.title}`}
                title="Close, and end its shell"
                onClick={() => askClose(t)}
                className="rounded p-0.5 pr-1 hover:text-destructive"
              >
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
        {frontState?.ports?.length > 0 && (
          <button
            type="button"
            data-testid="terminal-open-page"
            title="Open it in your browser"
            onClick={() => window.maple.openExternal?.(`http://localhost:${frontState.ports[0]}`)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ExternalLink className="size-3" />
            localhost:{frontState.ports[0]}
          </button>
        )}
        {front && (
          <TipButton tip="Send to Enio: puts what is selected, or the last lines, in the message box" className="size-6" onClick={sendToEnio}>
            <MessageSquareShare className="size-3.5" />
          </TipButton>
        )}
        <TipButton
          tip="New terminal"
          className="size-6"
          onClick={() => add(tabs.find((t) => t.key === active)?.cwd ?? "")}
        >
          <Plus className="size-3.5" />
        </TipButton>
        <TipButton tip="Hide terminal (⌃`)" className="size-6" onClick={onHide}>
          <ChevronDown className="size-3.5" />
        </TipButton>
      </div>
      {asking && tabs.some((t) => t.key === asking) && (
        <div role="alertdialog" aria-label="Close this terminal?" className="flex items-center gap-2 border-y bg-muted/40 px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate">
            {running[tabs.find((t) => t.key === asking)?.id]?.running ?? "A program"} is still running in this tab. Closing ends it.
          </span>
          <button type="button" autoFocus onClick={() => setAsking(null)} className="rounded-md border bg-background px-2 py-0.5 hover:bg-muted">
            Keep
          </button>
          <button
            type="button"
            onClick={() => {
              close(asking);
              setAsking(null);
            }}
            className="rounded-md border px-2 py-0.5 text-destructive hover:bg-destructive/10"
          >
            End and close
          </button>
        </div>
      )}
      {fault && (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          {fault}
        </p>
      )}
      <div className="min-h-0 flex-1">
        {tabs.map((t) => (
          <TermView
            key={t.key}
            tab={t}
            front={shown && t.key === active}
            theme={theme}
            sinks={sinks}
            readers={readers}
            pasters={pasters}
            onNote={setFault}
            onStarted={started}
            onEnded={ended}
            onFault={faulted}
          />
        ))}
      </div>
    </section>
  );
}
