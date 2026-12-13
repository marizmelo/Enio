import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * The Automations editor has a window of its own. It is the main window's
 * page again, so what holds it is in the main process: who may open it,
 * what may cross between the two windows, and that it gets nothing of the
 * main window's shells. Read from the sources, because nothing here can
 * open a window.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts: string[]): string => readFileSync(join(repo, ...parts), "utf8");

describe("the Automations editor's window", () => {
  const main = read("desktop", "main.js");
  const preload = read("desktop", "preload.js");
  const editor = read("desktop", "renderer", "src", "components", "PipelinesDialog.jsx");

  test("only the main window opens it, and it is the same page asked to draw the editor", () => {
    assert.match(main, /ipcMain\.handle\("open-automations", \(event, draft\) => \(fromWindow\(event\) \? openAutomations\(draft\) :/);
    assert.match(main, /automationsWindow\.loadFile\(path\.join\(__dirname, "renderer", "dist", "index\.html"\), \{ hash: "automations" \}\)/);
    assert.match(read("desktop", "renderer", "src", "components", "AutomationsWindow.jsx"), /window\.location\.hash === "#automations"/);
    // It goes nowhere else and opens nothing.
    const made = main.slice(main.indexOf("function openAutomations("), main.indexOf('ipcMain.handle("open-automations"'));
    assert.match(made, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
    assert.match(made, /contents\.on\("will-navigate", \(event\) => event\.preventDefault\(\)\)/);
    assert.match(made, /sandbox: true/);
    assert.match(made, /contextIsolation: true/);
    assert.match(made, /nodeIntegration: false/);
  });

  test("what it hands back is one of two events by name, from that window only, to the main one", () => {
    const names = [...main.match(/const TO_CHAT = new Set\(\[([^\]]+)\]\)/)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(names, ["enio:flow-edited", "enio:plan-edited"]);
    assert.match(main, /if \(!fromAutomations\(event\) \|\| !TO_CHAT\.has\(name\) \|\| !mainWindow \|\| mainWindow\.isDestroyed\(\)\) return;/);
    // The editor sends those two and nothing else, and no event of its own beside them.
    assert.deepEqual([...editor.matchAll(/toChat\(windowed, "([^"]+)"/g)].map((m) => m[1]), names);
    assert.deepEqual([...editor.matchAll(/new CustomEvent\(([^,)]+)/g)].map((m) => m[1]), ["name"], "every event the editor raises goes through toChat");
    // What it was opened on is given to that window and to no other sender.
    assert.match(main, /ipcMain\.handle\("automations-draft", \(event\) => \{\s*if \(!fromAutomations\(event\)\) return null;/);
  });

  test("a shell is still the main window's: the second window changes nothing about who a terminal answers", () => {
    assert.match(main, /const fromWindow = \(event\) => Boolean\(mainWindow && !mainWindow\.isDestroyed\(\) && event\.sender === mainWindow\.webContents\);/);
    for (const channel of ["terminal-open", "terminal-input", "terminal-resize", "terminal-close"]) {
      const at = main.indexOf(`"${channel}"`);
      assert.ok(at > 0 && /fromWindow\(event\)/.test(main.slice(at, at + 220)), channel);
    }
    // And the main window goes, the editor's goes with it.
    assert.match(main, /if \(automationsWindow && !automationsWindow\.isDestroyed\(\)\) automationsWindow\.destroy\(\);/);
  });

  test("the bridge names each crossing once", () => {
    for (const channel of ["open-automations", "automations-draft", "automations-to-chat"]) assert.ok(preload.includes(`"${channel}"`), channel);
  });
});
