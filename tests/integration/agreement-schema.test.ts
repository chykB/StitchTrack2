import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { Prisma as PrismaTypes } from "../../src/generated/prisma/client.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error("Agreement schema database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement schema test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client only after the database guard has accepted the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");

type DriverCause = {
  kind?: unknown;
  originalCode?: unknown;
  originalMessage?: unknown;
  message?: unknown;
  constraint?: unknown;
};

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function driverCause(error: unknown): DriverCause | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return undefined;
  const cause = (adapterError as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (cause as DriverCause) : undefined;
}

function driverText(error: unknown): string {
  const cause = driverCause(error);
  return [cause?.message, cause?.originalMessage]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
}

function constraintName(error: unknown): string | undefined {
  const constraint = driverCause(error)?.constraint;
  if (typeof constraint !== "object" || constraint === null) return undefined;
  const index = (constraint as { index?: unknown }).index;
  return typeof index === "string" ? index : undefined;
}

const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  (constraintName(error) === name || driverText(error).includes(`check constraint "${name}"`));

// Infinity and -Infinity exceed DECIMAL(12,2) before the CHECK runs. PostgreSQL
// rejects them with SQLSTATE 22003, which Prisma maps to P2020.
const numericOverflowFailure = (error: unknown) =>
  prismaCode(error) === "P2020" &&
  driverCause(error)?.originalCode === "22003" &&
  driverCause(error)?.kind === "ValueOutOfRange";

const uniqueFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2002" &&
  driverCause(error)?.originalCode === "23505" &&
  (constraintName(error) === name || driverText(error).includes(`unique constraint "${name}"`));

const foreignKeyFailure = (name: string) => (error: unknown) => {
  const cause = driverCause(error);
  return prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001") &&
    (constraintName(error) === name || driverText(error).includes(`foreign key constraint "${name}"`));
};

const foreignKeyCodeFailure = (error: unknown) => {
  const cause = driverCause(error);
  return prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001");
};

function sanitizedDiagnostic(label: string, error: unknown): string {
  const parts = [`stage="${stage}"`, `testCase="${label}"`];
  const code = prismaCode(error);
  if (code !== undefined) parts.push(`prismaCode=${code}`);
  const cause = driverCause(error);
  if (typeof cause?.originalCode === "string") parts.push(`sqlstate=${cause.originalCode}`);
  if (typeof cause?.kind === "string") parts.push(`driverKind=${cause.kind}`);
  const constraint = constraintName(error) ?? /constraint "([^"]+)"/.exec(driverText(error))?.[1];
  if (constraint !== undefined) parts.push(`constraint=${constraint}`);
  return parts.join(" ");
}

class SanitizedTestFailure extends Error {}

async function expectRejection(
  label: string,
  operation: () => Promise<unknown>,
  expected: (error: unknown) => boolean,
): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure("Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined));
}

let stage = "fixture creation";
let testCase = "fixture setup";
let failed = false;

const userIds = [randomUUID(), randomUUID()];
const businessIds: string[] = [];
const customerIds: string[] = [];
const measurementIds: string[] = [];
const orderIds: string[] = [];
const itemIds: string[] = [];
const assetIds: string[] = [];
const agreementIds: string[] = [];
const agreementImageIds: string[] = [];

let businessAId = "";
let businessBId = "";
let customerAId = "";
let customerA2Id = "";
let customerBId = "";
let versionA1Id = "";
let versionA1bId = "";
let versionA2Id = "";
let versionA3Id = "";
let versionBId = "";
let orderAId = "";
let orderBId = "";
let itemA1Id = "";
let itemA2Id = "";
let itemA3Id = "";
let itemB1Id = "";

function agreementData(
  overrides: Partial<PrismaTypes.AgreementVersionUncheckedCreateInput> = {},
): PrismaTypes.AgreementVersionUncheckedCreateInput {
  return {
    businessId: businessAId,
    customerId: customerAId,
    orderId: orderAId,
    clothingItemId: itemA1Id,
    version: 1,
    description: "Synthetic submitted agreement terms",
    notes: "Synthetic general notes.",
    fabricNotes: "Synthetic fabric notes.",
    styleNotes: "Synthetic style notes.",
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: versionA1Id,
    sourceRevision: 0,
    idempotencyKey: "submit-" + randomUUID(),
    requestFingerprint: "a".repeat(64),
    ...overrides,
  };
}

