import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js", "migrate", "diff",
  "--from-empty", "--to-schema", "prisma/schema.prisma", "--script",
], { encoding: "utf8" });

if (result.error || result.status !== 0) {
  console.error("Offline migration comparison failed. Run npm run db:validate for schema diagnostics.");
  process.exitCode = 1;
} else {
  const migration = readFileSync("prisma/migrations/20261127000000_identity_business/migration.sql", "utf8");
  assert.equal(result.stdout.replaceAll("\r\n", "\n").trim(), migration.replaceAll("\r\n", "\n").trim(),
    "The prepared initial migration must match the schema. Review changes before regenerating it.");
  console.log("Initial migration matches the schema (offline; no database connection).");
}
