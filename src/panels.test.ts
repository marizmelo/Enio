import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PANELS, destinations, inWords, isDestination, panelLink, panelRequest } from "./panels.js";

// The tests run from dist/, and the window's sources are not copied there.
const WINDOW = "../desktop/renderer/src/lib/";
const windowPanels = (await import(`${WINDOW}panels.js`)) as {
  PANEL_VIEWS: Record<string, string[]>;
  panelDestination(href: unknown): { panel: string; view: string | null } | null;
};
const { renderMarkdownish } = (await import(`${WINDOW}markdown.js`)) as { renderMarkdownish(text: string): string };

describe("requests to open a part of the app", () => {
  test("setting up an account opens Accounts on the connect flow", () => {
    for (const t of ["lets setup a new email account", "set up a new email account", "connect my gmail", "add another google account", "I want to connect my email account", "lets setup my calendar", "set up my email"]) {
      const r = panelRequest(t);
      assert.equal(r?.panel, "accounts", t);
      assert.equal(r?.view, "add", t);
      assert.match(r!.reply, /Enio's own account lives under Settings/);
      assert.match(r!.reply, /\[Accounts\]\(enio:\/\/panel\/accounts\/add\)/, "a link that reopens the panel");
    }
  });
  test("open <panel> resolves aliases: integrations mean Connections, settings is its own door", () => {
    assert.equal(panelRequest("open accounts")?.panel, "accounts");
    assert.equal(panelRequest("open settings")?.panel, "settings");
    assert.match(panelRequest("open settings")!.reply, /\[Settings\]\(enio:\/\/panel\/settings\)/);
    assert.equal(panelRequest("show my integrations")?.panel, "connections");
    assert.equal(panelRequest("take me to automations.")?.panel, "automations");
    assert.equal(panelRequest("open the memory panel")?.panel, "memory");
    assert.equal(panelRequest("open models")?.panel, "models");
    assert.equal(panelRequest("add an mcp server")?.panel, "connections");
    assert.equal(panelRequest("add an mcp server")?.view, "add");
    assert.equal(panelRequest("set up an mcp integration")?.panel, "connections");
    assert.equal(panelRequest("add a connection")?.panel, "connections");
    // The tab called Integrations holds the person's accounts, so an
    // integration with nothing else said is one of those, not a server.
    assert.equal(panelRequest("add an integration")?.panel, "accounts");
    assert.equal(panelRequest("add an integration")?.view, "add");
    assert.match(panelRequest("open models")!.reply, /In the app: Connections → AI Models\.$/);
    assert.equal(panelRequest("open avatar")?.panel, "avatar");
    assert.equal(panelRequest("show your face")?.panel, "avatar");
    assert.match(panelRequest("show your face")!.reply, /\[Avatar\]\(enio:\/\/panel\/avatar\)/);
    assert.equal(panelRequest("what does your face look like"), null);
  });
  test("a request about something else is not a panel", () => {
    assert.equal(panelRequest("check my email"), null);
    assert.equal(panelRequest("set up my calendar with a 3pm meeting tomorrow"), null, "a calendar entry, not a connection");
    assert.equal(panelRequest("open the readme"), null, "a file, not a panel");
    assert.equal(panelRequest("what projects am I working on"), null);
    assert.equal(panelRequest("my accountant sent the files, open them and summarise the account statements in detail please, all of them from last year"), null, "too long to be a command");
  });
});

describe("the places a link may lead are one closed list, held by the agent and by the window", () => {
  const sorted = (rows: Record<string, string[]>) => Object.fromEntries(Object.entries(rows).sort(([a], [b]) => a.localeCompare(b)));
  test("the window's list is the agent's, row for row", () => {
    assert.ok(Object.keys(windowPanels.PANEL_VIEWS).length > 10, "the window's list was not read");
    assert.deepEqual(sorted(windowPanels.PANEL_VIEWS), sorted(destinations()));
  });
  test("the window has a door for every row: a place with none is a button that does nothing", () => {
    const app = readFileSync(fileURLToPath(new URL("../desktop/renderer/src/App.jsx", import.meta.url)), "utf8");
    const doors = /const openPanel = useCallback\(\(panel, view\) => \{([\s\S]*?)\}\[panel\];/.exec(app)?.[1] ?? "";
    assert.ok(doors.length > 200, "openPanel was not found in App.jsx");
    for (const panel of Object.keys(destinations())) assert.match(doors, new RegExp(`^\\s*${panel}: \\(\\) =>`, "m"), panel);
  });
  test("both sides answer alike about a link, and a place off the list is none", () => {
    const cases: Array<[string, string | null, boolean]> = [
      ["accounts", null, true],
      ["accounts", "add", true],
      ["connections", "cloud", true],
      ["connections", "mcp", true],
      ["connections", "models", true],
      ["connections", "integrations", false],
      ["models", "cloud", false],
      ["settings", "add", true],
      ["memory", null, true],
      ["apps", null, true],
      ["app", "contacts", true],
      ["app", "books_2", true],
      ["memory", "add", false],
      ["accounts", "remove", false],
      ["shell", null, false],
      ["constructor", null, false],
      ["tostring", null, false],
    ];
    for (const [panel, view, ok] of cases) {
      const href = `enio://panel/${panel}${view ? `/${view}` : ""}`;
      assert.equal(isDestination(panel, view), ok, href);
      assert.equal(windowPanels.panelDestination(href) !== null, ok, href);
    }
    assert.deepEqual(windowPanels.panelDestination("enio://panel/Accounts/ADD"), { panel: "accounts", view: "add" });
    for (const href of ["enio://panel/", "enio://panel/accounts/add/more", "enio://editor/a.js", "https://example.com/enio://panel/accounts", "javascript:alert(1)", null, undefined]) {
      assert.equal(windowPanels.panelDestination(href), null, String(href));
    }
  });
  test("every link the agent writes for a panel is on the list", () => {
    for (const panel of Object.keys(PANELS) as Array<keyof typeof PANELS>) {
      assert.ok(windowPanels.panelDestination(/\((enio:[^)]+)\)/.exec(panelLink(panel))![1]), panel);
    }
    assert.equal(panelLink("accounts", "add", "Connect a Google account"), "[Connect a Google account](enio://panel/accounts/add)");
  });
});

describe("how the window draws a link to a panel", () => {
  test("inside a sentence it is a link; on a line of its own it is a button", () => {
    const inline = renderMarkdownish("Opening [Accounts](enio://panel/accounts/add) now.");
    assert.match(inline, /<a href="enio:\/\/panel\/accounts\/add" data-link data-panel class="underline/);
    assert.doesNotMatch(inline, /data-way-in/);
    const alone = renderMarkdownish("Nothing is connected until you finish it there.\n\n[Connect a Google account](enio://panel/accounts/add)");
    assert.match(alone, /<a href="enio:\/\/panel\/accounts\/add" role="button" data-link data-panel data-way-in [^>]*>Connect a Google account<svg/);
    assert.equal(alone.match(/<a /g)?.length, 1);
  });
  test("a link to somewhere the list does not hold is its words, and nothing to press", () => {
    for (const text of [
      "Go to [the shell](enio://panel/shell) for that.",
      "[Delete everything](enio://panel/memory/wipe)",
      "See [this](enio://panel/accounts/add/extra) page.",
    ]) {
      const html = renderMarkdownish(text);
      assert.doesNotMatch(html, /<a /, text);
      assert.doesNotMatch(html, /enio:/, text);
    }
    assert.match(renderMarkdownish("Go to [the shell](enio://panel/shell) for that."), /Go to the shell for that\./);
  });
  test("an app of the person's whose id has a digit or an underscore is still a link", () => {
    assert.match(renderMarkdownish("Opening [Books](enio://panel/app/books_2)."), /<a href="enio:\/\/panel\/app\/books_2" data-link data-panel/);
  });
  test("a link to the web is untouched", () => {
    assert.match(renderMarkdownish("See [the docs](https://example.com/a)."), /<a href="https:\/\/example\.com\/a" data-link class/);
  });
});

describe("a reply where there is no window", () => {
  test("a button is the place in words, and a link in a sentence is its text", () => {
    assert.equal(
      inWords("Nothing is connected until you finish it there.\n\n[Connect a Google account](enio://panel/accounts/add)"),
      "Nothing is connected until you finish it there.\n\nIn the app: Connections → Integrations.",
    );
    assert.equal(inWords("Opening [Accounts](enio://panel/accounts/add) now. In the app: Connections → Integrations."), "Opening Accounts now. In the app: Connections → Integrations.");
    assert.equal(inWords("Opening [Books](enio://panel/app/books_2)."), "Opening Books.");
    assert.equal(inWords("[Books](enio://panel/app/books_2)"), "Books");
    assert.equal(inWords("See [the docs](https://example.com/a)."), "See [the docs](https://example.com/a).", "a web address is worth printing");
  });
});
