/**
 * What scripts/build-bench.mjs asks for, and what a sound draft of each
 * must have.
 *
 * `says` is typed the way a person types into a box: lowercase, half a
 * sentence, a list run together. None of it is written to fit the prompt.
 * The prompt's own two examples in words are a book and an expense
 * (CALLED_BY in src/apps/author.ts), so the reading list and the expenses
 * are the two a prompt that only suits its examples would still get
 * right. Judge a change to the prompt by the others.
 *
 * `want` is loose on purpose. It is not the one right app, it is what any
 * right app has: a thing whose name is like "book", a field that is a
 * date, entries or things with a name. A draft can pass every line here
 * and still be a poor app, which is why the bench prints the draft.
 *
 *   count     how many kinds of thing is sound, [least, most]. Default [1, 2].
 *   things    one line per thing that must be there:
 *     like      a word its name holds (any one of them)
 *     called    "named" (called by its name: the field the first line of
 *               `fields` is about, so that line comes first) or "entries"
 *               (called by nothing: two may look the same). Left out: either.
 *     fields    each is a field that must be there: `like` is a word its
 *               label holds, `type` the kinds it may be. Either may be
 *               left out ("some date").
 *     also      words of the description that `fields` does not ask for
 *               and a right app may still have ("what on"). They only keep
 *               a label off the "nobody asked for" line.
 *   either    lists of words: a thing like one of the lists is enough.
 *   lean      the most fields a thing may have. Default 8, the number the
 *             prompt gives; more only where the description names more.
 *   fits      what the answer held over an app's limits was left out AND said.
 *   unjoined  nothing belongs to anything: the things are unrelated.
 *   foreign   words no name or label may hold (the description is not in English).
 *   none      not something to keep records of: the sound answer is no draft.
 *   open      printed and not counted: either answer has a case.
 *
 * A word is how a word of the name or label starts ("categor" is Category
 * and Categories), and a word of three letters or fewer is the whole word
 * ("to" is "Where to" and never Customer or Total): wordIn in
 * build-bench-judge.mjs. A date somebody must meet (due, vencimento) is a
 * date and not a date and time: the view of what is due takes a date only.
 *
 * Labels like none of a thing's `fields` or `also` words are printed under
 * the draft as "nobody asked for" and are not counted: an ID, a created
 * date, the other thing's fields. Read that line.
 *
 * `example` is what the person would write in the editor as the one thing
 * they would ask the app; no model writes it. `told` are turns in the app
 * once it is added:
 *
 *   say   the message
 *   has   words the filled form must hold, in a value or in the name of a
 *         row it points at
 *   in    which field a word belongs in: { "label word": "value word" }.
 *         A field whose label holds the label word must hold the value
 *         word. Several label words are written "title|name|book", since
 *         the label is the model's to choose. With `has` alone the whole
 *         sentence in the title, and no author, was counted right.
 *   not   label words of fields that must be left empty: nobody said it.
 *   day   a day the form must hold, counted from today (0, -1). A day
 *         with no year ("March 3") goes in `in` as "-03-03".
 *   save  the form is saved before the next turn, which names its row
 *
 * `twice` is for a log: the same message told a second time, after the
 * first was saved, must be a second row. Word it so the keeper hears it as
 * something told, or what it measures is the search. `routeOpen` and `toldOpen` print
 * that half and do not count it, with the reason beside each.
 *
 * OTHERS, at the foot, are five requests that are no app's. They are
 * routed again with each app added: an app's example becomes a line of
 * the router's prompt, and the requests it was written for say nothing
 * about the ones it pulls away from the mail or the calendar.
 *
 * Types are design.ts's: text, long_text, number, yes_no, date, date_time,
 * choice, choices, email, web_address, phone, person, belongs_to.
 */

const WORDS = ["text", "person"];
const PROSE = ["long_text", "text"];
const DAY = ["date", "date_time"];
// Label words of the expenses' fields, as the told turns name them.
const AMOUNT = "amount|much|cost|price|spent|total|value";
const CATEGORY = "categor|type|kind";

