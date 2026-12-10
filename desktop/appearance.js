/**
 * Light, dark, or whatever the system is.
 *
 * The window draws by the system's appearance (prefers-color-scheme), and
 * for a long time had no switch on purpose: a window that disagrees with
 * the rest of the desktop looks broken. The owner asked for one, so the
 * default is still the system's and the other two are a choice a person
 * makes. It is set on Electron's nativeTheme, which moves the media query
 * the stylesheet already reads, so nothing in the window knows a switch
 * exists: no class, no second set of colours, and the terminal, the PDF
 * window and the native menus follow with it.
 *
 * Kept by the main process and not by the page: the page is drawn after
 * the window is, and a choice read there is a flash of the other one at
 * every launch.
 */
const APPEARANCES = ["system", "light", "dark"];

/** Anything that is not one of the three is the system's. */
const asAppearance = (value) => (APPEARANCES.includes(value) ? value : "system");

function readAppearance(file, fs) {
  try {
    return asAppearance(JSON.parse(fs.readFileSync(file, "utf8")).appearance);
  } catch {
    return "system"; // never chosen, or a file that does not read
  }
}

function writeAppearance(file, fs, value) {
  const appearance = asAppearance(value);
  fs.writeFileSync(file, JSON.stringify({ appearance }, null, 2) + "\n");
  return appearance;
}

module.exports = { APPEARANCES, asAppearance, readAppearance, writeAppearance };
