import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { Prisma as PrismaTypes } from "../../src/generated/prisma/client.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error("Agreement readiness database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement readiness test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client and application services only after the guard accepts the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const { getAgreementDraftReadiness } = await import("../../src/modules/agreement/service.ts");
const {
  agreementSubmissionRequestSchema,
  parseAgreementSubmissionRequest,
} = await import("../../src/modules/agreement/validation.ts");
const { RequestError } = await import("../../src/lib/request.ts");

const session = (
  id: string,
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});

const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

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

const foreignKeyFailure = (name: string) => (error: unknown) => {
  const cause = driverCause(error);
  return prismaCode(error) === "P2003" &&
    (cause?.originalCode === "23503" || cause?.originalCode === "23001") &&
    (constraintName(error) === name || driverText(error).includes(`foreign key constraint "${name}"`));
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

const userIds = [randomUUID(), randomUUID(), randomUUID()];
const businessIds: string[] = [];
const customerIds: string[] = [];
const measurementIds: string[] = [];
const orderIds: string[] = [];
const itemIds: string[] = [];
const assetIds: string[] = [];
const pointerIds: string[] = [];
const operationIds: string[] = [];

type ItemOverrides = Partial<
  Omit<PrismaTypes.ClothingItemUncheckedCreateInput, "id" | "orderId" | "customerId">
>;

try {
  for (const id of userIds) {
    await db.user.create({
      data: {
        id,
        name: "Synthetic agreement readiness user",
        email: id + "@example.invalid",
        emailVerified: true,
      },
    });
  }
  // userIds[2] deliberately remains without a business.
  const businessA = await db.business.create({
    data: {
      name: "Synthetic readiness studio A",
      contactEmail: userIds[0] + "@example.invalid",
      ownerId: userIds[0],
    },
  });
  const businessB = await db.business.create({
    data: {
      name: "Synthetic readiness studio B",
      contactEmail: userIds[1] + "@example.invalid",
      ownerId: userIds[1],
    },
  });
  businessIds.push(businessA.id, businessB.id);

  const customerA = await db.customer.create({
    data: { businessId: businessA.id, fullName: "Synthetic readiness customer A" },
  });
  const customerA2 = await db.customer.create({
    data: { businessId: businessA.id, fullName: "Synthetic readiness customer A2" },
  });
  const customerB = await db.customer.create({
    data: { businessId: businessB.id, fullName: "Synthetic readiness customer B" },
  });
  customerIds.push(customerA.id, customerA2.id, customerB.id);

  const createMeasurement = async (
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
  const measurementA = await createMeasurement(businessA.id, customerA.id, 1, "Chest");
  const measurementA2 = await createMeasurement(businessA.id, customerA2.id, 1, "Waist");
  const measurementEmpty = await db.measurementVersion.create({
    data: { businessId: businessA.id, customerId: customerA.id, version: 2, unit: "CENTIMETRES" },
  });
  measurementIds.push(measurementEmpty.id);
  const measurementB = await createMeasurement(businessB.id, customerB.id, 1, "Hips");

  const orderA = await db.order.create({
    data: { businessId: businessA.id, customerId: customerA.id },
  });
  const orderB = await db.order.create({
    data: { businessId: businessB.id, customerId: customerB.id },
  });
  orderIds.push(orderA.id, orderB.id);

  const createItem = async (orderId: string, customerId: string, overrides: ItemOverrides = {}) => {
    const item = await db.clothingItem.create({
      data: { orderId, customerId, description: "Synthetic readiness item", ...overrides },
    });
    itemIds.push(item.id);
    return item;
  };

  const itemReady = await createItem(orderA.id, customerA.id, {
    description: "Synthetic ready agreement draft",
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemMissing = await createItem(orderA.id, customerA.id, {
    description: "Synthetic incomplete agreement draft",
    price: null,
    deliveryDate: null,
    measurementVersionId: null,
    revision: 0,
  });
  const itemBlankDescription = await createItem(orderA.id, customerA.id, {
    description: "   ",
    price: new Prisma.Decimal("50.00"),
    deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  
  const itemNoFabric = await createItem(orderA.id, customerA.id, {
    description: "Synthetic draft without fabric",
    price: new Prisma.Decimal("75.00"),
    deliveryDate: new Date("2030-03-01T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemNoStyle = await createItem(orderA.id, customerA.id, {
    description: "Synthetic draft without style",
    price: new Prisma.Decimal("80.00"),
    deliveryDate: new Date("2030-03-02T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemStale = await createItem(orderA.id, customerA.id, {
    description: "Synthetic draft for stale revision",
    price: new Prisma.Decimal("85.00"),
    deliveryDate: new Date("2030-04-01T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemEmptyMeasurement = await createItem(orderA.id, customerA.id, {
    description: "Synthetic draft with an empty measurement version",
    price: new Prisma.Decimal("88.00"),
    deliveryDate: new Date("2030-04-02T00:00:00.000Z"),
    measurementVersionId: measurementEmpty.id,
    revision: 0,
  });
  const itemB = await createItem(orderB.id, customerB.id, {
    description: "Synthetic foreign agreement draft",
    price: new Prisma.Decimal("60.00"),
    deliveryDate: new Date("2030-05-01T00:00:00.000Z"),
    measurementVersionId: measurementB.id,
    revision: 0,
  });

  const createAsset = async (
    businessId: string,
    orderId: string,
    clothingItemId: string,
    kind: "FABRIC" | "STYLE",
  ) => {
    const suffix = randomUUID();
    const asset = await db.imageAsset.create({
      data: {
        businessId,
        orderId,
        clothingItemId,
        kind,
        providerEnvironment: "agreement-readiness-integration-test",
        originalProviderPublicId: `synthetic/readiness/${suffix}/original`,
        originalProviderVersion: 1,
        originalFormat: "jpeg",
        originalWidth: 40,
        originalHeight: 30,
        originalBytes: 1_200,
        originalSha256: "a".repeat(64),
        previewProviderPublicId: `synthetic/readiness/${suffix}/preview`,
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
  };

  const createPointer = async (
    businessId: string,
    orderId: string,
    clothingItemId: string,
    kind: "FABRIC" | "STYLE",
    assetId: string,
  ) => {
    const pointer = await db.clothingItemImage.create({
      data: { businessId, orderId, clothingItemId, kind, assetId },
    });
    pointerIds.push(pointer.id);
    return pointer;
  };

  const createOperation = async (
    businessId: string,
    orderId: string,
    clothingItemId: string,
    kind: "FABRIC" | "STYLE",
    state: "PENDING" | "FAILED" | "UPLOADED",
  ) => {
    const suffix = randomUUID();
    const operation = await db.imageUploadOperation.create({
      data: {
        id: randomUUID(),
        businessId,
        orderId,
        clothingItemId,
        kind,
        providerEnvironment: "agreement-readiness-integration-test",
        idempotencyKey: "operation-" + suffix,
        fingerprint: "c".repeat(64),
        expectedAssetId: null,
        state,
        rawSha256: "d".repeat(64),
        originalProviderPublicId: `synthetic/readiness-operation/${suffix}/original`,
        previewProviderPublicId: `synthetic/readiness-operation/${suffix}/preview`,
        originalFormat: "jpeg",
        originalWidth: 40,
        originalHeight: 30,
        originalBytes: 1_200,
        originalSha256: "e".repeat(64),
        previewFormat: "webp",
        previewWidth: 20,
        previewHeight: 15,
        previewBytes: 400,
        previewSha256: "f".repeat(64),
      },
    });
    operationIds.push(operation.id);
    return operation;
  };

  const fabricReady = await createAsset(businessA.id, orderA.id, itemReady.id, "FABRIC");
  const styleReady = await createAsset(businessA.id, orderA.id, itemReady.id, "STYLE");
  await createPointer(businessA.id, orderA.id, itemReady.id, "FABRIC", fabricReady.id);
  await createPointer(businessA.id, orderA.id, itemReady.id, "STYLE", styleReady.id);

  const styleNoFabric = await createAsset(businessA.id, orderA.id, itemNoFabric.id, "STYLE");
  await createPointer(businessA.id, orderA.id, itemNoFabric.id, "STYLE", styleNoFabric.id);

  const fabricNoStyle = await createAsset(businessA.id, orderA.id, itemNoStyle.id, "FABRIC");
  await createPointer(businessA.id, orderA.id, itemNoStyle.id, "FABRIC", fabricNoStyle.id);

  const fabricStale = await createAsset(businessA.id, orderA.id, itemStale.id, "FABRIC");
  const styleStale = await createAsset(businessA.id, orderA.id, itemStale.id, "STYLE");
  await createPointer(businessA.id, orderA.id, itemStale.id, "FABRIC", fabricStale.id);
  await createPointer(businessA.id, orderA.id, itemStale.id, "STYLE", styleStale.id);

  const fabricEmptyMeasurement = await createAsset(
    businessA.id,
    orderA.id,
    itemEmptyMeasurement.id,
    "FABRIC",
  );
  const styleEmptyMeasurement = await createAsset(
    businessA.id,
    orderA.id,
    itemEmptyMeasurement.id,
    "STYLE",
  );
  await createPointer(
    businessA.id,
    orderA.id,
    itemEmptyMeasurement.id,
    "FABRIC",
    fabricEmptyMeasurement.id,
  );
  await createPointer(
    businessA.id,
    orderA.id,
    itemEmptyMeasurement.id,
    "STYLE",
    styleEmptyMeasurement.id,
  );

  await createOperation(businessA.id, orderA.id, itemMissing.id, "FABRIC", "PENDING");
  await createOperation(businessA.id, orderA.id, itemMissing.id, "STYLE", "FAILED");

  stage = "ready draft returns satisfied requirements and current asset IDs";
  const ready = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemReady.id);
  assert.equal(ready.ready, true);
  assert.equal(ready.revision, 0);
  assert.equal(ready.fabricAssetId, fabricReady.id);
  assert.equal(ready.styleAssetId, styleReady.id);
  assert.deepEqual(ready.requirements, {
    description: "SATISFIED",
    measurementVersion: "SATISFIED",
    fabricImage: "SATISFIED",
    styleImage: "SATISFIED",
    price: "SATISFIED",
    deliveryDate: "SATISFIED",
  });

  stage = "individual missing and invalid requirements";
  const missing = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemMissing.id);
  assert.equal(missing.ready, false);
  assert.equal(missing.revision, 0);
  assert.equal(missing.fabricAssetId, null);
  assert.equal(missing.styleAssetId, null);
  assert.deepEqual(missing.requirements, {
    description: "SATISFIED",
    measurementVersion: "MISSING",
    fabricImage: "MISSING",
    styleImage: "MISSING",
    price: "MISSING",
    deliveryDate: "MISSING",
  });

  const noFabric = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemNoFabric.id);
  assert.equal(noFabric.ready, false);
  assert.equal(noFabric.requirements.fabricImage, "MISSING");
  assert.equal(noFabric.requirements.styleImage, "SATISFIED");
  assert.equal(noFabric.fabricAssetId, null);
  assert.equal(noFabric.styleAssetId, styleNoFabric.id);

  const noStyle = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemNoStyle.id);
  assert.equal(noStyle.ready, false);
  assert.equal(noStyle.requirements.fabricImage, "SATISFIED");
  assert.equal(noStyle.requirements.styleImage, "MISSING");
  assert.equal(noStyle.fabricAssetId, fabricNoStyle.id);
  assert.equal(noStyle.styleAssetId, null);

  const blankDescription = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemBlankDescription.id,
  );
  assert.equal(blankDescription.ready, false);
  assert.equal(blankDescription.requirements.description, "INVALID");

  const emptyMeasurement = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemEmptyMeasurement.id,
  );
  assert.equal(emptyMeasurement.ready, false);
  assert.equal(emptyMeasurement.requirements.measurementVersion, "INVALID");
  assert.equal(emptyMeasurement.requirements.description, "SATISFIED");
  assert.equal(emptyMeasurement.requirements.fabricImage, "SATISFIED");
  assert.equal(emptyMeasurement.requirements.styleImage, "SATISFIED");
  assert.equal(emptyMeasurement.requirements.price, "SATISFIED");
  assert.equal(emptyMeasurement.requirements.deliveryDate, "SATISFIED");

  await expectRejection(
    "zero price violates the clothing item price constraint",
    () => createItem(orderA.id, customerA.id, {
      description: "Synthetic invalid price",
      price: new Prisma.Decimal("0.00"),
      deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
      measurementVersionId: measurementA.id,
      revision: 0,
    }),
    (error) =>
      prismaCode(error) === "P2039" &&
      driverCause(error)?.originalCode === "23514" &&
      (
        constraintName(error) === "ClothingItem_price_check" ||
        driverText(error).includes('constraint "ClothingItem_price_check"')
      ),
  );

  stage = "incomplete uploads do not satisfy picture readiness";
  assert.equal(
    await db.imageUploadOperation.count({
      where: { clothingItemId: itemMissing.id, id: { in: operationIds } },
    }),
    2,
  );
  const missingWithOperations = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemMissing.id,
  );
  assert.equal(missingWithOperations.requirements.fabricImage, "MISSING");
  assert.equal(missingWithOperations.requirements.styleImage, "MISSING");
  assert.equal(missingWithOperations.fabricAssetId, null);
  assert.equal(missingWithOperations.styleAssetId, null);

  stage = "invalid references are rejected at the database boundary";
  await expectRejection(
    "current fabric pointer using another item's style asset",
    () => db.clothingItemImage.create({
      data: {
        businessId: businessA.id,
        orderId: orderA.id,
        clothingItemId: itemMissing.id,
        kind: "FABRIC",
        assetId: styleReady.id,
      },
    }),
    foreignKeyFailure("ClothingItemImage_assetId_clothingItemId_orderId_businessI_fkey"),
  );
  await expectRejection(
    "current pointer using an asset from another order",
    () => db.clothingItemImage.create({
      data: {
        businessId: businessB.id,
        orderId: orderB.id,
        clothingItemId: itemB.id,
        kind: "FABRIC",
        assetId: fabricReady.id,
      },
    }),
    foreignKeyFailure("ClothingItemImage_assetId_clothingItemId_orderId_businessI_fkey"),
  );
  await expectRejection(
    "measurement version belonging to another customer",
    () => db.clothingItem.update({
      where: { id: itemMissing.id },
      data: { measurementVersionId: measurementA2.id },
    }),
    foreignKeyFailure("ClothingItem_measurementVersionId_customerId_fkey"),
  );
  await expectRejection(
    "measurement version belonging to another business",
    () => db.clothingItem.update({
      where: { id: itemNoFabric.id },
      data: { measurementVersionId: measurementB.id },
    }),
    foreignKeyFailure("ClothingItem_measurementVersionId_customerId_fkey"),
  );
  const afterInvalidReferences = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemMissing.id,
  );
  assert.equal(afterInvalidReferences.requirements.measurementVersion, "MISSING");
  assert.equal(afterInvalidReferences.requirements.fabricImage, "MISSING");
  assert.equal(afterInvalidReferences.ready, false);
  const noFabricAfterInvalidReference = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemNoFabric.id,
  );
  assert.equal(noFabricAfterInvalidReference.requirements.measurementVersion, "SATISFIED");
  assert.equal(noFabricAfterInvalidReference.requirements.fabricImage, "MISSING");

  stage = "authorization boundaries";
  await assert.rejects(
    getAgreementDraftReadiness(db, null, orderA.id, itemReady.id),
    status(401),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0], "TAILOR", false), orderA.id, itemReady.id),
    status(403),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0], "CLIENT"), orderA.id, itemReady.id),
    status(403),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0], "NONE"), orderA.id, itemReady.id),
    status(403),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[2]), orderA.id, itemReady.id),
    status(409),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[1]), orderA.id, itemReady.id),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), orderB.id, itemB.id),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemB.id),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), "bad order id!", itemReady.id),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, "bad item id!"),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), randomUUID(), itemReady.id),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, randomUUID()),
    status(404),
  );

  stage = "stale revisions and current pointer replacement";
  const staleBefore = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemStale.id);
  assert.equal(staleBefore.ready, true);
  assert.equal(staleBefore.revision, 0);
  assert.equal(staleBefore.fabricAssetId, fabricStale.id);
  assert.equal(staleBefore.styleAssetId, styleStale.id);
  const staleRequest = parseAgreementSubmissionRequest({
    expectedRevision: staleBefore.revision,
    expectedFabricAssetId: staleBefore.fabricAssetId!,
    expectedStyleAssetId: staleBefore.styleAssetId!,
    idempotencyKey: "stale-" + randomUUID().replace(/-/g, ""),
  });

  const replacementFabric = await createAsset(businessA.id, orderA.id, itemStale.id, "FABRIC");
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemStale.id, kind: "FABRIC" } },
    data: { assetId: replacementFabric.id },
  });
  await db.clothingItem.update({
    where: { id: itemStale.id },
    data: { price: new Prisma.Decimal("90.00"), revision: { increment: 1 } },
  });
  const staleAfter = await getAgreementDraftReadiness(db, session(userIds[0]), orderA.id, itemStale.id);
  assert.equal(staleAfter.ready, true);
  assert.equal(staleAfter.revision, staleBefore.revision + 1);
  assert.equal(staleAfter.fabricAssetId, replacementFabric.id);
  assert.equal(staleAfter.styleAssetId, staleBefore.styleAssetId);
  assert.notEqual(staleAfter.revision, staleRequest.expectedRevision);
  assert.notEqual(staleAfter.fabricAssetId, staleRequest.expectedFabricAssetId);

  stage = "strict submission request validation";
  const valid = {
    expectedRevision: 1,
    expectedFabricAssetId: replacementFabric.id,
    expectedStyleAssetId: styleStale.id,
    idempotencyKey: "a".repeat(16),
  };
  assert.equal(agreementSubmissionRequestSchema.safeParse(valid).success, true);
  assert.deepEqual(parseAgreementSubmissionRequest(valid), valid);
  assert.equal(agreementSubmissionRequestSchema.safeParse({ ...valid, extra: true }).success, false);
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, description: "Injected term" }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedRevision: -1 }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedRevision: 2147483648 }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedRevision: 1.5 }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedFabricAssetId: "bad id" }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedStyleAssetId: "a".repeat(129) }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, idempotencyKey: "a".repeat(15) }).success,
    false,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, idempotencyKey: "a".repeat(129) }).success,
    false,
  );
  assert.throws(
    () => parseAgreementSubmissionRequest({ ...valid, extra: true }),
    status(400),
  );
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Agreement readiness integration check failed: " + detail);
} finally {
  try {
    await db.imageUploadOperation.deleteMany({ where: { id: { in: operationIds } } });
    await db.clothingItemImage.deleteMany({ where: { id: { in: pointerIds } } });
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
      "Agreement readiness fixture cleanup failed; review this test's synthetic fixtures. " +
      sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded agreement-readiness integration passed: ready and missing requirements, invalid stored values, committed current pictures versus incomplete uploads, exact-scope database rejections, tailor authorization, stale revisions, pointer replacement and strict submission request validation. Only synthetic fixtures were used.",
);
