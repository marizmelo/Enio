/** The icons an app may name. The window draws from the same list
 *  (desktop/renderer/src/components/AppIcon.jsx); app-check.test holds them
 *  equal, because a name only one side knows is drawn as a box and nothing
 *  says so. */
export const APP_ICONS = [
  "book-open",
  "box",
  "briefcase",
  "calendar",
  "check-square",
  "clipboard-list",
  "file-text",
  "folder",
  "heart",
  "home",
  "list-checks",
  "map-pin",
  "messages-square",
  "package",
  "shopping-cart",
  "star",
  "user",
  "users",
  "wallet",
] as const;
export type AppIcon = (typeof APP_ICONS)[number];

/**
 * The icon for an app, from what it keeps. A lookup, not a judgement: the
 * words are the names of the app's things and then its own name, and the
 * first one the table holds decides. Nothing here is asked of a model, and a
 * word the table does not hold is a box, which is what every draft had
 * before this (a drafted app was a box until somebody scrolled past the
 * name to pick, and most did not).
 *
 * A Map, never a plain object: a thing called "constructor" must find
 * nothing.
 */
const ICON_WORDS: ReadonlyMap<string, AppIcon> = new Map(
  (
    [
      ["book-open", "book novel reading read library article paper course lesson author"],
      ["wallet", "expense budget payment bill subscription income transaction money receipt saving spending cost invoice donation debt"],
      ["calendar", "event appointment meeting booking schedule session shift birthday reservation class"],
      ["check-square", "task todo chore errand"],
      ["list-checks", "goal habit checklist routine milestone step"],
      ["users", "contact people person client customer guest member employee subscriber friend team student lead family"],
      ["user", "patient profile candidate tenant"],
      ["briefcase", "job application deal opportunity project interview work"],
      ["map-pin", "place trip travel restaurant location visit destination city country mileage drive hike route"],
      ["messages-square", "message conversation call feedback comment idea question"],
      ["package", "order shipment delivery parcel product item inventory stock equipment tool part"],
      ["shopping-cart", "purchase grocery shopping wishlist"],
      ["star", "rating review movie film show game wine album song favorite favourite beer coffee"],
      ["heart", "health symptom medication workout exercise weight mood sleep run pet meal"],
      ["home", "home house room apartment property repair maintenance appliance plant garden"],
      ["file-text", "note document contract post draft letter recipe quote journal"],
      ["folder", "file collection archive"],
      ["clipboard-list", "log entry record inspection survey test bug issue"],
    ] as const
  ).flatMap(([icon, words]) => words.split(" ").map((word) => [word, icon] as const)),
);

/** One word as the table spells it: lower case, and one of them. */
const one = (word: string): string[] => [word, word.replace(/ies$/, "y"), word.replace(/es$/, ""), word.replace(/s$/, "")];

/** The icon for the first word the table holds, the texts read in order. */
export function iconFor(texts: readonly string[]): AppIcon {
  for (const text of texts) {
    for (const word of text.toLowerCase().split(/[^\p{L}]+/u)) {
      for (const form of one(word)) {
        const icon = ICON_WORDS.get(form);
        if (icon) return icon;
      }
    }
  }
  return "box";
}
