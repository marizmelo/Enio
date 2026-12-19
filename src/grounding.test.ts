import { strict as assert } from "node:assert";
import { describe, test } from "node:test";
import { unsupportedSpecifics, notInMaterial } from "./grounding.js";

// The fixture is the real failure this guards against: a "improve my resume"
// turn that read the actual PDF and then wrote a resume full of specifics
// from the model's weights instead.
const REAL_SOURCES = [
  "read 'Mariz/Mariz Melo Resume (revised).pdf' and improve it",
  `Mariz Melo — SUMMARY EXPERIENCE RECOGNITION SKILLS EDUCATION
   mariz@marizmelo.dev · San Francisco · Built the platform at Realtime Inc,
   raised conversion 12%, phone +1 415 555 0100`,
];

test("invented contact details and employers are flagged", () => {
  const reply = `# Mariz Melo
📞 (555) 123-4567 | 📧 mariz.melo@email.com | linkedin.com/in/marizmelo
## Professional Experience
### Senior Software Engineer, TechNova Solutions
- Improved system performance by 40% and reduced downtime by 60%.`;

  const flagged = unsupportedSpecifics(reply, REAL_SOURCES);
  const joined = flagged.join(" | ");
  assert.match(joined, /TechNova Solutions/);
  assert.match(joined, /mariz\.melo@email\.com/);
  assert.match(joined, /555.*123.*4567/);
  assert.match(joined, /40\s?%/);
  assert.match(joined, /60\s?%/);
});

test("specifics that appear in the sources pass, whatever their formatting", () => {
  const reply = `Contact: mariz@marizmelo.dev or (415) 555-0100. At Realtime Inc
he raised conversion by 12%.`;
  const flagged = unsupportedSpecifics(reply, REAL_SOURCES);
  assert.deepEqual(flagged, [], `should be clean, flagged: ${flagged.join(", ")}`);
});

test("phone numbers match on digits, not punctuation", () => {
  // Source has "+1 415 555 0100"; reply reformats it. Same digits = grounded.
  const flagged = unsupportedSpecifics("Call +1 (415) 555-0100.", REAL_SOURCES);
  assert.deepEqual(flagged, []);
});

test("document furniture is never flagged", () => {
  // Headings the model legitimately composes when writing a new document.
  const reply = `## Professional Summary
## Key Skills
## Work Experience
## Education`;
  const flagged = unsupportedSpecifics(reply, ["write me a resume skeleton"]);
  assert.deepEqual(flagged, [], `flagged: ${flagged.join(", ")}`);
});

test("names the user themselves typed are grounded", () => {
  const flagged = unsupportedSpecifics(
    "I'll tailor it for the Vercel Frontend Cloud role.",
    ["tailor my resume for the Vercel Frontend Cloud job posting"],
  );
  assert.deepEqual(flagged, []);
});

test("prose paraphrase alone trips nothing", () => {
  // No hard specifics at all: rewording is what a language model is for.
  const flagged = unsupportedSpecifics(
    "The resume is strong on outcomes but the summary buries the lede; lead with impact.",
    REAL_SOURCES,
  );
  assert.deepEqual(flagged, []);
});

test("each invention is reported once, not per occurrence", () => {
  const reply = "TechNova Solutions did X. Later, TechNova Solutions did Y.";
  const flagged = unsupportedSpecifics(reply, REAL_SOURCES);
  assert.equal(flagged.filter((f) => /TechNova/.test(f)).length, 1);
});

