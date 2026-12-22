import { describe, expect, it } from "vite-plus/test";

import { isFirstPerson, selfNameIn, spotEntities } from "./entities.ts";
import { SELF_ENTITY_ID } from "./schema.ts";
import { memoryStore } from "./testHelpers.ts";

describe("spotEntities", () => {
  it("finds people, places and tools without inventing sentence openers", () => {
    expect(spotEntities("Alice is my manager and reviews my pull requests")).toEqual([
      { name: "Alice", etype: "person" },
    ]);
    expect(spotEntities("I live in Lisbon")).toEqual([{ name: "Lisbon", etype: "place" }]);
    expect(spotEntities("We deploy the web app to Cloudflare Pages")).toEqual([
      { name: "Cloudflare Pages", etype: "topic" },
    ]);
    expect(spotEntities("I prefer pnpm over npm")).toEqual([
      { name: "pnpm", etype: "tool" },
      { name: "npm", etype: "tool" },
    ]);
    expect(spotEntities("Always write conventional commit titles")).toEqual([]);
    expect(spotEntities("My name is Sam")).toEqual([{ name: "Sam", etype: "person" }]);
  });

  it("treats statements about the speaker as personal", () => {
    expect(isFirstPerson("My dog is called Pixel")).toBe(true);
    expect(isFirstPerson("We deploy on Fridays")).toBe(false);
  });
});

describe("spotted entities in the store", () => {
  it("links a later mention to the same entity and forgets names only an erased memory held", () => {
    const store = memoryStore("deviceaa", { now: Date.UTC(2026, 0, 1) });
    const first = store.remember({ statement: "Bob maintains the mobile app", origin: "user" }, {});
    store.remember({ statement: "Bob prefers small pull requests", origin: "user" }, {});
    expect(store.graph().entities.filter((entity) => entity.name === "Bob")).toHaveLength(1);

    const lone = store.remember({ statement: "My dentist is Dr Okafor", origin: "user" }, {});
    expect(lone.memory.scope).toBe("personal");
    store.erase(lone.memory.id);
    store.erase(first.memory.id);
    const names = store.graph().entities.map((entity) => entity.name);
    expect(names).toContain("Bob");
    expect(JSON.stringify(store.ops())).not.toContain("Okafor");
  });

  it("names the self entity instead of spawning a person, and erasing the statement unnames it", () => {
    expect(selfNameIn("I'm German and I live in Berlin")).toBeUndefined();
    expect(selfNameIn("I am a backend developer")).toBeUndefined();
    const store = memoryStore("deviceaa", { now: Date.UTC(2026, 0, 1) });
    const named = store.remember(
      { statement: "My name is Sam and I work on the Vixi app", origin: "user" },
      {},
    );
    const intro = store.remember({ statement: "I'm Alex", origin: "user" }, {});
    const self = () => store.graph().entities.find((entity) => entity.id === SELF_ENTITY_ID);
    expect(self()?.name).toBe("Sam");
    expect(store.graph().entities.filter((entity) => /sam|alex/i.test(entity.name))).toEqual([
      self(),
    ]);
    expect(named.memory.entities.map((entity) => entity.id)).toContain(SELF_ENTITY_ID);
    expect(intro.memory.slot).toBe("identity.name");

    const recalled = store.recall({ query: "what is my name", context: {} });
    expect(recalled.included.map((item) => item.memory.id)).toContain(intro.memory.id);

    store.erase(intro.memory.id);
    store.erase(named.memory.id);
    // With nothing left about them, the user's node leaves the map too.
    expect(self()).toBeUndefined();
    expect(store.db.prepare("SELECT name FROM entity WHERE id = ?").get(SELF_ENTITY_ID)?.name).toBe(
      "Me",
    );
    const ops = JSON.stringify(store.ops());
    expect(ops).not.toContain("Sam");
    expect(ops).not.toContain("Alex");
  });
});
