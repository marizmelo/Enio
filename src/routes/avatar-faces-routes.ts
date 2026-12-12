import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { readBody, sendJson } from "../http-util.js";
import {
  BUILDER_CSP,
  FACE_LIMITS,
  FaceRefused,
  RESERVED_FACE_NAMES,
  activeAvatar,
  builderFile,
  builderStatus,
  createFace,
  deleteFace,
  faceImagePath,
  listFaces,
  putFaceImage,
  readFace,
  saveFace,
  setActiveAvatar,
  setFaceLook,
  speechText,
} from "../avatar-faces.js";
import { PORTRAIT_LIMIT, generatePicture, picturePrompts, stopPicture } from "../avatar-generate.js";
import { avatarInstalled } from "../avatar.js";
import { config } from "../config.js";
import { synthesize } from "../voice.js";

/**
 * Photo faces, and the page that makes them, under /avatar like the 3D
 * head: behind the same token, on the same loopback address.
 *
 * Three things are served here. The faces themselves (a list, one face's
 * file, its pictures, which is shown). The builder's page, from a closed
 * list of file names, with a policy of its own in every answer: that page
 * runs in a window with no bridge to Enio, and this policy is what keeps it
 * from reaching anywhere but here. The pictures going in, one request
 * each, as bytes. And a sentence said in Enio's voice, so the builder can
 * try a face on the voice it will have: the same clip /v1/audio/speech
 * gives, under /avatar because that is all the builder's window can reach,
 * and a sentence at a time. And the pictures a face is made from, asked of
 * an image model: the prompts for them, and with a key saved a press that
 * sends one (avatar-generate.ts says what leaves and what holds it).
 *
 * No tool, turn, automation or schedule reaches any of it: a face is a
 * person's own photographs and which one Enio wears is theirs to pick.
 */
const fail = (res: ServerResponse, err: unknown): void => {
  if (err instanceof FaceRefused) {
    sendJson(res, err.status, { error: { message: err.message, ...(err.issues.length ? { issues: err.issues } : {}) } });
    return;
  }
  // What the disk said, and its path, go to the log.
  console.error("[avatar-faces]", err);
  sendJson(res, 500, { error: { message: "That could not be done to this face." } });
};

async function sendFile(req: IncomingMessage, res: ServerResponse, path: string, type: string, headers: Record<string, string>): Promise<void> {
  const st = statSync(path);
  res.writeHead(200, { "Content-Type": type, "Content-Length": String(st.size), "X-Content-Type-Options": "nosniff", ...headers });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  try {
    await pipeline(createReadStream(path), res);
  } catch {
    // The client went away mid-file.
    res.destroy();
  }
}

