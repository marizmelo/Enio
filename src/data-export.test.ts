import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import yauzl from "yauzl";
import yazl from "yazl";

/**
 * Export and load of a person's data.
 *
 * What breaks quietly here: a file that holds more than was ticked (a key,
 * this Enio's own token, the rows of a group left unticked still readable
 * in the database's free pages), a load that writes where the archive says
 * and not where the table says, a load that replaces with nothing to go
 * back to, and anything but a person's press reaching either.
 */
const root = mkdtempSync(join(tmpdir(), "enio-data-export-"));
const dataDir = join(root, "data");
const workspace = join(root, "ws");
process.env.ENIO_DATA_DIR = dataDir;
process.env.ENIO_WORKSPACE = workspace;
process.env.ENIO_MACHINE_STATE_DIR = join(root, "machine");
process.env.ENIO_MCP_CONFIG = join(dataDir, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(root, "skills");
delete process.env.ENIO_APPS_DIR;

const { GROUPS, isSecret, groupById, surveyHere } = await import("./data-groups.js");
const { MANIFEST, ROWS, NothingToExport, defaultGroups, exportTo } = await import("./data-export.js");
const { FileMoved, NotAnExport, loadFrom, reviewFile } = await import("./data-load.js");
const { dataJob, forgetDataJob } = await import("./data-jobs.js");
const { handle } = await import("./routes/data-routes.js");
const { closeDb, getDb } = await import("./memory/db.js");

after(() => {
  closeDb();
  rmSync(root, { recursive: true, force: true });
});

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Every entry of a zip with its bytes. */
function unzip(file: string): Promise<Map<string, Buffer>> {
  return new Promise((done, fail) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return fail(err);
      const out = new Map<string, Buffer>();
      zip.on("entry", (entry: yauzl.Entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return fail(e);
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("end", () => {
            out.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.on("end", () => done(out));
      zip.on("error", fail);
      zip.readEntry();
    });
  });
}

/** A zip written by hand, to hold what Enio would never write. */
async function craft(file: string, entries: Record<string, string>, patch?: (bytes: Buffer) => Buffer): Promise<void> {
  const zip = new yazl.ZipFile();
  const out = createWriteStream(file);
  zip.outputStream.pipe(out);
  for (const [name, text] of Object.entries(entries)) zip.addBuffer(Buffer.from(text), name);
  zip.end();
  await finished(out);
  if (patch) writeFileSync(file, patch(readFileSync(file)));
}

const manifestOf = (groups: Record<string, object>, extra: object = {}) =>
  JSON.stringify({ enio: "export", format: 1, made: "2026-12-14T00:00:00.000Z", version: "0.1.0", groups, ...extra });

const held = (label: string, more: object = {}) => ({ label, count: 1, files: 1, bytes: 1, rows: {}, ...more });

// One small install: a conversation, a fact, an app, a note, an asset, and every file that must stay home.
const SECRET_SAID = "the-conversation-marker-7731";
const db = getDb();
db.prepare("INSERT INTO sessions (id, started_at) VALUES ('s1', 1)").run();
db.prepare("INSERT INTO messages (session_id, role, content, ts) VALUES ('s1', 'user', ?, 1)").run(SECRET_SAID);
db.prepare("INSERT INTO facts (text, created_at) VALUES ('likes cold brew', 1)").run();

put(join(dataDir, "token"), "THE-TOKEN");
put(join(dataDir, "devices.json"), '{"devices":[]}');
put(join(dataDir, "env"), 'export ENIO_DESKTOP="1"\n');
put(join(dataDir, "launcher.json"), "{}");
put(join(dataDir, "model-server.log"), "log");
put(join(dataDir, "runtime", "weights.bin"), "weights");
put(join(dataDir, "accounts.json"), '{"accounts":[{"scriptSecret":"ACCOUNT-SECRET"}]}');
put(join(dataDir, "cloud.json"), '{"keys":{"google":"CLOUD-KEY"}}');
put(join(dataDir, "mcp.json"), '{"mcpServers":{"demo":{"command":"true"}}}');
put(join(dataDir, "personality.json"), '{"tone":"plain"}');
put(join(dataDir, "apps", "books", "app.json"), '{"id":"books"}');
put(join(dataDir, "apps", "books", "notes.txt"), "the first copy");
put(join(dataDir, "apps", "index.db"), "derived");
put(join(workspace, ".notes", "milk.md"), "milk");
put(join(workspace, "assets", "2026-12-01-0900-brew", "brew.md"), "cold brew");
put(join(workspace, "assets", "2026-12-01-0900-brew", "node_modules", "left", "index.js"), "installed");

describe("what an export holds", () => {
  test("the groups are a closed list, and the one with keys is off unless ticked", () => {
    assert.ok(GROUPS.length >= 15);
    assert.equal(new Set(GROUPS.map((g) => g.id)).size, GROUPS.length);
    assert.ok(isSecret(groupById("keys")!));
    assert.ok(!defaultGroups().includes("keys"));
    // Every part's name in a zip is its own within the group.
    for (const g of GROUPS) assert.equal(new Set((g.parts ?? []).map((p) => p.key)).size, (g.parts ?? []).length, g.id);
  });

  test("nothing but what a group names is in the file", async () => {
    const file = join(root, "all.zip");
    await exportTo(file, defaultGroups());
    const names = [...(await unzip(file)).keys()];
    assert.ok(names.includes(MANIFEST) && names.includes(ROWS));
    assert.ok(names.includes("files/apps/apps/books/app.json"));
    assert.ok(names.includes("files/notes/notes/milk.md"));
    assert.ok(names.includes("files/assets/assets/2026-12-01-0900-brew/brew.md"));
    const whole = Buffer.concat([...(await unzip(file)).values()]).toString("latin1");
    for (const never of ["THE-TOKEN", "ENIO_DESKTOP", "ACCOUNT-SECRET", "CLOUD-KEY", "weights", "installed"]) {
      assert.ok(!whole.includes(never), `${never} is in a default export`);
    }
    assert.ok(!names.some((n) => /token|devices|launcher|\benv\b|index\.db|node_modules|runtime|\.log/.test(n)), names.join("\n"));
    // Owner-only, and no half-written file left beside it.
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(!existsSync(`${file}.partial`));
    assert.deepEqual(readdirSync(dataDir).filter((n) => n.startsWith(".export-")), []);
  });

  test("the keys are in the file only when their group was chosen", async () => {
    const file = join(root, "keys.zip");
    const done = await exportTo(file, ["keys"]);
    assert.equal(done.groups.keys?.secret, true);
    const entries = await unzip(file);
    assert.ok(entries.get("files/keys/cloud")!.toString().includes("CLOUD-KEY"));
    // And never this Enio's own key, whatever was chosen.
    await exportTo(file, GROUPS.map((g) => g.id));
    assert.ok(!Buffer.concat([...(await unzip(file)).values()]).toString("latin1").includes("THE-TOKEN"));
  });

  test("the rows of a group that was not chosen are not in the file at all", async () => {
    const file = join(root, "memory-only.zip");
    await exportTo(file, ["memory"]);
    const rows = (await unzip(file)).get(ROWS)!;
    assert.ok(rows.toString("latin1").includes("likes cold brew"));
    // Not as a row and not in a free page: the conversation was never copied.
    assert.ok(!rows.toString("latin1").includes(SECRET_SAID));
  });

  test("a group with nothing here is left out, and a file of nothing is not written", async () => {
    const file = join(root, "some.zip");
    const done = await exportTo(file, ["memory", "scripts", "meetings"]);
    assert.deepEqual(Object.keys(done.groups), ["memory"]);
    await assert.rejects(exportTo(join(root, "none.zip"), ["scripts"]), NothingToExport);
    assert.ok(!existsSync(join(root, "none.zip")));
  });

  test("MCP servers are a secret once one holds a key", () => {
    assert.ok(!isSecret(groupById("mcp")!));
    put(join(dataDir, "mcp.json"), '{"mcpServers":{"demo":{"command":"true","env":{"API_KEY":"x"}}}}');
    assert.ok(isSecret(groupById("mcp")!));
    assert.ok(!defaultGroups().includes("mcp"));
    assert.equal(surveyHere().find((g) => g.id === "mcp")!.secret, true);
    put(join(dataDir, "mcp.json"), '{"mcpServers":{"demo":{"command":"true"}}}');
  });
});

describe("loading a file", () => {
  test("what the file holds replaces the thing of its name, what it does not hold stays, and what went can be put back", async () => {
    const file = join(root, "before.zip");
    await exportTo(file, ["conversations", "memory", "apps", "notes"]);

    // The install moves on after the export.
    db.prepare("INSERT INTO sessions (id, started_at) VALUES ('s2', 2)").run();
    db.prepare("INSERT INTO messages (session_id, role, content, ts) VALUES ('s2', 'user', 'said later', 2)").run();
    db.prepare("INSERT INTO facts (text, created_at) VALUES ('moved to Lisbon', 2)").run();
    put(join(dataDir, "apps", "books", "notes.txt"), "the second copy");
    put(join(dataDir, "apps", "books", "added-later.txt"), "not in the file");
    put(join(dataDir, "apps", "plants", "app.json"), '{"id":"plants"}');
    put(join(workspace, ".notes", "eggs.md"), "eggs");

    const review = await reviewFile(file);
    const of = (id: string) => review.groups.find((g) => g.id === id)!;
    assert.deepEqual([of("conversations").count, of("conversations").here, of("conversations").whole], [1, 2, true]);
    assert.deepEqual([of("apps").count, of("apps").here, of("apps").replaces], [1, 2, 1]);

    const done = await loadFrom(file, ["conversations", "apps", "notes"], review.mark);
    // Rows: the group as the file had it.
    assert.deepEqual(db.prepare("SELECT id FROM sessions").all(), [{ id: "s1" }]);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n, 1);
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    // A group that was not chosen is as it was.
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM facts").get() as { n: number }).n, 2);
    // An app is replaced whole; the one the file does not hold stays.
    assert.equal(readFileSync(join(dataDir, "apps", "books", "notes.txt"), "utf8"), "the first copy");
    assert.ok(!existsSync(join(dataDir, "apps", "books", "added-later.txt")));
    assert.ok(existsSync(join(dataDir, "apps", "plants", "app.json")));
    // Notes go file by file.
    assert.ok(existsSync(join(workspace, ".notes", "eggs.md")));
    assert.deepEqual(readdirSync(dataDir).filter((n) => n.startsWith(".loading-")), []);

    // What went is a file of its own, and loading it is the way back.
    assert.ok(done.kept && existsSync(done.kept));
    const back = await reviewFile(done.kept!);
    await loadFrom(done.kept!, back.groups.map((g) => g.id), back.mark);
    assert.deepEqual(db.prepare("SELECT id FROM sessions ORDER BY id").all(), [{ id: "s1" }, { id: "s2" }]);
    assert.equal(readFileSync(join(dataDir, "apps", "books", "notes.txt"), "utf8"), "the second copy");
    assert.ok(existsSync(join(dataDir, "apps", "books", "added-later.txt")));
  });

  test("memory loaded from a file can be searched", async () => {
    const file = join(root, "facts.zip");
    await exportTo(file, ["memory"]);
    db.prepare("DELETE FROM facts").run();
    const review = await reviewFile(file);
    const done = await loadFrom(file, ["memory"], review.mark);
    // Nothing was here to replace, so nothing was kept.
    assert.equal(done.kept, null);
    const { ftsAvailable } = await import("./memory/db.js");
    if (ftsAvailable) assert.equal((db.prepare("SELECT COUNT(*) AS n FROM facts_fts WHERE facts_fts MATCH 'Lisbon'").get() as { n: number }).n, 1);
  });

  test("a file that changed since it was looked at loads nothing", async () => {
    const file = join(root, "moved.zip");
    await exportTo(file, ["notes"]);
    await assert.rejects(loadFrom(file, ["notes"], "not-the-mark"), FileMoved);
    const review = await reviewFile(file);
    await assert.rejects(loadFrom(file, ["memory"], review.mark), /holds nothing called memory/);
  });

  test("what is not an export is refused in a sentence", async () => {
    put(join(root, "text.zip"), "not a zip");
    await assert.rejects(reviewFile(join(root, "text.zip")), NotAnExport);
    await craft(join(root, "other.zip"), { "readme.txt": "hello" });
    await assert.rejects(reviewFile(join(root, "other.zip")), NotAnExport);
    await craft(join(root, "newer.zip"), { [MANIFEST]: manifestOf({}, { format: 99 }) });
    await assert.rejects(reviewFile(join(root, "newer.zip")), /newer Enio/);
    await assert.rejects(reviewFile(join(root, "absent.zip")), /cannot be found/);
  });

  test("an entry is placed by the table, never by its own path", async () => {
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    // A link already in the notes folder, leading out of it.
    symlinkSync(outside, join(workspace, ".notes", "way-out"));

    const file = join(root, "hostile.zip");
    await craft(file, {
      [MANIFEST]: manifestOf({ notes: held("Notes"), apps: held("Apps"), keys: held("Keys"), invented: held("Invented") }),
      "files/notes/notes/fine.md": "fine",
      "files/notes/notes/way-out/planted.md": "through a link",
      "files/apps/apps/index.db": "a planted index",
      "files/apps/apps/.drafts/x/draft.json": "another part's folder",
      "files/keys/accounts/extra": "a file under a single file",
      "files/invented/part/thing.txt": "a group nobody has",
      "token": "a new key for this Enio",
      "files/notes/token": "not a part",
    });
    const review = await reviewFile(file);
    assert.deepEqual(review.unknown, ["Invented"]);
    await loadFrom(file, ["notes", "apps", "keys"], review.mark);
    assert.equal(readFileSync(join(workspace, ".notes", "fine.md"), "utf8"), "fine");
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(readFileSync(join(dataDir, "apps", "index.db"), "utf8"), "derived");
    assert.ok(!existsSync(join(dataDir, "apps", ".drafts", "x")));
    assert.equal(readFileSync(join(dataDir, "token"), "utf8"), "THE-TOKEN");
    assert.ok(readFileSync(join(dataDir, "accounts.json"), "utf8").includes("ACCOUNT-SECRET"));
    assert.ok(!existsSync(join(dataDir, "invented")) && !existsSync(join(workspace, "invented")));
  });

  test("a name that climbs out of its folder is not written anywhere", async () => {
    const file = join(root, "climb.zip");
    // The writer refuses such a name, so it is put in afterwards: same length, both places it is stored.
    await craft(
      file,
      { [MANIFEST]: manifestOf({ notes: held("Notes") }), "files/notes/notes/xx/xx/climbed.md": "up and out" },
      (bytes) => Buffer.from(bytes.toString("latin1").replaceAll("notes/xx/xx/climbed", "notes/../../climbed"), "latin1"),
    );
    // Refused whole by the reader, or passed over entry by entry: either way nothing lands.
    try {
      const review = await reviewFile(file);
      await loadFrom(file, ["notes"], review.mark);
    } catch (err) {
      assert.ok(err instanceof NotAnExport || err instanceof Error);
    }
    assert.ok(!existsSync(join(workspace, "climbed.md")));
    assert.ok(!existsSync(join(root, "climbed.md")));
    assert.ok(!existsSync(join(workspace, ".notes", "climbed.md")));
  });

  test("keys loaded from a file are owner-only", async () => {
    const file = join(root, "keys-back.zip");
    await exportTo(file, ["keys"]);
    rmSync(join(dataDir, "cloud.json"));
    const review = await reviewFile(file);
    assert.equal(review.groups.find((g) => g.id === "keys")!.secret, true);
    await loadFrom(file, ["keys"], review.mark);
    assert.equal(statSync(join(dataDir, "cloud.json")).mode & 0o777, 0o600);
    assert.ok(readFileSync(join(dataDir, "cloud.json"), "utf8").includes("CLOUD-KEY"));
  });
});

describe("who may export and load", () => {
  let server: Server;
  let base = "";
  let caller: "main" | "device" | undefined = "main";
  let turnRunning = false;
  test("setup", async () => {
    server = createServer((req, res) => {
      void handle(req, res, new URL(req.url ?? "/", "http://x"), { caller, turnRunning: () => turnRunning }).then((owned) => {
        if (!owned) res.writeHead(404).end();
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });
  after(() => server?.close());

  const post = (path: string, body: object) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  test("a paired device is refused every path, and so is a caller that did not say", async () => {
    for (const who of ["device", undefined] as const) {
      caller = who;
      assert.equal((await fetch(`${base}/data`)).status, 403);
      assert.equal((await post("/data/export", { file: join(root, "d.zip"), groups: ["notes"] })).status, 403);
      assert.equal((await post("/data/review", { file: join(root, "all.zip") })).status, 403);
      assert.equal((await post("/data/load", { file: join(root, "all.zip"), groups: ["notes"], mark: "x" })).status, 403);
    }
    assert.ok(!existsSync(join(root, "d.zip")));
    caller = "main";
  });

  test("the list says what is here and ticks everything but the keys", async () => {
    const body = (await (await fetch(`${base}/data`)).json()) as { groups: Array<{ id: string; secret: boolean; empty: boolean }>; ticked: string[]; suggested: string };
    assert.deepEqual(body.groups.map((g) => g.id), GROUPS.map((g) => g.id));
    assert.ok(!body.ticked.includes("keys"));
    assert.match(body.suggested, /^enio-export-\d{4}-\d{2}-\d{2}\.zip$/);
  });

  test("a file is held to a shape, and a group to the list", async () => {
    assert.equal((await post("/data/export", { file: "relative.zip", groups: ["notes"] })).status, 400);
    assert.equal((await post("/data/export", { file: join(root, "notes.txt"), groups: ["notes"] })).status, 400);
    assert.equal((await post("/data/export", { file: join(root, "no-such-folder", "x.zip"), groups: ["notes"] })).status, 400);
    assert.equal((await post("/data/export", { file: join(root, "x.zip"), groups: ["token"] })).status, 400);
    assert.equal((await post("/data/export", { file: join(root, "x.zip"), groups: [] })).status, 400);
    assert.equal((await post("/data/load", { file: join(root, "all.zip"), groups: ["notes"] })).status, 400);
    assert.equal((await post("/data/review", { file: join(root, "text.zip") })).status, 400);
  });

  test("not while a reply is being written, and one at a time", async () => {
    turnRunning = true;
    assert.equal((await post("/data/export", { file: join(root, "busy.zip"), groups: ["notes"] })).status, 409);
    turnRunning = false;
    forgetDataJob();
    const started = await post("/data/export", { file: join(root, "job.zip"), groups: ["notes", "assets"] });
    assert.equal(started.status, 202);
    for (let i = 0; i < 200 && dataJob()?.state === "running"; i++) await new Promise((r) => setTimeout(r, 10));
    const job = ((await (await fetch(`${base}/data/job`)).json()) as { job: { state: string; exported?: { groups: object } } }).job;
    assert.equal(job.state, "done");
    assert.deepEqual(Object.keys(job.exported!.groups), ["notes", "assets"]);
    assert.ok(existsSync(join(root, "job.zip")));
  });
});

describe("only a person's press exports or loads", () => {
  const src = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "src");
  const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .filter((f) => statSync(join(src, f)).isFile());
  const naming = (word: RegExp) => sources.filter((f) => word.test(readFileSync(join(src, f), "utf8"))).sort();

  test("the route, its job and the terminal are the only ways in", () => {
    assert.ok(sources.length > 100, `walked ${sources.length} sources`);
    assert.deepEqual(naming(/\b(exportTo|loadFrom)\b/), ["data-cli.ts", "data-export.ts", "data-jobs.ts", "data-load.ts"]);
    assert.deepEqual(naming(/\b(startExport|startLoad)\b/), ["data-jobs.ts", "routes/data-routes.ts"]);
    assert.deepEqual(naming(/data-cli\b/), ["index.ts"]);
    assert.deepEqual(naming(/data-routes\b/), ["routes/index.ts"]);
    const tools = sources.filter((f) => f.startsWith("tools/"));
    assert.ok(tools.length > 10, `walked ${tools.length} tool sources`);
    assert.deepEqual(tools.filter((f) => /data-(export|load|jobs|groups|cli)/.test(readFileSync(join(src, f), "utf8"))), []);
  });
});
