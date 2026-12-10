import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const output = "prisma/migrations/20261209000000_orders_clothing_items/migration.sql";
const result = spawnSync(process.execPath, [
  "node_modules/prisma/build/index.js", "migrate", "diff",
  "--from-schema", "prisma/baselines/task07.prisma",
  "--to-schema", "prisma/schema.prisma",
  "--script",
], { encoding: "utf8" });
if (result.error || result.status !== 0 || !result.stdout.includes('CREATE TABLE "Order"')) {
  console.error("Could not prepare the order migration. Run npm run db:validate first.");
  process.exit(1);
}

// Prisma cannot represent CHECK constraints in the schema, so they are added
// here. Keep this list in sync with scripts/check-order-migration.mjs.
const checks = [
  "-- Task 08 integrity checks. Prisma cannot express CHECK constraints in the schema;",
  "-- these are kept in the additive migration and verified independently.",
  `ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_price_check" CHECK ("price" IS NULL OR ("price" > 0 AND "price" NOT IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)));`,
  'ALTER TABLE "ClothingItem" ADD CONSTRAINT "ClothingItem_revision_check" CHECK ("revision" >= 0);',
];

mkdirSync("prisma/migrations/20261209000000_orders_clothing_items", { recursive: true });
writeFileSync(output, result.stdout.trimEnd() + "\n\n" + checks.join("\n") + "\n");
console.log("Prepared " + output + " (offline; no database connection).");