async function bytesOf(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** A body that is not JSON is a refusal, never an empty face. */
async function sent(req: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse((await readBody(req)) || "null");
  } catch {
    throw new FaceRefused("That request could not be read.");
  }
}

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;

  if (path === "/avatar/builder" || path.startsWith("/avatar/builder/")) {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    // Without the slash the page's own files would be asked for one folder up.
    if (path === "/avatar/builder") {
      res.writeHead(308, { Location: "/avatar/builder/", "Content-Security-Policy": BUILDER_CSP });
      res.end();
      return true;
    }
    const found = builderFile(path.slice("/avatar/builder/".length));
    if (!found || !existsSync(found.path) || !statSync(found.path).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": BUILDER_CSP });
      res.end(builderStatus().missing ?? "Not found.");
      return true;
    }
    await sendFile(req, res, found.path, found.type, { "Content-Security-Policy": BUILDER_CSP, "Cache-Control": "no-store" });
    return true;
  }

  if (path === "/avatar/speech") {
    if (req.method !== "POST") return false;
    try {
      const wav = await synthesize(speechText(await sent(req)));
      if (!wav) {
        // Nothing is broken: the voice is not set up, and the builder says so.
        sendJson(res, 503, { error: { message: "Enio's voice is not set up on this computer." } });
        return true;
      }
      res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length, "Cache-Control": "no-store" });
      res.end(wav);
    } catch (err) {
      fail(res, err);
    }
    return true;
  }

  if (path === "/avatar/prompts") {
    if (req.method !== "POST") return false;
    try {
      sendJson(res, 200, picturePrompts(((await sent(req)) as { traits?: unknown } | null)?.traits));
    } catch (err) {
      fail(res, err);
    }
    return true;
  }

  if (path === "/avatar/generate/stop") {
    if (req.method !== "POST") return false;
    sendJson(res, 200, { stopped: stopPicture() });
    return true;
  }

  if (path === "/avatar/generate") {
    if (req.method !== "POST") return false;
    let mine = false;
    // A window closed while its picture is being made has nobody to give
    // it to, and the request is stopped with it.
    res.on("close", () => {
      if (mine && !res.writableEnded) stopPicture();
    });
    try {
      // Read here and not by the reader the other routes share: a portrait
      // in base64 is larger than that one takes.
      const raw = await bytesOf(req, Math.ceil((PORTRAIT_LIMIT * 4) / 3) + 64 * 1024);
      if (!raw) throw new FaceRefused("That portrait is too large to send.", 413);
      let body: unknown;
      try {
        body = JSON.parse(raw.toString("utf8") || "null");
      } catch {
        throw new FaceRefused("That request could not be read.");
      }
      mine = true;
      const made = await generatePicture(body);
      mine = false;
      if (!made.ok) {
        // The provider's failing, in its own sentence: not a fault of Enio's.
        sendJson(res, 502, { error: { message: made.error } });
        return true;
      }
      res.writeHead(200, { "Content-Type": made.type, "Content-Length": made.bytes.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(made.bytes);
    } catch (err) {
      mine = false;
      fail(res, err);
    }
    return true;
  }

  if (path === "/avatar/active") {
    if (req.method !== "POST") return false;
    try {
      const body = ((await sent(req)) ?? {}) as { kind?: unknown; face?: unknown };
      sendJson(res, 200, setActiveAvatar(body.kind, body.face));
    } catch (err) {
      fail(res, err);
    }
    return true;
  }

  if (path === "/avatar/faces") {
    try {
      if (req.method === "GET") {
        // The reserved names ride with the list, so the builder can say a name is
        // taken before the press without a second copy of which ones are.
        sendJson(res, 200, {
          faces: listFaces(),
          reserved: RESERVED_FACE_NAMES,
          active: activeAvatar(),
          head: avatarInstalled(),
          builder: builderStatus(),
          speech: config.ttsEngine !== "off",
        });
        return true;
      }
      if (req.method === "POST") {
        // With a face named, the new one starts with that face's pictures.
        const body = (await sent(req)) as { from?: unknown } | null;
        sendJson(res, 201, createFace(body?.from));
        return true;
      }
    } catch (err) {
      fail(res, err);
      return true;
    }
    return false;
  }

  // How a saved face is shown, changed on that face: the one write that makes no new face.
  const shown = /^\/avatar\/faces\/([^/]+)\/look$/.exec(path);
  if (shown) {
    if (req.method !== "PUT") return false;
    try {
      sendJson(res, 200, setFaceLook(shown[1] ?? "", await sent(req)));
    } catch (err) {
      fail(res, err);
    }
    return true;
  }

  const one = /^\/avatar\/faces\/([^/]+)(?:\/images(?:\/([^/]+))?)?$/.exec(path);
  if (!one) return false;
  const [, id = "", file] = one;
  const images = path.includes("/images");
  try {
    if (!images) {
      if (req.method === "GET") sendJson(res, 200, { id, ...readFace(id) });
      else if (req.method === "PUT") sendJson(res, 200, saveFace(id, await sent(req)));
      else if (req.method === "DELETE") {
        deleteFace(id);
        sendJson(res, 200, { deleted: id, active: activeAvatar() });
      } else return false;
      return true;
    }
    if (file === undefined) {
      if (req.method !== "POST") return false;
      const bytes = await bytesOf(req, FACE_LIMITS.imageBytes);
      if (!bytes) throw new FaceRefused("That picture is too large.", 413);
      sendJson(res, 201, putFaceImage(id, bytes));
      return true;
    }
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const full = faceImagePath(id, file);
    // Named by its bytes, so the same name is the same picture for good.
    await sendFile(req, res, full, file.endsWith(".png") ? "image/png" : "image/jpeg", { "Cache-Control": "private, max-age=31536000, immutable" });
  } catch (err) {
    fail(res, err);
  }
  return true;
}
