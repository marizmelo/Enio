import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Facts kept together from one reply: no fact is stored without its
 * subject (distil.ts), and one found later brings the others it was saved
 * beside (store.ts). The failure this protects: "His family demanded
 * action from city leaders" recalled as a fact of its own.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-fact-groups-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");

const { rememberFact, searchFacts, withTheirGroups, buildMemoryBlock, forgetFact } = await import("./memory/store.js");
const { joinedWhereTheyPointBack } = await import("./memory/distil.js");
const { getDb, closeDb } = await import("./memory/db.js");

after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const NAMED = "Jacky Liang, a 42-year-old chef, was attacked in the New York City subway on 25 November 2026.";
const HE = "He died on 4 December 2026 after being beaten by three minors.";
const HIS = "His family demanded action from city leaders at a funeral on 18 December 2026.";

describe("a fact that points back to the one before it", () => {
  test("is put onto that one, so it is never stored alone", () => {
    assert.deepEqual(joinedWhereTheyPointBack([NAMED, HE, HIS]), [`${NAMED} ${HE} ${HIS}`]);
    // A sentence before it with no full stop gets one.
    assert.deepEqual(joinedWhereTheyPointBack(["Spain won the 2026 World Cup", "It beat Argentina 1-0."]), ["Spain won the 2026 World Cup. It beat Argentina 1-0."]);
  });

  test("a fact with its own subject stays its own, and a first one has nothing to join", () => {
    const own = ["Spain won the 2026 World Cup.", "Ferran Torres scored in the 106th minute.", "Italy did not qualify."];
    assert.deepEqual(joinedWhereTheyPointBack(own), own);
    assert.deepEqual(joinedWhereTheyPointBack([HE]), [HE]);
    // A word that only begins like one is not one.
    assert.deepEqual(joinedWhereTheyPointBack([NAMED, "Italy did not qualify.", "Thesis defences moved online."]).length, 3);
  });

  test("over twice a fact's length the two stay apart, to be grouped instead", () => {
    const long = `${"A long account of one thing. ".repeat(17)}`.trim();
    assert.equal(joinedWhereTheyPointBack([long, HE]).length, 2);
  });
});

describe("facts saved together", () => {
  test("are found together: one of them brings the others, in the order saved, as one line", async () => {
    for (const fact of [NAMED, HE, HIS]) await rememberFact(fact, { source: "user", group: "saved-a" });
    await rememberFact("Lena prefers tea to coffee.", { source: "user" });
    // The second sentence alone is what a search for its words finds.
    const found = (await searchFacts("who died on 4 December")).filter((f) => f.text === HE || f.text === NAMED || f.text === HIS);
    assert.ok(found.some((f) => f.text === HE), "found by its own words");
    const shown = withTheirGroups(found);
    assert.equal(shown.length, 1, "the group is one line, however many of it were found");
    assert.equal(shown[0]!.text, `${NAMED} ${HE} ${HIS}`);
    const block = await buildMemoryBlock("who died on 4 December");
    assert.ok(block.includes(`- ${NAMED} ${HE} ${HIS}`), block);
    assert.equal(block.split(HE).length - 1, 1, "and it is said once");
  });

  test("a fact saved alone is as it was, and so is a search that lists rows", async () => {
    const found = await searchFacts("what does Lena prefer to drink");
    const lena = found.find((f) => f.text.startsWith("Lena"))!;
    assert.ok(lena && !lena.group);
    assert.deepEqual(withTheirGroups([lena]), [lena]);
    // searchFacts itself still answers with rows: the group is put together
    // only where a model reads it.
    assert.ok((await searchFacts("who died on 4 December")).every((f) => !f.text.includes(`${NAMED} ${HE}`)));
  });

  test("one that was forgotten or replaced is not brought back by its group", async () => {
    assert.equal(forgetFact(HIS), true);
    const shown = withTheirGroups((await searchFacts("who died on 4 December")).filter((f) => f.group === "saved-a"));
    assert.equal(shown[0]!.text, `${NAMED} ${HE}`);
  });

  test("a fact already known joins a set it is saved in again, and one in a set stays in it", async () => {
    const group = (text: string) => (getDb().prepare(`SELECT group_id FROM facts WHERE text = ?`).get(text) as { group_id: string | null }).group_id;
    await rememberFact("Lena prefers tea to coffee.", { source: "user", group: "saved-b" });
    assert.equal(group("Lena prefers tea to coffee."), "saved-b");
    await rememberFact(NAMED, { source: "user", group: "saved-c" });
    assert.equal(group(NAMED), "saved-a");
  });
});
