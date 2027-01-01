import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";

const sql = readFileSync(new URL("../../prisma/migrations/20261127000000_identity_business/migration.sql", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const table = (name: string) => {
  const result = sql.split('CREATE TABLE "' + name + '" (')[1]?.split("\n);")[0];
  assert.ok(result, name + " must exist in the prepared migration");
  return result;
};

test("the generated client contains the scoped authentication foundation and business model", () => {
  assert.deepEqual(Object.values(Prisma.ModelName).sort(), ["Account", "AgreementAmendment", "AgreementChangeRequest", "AgreementDecision", "AgreementVersion", "AgreementVersionImage", "Business", "ClientChallenge", "ClientInvitation", "ClientRelationship", "ClientTermsAcceptance", "ClothingItem", "ClothingItemImage", "Customer", "ImageAsset", "ImageUploadOperation", "MeasurementEntry", "MeasurementVersion", "Order", "RateLimit", "Session", "TailorEnrollment", "User", "Verification", "VerifiedEmail"]);
});

test("the migration preserves Better Auth core field names, types, and nullability", () => {
  const required: Record<string, Record<string, string>> = {
    User: { id: "TEXT", name: "TEXT", email: "TEXT", emailVerified: "BOOLEAN", createdAt: "TIMESTAMP(3)", updatedAt: "TIMESTAMP(3)" },
    Session: { id: "TEXT", token: "TEXT", userId: "TEXT", expiresAt: "TIMESTAMP(3)", createdAt: "TIMESTAMP(3)", updatedAt: "TIMESTAMP(3)" },
    Account: { id: "TEXT", accountId: "TEXT", providerId: "TEXT", userId: "TEXT", createdAt: "TIMESTAMP(3)", updatedAt: "TIMESTAMP(3)" },
    Verification: { id: "TEXT", identifier: "TEXT", value: "TEXT", expiresAt: "TIMESTAMP(3)", createdAt: "TIMESTAMP(3)", updatedAt: "TIMESTAMP(3)" },
  };
  for (const [name, fields] of Object.entries(required)) {
    for (const [field, type] of Object.entries(fields)) {
      assert.ok(table(name).split("\n").some((line) =>
        line.trim().startsWith('"' + field + '" ' + type + " NOT NULL")
      ), name + "." + field + " must have the adapter's required type");
    }
  }
  assert.match(table("Account"), /"password" TEXT,/);
  assert.match(sql, /CREATE UNIQUE INDEX "[^"]+" ON "User"\("email"\)/);
  assert.match(sql, /CREATE UNIQUE INDEX "[^"]+" ON "Session"\("token"\)/);
  assert.match(sql, /CREATE UNIQUE INDEX "[^"]+" ON "Account"\("providerId", "accountId"\)/);
});

test("every business requires one owner and owner deletion cannot cascade into business history", () => {
  assert.match(table("Business"), /"ownerId" TEXT NOT NULL/);
  assert.match(table("Business"), /"timezone" TEXT NOT NULL DEFAULT 'Africa\/Lagos'/);
  assert.match(sql, /ALTER TABLE "Business".+FOREIGN KEY \("ownerId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT/);
});
