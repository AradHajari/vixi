import { describe, expect, it } from "vitest";
import { factForYou, factFromYou } from "./memory-wording.ts";

describe("factForYou: stored facts (live memory eval wording) read to the user", () => {
  const cases: [string, string][] = [
    ["The user lives in Montreal.", "You live in Montreal."],
    ["The user goes to the gym on Mondays and Thursdays.", "You go to the gym on Mondays and Thursdays."],
    ["The user's dog is a beagle named Biscuit.", "Your dog is a beagle named Biscuit."],
    ["The user can't stand horror movies.", "You can't stand horror movies."],
    ["The user is a huge fan of the poet Mary Oliver.", "You are a huge fan of the poet Mary Oliver."],
    ["The user usually wakes up at 5:45 am, even on weekends.", "You usually wake up at 5:45 am, even on weekends."],
    ["The user just started birdwatching (as of 2026-11-15).", "You just started birdwatching (as of 2026-11-15)."],
    ["The user has two kids, Theo and Mila.", "You have two kids, Theo and Mila."],
    ["The user doesn't drink alcohol.", "You don't drink alcohol."],
    ["The user studies Portuguese on Duolingo.", "You study Portuguese on Duolingo."],
    ["The user watches F1 every Sunday.", "You watch F1 every Sunday."],
    ["The user was born in Lisbon.", "You were born in Lisbon."],
    ["Alex Moreau has been the user's best friend since college.", "Alex Moreau has been your best friend since college."],
    ["Omar sits at the next desk to the user; he is a marathon runner from Kenya.", "Omar sits at the next desk to you; he is a marathon runner from Kenya."],
    ["Sam's sister Clara lives in Berlin (the user's partner's sister).", "Sam's sister Clara lives in Berlin (your partner's sister)."],
    ["The user's apartment is on the 12th floor, so deliveries take a long time to reach them.", "Your apartment is on the 12th floor, so deliveries take a long time to reach you."],
    ["The user moved to Toronto and the user works at Shopify.", "You moved to Toronto and you work at Shopify."],
    ["Dana calls the user every Sunday.", "Dana calls you every Sunday."],
    ["User prefers window seats.", "You prefer window seats."],
    ["The user no longer eats meat.", "You no longer eat meat."],
    ["I'm vegetarian.", "You're vegetarian."],
    ["I live in Toronto with my partner.", "You live in Toronto with your partner."],
    ["My sister is a nurse.", "Your sister is a nurse."],
  ];
  it.each(cases)("%s", (stored, shown) => expect(factForYou(stored)).toBe(shown));

  it("leaves facts that never mention the user alone", () => {
    for (const s of ["Jonah is allergic to kiwi.", "Sam's sister Clara lives in Berlin.", ""]) expect(factForYou(s)).toBe(s);
    expect(factForYou("Users of the app can export.")).toBe("Users of the app can export.");
  });
  it("keeps 'their' when it may mean someone else", () => {
    expect(factForYou("The user's parents say they visit in May.")).toBe("Your parents say they visit in May.");
  });
});

describe("factFromYou: an edit in the 'you' wording goes back in the first person", () => {
  const cases: [string, string][] = [
    ["You live in Toronto now.", "I live in Toronto now."],
    ["Your dog is a beagle named Biscuit.", "My dog is a beagle named Biscuit."],
    ["You are afraid of heights.", "I am afraid of heights."],
    ["You're vegetarian.", "I'm vegetarian."],
    ["Dana calls you every Sunday.", "Dana calls me every Sunday."],
    ["Alex has been your best friend since college.", "Alex has been my best friend since college."],
    ["You moved to Toronto and you work at Shopify.", "I moved to Toronto and I work at Shopify."],
    ["Jonah is allergic to kiwi.", "Jonah is allergic to kiwi."],
  ];
  it.each(cases)("%s", (typed, stored) => expect(factFromYou(typed)).toBe(stored));
});
