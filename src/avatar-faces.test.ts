import { createHash } from "node:crypto";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Photo faces: the folder a face is, and the routes it is reached by.
 *
 * Through a real http server, because what matters here is what a request
 * can make the server touch: an id or a file name is never a path, a
 * picture is handed out only when its face names it, a save from a window
 * that fell behind changes nothing, and a picture that carries camera data
 * is refused. None of those fail loudly when they are wrong.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-faces-"));
process.env.ENIO_DATA_DIR = scratch;
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_FACE_BUILDER_DIR = join(scratch, "builder");
// The face that comes with Enio is read from the checkout. Pointed at a
// folder of this suite's own, empty until the tests about it fill it, so the
// others list only the faces they made.
const shippedDir = join(scratch, "shipped");
process.env.ENIO_BUILTIN_FACES = shippedDir;
delete process.env.ENIO_AVATAR;

const faces = await import("./avatar-faces.js");
const { handle } = await import("./routes/avatar-faces-routes.js");
// By a path built at run time, as the other suites take the window's code:
// it is plain JavaScript, with no types for the compiler to find.
const ENGINE = "../desktop/renderer/src/lib/face/engine";
const { KEY_ROLES } = (await import(`${ENGINE}/keys.js`)) as { KEY_ROLES: Record<string, unknown> };
const { IDLE_MANNERS } = (await import(`${ENGINE}/attention.js`)) as { IDLE_MANNERS: Record<string, unknown> };

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A PNG as far as its chunks go: what the check reads. */
function png(pixels: string, extra: Buffer[] = []): Buffer {
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", Buffer.alloc(13)), ...extra, chunk("IDAT", Buffer.from(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
function segment(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}
function jpeg(pixels: string, extra: Buffer[] = []): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from("JFIF\0")), ...extra, segment(0xda, Buffer.alloc(8)), Buffer.from(pixels), Buffer.from([0xff, 0xd9])]);
}

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const owned = await handle(req, res, url);
    if (!owned) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: Response): Promise<any> => res.json();
const send = (path: string, method: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body), headers: { "Content-Type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json" } }),
  });

const POINTS = Array.from({ length: faces.FACE_POINTS }, (_, i) => (i * 37) % 100000);
const LOOK = { headSize: 0.36, feather: 0.14, background: [0.1, 0.5, 0.6], teeth: [0.9, 0.9, 0.85], flesh: [0.7, 0.4, 0.4] };
const image = (role: string, file: string) => ({ role, file, width: 800, height: 900, points: POINTS });
/** A name nobody else in this suite has: a name is one face, and the suite makes many. */
const who = (id: string): string => `Me ${id}`;

async function newFace(): Promise<{ id: string; neutral: string; ah: string }> {
  const { id } = await json(await send("/avatar/faces", "POST"));
  const neutral = (await json(await send(`/avatar/faces/${id}/images`, "POST", png(`neutral ${id}`)))).file as string;
  const ah = (await json(await send(`/avatar/faces/${id}/images`, "POST", jpeg(`ah ${id}`)))).file as string;
  return { id, neutral, ah };
}

describe("a picture, and only a picture", () => {
  test("a PNG or a JPEG that is nothing but its picture is taken", () => {
    assert.deepEqual(faces.pictureKind(png("x")), { ext: "png" });
    assert.deepEqual(faces.pictureKind(jpeg("x")), { ext: "jpg" });
  });

  test("what a camera or an editor wrote beside the picture is refused", () => {
    for (const type of ["tEXt", "iTXt", "zTXt", "eXIf", "tIME"]) {
      const kind = faces.pictureKind(png("x", [chunk(type, Buffer.from("GPS 37.77,-122.41"))]));
      assert.ok("refused" in kind && kind.refused.includes(type), type);
    }
    for (const marker of [0xe1, 0xed, 0xfe]) {
      const kind = faces.pictureKind(jpeg("x", [segment(marker, Buffer.from("Exif\0\0where"))]));
      assert.ok("refused" in kind && /camera data/.test(kind.refused), marker.toString(16));
    }
  });

  test("anything else is not a picture", () => {
    for (const bytes of [Buffer.from("<html>"), Buffer.alloc(0), Buffer.from("RIFFxxxxWEBPVP8 "), PNG_SIGNATURE, Buffer.from([0xff, 0xd8, 0xff])]) {
      assert.ok("refused" in faces.pictureKind(bytes));
    }
  });
});

