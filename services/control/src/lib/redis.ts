// Central Redis key prefixing helper (BE-02): staging and production share one Redis server, so every key must
// be namespaced with CHANNEL_PREFIX (from REDIS_CHANNEL_PREFIX, defaulting to "hermes").
import { CHANNEL_PREFIX } from "./events";

export function redisKey(...parts: Array<string | number>): string {
  return `${CHANNEL_PREFIX}:${parts.join(":")}`;
}

export function bullPrefix(): string {
  return `${CHANNEL_PREFIX}-bull`;
}
