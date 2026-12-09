import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const output = "prisma/migrations/20261208000000_measurement_history/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js", "migrate", "diff",
  "--from-schema", "prisma/baselines/task06.prisma",
  "--to-schema", "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (result.error || result.status !== 0 || !result.stdout.includes('CREATE TABLE "MeasurementVersion"')) {
  console.error("Could not prepare the measurement migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot represent CHECK constraints in the schema, so they are added
// here. Keep this list in sync with scripts/check-measurement-migration.mjs.
const checks = [
  "-- Task 07 integrity checks. Prisma cannot express CHECK constraints in the schema;",
  "-- these are kept in the additive migration and verified independently.",
  'ALTER TABLE "MeasurementVersion" ADD CONSTRAINT "MeasurementVersion_version_check" CHECK ("version" >= 1);',
  `ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_value_check" CHECK ("value" > 0 AND "value" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric));`,
  'ALTER TABLE "MeasurementEntry" ADD CONSTRAINT "MeasurementEntry_position_check" CHECK ("position" >= 0);',
];

mkdirSync("prisma/migrations/20261208000000_measurement_history", { recursive: true });
writeFileSync(output, result.stdout.trimEnd() + "\n\n" + checks.join("\n") + "\n");
console.log("Prepared " + output + " (offline; no database connection).");