describe("a face is a folder, written whole", () => {
  test("pictures go in first, the face's file last, and only then is it a face", async () => {
    const { id, neutral, ah } = await newFace();
    assert.match(id, /^[a-f0-9]{12}$/);
    assert.match(neutral, /^[a-f0-9]{24}\.png$/);
    assert.match(ah, /^[a-f0-9]{24}\.jpg$/);
    // Not listed, and its pictures not handed out, until it is saved.
    assert.ok(!(await json(await send("/avatar/faces", "GET"))).faces.some((f: { id: string }) => f.id === id));
    assert.equal((await send(`/avatar/faces/${id}/images/${neutral}`, "GET")).status, 404);

    const saved = await send(`/avatar/faces/${id}`, "PUT", { name: "  Me  ", rev: 0, look: LOOK, images: [image("neutral", neutral), image("mouth-ah", ah)] });
    assert.equal(saved.status, 200);
    const { saved: at, ...summary } = await json(saved);
    assert.deepEqual(summary, { id, name: "Me", rev: 1, roles: ["neutral", "mouth-ah"], shipped: false });
    // When it was saved is said with it: two faces of one name are told apart by it.
    assert.ok(typeof at === "number" && Math.abs(at - Date.now()) < 60_000);

    const listed = await json(await send("/avatar/faces", "GET"));
    assert.ok(listed.faces.some((f: { id: string; name: string }) => f.id === id && f.name === "Me"));
    const got = await send(`/avatar/faces/${id}/images/${neutral}`, "GET");
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.ok(Buffer.from(await got.arrayBuffer()).equals(png(`neutral ${id}`)));
    const file = await json(await send(`/avatar/faces/${id}`, "GET"));
    assert.equal(file.images[1].points.length, faces.FACE_POINTS);
  });

  test("the same picture sent twice is one file", async () => {
    const { id, neutral } = await newFace();
    const again = (await json(await send(`/avatar/faces/${id}/images`, "POST", png(`neutral ${id}`)))).file;
    assert.equal(again, neutral);
  });

  test("a save from a window that fell behind changes nothing", async () => {
    const { id, neutral } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: "First", rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    const late = await send(`/avatar/faces/${id}`, "PUT", { name: "Late", rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    assert.equal(late.status, 409);
    assert.equal(faces.readFace(id).name, "First");
    const next = await send(`/avatar/faces/${id}`, "PUT", { name: "Second", rev: 1, look: LOOK, images: [image("neutral", neutral)] });
    assert.equal((await json(next)).rev, 2);
  });

  test("a picture the face stopped naming is removed after the save, never before", async () => {
    const { id, neutral, ah } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: LOOK, images: [image("neutral", neutral), image("mouth-ah", ah)] });
    // A save that is refused leaves every picture where it was.
    const bad = await send(`/avatar/faces/${id}`, "PUT", { name: "", rev: 1, look: LOOK, images: [image("neutral", neutral)] });
    assert.equal(bad.status, 400);
    assert.ok(existsSync(join(faces.facesDir(), id, ah)));
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 1, look: LOOK, images: [image("neutral", neutral)] });
    assert.deepEqual(readdirSync(join(faces.facesDir(), id)).sort(), ["face.json", neutral].sort());
    assert.equal((await send(`/avatar/faces/${id}/images/${ah}`, "GET")).status, 404);
  });

  test("every reason a face is refused comes back at once", async () => {
    const { id, neutral } = await newFace();
    const res = await send(`/avatar/faces/${id}`, "PUT", {
      name: "two\nlines",
      rev: 0,
      look: { ...LOOK, headSize: 4, teeth: [1, 2] },
      images: [
        image("neutral", neutral),
        image("neutral", neutral),
        image("ears-wiggle", neutral),
        { ...image("mouth-ah", "a".repeat(24) + ".png") },
        { ...image("mouth-ee", neutral), points: [1, 2, 3] },
        { ...image("mouth-oo", "../../avatar.json") },
      ],
    });
    assert.equal(res.status, 400);
    const { issues } = (await json(res)).error as { issues: string[] };
    for (const needle of ["name of one line", "head's size", "teeth colour", "two pictures for neutral", "kind nobody knows", "never sent", "landmarks", "names no file"]) {
      assert.ok(issues.some((i) => i.includes(needle)), `nothing said about: ${needle}\n${issues.join("\n")}`);
    }
    assert.ok(!existsSync(join(faces.facesDir(), id, "face.json")));
  });

  test("a body that is not JSON is a refusal, not an empty face", async () => {
    const { id } = await newFace();
    const res = await fetch(`${base}/avatar/faces/${id}`, { method: "PUT", body: "{not json" });
    assert.equal(res.status, 400);
  });
});

describe("nothing in a request is a path", () => {
  test("an id that walks out of the folder is no face", async () => {
    mkdirSync(join(scratch, "avatar"), { recursive: true });
    writeFileSync(join(scratch, "avatar", "secret.png"), png("secret"));
    // A bare ".." never arrives: the address is made plain before it is sent.
    for (const id of ["..%2f..%2fx", "%2e%2e%2fsecret", "ABCDEF123456", "abc", "a".repeat(13), "constructor"]) {
      assert.equal((await send(`/avatar/faces/${id}`, "GET")).status, 404, id);
      assert.equal((await send(`/avatar/faces/${id}/images`, "POST", png("x"))).status, 404, id);
      assert.equal((await send(`/avatar/faces/${id}`, "DELETE")).status, 404, id);
    }
  });

  test("a picture is handed out only when its face names it", async () => {
    const { id, neutral, ah } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    // A file put in the folder by hand is not the face's.
    writeFileSync(join(faces.facesDir(), id, ah), jpeg("planted"));
    for (const file of [ah, "face.json", "..%2fsecret.png", `${"b".repeat(24)}.png`]) {
      assert.equal((await send(`/avatar/faces/${id}/images/${file}`, "GET")).status, 404, file);
    }
  });

  test("a picture past the size a face's picture has is refused", async () => {
    const { id } = await newFace();
    const res = await send(`/avatar/faces/${id}/images`, "POST", png("x".repeat(faces.FACE_LIMITS.imageBytes + 10)));
    assert.equal(res.status, 413);
  });
});