describe("names the evidence never gave: a name is known by its words", () => {
  const PAGE =
    "For US fans, the Libertadores is South America's Champions League. " +
    "Copa Libertadores final 2026: date and tickets. Popular: Dell XPS 13 (2026), HP OmniBook 3 14 (2025). " +
    "The largest firms include Estúdio Verde Arquitetos and Casa Norte. Brazil ranks first.";

  test("another ending, another order and a parenthesis are the same name", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // Each of these withdrew a correct answer when the phrase was wanted as
    // typed: the page says "South America's", "Copa Libertadores final 2026"
    // and "Dell XPS 13 (2026)".
    const reply =
      "CONMEBOL is the South American football body. In the **2026 Copa Libertadores** the final is set. " +
      "The **Dell XPS 13 2026** and the Brazilian side are both listed.";
    assert.deepEqual(namesWithoutEvidence(reply, [PAGE], "what happened"), []);
  });

  test("a name that brings a word the page does not have is still missing", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const out = namesWithoutEvidence(
      "The best is **Von Buhler Arquitetos**, ahead of Estúdio Verde Arquitetos. Third is Rafael Romão Arquitetos.",
      [PAGE],
      "best architecture firm",
    );
    assert.deepEqual(out.sort(), ["Rafael Romão Arquitetos", "Von Buhler Arquitetos"]);
  });

  test("a short word must match whole, in both directions", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // Nothing but the short word decides here: "Costa" is on both pages.
    assert.deepEqual(namesWithoutEvidence("It was built by Rui Costa.", ["Ruiz Costa built it."], "who built it"), ["Rui Costa"]);
    assert.deepEqual(namesWithoutEvidence("It was built by Ruiz Costa.", ["Rui Costa built it."], "who built it"), ["Ruiz Costa"]);
  });

  test("a hyphenated page word, a possessive and a curly apostrophe are the same name", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const page = "Paris Saint-Germain won. Flamengo's Jorge Carrascal was sent off.";
    const reply = "Paris Saint Germain won after Flamengo’s Jorge Carrascal saw red, and Carrascal's Flamengo lost.";
    assert.deepEqual(namesWithoutEvidence(reply, [page], "what happened"), []);
  });

  test("the sentence around a name is taken off it, not used to discard it", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // Discarding the run meant any invented name after "The" or "At" was
    // never checked, and a name followed by "designs" or "does" became
    // "… de" and was thrown away with it.
    assert.deepEqual(
      namesWithoutEvidence("The Von Buhler Arquitetos studio is the best. At Casa Norte they agree.", [PAGE], "best firm"),
      ["Von Buhler Arquitetos"],
    );
    assert.deepEqual(
      namesWithoutEvidence(
        "Von Buhler Arquitetos designs homes. Rafael Romão Arquitetos does interiors. Studio Kaza Arquitetura e Design then follows.",
        ["Nothing relevant here."],
        "best firm",
      ),
      ["Von Buhler Arquitetos", "Rafael Romão Arquitetos", "Studio Kaza Arquitetura e Design"],
    );
  });

  test("what is left after the sentence words is a name only with two capitals", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // None of these names is in the evidence or the question, so only the
    // rule keeps them out: "Is Botafogo" and "The Santos" leave one word.
    const reply = "Important Note: this is unclear. Is Botafogo out? The Santos game was off. **not confirmed** **Key takeaways** **TL;DR**";
    assert.deepEqual(namesWithoutEvidence(reply, ["Nothing relevant here."], "what happened"), []);
  });

  test("an accented letter is a letter: not a word boundary, and not a reason to treat a word differently", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // "Inês" does not begin with the word "in", nor "Forças" with "for".
    assert.deepEqual(
      namesWithoutEvidence("It was designed by Inês Costa Arquitetos for the Forças Armadas Brasileiras.", ["Nothing here."], "who"),
      ["Inês Costa Arquitetos", "Forças Armadas Brasileiras"],
    );
    // One capitalised word is skipped in any alphabet.
    assert.deepEqual(namesWithoutEvidence("**Conclusão** **Conclusion** **Grêmio** **Flamengo**", ["Nothing here."], "who"), []);
  });

  test("a run does not begin inside a token, and a unit glued to its number is still that unit", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const page = "Specs: 16GB of RAM, runs macOS 15 Sequoia, sold as the iPhone 18 Pro Max.";
    // "16GB RAM" gave "GB RAM", "macOS Sequoia" gave "OS Sequoia".
    assert.deepEqual(namesWithoutEvidence("It has 16GB RAM and runs macOS Sequoia.", [page], "specs"), []);
    assert.deepEqual(namesWithoutEvidence("It has 16 GB RAM in every model.", [page], "specs"), []);
    assert.deepEqual(namesWithoutEvidence("It has 16 GB RAM in every model.", ["No specifications listed."], "specs"), ["GB RAM"]);
  });

  test("an acronym in parentheses after a name is part of the name", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    const page = "A decisão é da Confederação Brasileira de Futebol.";
    assert.deepEqual(namesWithoutEvidence("Decided by the **Confederação Brasileira de Futebol (CBF)**.", [page], "who decided"), []);
    assert.deepEqual(namesWithoutEvidence("Decided by the **Federação Paulista de Vôlei (FPV)**.", [page], "who decided"), ["Federação Paulista de Vôlei"]);
  });

  test("known limit: a name built only from words the page uses elsewhere passes", async () => {
    const { namesWithoutEvidence } = await import("./grounding.js");
    // Pinned so that closing this hole is a decision. Wanting the phrase
    // itself closed it and named 153 things that were not inventions.
    assert.deepEqual(namesWithoutEvidence("The winner is **Casa Verde Arquitetos**.", [PAGE], "who won"), []);
  });

  test("one missing name is enough to withdraw, none is not", async () => {
    const { withdrawsForNames } = await import("./grounding.js");
    assert.equal(withdrawsForNames([]), false);
    assert.equal(withdrawsForNames(["Von Buhler Arquitetos"]), true);
  });
});

