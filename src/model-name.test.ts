import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What the window calls a model on this computer.
 *
 * What fails quietly is two places naming one model two ways. The menu in
 * the bar cut the id at its last slash and the list of local models (a
 * dialog then, a tab of Connections now) read the
 * catalogue, so a model installed and listed was "Qwen4-35B-A3B-GGUF" in
 * one and "Qwen4 35B A3B" in the other, and the owner asked where it had
 * gone. Both read one function now, and the second test holds them to it.
 */
const LIB = "../desktop/renderer/src/lib";
const { modelName } = await import(`${LIB}/model-name.js`);
const { CATALOGUE } = await import("./model-catalogue.js");

describe("a model's name in the window", () => {
  test("is the catalogue's label, and the end of the id for a model with no entry", () => {
    assert.equal(modelName("unsloth/Qwen4-35B-A3B-GGUF", CATALOGUE), "Qwen4 35B A3B");
    assert.equal(modelName("someone/Their-Own-4bit", CATALOGUE), "Their-Own-4bit");
    assert.equal(modelName("maple", CATALOGUE), "Maple");
    // Before the listing has been read there is no catalogue to ask.
    assert.equal(modelName("unsloth/Qwen4-35B-A3B-GGUF"), "Qwen4-35B-A3B-GGUF");
    assert.equal(modelName("a/b", [{ id: "a/b", label: "  " }]), "b");
    assert.equal(modelName(null, CATALOGUE), "");
  });

  test("is asked of that one function by the menu and by the list of local models", () => {
    // npm test runs the copy in dist/, so the window's sources are one
    // folder up from this file there as they are from src/.
    const components = join(import.meta.dirname, "..", "desktop", "renderer", "src", "components");
    for (const file of ["ModelPicker.jsx", "LocalModelsPanel.jsx"]) {
      const source = readFileSync(join(components, file), "utf8");
      assert.match(source, /modelName\(/, `${file} names a model by modelName`);
      assert.doesNotMatch(source, /split\("\/"\)\.pop\(\)/, `${file} cuts an id to a name itself`);
    }
  });
});
