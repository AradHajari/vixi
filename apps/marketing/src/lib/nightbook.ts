import json from "../data/nightbook-bench.json";
import { COMPLETE } from "./nightbook-complete";

type Missing<T> = T | null;

/** Made by `scripts/sync-nightbook.mjs`. What has not been measured yet is null. */
interface Bench extends Omit<typeof json, "films"> {
  films: Record<keyof typeof json.films, Missing<string>>;
}

export const bench = json as Bench;

/** Every value that can be missing goes through this on its way to the page. */
export function given<T>(value: Missing<T>, name: string): Missing<T> {
  if (value === null && COMPLETE)
    throw new Error(`The Nightbook page shows ${name}, which is missing in nightbook-bench.json`);
  return value;
}