// The owner's run: a Prompt step given three rescues by name and three
// addresses wrote a link for every name. A link is copied or it is made up.
describe("a link in a reply is one the turn was given", () => {
  const GIVEN = [
    "show list of places in sacramento I can reserve ragdolls for adoption\n\nlist name + short description + url link",
    `Specific rescue groups and breeders, such as Fluff Buddies, Yolo County SPCA, and Ragalicious Ragdolls, are noted.

Sources:
- https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento
- https://www.adoptapet.com/s/adopt-a-ragdoll/california/west-sacramento
- https://www.petfinder.com/cats-and-kittens/breeds/ragdoll/us/california/sacramento/`,
  ];

  test("the made-up ones go, the given ones stay, and nothing else moves", async () => {
    const { heldToGivenLinks, LINK_LEFT_OUT } = await import("./grounding.js");
    const reply = `1. **Fluff Buddies**
   - URL: https://www.fluffbuddies.org/ragdolls

2. **Ragalicious Ragdolls**
   - URL: https://www.ragaliciousragdolls.com/sacramento-adoption

3. **Adopt a Pet**
   - URL: https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento

4. **Petfinder**
   - URL: https://www.petfinder.com/cats-and-kittens/breeds/ragdoll/us/california/sacramento/`;
    const held = heldToGivenLinks(reply, GIVEN);
    assert.deepEqual(held.left, ["https://www.fluffbuddies.org/ragdolls", "https://www.ragaliciousragdolls.com/sacramento-adoption"]);
    assert.equal(
      held.reply,
      reply
        .replace("https://www.fluffbuddies.org/ragdolls", LINK_LEFT_OUT)
        .replace("https://www.ragaliciousragdolls.com/sacramento-adoption", LINK_LEFT_OUT),
    );
  });

  test("given is the same address however it is dressed, and the site or folder a given page is in", async () => {
    const { heldToGivenLinks } = await import("./grounding.js");
    for (const kept of [
      "http://adoptapet.com/s/adopt-a-ragdoll/california/sacramento/",
      "https://WWW.AdoptAPet.com/s/adopt-a-ragdoll/california/sacramento",
      "See https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento.",
      "(https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento)",
      "[Adopt a Pet](https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento)",
      "<https://www.petfinder.com/cats-and-kittens/breeds/ragdoll/us/california/sacramento/>",
      "https://www.adoptapet.com",
      "https://www.adoptapet.com/s/adopt-a-ragdoll/",
      "www.petfinder.com",
    ]) {
      assert.deepEqual(heldToGivenLinks(kept, GIVEN), { reply: kept, left: [] }, kept);
    }
    // An address with another inside it, copied from a message as it stood.
    const signIn = "https://accounts.google.com/AccountChooser?Email=enio@example.com&continue=https://myaccount.google.com/age-verification?avl%3D2%26p%3D7";
    assert.deepEqual(heldToGivenLinks(`[Confirm your age](${signIn}).`, [`Verify your age\n<${signIn}>\nand choose`]).left, []);
    // A site named in the step's own words, with no scheme, is given.
    assert.deepEqual(heldToGivenLinks("Go to https://ragaliciousragdolls.com/", ["their site is ragaliciousragdolls.com."]).left, []);
  });

  test("near is not given", async () => {
    const { heldToGivenLinks } = await import("./grounding.js");
    for (const made of [
      // A page beside the given one, a longer path, another ending.
      "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sac",
      "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento-county",
      "https://www.adoptapet.com/s/adopt-a-ragdoll/california/sacramento/fluff-buddies",
      "https://www.adoptapet.com/shelters",
      // Another site whose name ends or starts as a given one does.
      "https://pet.com",
      "https://finder.com/cats-and-kittens",
      "https://www.adoptapet.com.example.org",
      // Not this computer because it starts like it.
      "https://localhost.example.org/login",
    ]) {
      assert.deepEqual(heldToGivenLinks(made, GIVEN).left, [made], made);
    }
  });

  test("a markdown link keeps its words, and a sentence keeps its end", async () => {
    const { heldToGivenLinks, LINK_LEFT_OUT } = await import("./grounding.js");
    assert.equal(heldToGivenLinks("Try [Fluff Buddies](https://fluffbuddies.org/ragdolls) first.", GIVEN).reply, "Try Fluff Buddies first.");
    assert.equal(heldToGivenLinks("Try [https://fluffbuddies.org](https://fluffbuddies.org).", GIVEN).reply, `Try ${LINK_LEFT_OUT}.`);
    assert.equal(heldToGivenLinks("It is at https://fluffbuddies.org/ragdolls.", GIVEN).reply, `It is at ${LINK_LEFT_OUT}.`);
    assert.equal(heldToGivenLinks("(see https://fluffbuddies.org/ragdolls)", GIVEN).reply, `(see ${LINK_LEFT_OUT})`);
    // One address written twice is one link left out.
    assert.deepEqual(heldToGivenLinks("https://fluffbuddies.org and again https://fluffbuddies.org", GIVEN).left, ["https://fluffbuddies.org"]);
  });

  test("a reply with no link, and a word that only looks like a site, are left alone", async () => {
    const { heldToGivenLinks } = await import("./grounding.js");
    for (const plain of [
      "Fluff Buddies is a rescue in North Highlands.",
      "Edit package.json and run it.",
      "Write to ana@example.com or see fluffbuddies.org.",
      // This computer's own addresses are not pages somebody has to have given.
      "The server is at http://localhost:3000 and http://127.0.0.1:8124/health.",
    ]) {
      assert.deepEqual(heldToGivenLinks(plain, GIVEN), { reply: plain, left: [] });
    }
  });
});

