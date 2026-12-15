#!/usr/bin/env node
// Draws docs/assets/social.png, the picture a link to the site shows when it
// is pasted into X, LinkedIn, Slack, iMessage or a chat app.
//
// It is drawn from the landing page's own pieces (the mark, the headline, the
// window in docs/assets/screens/home.png) rather than kept as a picture made
// by hand, because a card that shows an older window than the page it links
// to is the stale screenshot docs/images/README.md warns about. When home.png
// or the headline changes, run this again and commit the PNG.
//
// 1200x630 is the size every one of those services is drawn for (1.91:1). The
// browser is the Chromium the browse tool already uses, so nothing is
// installed for it; the fonts are the system's, which is fine for a picture.
//
//   node scripts/social-card.mjs

import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync, statSync } from "node:fs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// Inlined, because a page set from a string is about:blank, which may not
// load file:// URLs.
const asset = (p) => {
  const type = p.endsWith(".svg") ? "image/svg+xml" : "image/png";
  return `data:${type};base64,${readFileSync(join(root, "docs", "assets", p)).toString("base64")}`;
};
const out = join(root, "docs", "assets", "social.png");

const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body {
    position: relative; background: #ffffff; color: #111111;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  /* The floor the window stands on, as on the landing page. */
  .floor { position: absolute; left: 0; right: 0; top: 456px; bottom: 0; background: #f6f6f4; border-top: 1px solid #e7e7e4; }
  .copy { position: absolute; left: 68px; top: 64px; width: 450px; }
  .brand { display: flex; align-items: center; gap: 14px; font-size: 32px; font-weight: 680; letter-spacing: -0.02em; }
  .brand img { height: 50px; width: auto; }
  h1 { margin-top: 36px; font-size: 50px; line-height: 1.06; letter-spacing: -0.032em; font-weight: 690; }
  .lede { margin-top: 22px; font-size: 22px; line-height: 1.4; color: #5c5f66; }
  .url { position: absolute; left: 68px; bottom: 58px; font: 21px ui-monospace, "SF Mono", Menlo, monospace; color: #111111; letter-spacing: 0.01em; }
  .url .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #12a150; margin-right: 12px; vertical-align: 2px; }
  .window {
    position: absolute; left: 548px; top: 74px; width: 620px;
    border: 1px solid #d6d6d2; border-radius: 14px; overflow: hidden; background: #fff;
    box-shadow: 0 1px 2px rgba(0,0,0,.05), 0 30px 70px -26px rgba(0,0,0,.30);
  }
  .window img { display: block; width: 100%; height: auto; }
</style></head><body>
  <div class="floor"></div>
  <div class="copy">
    <div class="brand"><img src="${asset("enio-logo.svg")}" alt="">Enio</div>
    <h1>A local AI agent that does things on your computer.</h1>
    <p class="lede">No account. No API key. Nothing leaves your machine unless you ask.</p>
  </div>
  <div class="url"><span class="dot"></span>enio.live</div>
  <div class="window"><img src="${asset("screens/home.png")}" alt=""></div>
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.screenshot({ path: out, type: "png" });
} finally {
  await browser.close();
}
console.log(`${out} (${Math.round(statSync(out).size / 1024)} KB)`);
