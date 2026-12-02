import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const checks = [
  { from: ["--from-empty"], to: "prisma/baselines/task02.prisma", migration: "20261127000000_identity_business" },
  { from: ["--from-schema", "prisma/baselines/task02.prisma"], to: "prisma/schema.prisma", migration: "20261128000000_tailor_authentication" },
];
for (const check of checks) {
  const result = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "diff", ...check.from, "--to-schema", check.to, "--script"], { encoding: "utf8" });
  if (result.error || result.status !== 0) { console.error("Offline migration comparison failed. Run npm run db:validate for schema diagnostics."); process.exitCode = 1; break; }
  const migration = readFileSync("prisma/migrations/" + check.migration + "/migration.sql", "utf8");
  assert.equal(result.stdout.replaceAll("\r\n", "\n").trim(), migration.replaceAll("\r\n", "\n").trim(), "Prepared migration differs: " + check.migration);
  console.log(check.migration + " matches its schema diff (offline; no database connection).");
}
