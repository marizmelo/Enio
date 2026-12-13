import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Loading another model, asked for from two places in the window.
 *
 * The list of local models was a dialog the model menu drew, and switched
 * by calling the menu's own function. It is a tab of Connections now, which
 * the menu does not draw, so a switch is one function that says how it went
 * to the window. What fails quietly is one of the two going back to calling
 * the agent itself: the model loads, and the bar goes on naming the one
 * that stopped a minute ago, or the upgrade under a reply is never read
 * again.
 */
const LIB = "../desktop/renderer/src/lib";
const { switchLocalModel, switchingTo, MODEL_SWITCHING, MODEL_SWITCHED, MODEL_SWITCH_FAILED } = await import(`${LIB}/model-switch.js`);

function listening() {
  const target = new EventTarget();
  const heard: string[] = [];
  for (const type of [MODEL_SWITCHING, MODEL_SWITCHED, MODEL_SWITCH_FAILED]) {
    target.addEventListener(type, (e) => {
      const detail = (e as CustomEvent).detail;
      heard.push(`${type} ${detail.id}${detail.message ? ` ${detail.message}` : ""}`);
    });
  }
  return { target, heard };
}

describe("a switch to another local model", () => {
  test("says it started, then that it is done, with the model named", async () => {
    const { target, heard } = listening();
    let asked = "";
    await switchLocalModel("a/b", {
      target,
      switchModel: async (id: string) => {
        asked = id;
        assert.equal(switchingTo(), "a/b", "the model being loaded is known while it loads");
        assert.deepEqual(heard, [`${MODEL_SWITCHING} a/b`]);
      },
    });
    assert.equal(asked, "a/b");
    assert.deepEqual(heard, [`${MODEL_SWITCHING} a/b`, `${MODEL_SWITCHED} a/b`]);
    assert.equal(switchingTo(), null);
  });

  test("that the agent refuses says so in the agent's words, and rejects", async () => {
    const { target, heard } = listening();
    const refuse = async () => {
      throw new Error("This Enio was started with its model fixed.");
    };
    await assert.rejects(switchLocalModel("a/b", { target, switchModel: refuse }), /model fixed/);
    assert.deepEqual(heard, [`${MODEL_SWITCHING} a/b`, `${MODEL_SWITCH_FAILED} a/b This Enio was started with its model fixed.`]);
    assert.equal(switchingTo(), null, "a failed switch does not hold the next one");
  });

  test("asked for while another loads is refused, and the first is told nothing new", async () => {
    const { target, heard } = listening();
    let finish = () => {};
    const first = switchLocalModel("a/b", { target, switchModel: () => new Promise<void>((done) => (finish = done)) });
    await assert.rejects(
      switchLocalModel("c/d", {
        target,
        switchModel: async () => assert.fail("a second model was asked of the agent while the first loads"),
      }),
      /still loading/,
    );
    assert.deepEqual(heard, [`${MODEL_SWITCHING} a/b`]);
    finish();
    await first;
    assert.deepEqual(heard, [`${MODEL_SWITCHING} a/b`, `${MODEL_SWITCHED} a/b`]);
  });

  test("is asked of that one function by the menu and by the list, and by nothing else", () => {
    // npm test runs the copy in dist/, so the window's sources are one
    // folder up from this file there as they are from src/.
    const components = join(import.meta.dirname, "..", "desktop", "renderer", "src", "components");
    for (const file of ["ModelPicker.jsx", "LocalModelsPanel.jsx"]) {
      const source = readFileSync(join(components, file), "utf8");
      assert.match(source, /switchLocalModel\(/, `${file} switches through the window's one function`);
      assert.doesNotMatch(source, /\bswitchModel\b/, `${file} asks the agent for a switch itself`);
    }
    // The menu hears every switch, its own and the list's.
    const menu = readFileSync(join(components, "ModelPicker.jsx"), "utf8");
    for (const name of ["MODEL_SWITCHING", "MODEL_SWITCHED", "MODEL_SWITCH_FAILED"]) {
      assert.match(menu, new RegExp(`addEventListener\\(${name},`), `the menu listens for ${name}`);
    }
  });
});
