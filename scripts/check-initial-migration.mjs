import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { assertBusinessOwnerIndexReplacement } from "./check-business-owner-index.mjs";
import { assertCustomerMigration } from "./check-customer-migration.mjs";
import { assertMeasurementMigration, withoutMeasurementChecks } from "./check-measurement-migration.mjs";
import { assertOrderMigration, withoutOrderChecks } from "./check-order-migration.mjs";
import { assertImageMigration, withoutImageChecks } from "./check-image-migration.mjs";
import { assertClientAccessMigration, withoutClientAccessStatements } from "./check-client-access-migration.mjs";
import { assertAgreementMigration, withoutAgreementStatements } from "./check-agreement-migration.mjs";
import { assertAgreementDecisionsMigration, withoutAgreementDecisionStatements } from "./check-agreement-decisions-migration.mjs";
import { assertAgreementAmendmentsMigration, withoutAgreementAmendmentStatements } from "./check-agreement-amendments-migration.mjs";
const checks = [
  { from: ["--from-empty"], to: "prisma/baselines/task02.prisma", migration: "20261127000000_identity_business" },
  { from: ["--from-schema", "prisma/baselines/task02.prisma"], to: "prisma/baselines/task04.prisma", migration: "20261128000000_tailor_authentication" },
  { from: ["--from-schema", "prisma/baselines/task04.prisma"], to: "prisma/baselines/task05.prisma", migration: "20261202000000_single_business_owner" },
  { from: ["--from-schema", "prisma/baselines/task05.prisma"], to: "prisma/baselines/task06.prisma", migration: "20261207000000_customer_records" },
  { from: ["--from-schema", "prisma/baselines/task06.prisma"], to: "prisma/baselines/task07.prisma", migration: "20261208000000_measurement_history" },
  { from: ["--from-schema", "prisma/baselines/task07.prisma"], to: "prisma/baselines/task08.prisma", migration: "20261209000000_orders_clothing_items" },
  { from: ["--from-schema", "prisma/baselines/task08.prisma"], to: "prisma/baselines/task09.prisma", migration: "20261210000000_private_images" },
  { from: ["--from-schema", "prisma/baselines/task09.prisma"], to: "prisma/baselines/task10.prisma", migration: "20261215000000_client_access" },
  { from: ["--from-schema", "prisma/baselines/task10.prisma"], to: "prisma/baselines/task11.prisma", migration: "20261222000000_agreement_versions" },
  { from: ["--from-schema", "prisma/baselines/task11.prisma"], to: "prisma/baselines/task12.prisma", migration: "20261223000000_agreement_decisions" },
  { from: ["--from-schema", "prisma/baselines/task12.prisma"], to: "prisma/schema.prisma", migration: "20261230000000_agreement_amendments" },
];
for (const check of checks) {
  const result = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "diff", ...check.from, "--to-schema", check.to, "--script"], { encoding: "utf8" });
  if (result.error || result.status !== 0) { console.error("Offline migration comparison failed. Run npm run db:validate for schema diagnostics."); process.exitCode = 1; break; }
  const migration = readFileSync("prisma/migrations/" + check.migration + "/migration.sql", "utf8");
  if (check.migration === "20261202000000_single_business_owner") assertBusinessOwnerIndexReplacement(migration);
  if (check.migration === "20261207000000_customer_records") assertCustomerMigration(migration);
  if (check.migration === "20261208000000_measurement_history") assertMeasurementMigration(migration);
  if (check.migration === "20261209000000_orders_clothing_items") assertOrderMigration(migration);
  if (check.migration === "20261210000000_private_images") assertImageMigration(migration);
  if (check.migration === "20261215000000_client_access") assertClientAccessMigration(migration);
  if (check.migration === "20261222000000_agreement_versions") assertAgreementMigration(migration);
  if (check.migration === "20261223000000_agreement_decisions") assertAgreementDecisionsMigration(migration);
  if (check.migration === "20261230000000_agreement_amendments") assertAgreementAmendmentsMigration(migration);
  const expected = check.migration === "20261208000000_measurement_history"
    ? withoutMeasurementChecks(migration)
    : check.migration === "20261209000000_orders_clothing_items"
      ? withoutOrderChecks(migration)
      : check.migration === "20261210000000_private_images"
        ? withoutImageChecks(migration)
        : check.migration === "20261215000000_client_access"
          ? withoutClientAccessStatements(migration)
          : check.migration === "20261222000000_agreement_versions"
            ? withoutAgreementStatements(migration)
            : check.migration === "20261223000000_agreement_decisions"
              ? withoutAgreementDecisionStatements(migration)
              : check.migration === "20261230000000_agreement_amendments"
                ? withoutAgreementAmendmentStatements(migration)
                : migration;
  assert.equal(result.stdout.replaceAll("\r\n", "\n").trim(), expected.replaceAll("\r\n", "\n").trim(), "Prepared migration differs: " + check.migration);
  console.log(check.migration + " matches its schema diff (offline; no database connection).");
}
