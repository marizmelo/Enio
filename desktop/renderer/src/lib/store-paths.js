/**
 * A reply's `cd` into the store, written in full.
 *
 * The model names what it made the way its tools take a path,
 * "assets/2026-12-09-1936-react-todo-app", which is relative to a workspace
 * no terminal is in. Its reply is kept as it wrote it, because the thread is
 * what it reads next and that form is the one its tools accept; what is
 * drawn is another matter, and a command somebody is about to paste has to
 * work where they paste it.
 *
 * Narrow on purpose. Only a `cd` at the start of a line, only inside a
 * fenced block that is a shell's or says nothing, and only a path into the
 * store: anything else under that word is the person's own folder, relative
 * to wherever they are.
 */

const SHELLS = new Set(["", "bash", "sh", "zsh", "shell", "console", "terminal", "fish"]);

const CD = /^(\s*(?:\$\s+)?cd\s+)(?:"((?:\.\/)?assets\/[^"\n]*)"|'((?:\.\/)?assets\/[^'\n]*)'|((?:\.\/)?assets\/[^\s;&|]*))(.*)$/;

/** Quoted only when it has to be: a path with no space in it reads as it is. */
function forShell(path) {
  return /^[A-Za-z0-9_./@%+,:=-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`;
}

/**
 * `storeRoot` is the store's folder as a full path ("/Users/me/enio-workspace/assets"),
 * from the agent. With none known the text is returned as it came.
 */
export function cdInFull(text, storeRoot) {
  const root = String(storeRoot ?? "").replace(/\/+$/, "");
  if (!root.startsWith("/") || typeof text !== "string" || !text.includes("assets/")) return text;
  return text.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (block, lang, code) => {
    if (!SHELLS.has(lang.toLowerCase())) return block;
    const lines = code.split("\n").map((line) => {
      const m = CD.exec(line);
      if (!m) return line;
      const rel = (m[2] ?? m[3] ?? m[4]).replace(/^\.\//, "").replace(/\/+$/, "");
      // A way back out is not a path into the store, whatever it begins with.
      if (rel.split("/").includes("..")) return line;
      return `${m[1]}${forShell(root + rel.slice("assets".length))}${m[5]}`;
    });
    return "```" + lang + "\n" + lines.join("\n") + "```";
  });
}
