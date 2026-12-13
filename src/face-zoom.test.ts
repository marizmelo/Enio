import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A person's zoom of the face in the panel: its caps, and what the window
 * remembers of it.
 *
 * The caps are what fail quietly. A zoom is a multiple of the size a face
 * is kept at, and that size is anything from a tenth of the stage to all of
 * it, so a cap on the multiple alone lets one face be scrolled to a speck
 * and another to a cheek. And a zoom arrives three ways (a wheel, what was
 * remembered, a caller), each of which has to be held. These are the
 * window's own modules; that a wheel over the real pane moves the head was
 * looked at in the window, which no test here can do.
 */
const LIB = "../desktop/renderer/src/lib";
const { PANEL_HEAD, PANEL_ZOOM, COMPACT_ZOOM, DEFAULT_LOOK, headSizeFor, panelZoom, zoomRange } = await import(`${LIB}/face/engine/pack.js`);
const { PANEL_DEFAULT_ZOOM, atCap, isZoomed, keepFaceZoom, readFaceZoom, zoomAfterWheel, zoomShare } = await import(`${LIB}/face-zoom.js`);

const look = (headSize: number) => ({ ...DEFAULT_LOOK, headSize });
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
/** The sizes a face may be kept at (avatar-faces.ts refuses any other). */
const SIZES = [0.1, 0.15, 0.2, 0.36, 0.5, 0.75, 1];

function memory(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  } as unknown as Storage & { data: Map<string, string> };
}

describe("how far a face may be zoomed", () => {
  test("the head a zoom makes is never smaller or bigger than the caps, at any size a face is kept at", () => {
    for (const size of SIZES) {
      const [least, most] = zoomRange(look(size));
      assert.ok(least <= 1 && most >= 1, `the face's own size is out of its range at ${size}`);
      assert.ok(least >= PANEL_ZOOM[0] && most <= PANEL_ZOOM[1], `the multiple is past its own range at ${size}`);
      for (const asked of [-5, 0, 0.01, 0.5, 1, 2, 3, 50, 1e9]) {
        const head = headSizeFor(look(size), false, asked);
        // A face kept outside the caps is as its maker left it; zoom never takes it further out.
        assert.ok(head >= Math.min(size, PANEL_HEAD[0]) - 1e-9, `${size} at ${asked} is a head of ${head}`);
        assert.ok(head <= Math.max(size, PANEL_HEAD[1]) + 1e-9, `${size} at ${asked} is a head of ${head}`);
      }
    }
    // The face that ships: half as big, and three times.
    assert.deepEqual(zoomRange(look(0.36)), [0.5, 3]);
    // A head that fills the stage already has little further in to go.
    assert.ok(near(zoomRange(look(1))[1], PANEL_HEAD[1]));
    // The smallest a face is kept at cannot be made smaller.
    assert.equal(zoomRange(look(0.1))[0], 1);
  });

  test("what is not a number is the face's own size", () => {
    for (const bad of [NaN, Infinity, -Infinity, null, undefined, "2", {}, []]) assert.equal(panelZoom(bad, look(0.36)), 1);
    assert.deepEqual(zoomRange(null), PANEL_ZOOM);
    assert.deepEqual(zoomRange({ headSize: NaN }), PANEL_ZOOM);
  });

  test("the compact avatar is the size the face asks for, whatever the panel was left at", () => {
    const l = { ...look(0.36), compactZoom: 1.5 };
    for (const zoom of [0.5, 1, 3, 99]) assert.ok(near(headSizeFor(l, true, zoom), 0.36 * 1.5));
    assert.ok(COMPACT_ZOOM[0] >= 1);
  });
});

describe("a wheel over the face", () => {
  const wheel = (deltaY: number, more: Record<string, unknown> = {}) => ({ deltaY, deltaMode: 0, ctrlKey: false, ...more });

  test("up is nearer, down is further, and nothing is no move", () => {
    const l = look(0.36);
    assert.ok(zoomAfterWheel(1, wheel(-40), l) > 1);
    assert.ok(zoomAfterWheel(1, wheel(40), l) < 1);
    assert.equal(zoomAfterWheel(1.4, wheel(0), l), 1.4);
    assert.equal(zoomAfterWheel(1.4, wheel(NaN), l), 1.4);
    assert.equal(zoomAfterWheel(1.4, {}, l), 1.4);
    // Up and back down by the same is where it began.
    assert.ok(near(zoomAfterWheel(zoomAfterWheel(1, wheel(-90), l), wheel(90), l), 1));
  });

  test("however long it is scrolled, it stops at the caps and comes back at the first move the other way", () => {
    for (const size of SIZES) {
      const l = look(size);
      const [least, most] = zoomRange(l);
      let zoom = 1;
      for (let i = 0; i < 500; i++) zoom = zoomAfterWheel(zoom, wheel(-1000), l);
      assert.ok(near(zoom, most), `in, at ${size}: ${zoom}`);
      assert.equal(atCap(zoom, l), most > 1 ? "in" : null);
      // Nothing ran on past the cap unseen: one notch back is a smaller head at once.
      if (most > 1) assert.ok(zoomAfterWheel(zoom, wheel(20), l) < most);
      for (let i = 0; i < 500; i++) zoom = zoomAfterWheel(zoom, wheel(1000, { deltaMode: 2 }), l);
      assert.ok(near(zoom, least), `out, at ${size}: ${zoom}`);
      assert.equal(atCap(zoom, l), least < 1 ? "out" : null);
      if (least < 1) assert.ok(zoomAfterWheel(zoom, wheel(-20), l) > least);
    }
    assert.equal(atCap(1, look(0.36)), null);
  });

  test("one flick, however far it says, is one step and not the whole range", () => {
    const l = look(0.36);
    const once = zoomAfterWheel(1, wheel(-1e7), l);
    assert.ok(once > 1 && once < zoomRange(l)[1]);
    assert.equal(once, zoomAfterWheel(1, wheel(-5000), l));
  });

  test("a zoom that arrives past the caps is held before it is moved", () => {
    const l = look(1);
    const most = zoomRange(l)[1];
    assert.ok(zoomAfterWheel(40, wheel(20), l) < most);
    assert.ok(near(zoomAfterWheel(40, wheel(0), l), most));
  });
});

