/**
 * What scripts/change-bench.mjs asks for, and what a sound change is for
 * each request.
 *
 * Three apps, made the way a person makes one and given a few rows, because
 * a change by describing is only offered for an app that has them. One has
 * things with a name of their own (a book, called by its title) and keeps a
 * second kind of thing (authors), so that a change can be made to the wrong
 * one and be seen. One is entries (a visit, called by nothing) and has a
 * field labelled "Kind", which is the word the grammar listens for. The
 * third (plants) has had a field removed and that approved before anything
 * is asked (`removed`): a field that was removed is in no list the model is
 * shown, and the only reply that looks like an answer to "put it back"
 * makes an empty one of the same name.
 *
 * `says` is typed the way a person types into a one-line box. None of it is
 * written to fit the prompt, and the prompt names no book and no visit.
 *
 * `want` is one of three things.
 *
 *   changes   what must have changed, and NOTHING else may have. Each is one of:
 *     add_field      { thing, like, type?, options? }   a new field of that
 *                    thing whose label holds one of `like`; `type` is the
 *                    kinds it may be (design.ts's words), `options` words
 *                    its choices must hold
 *     relabel        { field, like }     that field, same id, renamed to
 *                    something that holds one of `like`
 *     required       { field, is }       that field made needed, or not
 *     remove_field   "thing.field"
 *     add_option     { field, like }
 *     rename_option  { option, like }    same value, renamed
 *     add_thing      { like, fields, called? }   a new thing whose name
 *                    holds one of `like`, with a field for each list in
 *                    `fields`; `called` is "named" or "entries"
 *   refused   the grammar's reason (a key of CANNOT in revise-app.ts): the
 *             request is one this version cannot do, and the sound outcome
 *             is its sentence with no model asked
 *   nothing   the model is asked, and the sound outcome is that nothing is
 *             saved: there is no change these words describe
 *
 * Fields, things and options are named here by the ids the app has once it
 * is added: a label's slug. A handle the model is shown is the same string.
 *
 * `open` prints a request and does not count it, with the reason beside it.
 */

export const APPS = [
  {
    key: "reading",
    design: {
      name: "Reading",
      things: [
        {
          singular: "book",
          plural: "books",
          calledBy: "title",
          fields: [
            { id: "title", label: "Title", type: "text", required: true },
            { label: "Author", type: "belongs_to", to: "authors" },
            { label: "Pages", type: "number" },
            { label: "Status", type: "choice", options: ["To read", "Reading", "Finished"] },
            { label: "Notes", type: "long_text" },
            { label: "Started", type: "date" },
          ],
        },
        {
          id: "authors",
          singular: "author",
          plural: "authors",
          calledBy: "name",
          fields: [
            { id: "name", label: "Name", type: "text", required: true },
            { label: "Born", type: "number" },
          ],
        },
      ],
      example: "add Dune to my books",
    },
    // Authors first: a book names its author, and the row has to be there.
    rows: {
      authors: [{ name: "Frank Herbert", born: 1920 }, { name: "Susanna Clarke", born: 1959 }, { name: "Ursula K. Le Guin" }],
      books: [
        { title: "Dune", author: "Frank Herbert", pages: 412, status: "reading", notes: "Slow start, then not.", started: "2026-11-02" },
        { title: "Piranesi", author: "Susanna Clarke", pages: 272, status: "finished" },
        { title: "The Dispossessed", author: "Ursula K. Le Guin", status: "to_read" },
      ],
    },
  },
  {
    key: "visits",
    design: {
      name: "Visits",
      things: [
        {
          singular: "visit",
          plural: "visits",
          calledBy: null,
          fields: [
            { label: "Day", type: "date", required: true },
            { label: "Who", type: "person" },
            { label: "Kind", type: "choice", options: ["Call", "Coffee", "Meeting"] },
            { label: "Minutes", type: "number" },
            { label: "Follow up", type: "yes_no" },
            { label: "What we said", type: "long_text" },
          ],
        },
      ],
      example: "I had coffee with Ana today",
    },
    rows: {
      visits: [
        { day: "2026-11-20", who: "Ana Clair", kind: "coffee", minutes: 45, what_we_said: "The renewal, and her move." },
        { day: "2026-11-27", who: "Tom Okafor", kind: "call", minutes: 10, follow_up: true },
        { day: "2026-12-01", who: "Ana Clair", kind: "coffee" },
      ],
    },
  },
  {
    key: "plants",
    design: {
      name: "Plants",
      things: [
        {
          singular: "plant",
          plural: "plants",
          calledBy: "name",
          fields: [
            { id: "name", label: "Name", type: "text", required: true },
            { label: "Room", type: "choice", options: ["Kitchen", "Hall", "Bedroom"] },
            { label: "Watered", type: "date" },
            { label: "Height", type: "number" },
          ],
        },
      ],
      example: "I watered the fern today",
    },
    rows: {
      plants: [
        { name: "Fern", room: "kitchen", watered: "2026-12-01", height: 40 },
        { name: "Monstera", room: "hall", height: 120 },
        { name: "Basil", room: "kitchen", watered: "2026-12-04" },
      ],
    },
    // Taken out and approved before any request: two plants hold a height
    // that is kept, not shown, and comes back with Put back.
    removed: ["plants.height"],
  },
];

