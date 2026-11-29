// Shared column helpers for Drizzle table definitions.
import { bigint, timestamp } from "drizzle-orm/pg-core";

export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const createdAt = () => ts("created_at").notNull().defaultNow();
export const money = (name: string) => bigint(name, { mode: "number" });