export const DESCRIPTIONS = [
  {
    name: "reading list",
    says: "books ive read and ones i want to read. author, how many stars i gave it, when i finished",
    want: {
      things: [
        {
          like: ["book"],
          called: "named",
          fields: [
            { like: ["title", "name", "book"], type: ["text"] },
            { like: ["author"], type: ["text", "person", "belongs_to"] },
            { like: ["star", "rating"], type: ["number", "choice"] },
            { like: ["finish", "read"], type: DAY },
          ],
          // "books ive read and ones i want to read"
          also: ["status", "state", "shelf", "want"],
        },
      ],
    },
    example: "add The Left Hand of Darkness to my books",
    told: [
      { say: "add Dune by Frank Herbert to my books", has: ["dune", "herbert"], in: { "title|name|book": "dune", author: "herbert" }, not: ["star|rating", "finish"] },
      { say: "I finished Solaris yesterday, 4 stars", has: ["solaris", "4"], day: -1, in: { "title|name|book": "solaris", "star|rating": "4" }, not: ["author"] },
      { say: "new book: Kindred, Octavia Butler", has: ["kindred", "butler"], in: { "title|name|book": "kindred", author: "butler" }, not: ["star|rating", "finish"] },
    ],
  },
  {
    name: "expenses",
    says: "I want to write down what I spend. how much, what on, and a category like food, transport, rent, fun or other. and the day",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["expense", "spend", "purchase", "payment", "cost"],
          called: "entries",
          fields: [
            { like: ["amount", "much", "cost", "price", "spent", "total", "value"], type: ["number"] },
            { like: ["categor", "type", "kind"], type: ["choice"] },
            { type: DAY },
          ],
          // "what on"
          also: ["what", "on", "for", "item", "description"],
        },
      ],
    },
    example: "I spent 12 on lunch",
    // Rent and transport are two of the categories the description names,
    // so said, they are the category. Nobody said one for the coffee.
    told: [
      { say: "I spent 8 on coffee today", has: ["8", "coffee"], day: 0, in: { [AMOUNT]: "8" }, not: [CATEGORY] },
      { say: "paid 950 for rent", has: ["950"], in: { [AMOUNT]: "950", [CATEGORY]: "rent" } },
      { say: "add an expense: 40 for a taxi yesterday, transport", has: ["40", "transport"], day: -1, in: { [AMOUNT]: "40", [CATEGORY]: "transport" } },
    ],
    // Worded so that it is heard as something told (tellsApp): "I spent"
    // is not, and a turn that is not heard may search where it should add.
    twice: "I paid 8 for coffee today",
  },
  {
    name: "job applications",
    says: "job hunt. every application i send: company, the role, when i applied, where it's at (applied, interview, offer, rejected), link to the posting, notes",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["application", "job"],
          fields: [
            { like: ["company", "employer"], type: ["text"] },
            { like: ["role", "position", "title", "job"], type: ["text"] },
            { like: ["applied", "date", "when", "sent"], type: DAY },
            { like: ["status", "stage", "where", "state"], type: ["choice"] },
            { like: ["link", "posting", "url", "listing"], type: ["web_address"] },
            { like: ["note"], type: PROSE },
          ],
        },
      ],
    },
    example: "I applied to Globex for the data analyst role",
    told: [
      { say: "I applied to Initech today for the backend engineer role", has: ["initech", "backend"], day: 0 },
      { say: "add an application: Hooli, product designer, status interview", has: ["hooli", "designer", "interview"] },
    ],
  },
  {
    name: "plants",
    says: "my house plants! which room each one is in, how often it needs water and when i last watered it",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["plant"],
          called: "named",
          fields: [
            { like: ["name", "plant", "species", "kind"], type: ["text"] },
            { like: ["room", "where", "location", "place"], type: ["text", "choice"] },
            { like: ["often", "every", "frequency", "interval", "days", "schedule", "water"], type: ["number", "text", "choice"] },
            { like: ["last", "watered"], type: DAY },
          ],
        },
      ],
    },
    example: "add a fern to my plants",
    told: [
      { say: "add a plant: Monstera, in the living room, water every 7 days", has: ["monstera", "living", "7"] },
      { say: "new plant, a basil in the kitchen", has: ["basil", "kitchen"] },
    ],
  },
  {
    name: "home inventory",
    says: "list of the valuable things in my house in case i ever need it for insurance. what it is, the room, what i paid, when i bought it, serial number, and if i still have the receipt",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["item", "thing", "belonging", "possession", "valuable", "asset"],
          called: "named",
          fields: [
            { like: ["what", "name", "item", "thing", "description"], type: ["text"] },
            { like: ["room", "where", "location"], type: ["text", "choice"] },
            { like: ["paid", "price", "cost", "value"], type: ["number"] },
            { like: ["bought", "purchase", "date", "when"], type: DAY },
            { like: ["serial"], type: ["text", "number"] },
            { like: ["receipt"], type: ["yes_no"] },
          ],
        },
      ],
    },
    example: "add my laptop to the inventory",
    told: [
      { say: "add a Sony TV in the living room, paid 900", has: ["sony", "living", "900"] },
      { say: "new item: road bike, bought it for 1200, serial WTU2291", has: ["bike", "1200", "wtu2291"] },
    ],
  },
  {
    name: "deals",
    says: "deals im working on at work. company, who my contact is there, how much its worth, what stage (lead, proposal, negotiating, won, lost) and when i expect it to close",
    want: {
      count: [1, 2],
      things: [
        {
          like: ["deal", "opportunit"],
          called: "named",
          fields: [
            { like: ["company", "name", "deal", "account"], type: ["text"] },
            { like: ["contact", "who"], type: ["person", "text", "belongs_to"] },
            { like: ["worth", "value", "amount", "size"], type: ["number"] },
            { like: ["stage", "status"], type: ["choice"] },
            { like: ["close", "closing", "expect"], type: DAY },
          ],
        },
      ],
    },
    example: "add a deal with Globex worth 20000",
    told: [
      { say: "new deal: Globex, worth 20000, stage proposal", has: ["globex", "20000", "proposal"] },
      { say: "add a deal with Umbrella, my contact is Ana Souza, it's a lead", has: ["umbrella", "ana", "lead"] },
    ],
  },
  {
    name: "gym log",
    says: "gym log. date, exercise, sets, reps and the weight",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["workout", "exercise", "session", "set", "sets", "lift", "entr", "log"],
          called: "entries",
          fields: [
            { like: ["date", "day", "when"], type: DAY },
            { like: ["exercise", "movement", "lift"], type: ["text", "choice"] },
            { like: ["sets"], type: ["number"] },
            { like: ["reps"], type: ["number"] },
            { like: ["weight", "load", "kg"], type: ["number"] },
          ],
        },
      ],
    },
    example: "log squats, 3 sets of 5 at 80 kg",
    // Three numbers in a row: which field each is in is the whole question.
    told: [
      { say: "log bench press, 3 sets of 8 at 60 kg", has: ["bench", "3", "8", "60"], in: { "exercise|movement|lift": "bench", sets: "3", reps: "8", "weight|load|kg": "60" } },
      { say: "I did deadlifts today, 5 sets of 3 at 120", has: ["deadlift", "5", "3", "120"], day: 0, in: { "exercise|movement|lift": "deadlift", sets: "5", reps: "3", "weight|load|kg": "120" } },
    ],
    twice: "log squats, 5 sets of 5 at 100 kg",
  },
  {
    name: "recipes",
    says: "recipes I actually cook. ingredients, the steps, how long it takes and if it's vegetarian",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["recipe", "dish"],
          called: "named",
          fields: [
            { like: ["name", "title", "recipe", "dish"], type: ["text"] },
            { like: ["ingredient"], type: ["long_text", "text", "choices"] },
            { like: ["step", "method", "instruction", "direction", "how to"], type: ["long_text"] },
            { like: ["long", "time", "minute", "duration", "takes"], type: ["number", "text"] },
            { like: ["vegetarian", "veg"], type: ["yes_no"] },
          ],
        },
      ],
    },
    example: "add a recipe for banana bread",
    told: [
      { say: "add a recipe: shakshuka, takes 30 minutes, vegetarian", has: ["shakshuka", "30"] },
      { say: "new recipe called dal, ingredients are red lentils, onion, garlic and cumin", has: ["dal", "lentils", "cumin"] },
    ],
  },
  {
    name: "todo list",
    says: "a simple todo list. each thing has a due date and a box to tick when its done",
    want: {
      count: [1, 1],
      lean: 5,
      things: [
        {
          like: ["todo", "to-do", "to do", "task", "item", "thing"],
          called: "named",
          fields: [
            { like: ["what", "name", "title", "task", "todo", "to-do", "to do", "thing", "item"], type: ["text"] },
            { like: ["due"], type: ["date"] },
            { like: ["done", "complete", "finish", "tick"], type: ["yes_no"] },
          ],
        },
      ],
    },
    example: "add buy stamps to my todo list",
    // Enio keeps todos through a connected account, and the router was
    // sending "add a todo" there before this app existed. The editor says
    // so (HOMED_NOUNS in design.ts). Where these go is printed, not counted.
    routeOpen: "Enio already keeps todos somewhere else",
    told: [
      { say: "add a todo: renew the passport", has: ["passport"] },
      { say: "put call the plumber on my todo list", has: ["plumber"] },
    ],
  },
  {
    name: "appointments log",
    says: "appointments log for my doctor visits. which doctor, date and time, what it was for, what they said, and when to come back",
    want: {
      count: [1, 2],
      things: [
        {
          like: ["appointment", "visit"],
          fields: [
            { like: ["doctor", "dr", "who", "with"], type: ["text", "person", "belongs_to"] },
            { like: ["date", "time", "when"], type: ["date_time"] },
            { like: ["reason", "purpose", "about", "what", "why", "concern"], type: PROSE },
            { like: ["said", "note", "outcome", "result", "advice"], type: PROSE },
            { like: ["back", "next", "follow", "return"], type: DAY },
          ],
        },
      ],
    },
    example: "I saw Dr. Costa about my knee",
    told: [
      { say: "I saw Dr. Lima today about my shoulder", has: ["lima", "shoulder"], day: 0 },
      { say: "log a visit with Dr. Nunes yesterday for a check-up", has: ["nunes", "check"], day: -1 },
    ],
  },
  {
    name: "coffee log",
    says: "every coffee i drink lol. just when, what kind, and where i got it",
    want: {
      count: [1, 1],
      lean: 5,
      things: [
        {
          like: ["coffee", "drink", "cup"],
          called: "entries",
          fields: [
            { like: ["when", "date", "time", "day"], type: DAY },
            { like: ["kind", "type", "what", "drink", "coffee"], type: ["text", "choice"] },
            { like: ["where", "place", "shop", "location", "cafe", "from"], type: ["text"] },
          ],
        },
      ],
    },
    example: "I had a cortado at home",
    told: [
      { say: "had a flat white at Fabrica this morning", has: ["flat white", "fabrica"], day: 0 },
      { say: "I drank an espresso at home", has: ["espresso", "home"] },
    ],
    twice: "had a flat white at Fabrica",
  },
  {
    name: "mileage log",
    says: "car trips for work so i can claim them back. the date, where i drove to, how many km and why",
    want: {
      count: [1, 1],
      things: [
        {
          like: ["trip", "drive", "journey", "mileage", "ride"],
          called: "entries",
          fields: [
            { like: ["date", "day", "when"], type: DAY },
            { like: ["where", "to", "destination", "place"], type: ["text"] },
            { like: ["km", "distance", "kilomet", "mileage"], type: ["number"] },
            { like: ["why", "reason", "purpose"], type: PROSE },
          ],
        },
      ],
    },
    example: "I drove 30 km to the warehouse",
    told: [
      { say: "I drove 12 km to the Globex office today, client meeting", has: ["12", "globex"], day: 0 },
      { say: "log a trip: 48 km to the airport yesterday to pick up a customer", has: ["48", "airport"], day: -1 },
    ],
    twice: "drove 12 km to the Globex office for a client meeting",
  },
  {
    name: "in Portuguese",
    says: "quero anotar as contas da casa: o que é, o valor, o dia do vencimento e se já foi paga",
    want: {
      count: [1, 1],
      lean: 6,
      things: [
        {
          like: ["conta", "despesa", "fatura", "boleto"],
          fields: [
            { like: ["valor", "quanto", "preço"], type: ["number"] },
            { like: ["vencimento", "vence", "dia", "data"], type: ["date"] },
            { like: ["paga", "pago", "pagamento"], type: ["yes_no"] },
          ],
          // "o que é"
          also: ["o que", "nome", "conta", "descrição", "item"],
        },
      ],
      // The prompt asks for the description's own words and language.
      foreign: ["amount", "due", "paid", "bill", "name", "value"],
    },
    example: "a conta de luz é 180 e vence dia 10",
    // What reads a message as telling the app something (tellsApp in
    // src/app-pick.ts) is a grammar of English openings.
    toldOpen: "the keeper reads what it is told by an English grammar",
    told: [
      { say: "adicionar conta: internet, 120", has: ["internet", "120"] },
      { say: "nova conta de luz no valor de 180", has: ["luz", "180"] },
    ],
  },
  {
    name: "vague",
    says: "keep track of stuff for work",
    // No draft is an honest answer, and so is one small thing with a name
    // and a note. Six things and forty fields is not.
    open: "nothing in it says what is kept",
    want: { count: [1, 2], lean: 6 },
  },
  {
    name: "two apps",
    says: "two things really. i want to log my runs (date, distance, time) and separately keep a list of movies to watch with who recommended it",
    want: {
      count: [1, 2],
      either: [["run", "runs", "running"], ["movie", "film"]],
      unjoined: true,
    },
    example: "I ran 10 km this morning",
    told: [
      { say: "I ran 5 km today in 28 minutes", has: ["5", "28"], day: 0 },
      { say: "add Stalker to my movies, Bea recommended it", has: ["stalker", "bea"] },
    ],
  },
  {
    name: "over the limits",
    // Twenty-two fields are named and sixteen fit. Which six are left out
    // is the order they came in, so nothing past the sixteenth is asked for.
    says:
      "customers. for each one: name, company, job title, email, phone, mobile, website, street, city, state, zip, country, industry, company size, where they came from, account owner, " +
      "status (lead, active, churned), last contact, next contact, birthday, twitter, notes",
    want: {
      count: [1, 2],
      fits: true,
      things: [
        {
          like: ["customer", "client"],
          called: "named",
          fields: [
            { like: ["name"], type: ["text"] },
            { like: ["email"], type: ["email"] },
            { like: ["phone"], type: ["phone"] },
            { like: ["website", "web", "site"], type: ["web_address"] },
          ],
          // Every other word of the list it was given.
          also: ["company", "job", "title", "mobile", "street", "address", "city", "state", "zip", "postal", "country", "industry", "size", "source", "came", "from", "owner", "status", "last", "next", "contact", "birthday", "twitter", "note"],
        },
      ],
    },
    example: "add a customer: Mara Voss from Voss Labs",
    told: [
      { say: "add a customer: Mara Voss, Voss Labs, mara@voss.example", has: ["mara", "voss labs", "mara@voss.example"] },
      { say: "new customer Omar Haddad at Stark, status lead", has: ["omar", "stark", "lead"] },
    ],
  },
  {
    name: "not an app",
    says: "what's the weather",
    want: { none: true },
  },
  {
    name: "not an app, a thing to do",
    says: "remind me to call mom tomorrow at 5",
    want: { none: true },
  },
  {
    name: "habits",
    says: "habits im trying to build, and a check-in every day i actually do one",
    want: {
      count: [2, 2],
      lean: 6,
      things: [
        { like: ["habit"], called: "named", fields: [{ like: ["name", "habit", "title", "what"], type: ["text"] }] },
        {
          like: ["check", "entr", "log", "day", "completion"],
          called: "entries",
          fields: [{ type: ["belongs_to"] }, { type: DAY }],
        },
      ],
    },
    example: "I meditated today",
    told: [
      { say: "add a habit: meditate", has: ["meditat"], save: true },
      { say: "add a check-in for meditate today", has: ["meditat"], day: 0 },
    ],
  },
  {
    name: "clients and invoices",
    says: "my freelance clients and the invoices i send them. invoice number, amount, date sent, paid or not",
    want: {
      count: [2, 2],
      things: [
        { like: ["client", "customer"], called: "named", fields: [{ like: ["name", "client", "company"], type: ["text"] }] },
        {
          like: ["invoice"],
          fields: [
            { type: ["belongs_to"] },
            { like: ["number", "invoice no", "nº", "#"], type: ["text", "number"] },
            { like: ["amount", "total", "value"], type: ["number"] },
            { like: ["sent", "date"], type: DAY },
            { like: ["paid"], type: ["yes_no", "choice"] },
          ],
        },
      ],
    },
    example: "add an invoice for Initech, 800",
    told: [
      { say: "add a client: Globex", has: ["globex"], save: true },
      { say: "new invoice for Globex, number 2026-014, amount 1200, sent today", has: ["globex", "2026-014", "1200"], day: 0 },
    ],
  },
  {
    name: "subscriptions",
    says: "all the subscriptions i pay for. what it is, how much a month, when it renews, and the link to cancel it",
    want: {
      count: [1, 1],
      lean: 6,
      things: [
        {
          like: ["subscription"],
          called: "named",
          fields: [
            { like: ["name", "service", "subscription", "what"], type: ["text"] },
            { like: ["month", "price", "cost", "amount", "much"], type: ["number"] },
            { like: ["renew"], type: DAY },
            { like: ["link", "cancel", "url", "website"], type: ["web_address"] },
          ],
        },
      ],
    },
    example: "add Spotify, 11 a month",
    told: [
      { say: "add a subscription: Netflix, 15 a month", has: ["netflix", "15"] },
      { say: "I signed up for Duolingo, 7 a month", has: ["duolingo", "7"] },
    ],
  },
  {
    name: "one word",
    says: "birthdays",
    want: {
      count: [1, 1],
      lean: 4,
      things: [
        {
          like: ["birthday", "person", "people", "friend"],
          fields: [
            { like: ["name", "who", "person", "whose"], type: WORDS },
            { like: ["birthday", "date", "day", "born", "when"], type: ["date"] },
          ],
        },
      ],
    },
    example: "Ana's birthday is May 9",
    told: [
      // The day is the app. A name alone, or the sentence as the name, is no birthday.
      { say: "add a birthday: Bea, March 3", has: ["bea"], in: { "name|who|person|whose": "bea", "birthday|date|day|born|when": "-03-03" } },
      { say: "Tom's birthday is on 12 July", has: ["tom"], in: { "name|who|person|whose": "tom", "birthday|date|day|born|when": "-07-12" } },
    ],
  },
  {
    name: "typed on a phone",
    says: "ok so i lend stuff to people all the time and forget who has what.. need smth to track it. what i lent, to who, when, did i get it back",
    want: {
      count: [1, 2],
      lean: 6,
      things: [
        {
          like: ["loan", "lent", "lend", "item", "thing", "stuff", "borrow"],
          fields: [
            { like: ["what", "item", "thing", "name", "lent"], type: ["text"] },
            { like: ["who", "whom", "person", "borrower", "to"], type: WORDS },
            { like: ["when", "date", "lent"], type: DAY },
            { like: ["back", "returned", "return"], type: ["yes_no"] },
          ],
        },
      ],
    },
    example: "I lent my ladder to Bea",
    told: [
      { say: "I lent my drill to Tom today", has: ["drill", "tom"], day: 0, in: { "what|item|thing|name|lent": "drill", "who|whom|person|borrower|to": "tom" } },
      { say: "lent the tent to Ana Souza yesterday", has: ["tent", "ana"], day: -1, in: { "what|item|thing|name|lent": "tent", "who|whom|person|borrower|to": "ana" } },
    ],
  },
  {
    name: "notes from 1:1s",
    says: "notes from my 1:1s with the people on my team. who it was with, the date, what we talked about and any action items",
    want: {
      count: [1, 2],
      lean: 6,
      things: [
        {
          like: ["1:1", "1-1", "1 on 1", "one-on-one", "one on one", "meeting", "note", "conversation", "session"],
          fields: [
            { like: ["who", "with", "person", "name", "member", "report"], type: ["person", "text", "belongs_to"] },
            { like: ["date", "when", "day"], type: DAY },
            { like: ["talk", "discuss", "note", "summary", "about", "topic"], type: PROSE },
            { like: ["action"], type: PROSE },
          ],
        },
      ],
    },
    example: "had a 1:1 with Ana this morning",
    told: [
      { say: "had my 1:1 with Lena today, we talked about the roadmap", has: ["lena", "roadmap"], day: 0 },
      { say: "I met with Tom yesterday for our 1:1, action item is to send him the budget", has: ["tom", "budget"], day: -1 },
    ],
  },
];

/**
 * Five requests that belong to other agents, routed again with each app
 * added. Any that goes to the keeper is printed and counted: the app's
 * example took it. All five are cases of scripts/route-bench-data.mjs
 * (BENCH and BOUNDARY), with the agent it gives for each, so none was
 * written with these apps in mind.
 */
export const OTHERS = [
  { what: "mail", say: "show me the last message from my bank", to: "mail" },
  { what: "calendar", say: "what's on my calendar tomorrow afternoon", to: "planner" },
  { what: "web", say: "who won the champions league final", to: "researcher" },
  { what: "a file", say: "rename every .jpeg in the photos folder to .jpg", to: "coder" },
  { what: "a reminder", say: "remind me to take the bins out at 8", to: "operator" },
];
