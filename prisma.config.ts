import "./scripts/load-env.mjs";
import { defineConfig } from "prisma/config";
import { getPrismaDatabaseUrl } from "./src/lib/staging-database-config.ts";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // An empty URL permits offline validation/generation. Connecting commands fail.
  datasource: { url: getPrismaDatabaseUrl() },
});