describe("which face is shown", () => {
  test("the 3D head until a person picks a photo face, and again when that face is gone", async () => {
    assert.equal(faces.activeAvatar().kind, "glb");
    const { id, neutral } = await newFace();
    // Not a face yet, so not one to pick.
    assert.equal((await send("/avatar/active", "POST", { kind: "photo", face: id })).status, 404);
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    const picked = await json(await send("/avatar/active", "POST", { kind: "photo", face: id }));
    assert.equal(picked.kind, "photo");
    assert.deepEqual({ ...picked.face, saved: 0 }, { id, name: who(id), rev: 1, roles: ["neutral"], saved: 0, shipped: false });
    assert.equal((await send("/avatar/active", "POST", { kind: "hologram" })).status, 400);

    const gone = await json(await send(`/avatar/faces/${id}`, "DELETE"));
    assert.equal(gone.active.kind, "glb");
    assert.ok(!existsSync(join(faces.facesDir(), id)));
    // The body form set for the 3D head is in the same file and is still there.
    const { setAvatarBody, avatarBody } = await import("./avatar.js");
    setAvatarBody("F");
    await send("/avatar/active", "POST", { kind: "glb" });
    assert.equal(avatarBody(), "F");
  });
});

describe("a face tried on Enio's voice", () => {
  // Only what is refused before the voice is asked: a sentence that got
  // through would load the real voice in a test.
  test("nothing to say, too much to say, and a body that cannot be read are refusals", async () => {
    assert.equal((await send("/avatar/speech", "POST", { input: "   " })).status, 400);
    assert.equal((await send("/avatar/speech", "POST", { text: "hello" })).status, 400);
    assert.equal((await send("/avatar/speech", "POST", { input: 42 })).status, 400);
    assert.equal((await fetch(`${base}/avatar/speech`, { method: "POST", body: "{not json" })).status, 400);
    const long = await send("/avatar/speech", "POST", { input: "a".repeat(faces.SPEECH_LIMIT + 1) });
    assert.equal(long.status, 413);
    assert.match((await json(long)).error.message, /600 characters/);
    assert.equal((await send("/avatar/speech", "GET")).status, 418);
  });

  test("a sentence of the length allowed is taken as it was sent, trimmed", () => {
    assert.equal(faces.speechText({ input: `  ${"a".repeat(faces.SPEECH_LIMIT)}  ` }).length, faces.SPEECH_LIMIT);
    assert.throws(() => faces.speechText(null), /nothing to say/);
  });

  test("the list says whether there is a voice to try it on", async () => {
    assert.equal(typeof (await json(await send("/avatar/faces", "GET"))).speech, "boolean");
  });
});

describe("the builder's page", () => {
  const builder = join(scratch, "builder");

  test("is said to be missing, in a sentence, until it is built and the model is there", async () => {
    assert.equal(faces.builderStatus().ready, false);
    assert.match(faces.builderStatus().missing ?? "", /not built/);
    const res = await send("/avatar/builder/", "GET");
    assert.equal(res.status, 404);
    assert.ok(res.headers.get("content-security-policy"));

    mkdirSync(join(builder, "wasm"), { recursive: true });
    writeFileSync(join(builder, "index.html"), "<!doctype html>page");
    writeFileSync(join(builder, "bundle.js"), "void 0");
    assert.match(faces.builderStatus().missing ?? "", /model/);
    mkdirSync(join(scratch, "avatar", "models"), { recursive: true });
    writeFileSync(join(scratch, "avatar", "models", "face_landmarker.task"), "model");
    assert.deepEqual(faces.builderStatus(), { ready: true, missing: null });
  });

  test("is served from a closed list, each answer with the page's own policy", async () => {
    writeFileSync(join(builder, "secret.txt"), "not on the list");
    const page = await send("/avatar/builder/", "GET");
    assert.equal(page.status, 200);
    assert.equal(await page.text(), "<!doctype html>page");
    const policy = page.headers.get("content-security-policy") ?? "";
    assert.ok(policy.includes("connect-src 'self' blob:") && policy.includes("script-src 'self' 'wasm-unsafe-eval'"));
    assert.ok(!policy.includes("unsafe-eval'") || policy.includes("'wasm-unsafe-eval'"));
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(policy));
    assert.equal((await send("/avatar/builder/bundle.js", "GET")).status, 200);
    assert.equal(await (await send("/avatar/builder/model/face_landmarker.task", "GET")).text(), "model");
    for (const name of ["secret.txt", "..%2f..%2favatar.json", "wasm/", "index.html/x", "constructor"]) {
      assert.equal((await send(`/avatar/builder/${name}`, "GET")).status, 404, name);
    }
    const bare = await fetch(`${base}/avatar/builder`, { redirect: "manual" });
    assert.equal(bare.status, 308);
    assert.equal(bare.headers.get("location"), "/avatar/builder/");
  });
});