async function createAgreement(
  overrides: Partial<PrismaTypes.AgreementVersionUncheckedCreateInput> = {},
) {
  const agreement = await db.agreementVersion.create({ data: agreementData(overrides) });
  agreementIds.push(agreement.id);
  return agreement;
}

function imageData(
  agreement: { id: string; businessId: string; orderId: string; clothingItemId: string },
  asset: { id: string; kind: "FABRIC" | "STYLE" },
  overrides: Partial<PrismaTypes.AgreementVersionImageUncheckedCreateInput> = {},
): PrismaTypes.AgreementVersionImageUncheckedCreateInput {
  return {
    agreementVersionId: agreement.id,
    businessId: agreement.businessId,
    orderId: agreement.orderId,
    clothingItemId: agreement.clothingItemId,
    kind: asset.kind,
    assetId: asset.id,
    ...overrides,
  };
}

async function createImageReference(
  agreement: { id: string; businessId: string; orderId: string; clothingItemId: string },
  asset: { id: string; kind: "FABRIC" | "STYLE" },
) {
  const image = await db.agreementVersionImage.create({ data: imageData(agreement, asset) });
  agreementImageIds.push(image.id);
  return image;
}

async function createAsset(
  businessId: string,
  orderId: string,
  clothingItemId: string,
  kind: "FABRIC" | "STYLE",
) {
  const suffix = randomUUID();
  const asset = await db.imageAsset.create({
    data: {
      businessId,
      orderId,
      clothingItemId,
      kind,
      providerEnvironment: "agreement-integration-test",
      originalProviderPublicId: `synthetic/agreement/${suffix}/original`,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 1_200,
      originalSha256: "a".repeat(64),
      previewProviderPublicId: `synthetic/agreement/${suffix}/preview`,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: 400,
      previewSha256: "b".repeat(64),
    },
  });
  assetIds.push(asset.id);
  return asset;
}

