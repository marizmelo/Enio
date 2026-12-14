Screenshots of the desktop app.

Kept few and deliberately: every UI change invalidates one, and a stale
screenshot is worse than none because it is believed. Only add one where the
interface *is* the subject — the approval sheet, the recipes drawer, the model
picker — never to decorate prose that already says it.

The four `fits-*.svg` files are the figures of
[How Enio fits together](../how-it-fits.md). They are plain SVG text, edited by
hand: boxes, lines and labels, with their own colours and system fonts, since a
figure shown as an image cannot read the page's stylesheet. They state things
the code can change (the agents, three switches), so `src/docs.test.ts` reads
them as it reads the pages.

The `qwen4-*.svg` files are the figures of
[Qwen4 35B on a 24GB Mac mini](../qwen4-on-a-24gb-mac.md), in the same form.
Their numbers are the page's own tables, so a figure and its table change
together.