describe("held to the rest of Enio", () => {
  test("the kinds of key image, and what a face does left alone, are the engine's own", () => {
    assert.deepEqual([...faces.FACE_KEY_ROLES].sort(), Object.keys(KEY_ROLES).sort());
    assert.deepEqual([...faces.FACE_IDLE].sort(), Object.keys(IDLE_MANNERS).sort());
  });

  test("how a face behaves is kept with it, and a manner nobody knows is refused", async () => {
    const { id, neutral } = await newFace();
    const bad = await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, idle: "furious", holdSeconds: 900, followPointer: "sometimes" }, images: [image("neutral", neutral)] });
    assert.equal(bad.status, 400);
    const { issues } = (await json(bad)).error as { issues: string[] };
    assert.ok(issues.some((i) => i.includes("left alone")) && issues.some((i) => i.includes("60 seconds")) && issues.some((i) => i.includes("follow the pointer")), issues.join("\n"));
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, idle: "bored", holdSeconds: 4, followPointer: false }, images: [image("neutral", neutral)] });
    const kept = faces.readFace(id).look;
    assert.equal(kept.idle, "bored");
    assert.equal(kept.holdSeconds, 4);
    // Kept as off: left out, it would come back as a face that follows.
    assert.equal(kept.followPointer, false);
  });

  test("a new face started from a saved one has its pictures, and the saved one is as it was", async () => {
    const { id, neutral, ah } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    const before = readFileSync(join(faces.facesDir(), id, neutral));
    const made = await send("/avatar/faces", "POST", { from: id });
    assert.equal(made.status, 201);
    const copy = (await json(made)).id as string;
    assert.notEqual(copy, id);
    // The portrait came across byte for byte; the picture the face never named did not.
    assert.deepEqual(readdirSync(join(faces.facesDir(), copy)), [neutral]);
    assert.deepEqual(readFileSync(join(faces.facesDir(), copy, neutral)), before);
    assert.ok(!existsSync(join(faces.facesDir(), copy, ah)));
    const saved = await send(`/avatar/faces/${copy}`, "PUT", { name: "Me, larger", rev: 0, look: { ...LOOK, headSize: 0.5 }, images: [image("neutral", neutral)] });
    assert.equal(saved.status, 200);
    // Two faces of one portrait now, each said with when it was saved, the newer first.
    const listed = faces.listFaces().filter((f) => f.id === id || f.id === copy);
    assert.equal(listed.length, 2);
    assert.ok(listed.every((f) => f.saved > 0 && !f.shipped));
    assert.ok((listed[0]?.saved ?? 0) >= (listed[1]?.saved ?? 0));
    assert.equal(faces.readFace(id).look.headSize, LOOK.headSize);
    assert.equal(faces.readFace(copy).look.headSize, 0.5);
    // Deleting one leaves the other.
    assert.equal((await send(`/avatar/faces/${id}`, "DELETE")).status, 200);
    assert.equal(faces.readFace(copy).name, "Me, larger");
  });

  test("a save under a name another face has is refused, and nothing is written", async () => {
    const { id, neutral } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: "Ana Lima", rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    const copy = (await json(await send("/avatar/faces", "POST", { from: id }))).id as string;
    // Capitals and spacing are not another name.
    for (const name of ["Ana Lima", "  ana   lima ", "ANA LIMA"]) {
      const twice = await send(`/avatar/faces/${copy}`, "PUT", { name, rev: 0, look: { ...LOOK, headSize: 0.5 }, images: [image("neutral", neutral)] });
      assert.equal(twice.status, 409, name);
      assert.match((await json(twice)).error.message, /already a face called "Ana Lima"\. Give this one another name/);
    }
    // Refused before the face's file: the folder is still no face, and is not listed.
    assert.ok(!existsSync(join(faces.facesDir(), copy, "face.json")));
    assert.ok(!faces.listFaces().some((f) => f.id === copy));
    // Another name is a face.
    assert.equal((await send(`/avatar/faces/${copy}`, "PUT", { name: "Ana Lima 2", rev: 0, look: LOOK, images: [image("neutral", neutral)] })).status, 200);
    // Another portrait does not make it another name: the list shows names.
    const other = await newFace();
    const elsewhere = await send(`/avatar/faces/${other.id}`, "PUT", { name: "ana lima", rev: 0, look: LOOK, images: [image("neutral", other.neutral)] });
    assert.equal(elsewhere.status, 409);
    assert.ok(!existsSync(join(faces.facesDir(), other.id, "face.json")));
    // A face saved again keeps its own name, and cannot take another's.
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: "Ana Lima", rev: 1, look: LOOK, images: [image("neutral", neutral)] })).status, 200);
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: "ana lima 2", rev: 2, look: LOOK, images: [image("neutral", neutral)] })).status, 409);
    assert.equal(faces.readFace(id).name, "Ana Lima");
    assert.equal(faces.listFaces().filter((f) => faces.sameFaceName(f.name, "Ana Lima")).length, 1);
  });

  test("what counts as one name, and whose it is, is the same in the builder as in Enio", async () => {
    const pack = (await import(`${ENGINE}/pack.js`)) as {
      sameFaceName: (a: string, b: string) => boolean;
      takenName: (list: { name: string; shipped?: boolean }[], reserved: readonly string[] | undefined, name: string) => { name: string; reserved: boolean } | null;
      sharedNames: (list: { id: string; name: string }[]) => Set<string>;
    };
    const pairs: [string, string][] = [["Kyle", "kyle"], ["Kyle", " Kyle  "], ["Ana  Lima", "ana lima"], ["Kyle", "Kyle 2"], ["Kyle", "Kyl"], ["Ana Lima", "AnaLima"], ["É", "é"], ["", " "]];
    for (const [a, b] of pairs) assert.equal(pack.sameFaceName(a, b), faces.sameFaceName(a, b), `${a} / ${b}`);
    assert.equal(faces.sameFaceName("Kyle", "KYLE "), true);
    assert.equal(faces.sameFaceName("Kyle", "Kyle 2"), false);
    const list = [{ name: "Kyle" }, { name: "Enio", shipped: true }];
    assert.deepEqual(pack.takenName(list, faces.RESERVED_FACE_NAMES, " kyle"), { name: "Kyle", reserved: false });
    assert.equal(pack.takenName(list, faces.RESERVED_FACE_NAMES, "Kyle 2"), null);
    // Enio's own name is kept whether or not its face is in the list, and with no list of reserved names at all.
    assert.deepEqual(pack.takenName([], faces.RESERVED_FACE_NAMES, "ENIO"), { name: "Enio", reserved: true });
    assert.deepEqual(pack.takenName(list, undefined, "enio "), { name: "Enio", reserved: true });
    // A name of nothing is not a name.
    assert.equal(pack.takenName([{ name: "" }], [], " "), null);
    // Faces saved under one name before a name was one face are the only ones marked.
    const shared = pack.sharedNames([{ id: "a", name: "Kyle" }, { id: "b", name: "kyle " }, { id: "c", name: "Frank" }]);
    assert.deepEqual([...shared].sort(), ["a", "b"]);
  });

  test("a face of a person's own is saved again as itself, from the revision last seen", async () => {
    const { id, neutral, ah } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, teethApart: 0.05 }, images: [image("neutral", neutral), image("mouth-ah", ah)] });
    const count = faces.listFaces().length;
    // Another portrait, another name, another size and one picture fewer: all of it, on the same face.
    const portrait = (await json(await send(`/avatar/faces/${id}/images`, "POST", png(`a second portrait ${id}`)))).file as string;
    const again = await send(`/avatar/faces/${id}`, "PUT", { name: `${who(id)}, older`, rev: 1, look: { ...LOOK, headSize: 0.5, idle: "bored" }, images: [image("neutral", portrait)] });
    assert.equal(again.status, 200);
    assert.deepEqual({ ...(await json(again)), saved: 0 }, { id, name: `${who(id)}, older`, rev: 2, roles: ["neutral"], saved: 0, shipped: false });
    const kept = faces.readFace(id);
    assert.equal(kept.look.headSize, 0.5);
    assert.equal(kept.look.idle, "bored");
    // Left where it does nothing, it is left out.
    assert.equal(kept.look.teethApart, undefined);
    // The same face, no other made, and the pictures it no longer names are gone from its folder.
    assert.equal(faces.listFaces().length, count);
    assert.deepEqual(readdirSync(join(faces.facesDir(), id)).sort(), [portrait, "face.json"].sort());
    assert.equal((await send(`/avatar/faces/${id}/images/${neutral}`, "GET")).status, 404);
    // From a window that fell behind, and with a setting nobody knows: nothing changes.
    const before = readFileSync(join(faces.facesDir(), id, "face.json"), "utf8");
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: "Late", rev: 1, look: LOOK, images: [image("neutral", portrait)] })).status, 409);
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 2, look: { ...LOOK, headSize: 7, idle: "furious" }, images: [image("neutral", portrait)] })).status, 400);
    // A picture that went with an earlier save is not in the folder to be named again.
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 2, look: LOOK, images: [image("neutral", portrait), image("mouth-ah", ah)] })).status, 400);
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", Buffer.from("{not json"))).status, 400);
    assert.equal(readFileSync(join(faces.facesDir(), id, "face.json"), "utf8"), before);
    // Its own name is not taken from it by saving again, and the name of the face that comes with Enio is not given to it.
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: ` ${who(id).toUpperCase()}, OLDER `, rev: 2, look: LOOK, images: [image("neutral", portrait)] })).status, 200);
    const asEnio = await send(`/avatar/faces/${id}`, "PUT", { name: "enio", rev: 3, look: LOOK, images: [image("neutral", portrait)] });
    assert.equal(asEnio.status, 409);
    assert.match((await json(asEnio)).error.message, /"Enio" is the name of the face that comes with Enio/);
    assert.equal(faces.readFace(id).rev, 3);
  });

  // There was a write of settings alone, onto the face itself and onto the
  // face that comes with Enio. A save does the first now, and the second is
  // not allowed: the route is gone and must not come back as a way round.
  test("there is no way to set how a face is shown but a save of that face", async () => {
    const { id, neutral } = await newFace();
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: LOOK, images: [image("neutral", neutral)] });
    for (const method of ["PUT", "POST", "GET", "DELETE"]) {
      assert.equal((await send(`/avatar/faces/${id}/look`, method, method === "GET" || method === "DELETE" ? undefined : { rev: 1, look: { headSize: 0.9 } })).status, 418, method);
    }
    assert.equal(faces.readFace(id).look.headSize, LOOK.headSize);
    assert.equal(faces.readFace(id).rev, 1);
  });

  test("a new face is not started from a face there is not, or from a path", async () => {
    for (const from of ["000000000000", "../../etc", 7, { id: "x" }]) {
      const res = await send("/avatar/faces", "POST", { from });
      assert.equal(res.status, 404, JSON.stringify(from));
    }
  });

  test("where a face's teeth sit is kept with it, within what the engine will draw", async () => {
    const { TEETH_APART_MOST } = (await import(`${ENGINE}/pack.js`)) as { TEETH_APART_MOST: number };
    assert.equal(faces.FACE_TEETH_APART_MOST, TEETH_APART_MOST);
    const { id, neutral } = await newFace();
    const bad = await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, teethApart: 2 }, images: [image("neutral", neutral)] });
    assert.equal(bad.status, 400);
    assert.match(((await json(bad)).error as { issues: string[] }).issues.join("\n"), /teeth are moved/);
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, teethApart: 0.06 }, images: [image("neutral", neutral)] });
    assert.equal(faces.readFace(id).look.teethApart, 0.06);
  });

  test("how far a face's mouth moves when it talks is kept with it, within the engine's range", async () => {
    const { MOUTH_REACH } = (await import(`${ENGINE}/visemes.js`)) as { MOUTH_REACH: number[] };
    assert.deepEqual([...faces.FACE_MOUTH_REACH], MOUTH_REACH);
    const { id, neutral } = await newFace();
    const bad = await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, mouthReach: 3 }, images: [image("neutral", neutral)] });
    assert.equal(bad.status, 400);
    assert.match(((await json(bad)).error as { issues: string[] }).issues.join("\n"), /mouth moves/);
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, mouthReach: 0.6 }, images: [image("neutral", neutral)] });
    assert.equal(faces.readFace(id).look.mouthReach, 0.6);
  });

  test("how much bigger a face is in the compact avatar is kept with it, within the engine's range", async () => {
    const { COMPACT_ZOOM } = (await import(`${ENGINE}/pack.js`)) as { COMPACT_ZOOM: number[] };
    assert.deepEqual([...faces.FACE_COMPACT_ZOOM], COMPACT_ZOOM);
    const { id, neutral } = await newFace();
    for (const compactZoom of [0.5, 4, "big"]) {
      const bad = await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, compactZoom }, images: [image("neutral", neutral)] });
      assert.equal(bad.status, 400, String(compactZoom));
      assert.match(((await json(bad)).error as { issues: string[] }).issues.join("\n"), /compact avatar's zoom/);
    }
    await send(`/avatar/faces/${id}`, "PUT", { name: who(id), rev: 0, look: { ...LOOK, compactZoom: 2 }, images: [image("neutral", neutral)] });
    assert.equal(faces.readFace(id).look.compactZoom, 2);
  });

  // The builder is a page with a model and a WebAssembly runtime in it. What
  // keeps a fault in it from reaching the rest of Enio is how its window is
  // made, and nothing fails when one of these is dropped.
  test("the builder's window has no bridge, no key of its own and nowhere else to go", () => {
    const main = readFileSync(join(import.meta.dirname, "..", "desktop", "main.js"), "utf8");
    const from = main.indexOf("function openFaceBuilder()");
    const made = main.slice(from, main.indexOf("ipcMain.handle(\"open-face-builder\"", from));
    assert.ok(from > 0 && made.length > 200);
    assert.ok(!/preload/.test(made), "the builder's window is given a preload");
    assert.ok(/sandbox: true/.test(made) && /contextIsolation: true/.test(made) && /nodeIntegration: false/.test(made));
    assert.ok(/setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/.test(made));
    assert.ok(/will-navigate/.test(made) && /will-redirect/.test(made));
    const ses = main.slice(main.indexOf("function faceBuilderSession()"), from);
    assert.ok(/fromPartition\("face-builder"\)/.test(ses), "the session is not kept in memory");
    assert.ok(/cancel: !\(own \|\| toAvatar\(details\.url\)\)/.test(ses));
    assert.ok(/toAvatar\(details\.url\) \? readToken\(\) : null/.test(ses), "the key goes to more than the avatar paths");
    assert.ok(/open-face-builder", \(event\) => \(fromWindow\(event\)/.test(main));
    // The one thing that goes from that window's doings to the main window
    // is that a face changed: a signal with nothing of the page's in it.
    assert.ok(/webContents\.send\("avatar-face-changed"\);/.test(main), "the signal carries something");
    assert.equal(main.split("avatar-face-changed").length, 2, "the signal is sent from more than one place");
    // And the page itself never asks for the key.
    const builder = join(import.meta.dirname, "..", "face-builder", "src");
    for (const file of readdirSync(builder)) {
      assert.ok(!/getToken|Authorization|Bearer/.test(readFileSync(join(builder, file), "utf8")), `${file} handles a key`);
    }
  });

  // A face is a person's photographs and which one Enio wears is theirs to
  // pick: nothing a model can call, and nothing that runs by itself, reaches
  // the store.
  test("no tool, turn, automation or schedule reaches a face", () => {
    const src = join(import.meta.dirname, "..", "src");
    const sources = [
      ...readdirSync(join(src, "tools")).filter((f) => f.endsWith(".ts")).map((f) => join(src, "tools", f)),
      ...["agent.ts", "pipelines.ts", "tasks.ts", "specialists.ts", "flow.ts", "cloud-chat.ts"].map((f) => join(src, f)),
    ];
    assert.ok(sources.length > 20, `only ${sources.length} sources were found`);
    for (const file of sources) {
      assert.ok(!/avatar-faces/.test(readFileSync(file, "utf8")), `${file} reaches the faces`);
    }
  });
});

