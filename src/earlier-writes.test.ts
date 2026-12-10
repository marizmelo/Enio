import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { withoutWrittenCode, writesAsCalls, type TracedTurn } from "./earlier-writes.js";

interface M {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  name?: string;
}

const CSS = "body {\n  margin: 0;\n  font-family: sans-serif;\n}\n.delete {\n  color: red;\n}\n";
const wrote = (path: string, content: string) => ({ name: "write_file", args: JSON.stringify({ path, content }), output: `Wrote ${content.length} bytes to ${path} (previous version kept: stash/x)\nmore` });
const REPLY = "The files have been updated:\n\n✅ Updated `src/index.css`:\n```css\n" + CSS + "```\n\nRun it with:\n```bash\nnpm run dev\n```";

function thread(...pairs: Array<[string, string]>): M[] {
  return pairs.flatMap(([q, a]) => [{ role: "user", content: q }, { role: "assistant", content: a }]);
}

describe("an earlier write, shown as the call it was", () => {
  test("the call, its result, and the reply without the code it repeats", () => {
    const messages = [...thread(["style the delete button", REPLY]), { role: "user", content: "make it red" }];
    const turns: TracedTurn[] = [{ question: "style the delete button", reply: REPLY, writes: [wrote("src/index.css", CSS)] }];
    const out = writesAsCalls(messages, 2, turns, 5000);
    assert.deepEqual(out.map((m) => m.role), ["user", "assistant", "tool", "assistant", "user"]);
    const call = out[1]!.tool_calls![0]!;
    assert.equal(call.function.name, "write_file");
    assert.deepEqual(JSON.parse(call.function.arguments), { path: "src/index.css", content: CSS });
    assert.equal(out[1]!.content, "");
    assert.equal(out[2]!.tool_call_id, call.id);
    assert.equal(out[2]!.content, `Wrote ${CSS.length} bytes to src/index.css (previous version kept: stash/x)`);
    // The file is in view once, in the call. The command stays: it was not written anywhere.
    assert.equal(out[3]!.content, "The files have been updated:\n\n✅ Updated `src/index.css`.\n\nRun it with:\n```bash\nnpm run dev\n```");
    assert.equal(out[4], messages[2], "this turn is passed as it is");
    // What was given is not changed.
    assert.equal(messages[1]!.content, REPLY);
  });

  test("a turn that cannot be matched word for word is left as text", () => {
    const messages = [...thread(["style the delete button", REPLY + " (edited)"]), { role: "user", content: "next" }];
    const turns: TracedTurn[] = [{ question: "style the delete button", reply: REPLY, writes: [wrote("src/index.css", CSS)] }];
    assert.equal(writesAsCalls(messages, 2, turns, 5000), messages);
    // Nor a turn that wrote nothing, nor one whose arguments cannot be read.
    const broken = thread(["a", "b"]);
    assert.equal(writesAsCalls(broken, 2, [{ question: "a", reply: "b", writes: [] }], 5000), broken);
    assert.equal(writesAsCalls(broken, 2, [], 5000), broken);
    assert.equal(writesAsCalls(broken, 2, [{ question: "a", reply: "b", writes: [{ name: "write_file", args: "{not json", output: "" }] }], 5000), broken);
  });

  test("a reply of this turn is never rewritten", () => {
    const messages = [{ role: "user", content: "style the delete button" }, { role: "assistant", content: REPLY }];
    const turns: TracedTurn[] = [{ question: "style the delete button", reply: REPLY, writes: [wrote("src/index.css", CSS)] }];
    assert.equal(writesAsCalls(messages, 0, turns, 5000), messages);
  });

  test("newest first within the share it is given, and a turn whole or not at all", () => {
    const big = "x".repeat(40) + "\n" + "const a = 1;\n".repeat(60);
    const messages = [...thread(["one", "did one"], ["two", "did two"], ["three", "did three"]), { role: "user", content: "four" }];
    const turns: TracedTurn[] = [
      { question: "one", reply: "did one", writes: [wrote("a.js", "const one = 1;\nexport default one;\n")] },
      { question: "two", reply: "did two", writes: [wrote("b.js", big), wrote("c.js", "const c = 3;\nexport default c;\n")] },
      { question: "three", reply: "did three", writes: [wrote("d.js", "const d = 4;\nexport default d;\n")] },
    ];
    const roomy = writesAsCalls(messages, 6, turns, 100_000);
    assert.equal(roomy.filter((m) => m.role === "tool").length, 4);
    // Room for the newest only: the second does not fit, and the first,
    // older than one left as text, is left as text too.
    const tight = writesAsCalls(messages, 6, turns, 200);
    assert.deepEqual(tight.filter((m) => m.role === "tool").map((m) => m.content!.includes("d.js")), [true]);
    assert.equal(tight.find((m) => m.content === "did two")?.role, "assistant");
    assert.equal(tight.filter((m) => m.tool_calls?.length).length, 1);
    assert.equal(writesAsCalls(messages, 6, turns, 0), messages);
  });

  test("the same request and reply twice are each their own turn", () => {
    const messages = [...thread(["again", "done"], ["again", "done"]), { role: "user", content: "next" }];
    const turns: TracedTurn[] = [
      { question: "again", reply: "done", writes: [wrote("first.js", "const first = 1;\nexport default first;\n")] },
      { question: "again", reply: "done", writes: [] },
    ];
    const out = writesAsCalls(messages, 4, turns, 5000);
    // The newer exchange is the newer turn, which wrote nothing.
    assert.deepEqual(out.map((m) => m.role), ["user", "assistant", "tool", "assistant", "user", "assistant", "user"]);
  });

  test("an edit is shown as the edit, and its passage is what the reply repeated", () => {
    const passage = "import { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(<App />);";
    const reply = "✅ Updated `main.jsx`:\n```jsx\n" + passage + "\n```";
    const messages = [...thread(["fix the warning", reply]), { role: "user", content: "next" }];
    const args = { path: "src/main.jsx", old_string: "ReactDOM.render(<App />, root);", new_string: passage };
    const out = writesAsCalls(messages, 2, [{ question: "fix the warning", reply, writes: [{ name: "edit_file", args: JSON.stringify(args), output: "Wrote 215 bytes to src/main.jsx\nReplaced 1 passage at line 1." }] }], 5000);
    assert.deepEqual(JSON.parse(out[1]!.tool_calls![0]!.function.arguments), args);
    assert.equal(out[3]!.content, "✅ Updated `main.jsx`.");
  });
});

describe("a reply without the code it only repeats", () => {
  test("a part of the file goes, a block of something else stays", () => {
    const part = "  font-family: sans-serif;\n}\n.delete {\n  color: red;\n}";
    assert.equal(withoutWrittenCode("Changed this:\n```css\n" + part + "\n```\nDone.", [CSS]), "Changed this.\nDone.");
    const other = "Add this yourself:\n```css\n.title { font-weight: bold; margin: 0 auto; }\n```";
    assert.equal(withoutWrittenCode(other, [CSS]), other);
    assert.equal(withoutWrittenCode(other, []), other);
    // A scrap too short to say whose it is stays.
    const scrap = "Use:\n```\nnpm i\n```";
    assert.equal(withoutWrittenCode(scrap, ["npm i"]), scrap);
  });
});
