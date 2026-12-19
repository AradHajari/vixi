import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/db/schema/auth.ts", "./src/db/schema/app.ts"],
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://vixi:vixi@localhost:5432/vixi" },
  strict: true,
  verbose: true,
});