describe("what a Summarize step states that nothing it was given holds", () => {
  const now = new Date(2026, 11, 19);
  const material =
    "Results: Fluff Buddies rescue has 0 Ragdolls available. Adoption fee is $150. Call (916) 555-0134 or mail hello@fluffbuddies.org. " +
    "Open 9:30 to 17:00. Next event on 2026-12-24. Founded 2011. 1,200 cats placed.";
  const given = ["Summarise this", material];
  const flagged = (reply: string, from: string[] = given) => notInMaterial(reply, from, now);

  test("the same things said another way are not named", () => {
    assert.deepEqual(
      flagged(
        "## Key Takeaways\n\n1. **Fluff Buddies**: 0 Ragdolls available, fee $150.00.\n2. Phone: 916-555-0134, hello@fluffbuddies.org\n\n" +
          "Open 9:30 AM to 17:00. Next event: December 24, 2026 (24 Dec, 12/24/2026, 24/12/26). Founded in 2011; 1200 cats placed. As of December 2026, 3 things to know.",
      ),
      [],
    );
    // Today's date is given to every turn, and so is this year.
    assert.deepEqual(flagged("Today, December 19, 2026, nothing is available. Updated 2026-12-19."), []);
  });

  test("a name, a date, a time, a number, an address of mail and a phone number nobody gave are each named, and nothing is cut", () => {
    assert.deepEqual(
      flagged("**Yolo County SPCA** has 12 kittens for $250, 40% off until January 5. Call 916-555-9999 or write to adopt@yolospca.org before 18:30. Founded 1998. Fluff Buddies placed 1,500 cats."),
      ["Yolo County SPCA", "adopt@yolospca.org", "January 5", "18:30", "916-555-9999", "$250", "40%", "1998", "1,500"],
    );
    // A right day in another year, and a month the material never names.
    assert.deepEqual(flagged("The event is on December 24, 2027, and again in March 2026."), ["December 24, 2027", "March 2026"]);
    // Named once however often it is written.
    assert.deepEqual(flagged("$250 now. Later, $250 again."), ["$250"]);
  });

  test("what is no date, and no number of the material's, is read as neither", () => {
    assert.deepEqual(flagged("Open 24/7, with 1/2 off."), []);
    assert.deepEqual(flagged("Due 3/4/2027."), ["3/4/2027"]);
    // A count up to ten, the number a list item opens with, a version in a
    // name, and the year it is: the model's own, or nobody's claim.
    assert.deepEqual(flagged("12. Twelve\n13) Thirteen\n\nGPT-4 and v2, in 2026, with 3 places and 10 cats.", ["x", "nothing here"]), []);
    assert.deepEqual(flagged("It has 16GB and 11 cats.", ["x", "nothing here"]), ["16", "11"]);
    // The digits of a link are the link check's.
    assert.deepEqual(flagged("See https://example.com/2031/04/page-77 for more.", ["x", "nothing here"]), []);
  });

  test("a heading the model laid the summary out with is not a name, and a heading over a name is not one name", () => {
    assert.deepEqual(flagged("## Key Takeaways\n\n**Short Description**\n\n### Next Steps\n\nFluff Buddies has none."), []);
    assert.deepEqual(flagged("## Quick Overview\nYolo County SPCA has none."), ["Yolo County SPCA"]);
  });

  test("the owner's run: what it made up beside the links is ordinary words, and this names none of it", () => {
    // Said so that nobody reads this check as catching it.
    assert.deepEqual(
      flagged(
        "2. **Fluff Buddies**\n   - A local rescue that regularly has Ragdoll kittens available for adoption, with a focus on low-cost, compassionate care.",
      ),
      [],
    );
  });
});