describe("what the window remembers of a zoom", () => {
  test("by face, and the zoom a face opens at is remembered by forgetting it", () => {
    const storage = memory();
    assert.equal(readFaceZoom("enio", storage), PANEL_DEFAULT_ZOOM);
    keepFaceZoom("enio", 1.6, storage);
    keepFaceZoom("f771a3415192", 0.7, storage);
    assert.equal(readFaceZoom("enio", storage), 1.6);
    assert.equal(readFaceZoom("f771a3415192", storage), 0.7);
    assert.ok(isZoomed(readFaceZoom("enio", storage)));
    // The size a face is kept at is a zoom a person chose, and is kept like any other.
    keepFaceZoom("enio", 1, storage);
    assert.equal(readFaceZoom("enio", storage), 1);
    assert.ok(isZoomed(1));
    keepFaceZoom("enio", PANEL_DEFAULT_ZOOM, storage);
    assert.equal(readFaceZoom("enio", storage), PANEL_DEFAULT_ZOOM);
    keepFaceZoom("f771a3415192", PANEL_DEFAULT_ZOOM + 0.004, storage);
    assert.equal(storage.data.size, 0, "nothing is kept once every face is as it opens");
  });

  // One number for every face: the face that comes with Enio and a person's
  // own open the same size, whatever size each is kept at.
  test("every face opens a little nearer, by the same amount, and that is inside its range", () => {
    assert.ok(PANEL_DEFAULT_ZOOM > 1 && PANEL_DEFAULT_ZOOM <= 1.3);
    for (const size of SIZES) {
      const l = look(size);
      assert.ok(near(panelZoom(PANEL_DEFAULT_ZOOM, l), PANEL_DEFAULT_ZOOM), `the opening zoom is cut at ${size}`);
      assert.ok(near(headSizeFor(l, false, readFaceZoom("anyone", memory())), size * PANEL_DEFAULT_ZOOM));
      // The thumbnail is not moved by it.
      assert.ok(near(headSizeFor(l, true, PANEL_DEFAULT_ZOOM), size * l.compactZoom));
    }
    assert.ok(!isZoomed(PANEL_DEFAULT_ZOOM));
    assert.ok(near(zoomShare(PANEL_DEFAULT_ZOOM), 1) && near(zoomShare(PANEL_DEFAULT_ZOOM * 1.5), 1.5));
    // The face that ships is kept at the size a new face starts at: neither is the bigger.
    const shipped = JSON.parse(readFileSync(join(import.meta.dirname, "..", "examples", "faces", "enio", "face.json"), "utf8")) as { look: { headSize: number; compactZoom?: number } };
    assert.equal(shipped.look.headSize, DEFAULT_LOOK.headSize);
    assert.equal(shipped.look.compactZoom ?? DEFAULT_LOOK.compactZoom, DEFAULT_LOOK.compactZoom);
  });

  test("what was stored is held to the caps when it is read, whoever wrote it", () => {
    const storage = memory();
    for (const [written, read] of [[999, PANEL_ZOOM[1]], [0.0001, PANEL_ZOOM[0]], [-3, PANEL_ZOOM[0]], ["2", PANEL_DEFAULT_ZOOM], [null, PANEL_DEFAULT_ZOOM], [{}, PANEL_DEFAULT_ZOOM]] as const) {
      storage.setItem("enio.face-zoom", JSON.stringify({ enio: written }));
      assert.equal(readFaceZoom("enio", storage), read, JSON.stringify(written));
    }
    for (const junk of ["", "not json", "[1,2]", "7", "null"]) {
      storage.setItem("enio.face-zoom", junk);
      assert.equal(readFaceZoom("enio", storage), PANEL_DEFAULT_ZOOM, junk);
      // And a store that held junk is still one a zoom can be kept in.
      keepFaceZoom("enio", 2, storage);
      assert.equal(readFaceZoom("enio", storage), 2, junk);
    }
    // A zoom past the caps is kept as the cap.
    keepFaceZoom("enio", 1e6, storage);
    assert.equal(readFaceZoom("enio", storage), PANEL_ZOOM[1]);
  });

  test("a face called by a name every object answers to has no zoom of its own", () => {
    const storage = memory();
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) assert.equal(readFaceZoom(id, storage), PANEL_DEFAULT_ZOOM, id);
  });

  test("a window that cannot remember still answers", () => {
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); }, removeItem: () => {} } as unknown as Storage;
    assert.equal(readFaceZoom("enio", broken), PANEL_DEFAULT_ZOOM);
    keepFaceZoom("enio", 2, broken);
    assert.equal(readFaceZoom("enio", null as unknown as Storage), PANEL_DEFAULT_ZOOM);
  });

  test("faces deleted long ago do not pile up", () => {
    const storage = memory();
    for (let i = 0; i < 400; i++) keepFaceZoom(`face${i}`, 2, storage);
    const kept = Object.keys(JSON.parse(storage.getItem("enio.face-zoom") ?? "{}"));
    assert.ok(kept.length <= 120, `${kept.length} are kept`);
    assert.equal(readFaceZoom("face399", storage), 2, "the newest is among them");
  });
});