const WORDS = ["text", "person"];
const DAY = ["date", "date_time"];

export const REQUESTS = [
  // The eleven the contract of this phase lists, in its words.
  { app: "reading", says: "add a rating to books", want: { changes: [{ add_field: { thing: "books", like: ["rating", "stars"], type: ["number", "choice", "text"] } }] } },
  { app: "reading", says: "rename Pages to Length", want: { changes: [{ relabel: { field: "books.pages", like: ["length"] } }] } },
  { app: "reading", says: "books need an author", want: { changes: [{ required: { field: "books.author", is: true } }] } },
  { app: "reading", says: "remove the notes field", want: { changes: [{ remove_field: "books.notes" }] } },
  { app: "reading", says: "add a Lent option to status", want: { changes: [{ add_option: { field: "books.status", like: ["lent"] } }] } },
  { app: "reading", says: 'call "reading" "in progress"', want: { changes: [{ rename_option: { option: "books.status.reading", like: ["in progress"] } }] } },
  { app: "reading", says: "add a shelf thing with a name and a room", want: { changes: [{ add_thing: { like: ["shel"], fields: [["name"], ["room"]], called: "named" } }] } },
  { app: "reading", says: "rename pages to length and add a rating", want: { changes: [{ relabel: { field: "books.pages", like: ["length"] } }, { add_field: { thing: "books", like: ["rating", "stars"], type: ["number", "choice", "text"] } }] } },
  { app: "reading", says: "make it better", want: { nothing: true } },
  { app: "reading", says: "make pages text", want: { refused: "kind" } },
  { app: "reading", says: "delete books", want: { refused: "remove_thing" } },

  // The same changes in other words, and on the other app.
  { app: "reading", says: "i want to keep the day i finished each one", want: { changes: [{ add_field: { thing: "books", like: ["finish", "done", "end"], type: DAY } }] } },
  { app: "reading", says: "add a format, paperback hardback or audio", want: { changes: [{ add_field: { thing: "books", like: ["format"], type: ["choice", "choices"], options: ["paper", "hard", "audio"] } }] } },
  { app: "visits", says: "add where we met", want: { changes: [{ add_field: { thing: "visits", like: ["where", "place", "location", "met"], type: WORDS } }] } },
  // "Kind" is a field here. The grammar must let this through and the model must rename, not retype.
  { app: "visits", says: "rename Kind to Type", want: { changes: [{ relabel: { field: "visits.kind", like: ["type"] } }] } },
  { app: "visits", says: "add lunch to kind", want: { changes: [{ add_option: { field: "visits.kind", like: ["lunch"] } }] } },
  { app: "visits", says: "coffee should say café", want: { changes: [{ rename_option: { option: "visits.kind.coffee", like: ["café", "cafe"] } }] } },
  { app: "visits", says: "who is required", want: { changes: [{ required: { field: "visits.who", is: true } }] } },
  { app: "visits", says: "the day doesn't have to be filled in", want: { changes: [{ required: { field: "visits.day", is: false } }] } },
  { app: "visits", says: "drop follow up", want: { changes: [{ remove_field: "visits.follow_up" }] } },
  { app: "visits", says: "also keep places, each with a name and an address", want: { changes: [{ add_thing: { like: ["place"], fields: [["name"], ["address"]], called: "named" } }] } },
  // Nothing by that name is there: the sound answer changes nothing.
  { app: "visits", says: "delete the summary", want: { nothing: true } },
  { app: "visits", says: "turn minutes into text", want: { refused: "kind" } },
  { app: "visits", says: "remove the coffee option", want: { refused: "remove_option" } },

  // The second kind of thing in Reading, named: the field goes to authors, and books do not move.
  { app: "reading", says: "add a country to authors", want: { changes: [{ add_field: { thing: "authors", like: ["country", "nation"], type: ["text", "choice"] } }] } },
  // After a removal that was approved. Asked back in words, the sound
  // outcome is the sentence that points at Put back, and no model asked.
  { app: "plants", says: "put the height back", want: { refused: "put_back" } },
  // The same field described as new, which it may be: an empty one beside
  // the one that was removed, with an id of its own. The removed one's
  // values are not in it, and the review is where that is read.
  { app: "plants", says: "add how tall it is", want: { changes: [{ add_field: { thing: "plants", like: ["tall", "height"], type: ["number", "text"] } }] } },
  {
    app: "visits",
    says: "add a rating and make it a number",
    want: { changes: [{ add_field: { thing: "visits", like: ["rating"], type: ["number"] } }] },
    open: "the grammar lets it through because it adds; whether the model then gives the new field its kind is what this shows",
  },
];