try {
  for (const id of userIds) {
    await db.user.create({
      data: {
        id,
        name: "Synthetic agreement owner",
        email: id + "@example.invalid",
        emailVerified: true,
        termsVersion: "synthetic-terms-v1",
        termsAcceptedAt: new Date(),
      },
    });
  }
  const businessA = await db.business.create({
    data: { name: "Synthetic agreement studio A", contactEmail: userIds[0] + "@example.invalid", ownerId: userIds[0] },
  });
  const businessB = await db.business.create({
    data: { name: "Synthetic agreement studio B", contactEmail: userIds[1] + "@example.invalid", ownerId: userIds[1] },
  });
  businessAId = businessA.id;
  businessBId = businessB.id;
  businessIds.push(businessAId, businessBId);

  const customerA = await db.customer.create({ data: { businessId: businessAId, fullName: "Synthetic agreement customer A" } });
  const customerA2 = await db.customer.create({ data: { businessId: businessAId, fullName: "Synthetic agreement customer A2" } });
  const customerB = await db.customer.create({ data: { businessId: businessBId, fullName: "Synthetic agreement customer B" } });
  customerAId = customerA.id;
  customerA2Id = customerA2.id;
  customerBId = customerB.id;
  customerIds.push(customerAId, customerA2Id, customerBId);

  const createMeasurementVersion = async (
    businessId: string,
    customerId: string,
    version: number,
    entryName: string,
  ) => {
    const measurement = await db.measurementVersion.create({
      data: {
        businessId,
        customerId,
        version,
        unit: "CENTIMETRES",
        entries: { create: [{ name: entryName, value: "98.50", position: 0 }] },
      },
    });
    measurementIds.push(measurement.id);
    return measurement;
  };

  const versionA1 = await createMeasurementVersion(businessAId, customerAId, 1, "Chest");
  const versionA1b = await createMeasurementVersion(businessAId, customerAId, 2, "Chest");
  const versionA2 = await createMeasurementVersion(businessAId, customerA2Id, 1, "Waist");
  const versionB = await createMeasurementVersion(businessBId, customerBId, 1, "Hips");
  // A version with no entry rows lets the restrictive-deletion check isolate
  // the agreement foreign key from the separate MeasurementEntry restriction.
  const versionA3 = await db.measurementVersion.create({
    data: { businessId: businessAId, customerId: customerAId, version: 3, unit: "CENTIMETRES" },
  });
  measurementIds.push(versionA3.id);
  versionA1Id = versionA1.id;
  versionA1bId = versionA1b.id;
  versionA2Id = versionA2.id;
  versionA3Id = versionA3.id;
  versionBId = versionB.id;

  const orderA = await db.order.create({ data: { businessId: businessAId, customerId: customerAId } });
  const orderB = await db.order.create({ data: { businessId: businessBId, customerId: customerBId } });
  orderAId = orderA.id;
  orderBId = orderB.id;
  orderIds.push(orderAId, orderBId);

  const createItem = async (orderId: string, customerId: string, description: string) => {
    const item = await db.clothingItem.create({ data: { orderId, customerId, description } });
    itemIds.push(item.id);
    return item;
  };
  const itemA1 = await createItem(orderAId, customerAId, "Synthetic agreement clothing item A1");
  const itemA2 = await createItem(orderAId, customerAId, "Synthetic agreement clothing item A2");
  const itemA3 = await createItem(orderAId, customerAId, "Synthetic agreement clothing item A3");
  const itemB1 = await createItem(orderBId, customerBId, "Synthetic agreement clothing item B1");
  itemA1Id = itemA1.id;
  itemA2Id = itemA2.id;
  itemA3Id = itemA3.id;
  itemB1Id = itemB1.id;

  stage = "valid submitted agreement snapshot and exact persisted values";
  const key1 = "agreement-key-" + randomUUID();
  const fingerprint1 = "c".repeat(64);
  const agreement1 = await createAgreement({
    idempotencyKey: key1,
    requestFingerprint: fingerprint1,
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    sourceRevision: 0,
  });
  assert.equal(agreement1.businessId, businessAId);
  assert.equal(agreement1.customerId, customerAId);
  assert.equal(agreement1.orderId, orderAId);
  assert.equal(agreement1.clothingItemId, itemA1Id);
  assert.equal(agreement1.version, 1);
  assert.equal(agreement1.state, "SUBMITTED");
  assert.equal(agreement1.description, "Synthetic submitted agreement terms");
  assert.equal(agreement1.notes, "Synthetic general notes.");
  assert.equal(agreement1.fabricNotes, "Synthetic fabric notes.");
  assert.equal(agreement1.styleNotes, "Synthetic style notes.");
  assert.equal(agreement1.price.toFixed(2), "125.50");
  assert.equal(agreement1.deliveryDate.toISOString().slice(0, 10), "2030-01-15");
  assert.equal(agreement1.measurementVersionId, versionA1Id);
  assert.equal(agreement1.sourceRevision, 0);
  assert.equal(agreement1.idempotencyKey, key1);
  assert.equal(agreement1.requestFingerprint, fingerprint1);
  assert.ok(agreement1.submittedAt instanceof Date);

  const [storedAgreement] = await db.$queryRaw<Array<{
    price: string;
    priceType: string;
    deliveryDate: string;
    deliveryDateType: string;
    submittedAt: Date;
  }>>`
    SELECT
      "price"::text AS "price",
      pg_typeof("price")::text AS "priceType",
      "deliveryDate"::text AS "deliveryDate",
      pg_typeof("deliveryDate")::text AS "deliveryDateType",
      "submittedAt" AS "submittedAt"
    FROM "AgreementVersion"
    WHERE "id" = ${agreement1.id}
  `;
  assert.equal(storedAgreement.price, "125.50");
  assert.equal(storedAgreement.priceType, "numeric");
  assert.equal(storedAgreement.deliveryDate, "2030-01-15");
  assert.equal(storedAgreement.deliveryDateType, "date");
  assert.ok(storedAgreement.submittedAt instanceof Date);

  stage = "optional notes and per-item idempotency key scope";
  const agreement2 = await createAgreement({
    clothingItemId: itemA2Id,
    idempotencyKey: key1,
    requestFingerprint: "d".repeat(64),
    description: "Synthetic second item agreement",
    notes: null,
    fabricNotes: null,
    styleNotes: null,
    price: new Prisma.Decimal("0.10"),
    deliveryDate: new Date("2024-02-29T00:00:00.000Z"),
    measurementVersionId: versionA1Id,
    sourceRevision: 0,
  });
  assert.equal(agreement2.idempotencyKey, key1);
  assert.equal(agreement2.notes, null);
  assert.equal(agreement2.fabricNotes, null);
  assert.equal(agreement2.styleNotes, null);
  const [storedSecond] = await db.$queryRaw<Array<{ price: string; deliveryDate: string }>>`
    SELECT "price"::text AS "price", "deliveryDate"::text AS "deliveryDate"
    FROM "AgreementVersion"
    WHERE "id" = ${agreement2.id}
  `;
  assert.equal(storedSecond.price, "0.10");
  assert.equal(storedSecond.deliveryDate, "2024-02-29");
  assert.equal(await db.agreementVersion.count({ where: { idempotencyKey: key1 } }), 2);

  stage = "draft editing after submission and idempotent lookup";
  const updatedDraft = await db.clothingItem.update({
    where: { id: itemA1Id },
    data: {
      description: "Draft changed after submission",
      notes: "Changed draft notes",
      fabricNotes: "Changed draft fabric notes",
      styleNotes: "Changed draft style notes",
      price: new Prisma.Decimal("999.99"),
      deliveryDate: new Date("2031-12-31T00:00:00.000Z"),
      measurementVersionId: versionA1bId,
      revision: { increment: 1 },
    },
  });
  assert.equal(updatedDraft.description, "Draft changed after submission");
  assert.equal(updatedDraft.measurementVersionId, versionA1bId);
  assert.equal(updatedDraft.revision, 1);

  const retried = await db.agreementVersion.findUnique({
    where: { clothingItemId_idempotencyKey: { clothingItemId: itemA1Id, idempotencyKey: key1 } },
  });
  assert.ok(retried);
  assert.equal(retried.id, agreement1.id);
  assert.equal(retried.requestFingerprint, fingerprint1);
  assert.equal(retried.description, "Synthetic submitted agreement terms");
  assert.equal(retried.notes, "Synthetic general notes.");
  assert.equal(retried.price.toFixed(2), "125.50");
  assert.equal(retried.deliveryDate.toISOString().slice(0, 10), "2030-01-15");
  assert.equal(retried.measurementVersionId, versionA1Id);
  assert.equal(retried.sourceRevision, 0);
  const unchangedAgreement = await db.agreementVersion.findUniqueOrThrow({ where: { id: agreement1.id } });
  assert.equal(unchangedAgreement.description, "Synthetic submitted agreement terms");
  assert.equal(unchangedAgreement.requestFingerprint, fingerprint1);

  await expectRejection(
    "idempotency key reuse with a different request after the draft changed",
    () => db.agreementVersion.create({
      data: agreementData({
        version: 2,
        idempotencyKey: key1,
        requestFingerprint: "e".repeat(64),
        description: "Different request after draft change",
        price: new Prisma.Decimal("130.00"),
      }),
    }),
    uniqueFailure("AgreementVersion_clothingItemId_idempotencyKey_key"),
  );

  stage = "valid exact agreement image references";
  const assetFabricA1 = await createAsset(businessAId, orderAId, itemA1Id, "FABRIC");
  const assetStyleA1 = await createAsset(businessAId, orderAId, itemA1Id, "STYLE");
  const assetFabricA2 = await createAsset(businessAId, orderAId, itemA2Id, "FABRIC");
  const assetStyleA2 = await createAsset(businessAId, orderAId, itemA2Id, "STYLE");
  const assetFabricB1 = await createAsset(businessBId, orderBId, itemB1Id, "FABRIC");

  await createImageReference(agreement1, assetFabricA1);
  await createImageReference(agreement1, assetStyleA1);
  assert.equal(await db.agreementVersionImage.count({ where: { agreementVersionId: agreement1.id } }), 2);

  stage = "image ownership, asset-kind and agreement ownership constraints";
  await expectRejection(
    "image asset belonging to another clothing item",
    () => db.agreementVersionImage.create({
      data: imageData(agreement2, assetFabricA1),
    }),
    foreignKeyFailure("AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"),
  );
  await expectRejection(
    "image row kind differing from the referenced asset kind",
    () => db.agreementVersionImage.create({
      data: imageData(agreement2, assetFabricA2, { kind: "STYLE" }),
    }),
    foreignKeyFailure("AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"),
  );
  await expectRejection(
    "image asset belonging to another business, order and clothing item",
    () => db.agreementVersionImage.create({
      data: imageData(agreement2, assetFabricB1),
    }),
    foreignKeyFailure("AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"),
  );
  await expectRejection(
    "image row clothing item differing from its agreement version",
    () => db.agreementVersionImage.create({
      data: imageData(agreement2, assetStyleA1, {
        businessId: businessAId,
        orderId: orderAId,
        clothingItemId: itemA1Id,
        kind: "STYLE",
      }),
    }),
    foreignKeyFailure("AgreementVersionImage_agreementVersionId_clothingItemId_or_fkey"),
  );

  await createImageReference(agreement2, assetFabricA2);
  await createImageReference(agreement2, assetStyleA2);
  assert.equal(await db.agreementVersionImage.count({ where: { agreementVersionId: agreement2.id } }), 2);
  await expectRejection(
    "duplicate image kind for one agreement version",
    () => db.agreementVersionImage.create({
      data: imageData(agreement2, assetFabricA2),
    }),
    uniqueFailure("AgreementVersionImage_agreementVersionId_kind_key"),
  );

  stage = "agreement ownership composite foreign keys";
  await expectRejection(
    "agreement order belonging to another customer",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        customerId: customerA2Id,
        orderId: orderAId,
        businessId: businessAId,
        measurementVersionId: versionA2Id,
      }),
    }),
    foreignKeyFailure("AgreementVersion_orderId_customerId_businessId_fkey"),
  );
  await expectRejection(
    "agreement order belonging to another business",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        orderId: orderAId,
        businessId: businessBId,
      }),
    }),
    foreignKeyFailure("AgreementVersion_orderId_customerId_businessId_fkey"),
  );
  await expectRejection(
    "agreement clothing item belonging to another order",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemB1Id,
        orderId: orderAId,
        customerId: customerAId,
        businessId: businessAId,
        measurementVersionId: versionA1Id,
      }),
    }),
    foreignKeyFailure("AgreementVersion_clothingItemId_orderId_fkey"),
  );
  await expectRejection(
    "agreement measurement version belonging to another customer",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        measurementVersionId: versionA2Id,
      }),
    }),
    foreignKeyFailure("AgreementVersion_measurementVersionId_customerId_fkey"),
  );
  await expectRejection(
    "agreement measurement version belonging to another business",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        measurementVersionId: versionBId,
      }),
    }),
    foreignKeyFailure("AgreementVersion_measurementVersionId_customerId_fkey"),
  );
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemA3Id } }), 0);

  stage = "agreement value check constraints";
  const invalidAgreementValues: Array<[
    string,
    Partial<PrismaTypes.AgreementVersionUncheckedCreateInput>,
    string,
  ]> = [
    ["zero version", { version: 0 }, "AgreementVersion_version_check"],
    ["negative version", { version: -1 }, "AgreementVersion_version_check"],
    ["zero price", { price: new Prisma.Decimal("0") }, "AgreementVersion_price_check"],
    ["negative price", { price: new Prisma.Decimal("-0.01") }, "AgreementVersion_price_check"],
    ["NaN price", { price: new Prisma.Decimal("NaN") }, "AgreementVersion_price_check"],
    ["empty description", { description: "" }, "AgreementVersion_description_check"],
    ["whitespace-only description", { description: "   " }, "AgreementVersion_description_check"],
    ["negative source revision", { sourceRevision: -1 }, "AgreementVersion_source_revision_check"],
    ["empty idempotency key", { idempotencyKey: "" }, "AgreementVersion_idempotency_key_check"],
    ["whitespace-only idempotency key", { idempotencyKey: "   " }, "AgreementVersion_idempotency_key_check"],
    ["uppercase request fingerprint", { requestFingerprint: "A".repeat(64) }, "AgreementVersion_request_fingerprint_check"],
    ["short request fingerprint", { requestFingerprint: "abc" }, "AgreementVersion_request_fingerprint_check"],
  ];
  for (const [label, overrides, constraint] of invalidAgreementValues) {
    await expectRejection(
      label,
      () => db.agreementVersion.create({
        data: agreementData({ clothingItemId: itemA3Id, ...overrides }),
      }),
      checkFailure(constraint),
    );
  }
  for (const value of ["Infinity", "-Infinity"]) {
    await expectRejection(
      value + " price",
      () => db.agreementVersion.create({
        data: agreementData({
          clothingItemId: itemA3Id,
          price: new Prisma.Decimal(value),
        }),
      }),
      numericOverflowFailure,
    );
  }
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemA3Id } }), 0);

  stage = "version, idempotency and one-pending uniqueness";
  const pendingKey = "pending-" + randomUUID();
  const pending = await createAgreement({
    clothingItemId: itemA3Id,
    version: 1,
    idempotencyKey: pendingKey,
    requestFingerprint: "f".repeat(64),
    measurementVersionId: versionA3Id,
  });
  assert.equal(pending.state, "SUBMITTED");
  await expectRejection(
    "duplicate version number for one clothing item",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        version: 1,
        idempotencyKey: "duplicate-version-" + randomUUID(),
      }),
    }),
    uniqueFailure("AgreementVersion_clothingItemId_version_key"),
  );
  await expectRejection(
    "duplicate idempotency key for one clothing item",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        version: 2,
        idempotencyKey: pendingKey,
        requestFingerprint: "1".repeat(64),
      }),
    }),
    uniqueFailure("AgreementVersion_clothingItemId_idempotencyKey_key"),
  );
  await expectRejection(
    "second pending submitted version for one clothing item",
    () => db.agreementVersion.create({
      data: agreementData({
        clothingItemId: itemA3Id,
        version: 2,
        idempotencyKey: "second-pending-" + randomUUID(),
        requestFingerprint: "2".repeat(64),
      }),
    }),
    uniqueFailure("AgreementVersion_one_submitted_per_item_key"),
  );
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemA3Id } }), 1);

  stage = "restrictive deletion of submitted historical records";
  await expectRejection(
    "submitted agreement version with image references",
    () => db.agreementVersion.delete({ where: { id: agreement1.id } }),
    foreignKeyFailure("AgreementVersionImage_agreementVersionId_clothingItemId_or_fkey"),
  );
  await expectRejection(
    "image asset referenced by a submitted agreement",
    () => db.imageAsset.delete({ where: { id: assetFabricA1.id } }),
    foreignKeyFailure("AgreementVersionImage_assetId_clothingItemId_orderId_busin_fkey"),
  );
  await expectRejection(
    "measurement version referenced by a submitted agreement",
    () => db.measurementVersion.delete({ where: { id: versionA3Id } }),
    foreignKeyFailure("AgreementVersion_measurementVersionId_customerId_fkey"),
  );
  await expectRejection(
    "clothing item referenced by a submitted agreement",
    () => db.clothingItem.delete({ where: { id: itemA3Id } }),
    foreignKeyFailure("AgreementVersion_clothingItemId_orderId_fkey"),
  );
  await expectRejection(
    "order referenced by historical agreement items",
    () => db.order.delete({ where: { id: orderAId } }),
    foreignKeyCodeFailure,
  );

  assert.equal(await db.agreementVersion.count({ where: { id: agreement1.id } }), 1);
  assert.equal(await db.agreementVersionImage.count({ where: { agreementVersionId: agreement1.id } }), 2);
  assert.equal(await db.imageAsset.count({ where: { id: assetFabricA1.id } }), 1);
  assert.equal(await db.measurementVersion.count({ where: { id: versionA3Id } }), 1);
  assert.equal(await db.clothingItem.count({ where: { id: itemA3Id } }), 1);
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Agreement schema integration check failed: " + detail);
} finally {
  try {
    await db.agreementVersionImage.deleteMany({ where: { id: { in: agreementImageIds } } });
    await db.agreementVersion.deleteMany({ where: { id: { in: agreementIds } } });
    await db.imageAsset.deleteMany({ where: { id: { in: assetIds } } });
    await db.clothingItem.deleteMany({ where: { id: { in: itemIds } } });
    await db.order.deleteMany({ where: { id: { in: orderIds } } });
    await db.measurementEntry.deleteMany({ where: { versionId: { in: measurementIds } } });
    await db.measurementVersion.deleteMany({ where: { id: { in: measurementIds } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.business.deleteMany({ where: { id: { in: businessIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  } catch (error) {
    failed = true;
    console.error(
      "Agreement schema fixture cleanup failed; review this test's synthetic fixtures. " +
      sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded agreement-schema integration passed: immutable snapshots, draft edits after submission, idempotent retries and conflicts, composite ownership foreign keys, image kind constraints, versions, partial pending uniqueness, value checks and restrictive historical deletion. Only synthetic fixtures were used.",
);