describe("the face that comes with Enio", () => {
  const bytes = png("the shipped portrait");
  const file = `${createHash("sha256").update(bytes).digest("hex").slice(0, 24)}.png`;
  const shipped = join(shippedDir, "enio");

  test("its name is kept from every other face, on a machine that does not have it too", async () => {
    assert.ok(!faces.listFaces().some((f) => f.shipped));
    assert.deepEqual([...faces.RESERVED_FACE_NAMES], Object.values(faces.SHIPPED_FACES));
    const { id, neutral } = await newFace();
    for (const name of ["Enio", " enio ", "ENIO"]) {
      const res = await send(`/avatar/faces/${id}`, "PUT", { name, rev: 0, look: LOOK, images: [image("neutral", neutral)] });
      assert.equal(res.status, 409, name);
      assert.match((await json(res)).error.message, /"Enio" is the name of the face that comes with Enio/);
    }
    assert.ok(!existsSync(join(faces.facesDir(), id, "face.json")));
    // A name that only holds it is a person's to use.
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: "Enio, older", rev: 0, look: LOOK, images: [image("neutral", neutral)] })).status, 200);
    assert.deepEqual((await json(await send("/avatar/faces", "GET"))).reserved, ["Enio"]);
  });

  test("it is listed, read and worn like any face, under the name the table gives it", async () => {
    mkdirSync(shipped, { recursive: true });
    writeFileSync(join(shipped, file), bytes);
    // The file's own name is not what it goes by.
    writeFileSync(join(shipped, "face.json"), JSON.stringify({ format: faces.FACE_FORMAT, name: "Somebody", rev: 1, look: LOOK, images: [image("neutral", file)] }));
    const listed = faces.listFaces();
    // After a person's own, with no hour: nobody saved it.
    assert.deepEqual(listed.at(-1), { id: "enio", name: "Enio", rev: 1, roles: ["neutral"], saved: 0, shipped: true });
    assert.equal(listed.filter((f) => f.shipped).length, 1);
    assert.equal((await json(await send("/avatar/faces/enio", "GET"))).name, "Enio");
    assert.deepEqual(Buffer.from(await (await send(`/avatar/faces/enio/images/${file}`, "GET")).arrayBuffer()), bytes);
    const worn = await json(await send("/avatar/active", "POST", { kind: "photo", face: "enio" }));
    assert.equal(worn.kind, "photo");
    assert.equal(worn.face.id, "enio");
    assert.equal(faces.activeAvatar().face?.shipped, true);
    await send("/avatar/active", "POST", { kind: "glb" });
  });

  // What a new install shows when the face is turned on. Each line here is
  // a way the default could stand in front of something a person did.
  test("it is what Enio wears with nothing picked, and never over a choice or a 3D head", async () => {
    const sidecar = join(scratch, "avatar", "avatar.json");
    const head = join(scratch, "avatar", "default.glb");
    const kept = readFileSync(sidecar, "utf8");
    try {
      // The body form alone is no choice of face.
      const unpicked = JSON.stringify({ body: "F" });
      writeFileSync(sidecar, unpicked);
      const worn = faces.activeAvatar();
      assert.deepEqual([worn.kind, worn.face?.id, worn.face?.shipped], ["photo", faces.DEFAULT_FACE, true]);
      assert.equal(faces.DEFAULT_FACE, "enio");
      assert.equal((await json(await send("/avatar/faces", "GET"))).active.face.id, "enio");
      // Nothing was written to make it so: it is still "not picked".
      assert.equal(readFileSync(sidecar, "utf8"), unpicked);
      // No sidecar at all is the same.
      rmSync(sidecar);
      assert.equal(faces.activeAvatar().face?.id, "enio");
      writeFileSync(sidecar, unpicked);

      // A 3D head set up on this machine was the choosing, before there was a menu.
      const glb = Buffer.alloc(12);
      glb.write("glTF", 0, "latin1");
      glb.writeUInt32LE(2, 4);
      writeFileSync(head, glb);
      assert.deepEqual(faces.activeAvatar(), { kind: "glb", face: null });
      rmSync(head);

      // The 3D head picked with none set up is a choice, and the card that offers one is what shows.
      await send("/avatar/active", "POST", { kind: "glb" });
      assert.deepEqual(faces.activeAvatar(), { kind: "glb", face: null });
      // A picked face that has gone is the 3D head, and comes back with its folder: not the default.
      writeFileSync(sidecar, JSON.stringify({ kind: "photo", face: "a".repeat(12) }));
      assert.deepEqual(faces.activeAvatar(), { kind: "glb", face: null });

      // With the shipped face missing from this machine there is nothing to wear.
      writeFileSync(sidecar, unpicked);
      process.env.ENIO_BUILTIN_FACES = join(scratch, "nothing-shipped");
      assert.deepEqual(faces.activeAvatar(), { kind: "glb", face: null });
    } finally {
      process.env.ENIO_BUILTIN_FACES = shippedDir;
      rmSync(head, { force: true });
      writeFileSync(sidecar, kept);
    }
  });

  test("no request writes it, saves over it or deletes it", async () => {
    const before = readFileSync(join(shipped, "face.json"), "utf8");
    const put = await send("/avatar/faces/enio", "PUT", { name: "Mine now", rev: 1, look: { ...LOOK, headSize: 0.9 }, images: [image("neutral", file)] });
    assert.equal(put.status, 409);
    assert.match((await json(put)).error.message, /comes with Enio and stays as it is/);
    assert.equal((await send("/avatar/faces/enio/images", "POST", png("another"))).status, 409);
    assert.equal((await send("/avatar/faces/enio", "DELETE")).status, 409);
    assert.equal(readFileSync(join(shipped, "face.json"), "utf8"), before);
    assert.deepEqual(readdirSync(shipped).sort(), [file, "face.json"].sort());
    // An id that is neither made here nor in the table is still nobody's.
    for (const id of ["Enio", "enio2", "constructor", "enio%2f.."]) {
      assert.equal((await send(`/avatar/faces/${id}`, "GET")).status, 404, id);
    }
  });

  test("a face started from it is a person's own, and needs a name of its own", async () => {
    const made = await send("/avatar/faces", "POST", { from: "enio" });
    assert.equal(made.status, 201);
    const id = (await json(made)).id as string;
    assert.match(id, /^[a-f0-9]{12}$/);
    assert.deepEqual(readFileSync(join(faces.facesDir(), id, file)), bytes);
    assert.equal((await send(`/avatar/faces/${id}`, "PUT", { name: "Enio", rev: 0, look: LOOK, images: [image("neutral", file)] })).status, 409);
    const mine = await send(`/avatar/faces/${id}`, "PUT", { name: "Enio with a smile", rev: 0, look: { ...LOOK, headSize: 0.5 }, images: [image("neutral", file)] });
    assert.equal(mine.status, 200);
    assert.equal((await json(mine)).shipped, false);
    // And that one is deleted like any other, with the shipped one as it was.
    assert.equal((await send(`/avatar/faces/${id}`, "DELETE")).status, 200);
    assert.ok(existsSync(join(shipped, file)));
  });

  test("how it is shown is not a person's to set: nothing kept for it is read, and nothing is written", async () => {
    const before = readFileSync(join(shipped, "face.json"), "utf8");
    const rev = faces.readFace("enio").rev;
    assert.equal((await send("/avatar/faces/enio/look", "PUT", { rev, look: { compactZoom: 2.5, headSize: 0.5 } })).status, 418);
    const put = await send("/avatar/faces/enio", "PUT", { name: "Enio", rev, look: { ...LOOK, headSize: 0.5 }, images: [image("neutral", file)] });
    assert.equal(put.status, 409);
    assert.match((await json(put)).error.message, /comes with Enio and stays as it is/);
    // Settings kept for it by an earlier Enio are passed over: it is as it shipped.
    const kept = join(scratch, "avatar", "shipped", "enio.json");
    assert.ok(!existsSync(kept), "a refused request kept settings for it");
    mkdirSync(join(scratch, "avatar", "shipped"), { recursive: true });
    writeFileSync(kept, JSON.stringify({ rev: 3, look: { headSize: 0.9, compactZoom: 2.5, followPointer: false } }));
    const shown = await json(await send("/avatar/faces/enio", "GET"));
    assert.deepEqual([shown.rev, shown.look.headSize, shown.look.compactZoom, shown.look.followPointer], [rev, LOOK.headSize, undefined, undefined]);
    assert.equal(faces.listFaces().at(-1)?.rev, rev);
    rmSync(kept);
    assert.equal(readFileSync(join(shipped, "face.json"), "utf8"), before);
    assert.deepEqual(readdirSync(shipped).sort(), [file, "face.json"].sort());
  });

  // The folder in the checkout is what every install shows, and nothing
  // reads it before a person opens the Faces menu.
  test("the one in the checkout is a face, and its pictures are only pictures", () => {
    const redirected = process.env.ENIO_BUILTIN_FACES;
    delete process.env.ENIO_BUILTIN_FACES;
    try {
      for (const [id, name] of Object.entries(faces.SHIPPED_FACES)) {
        const dir = join(faces.shippedFacesDir(), id);
        const face = JSON.parse(readFileSync(join(dir, "face.json"), "utf8")) as { name: string; images: { file: string }[] };
        assert.deepEqual(faces.checkFace(face, id), [], id);
        assert.equal(face.name, name);
        assert.equal(faces.readFace(id).name, name);
        for (const { file: picture } of face.images) {
          const held = readFileSync(join(dir, picture));
          assert.ok("ext" in faces.pictureKind(held), `${picture} carries more than its picture`);
          assert.equal(picture.slice(0, 24), createHash("sha256").update(held).digest("hex").slice(0, 24), `${picture} is not named by its bytes`);
        }
        // Nothing in the folder but the face.
        assert.deepEqual(readdirSync(dir).sort(), [...face.images.map((i) => i.file), "face.json"].sort());
      }
    } finally {
      process.env.ENIO_BUILTIN_FACES = redirected;
    }
  });
});
