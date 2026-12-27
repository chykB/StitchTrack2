import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  approvedAuthTarget,
  openApprovedAuthDatabase,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";
import type { Prisma as PrismaTypes } from "../../src/generated/prisma/client.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error(
      "Agreement submission database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.",
    );
    process.exit(1);
  }
})();
const db: ApprovedAuthDatabase = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Agreement submission test database identity or isolation could not be verified.");
  process.exit(1);
});

// Load the generated client and application services only after the guard accepts the target.
const { Prisma } = await import("../../src/generated/prisma/client.ts");
const {
  agreementSubmissionFingerprint,
  getAgreementDraftReadiness,
  submitAgreementVersion,
} = await import("../../src/modules/agreement/service.ts");
const { updateClothingItem } = await import("../../src/modules/order/service.ts");
const { RequestError } = await import("../../src/lib/request.ts");

type SubmittedAgreement = Awaited<ReturnType<typeof submitAgreementVersion>>;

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

type ItemOverrides = Partial<
  Omit<PrismaTypes.ClothingItemUncheckedCreateInput, "id" | "orderId" | "customerId">
>;

function submissionRequest(
  expectedRevision: number,
  expectedFabricAssetId: string,
  expectedStyleAssetId: string,
  idempotencyKey = "submission-" + randomUUID(),
) {
  return {
    expectedRevision,
    expectedFabricAssetId,
    expectedStyleAssetId,
    idempotencyKey,
  };
}

// Wraps the approved database so a failure is raised only after the agreement
// images have been written inside the interactive transaction. The real
// PostgreSQL transaction must roll back the version, images and draft state.
function databaseFailingAfterAgreementImages(
  database: ApprovedAuthDatabase,
  message: string,
): ApprovedAuthDatabase {
  const wrapTransactionClient = (transaction: object) =>
    new Proxy(transaction, {
      get(target, property, receiver) {
        if (property === "agreementVersionImage") {
          const delegate = Reflect.get(target, property, receiver) as object;
          return new Proxy(delegate, {
            get(delegateTarget, delegateProperty, delegateReceiver) {
              if (delegateProperty === "createMany") {
                const original = Reflect.get(
                  delegateTarget,
                  delegateProperty,
                  delegateReceiver,
                ) as (...args: unknown[]) => Promise<unknown>;
                return async (...args: unknown[]) => {
                  await original.apply(delegateTarget, args);
                  throw new Error(message);
                };
              }
              const value = Reflect.get(
                delegateTarget,
                delegateProperty,
                delegateReceiver,
              );
              return typeof value === "function" ? value.bind(delegateTarget) : value;
            },
          });
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        const runTransaction = database.$transaction.bind(database) as unknown as (
          callback: (transaction: object) => Promise<unknown>,
          options?: unknown,
        ) => Promise<unknown>;
        return (callback: (transaction: object) => Promise<unknown>, options?: unknown) =>
          runTransaction((transaction) => callback(wrapTransactionClient(transaction)), options);
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return proxy as unknown as ApprovedAuthDatabase;
}

async function waitForBlockedBackend() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const rows = await db.$queryRaw<Array<{ waiting: number }>>`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'`;
    if (Number(rows[0]?.waiting ?? 0) > 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for a synthetic lock wait.");
}

try {
  stage = "fixture creation";
  for (const id of userIds) {
    await db.user.create({
      data: {
        id,
        name: "Synthetic agreement submission user",
        email: id + "@example.invalid",
        emailVerified: true,
      },
    });
  }
  // userIds[2] deliberately remains without a business.
  const businessA = await db.business.create({
    data: {
      name: "Synthetic submission studio A",
      contactEmail: userIds[0] + "@example.invalid",
      ownerId: userIds[0],
    },
  });
  const businessB = await db.business.create({
    data: {
      name: "Synthetic submission studio B",
      contactEmail: userIds[1] + "@example.invalid",
      ownerId: userIds[1],
    },
  });
  businessIds.push(businessA.id, businessB.id);

  const customerA = await db.customer.create({
    data: { businessId: businessA.id, fullName: "Synthetic submission customer A" },
  });
  const customerB = await db.customer.create({
    data: { businessId: businessB.id, fullName: "Synthetic submission customer B" },
  });
  customerIds.push(customerA.id, customerB.id);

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
  const measurementA2 = await createMeasurement(businessA.id, customerA.id, 2, "Waist");
  const measurementEmpty = await db.measurementVersion.create({
    data: {
      businessId: businessA.id,
      customerId: customerA.id,
      version: 3,
      unit: "CENTIMETRES",
    },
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

  const createItem = async (
    orderId: string,
    customerId: string,
    description: string,
    overrides: ItemOverrides = {},
  ) => {
    const item = await db.clothingItem.create({
      data: { orderId, customerId, description, ...overrides },
    });
    itemIds.push(item.id);
    return item;
  };

  const itemBasic = await createItem(orderA.id, customerA.id, "Exact reviewed draft terms", {
    notes: "Exact general note.",
    fabricNotes: "Exact fabric note.",
    styleNotes: "Exact style note.",
    price: new Prisma.Decimal("1234.56"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 3,
  });
  const itemMissing = await createItem(orderA.id, customerA.id, "Missing required draft fields", {
    price: null,
    deliveryDate: null,
    measurementVersionId: null,
    revision: 0,
  });
  const itemEmptyMeasurement = await createItem(
    orderA.id,
    customerA.id,
    "Empty measurement version draft",
    {
      price: new Prisma.Decimal("88.00"),
      deliveryDate: new Date("2030-04-02T00:00:00.000Z"),
      measurementVersionId: measurementEmpty.id,
      revision: 0,
    },
  );
  const itemBlankDescription = await createItem(orderA.id, customerA.id, "   ", {
    price: new Prisma.Decimal("89.00"),
    deliveryDate: new Date("2030-04-03T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemLongNotes = await createItem(orderA.id, customerA.id, "Over-limit notes draft", {
    notes: "n".repeat(2001),
    price: new Prisma.Decimal("90.00"),
    deliveryDate: new Date("2030-04-04T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemValidation = await createItem(
    orderA.id,
    customerA.id,
    "Synthetic validation agreement draft",
    {
      price: new Prisma.Decimal("80.00"),
      deliveryDate: new Date("2030-02-04T00:00:00.000Z"),
      measurementVersionId: measurementA.id,
      revision: 2,
    },
  );
  const itemConcurrentDuplicate = await createItem(
    orderA.id,
    customerA.id,
    "Synthetic concurrent duplicate draft",
    {
      price: new Prisma.Decimal("50.00"),
      deliveryDate: new Date("2030-02-01T00:00:00.000Z"),
      measurementVersionId: measurementA.id,
      revision: 1,
    },
  );
  const itemConcurrentCompeting = await createItem(
    orderA.id,
    customerA.id,
    "Synthetic concurrent competing draft",
    {
      price: new Prisma.Decimal("60.00"),
      deliveryDate: new Date("2030-02-02T00:00:00.000Z"),
      measurementVersionId: measurementA.id,
      revision: 1,
    },
  );
  const itemRollback = await createItem(orderA.id, customerA.id, "Synthetic rollback agreement draft", {
    price: new Prisma.Decimal("70.00"),
    deliveryDate: new Date("2030-02-03T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 1,
  });
  const itemRaceEdit = await createItem(orderA.id, customerA.id, "Synthetic race edit draft", {
    price: new Prisma.Decimal("90.00"),
    deliveryDate: new Date("2030-02-05T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemRaceImage = await createItem(orderA.id, customerA.id, "Synthetic race image draft", {
    price: new Prisma.Decimal("91.00"),
    deliveryDate: new Date("2030-02-06T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const itemB = await createItem(orderB.id, customerB.id, "Synthetic foreign agreement draft", {
    price: new Prisma.Decimal("60.00"),
    deliveryDate: new Date("2030-03-01T00:00:00.000Z"),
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
        providerEnvironment: "agreement-submission-integration-test",
        originalProviderPublicId: `synthetic/submission/${suffix}/original`,
        originalProviderVersion: 1,
        originalFormat: "jpeg",
        originalWidth: 40,
        originalHeight: 30,
        originalBytes: 1_200,
        originalSha256: "a".repeat(64),
        previewProviderPublicId: `synthetic/submission/${suffix}/preview`,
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

  const givePictures = async (
    businessId: string,
    orderId: string,
    clothingItemId: string,
  ) => {
    const fabric = await createAsset(businessId, orderId, clothingItemId, "FABRIC");
    const style = await createAsset(businessId, orderId, clothingItemId, "STYLE");
    await createPointer(businessId, orderId, clothingItemId, "FABRIC", fabric.id);
    await createPointer(businessId, orderId, clothingItemId, "STYLE", style.id);
    return { fabric, style };
  };

  const basicPictures = await givePictures(businessA.id, orderA.id, itemBasic.id);
  const emptyMeasurementPictures = await givePictures(
    businessA.id,
    orderA.id,
    itemEmptyMeasurement.id,
  );
  const blankDescriptionPictures = await givePictures(
    businessA.id,
    orderA.id,
    itemBlankDescription.id,
  );
  const longNotesPictures = await givePictures(businessA.id, orderA.id, itemLongNotes.id);
  const validationPictures = await givePictures(businessA.id, orderA.id, itemValidation.id);
  const duplicatePictures = await givePictures(
    businessA.id,
    orderA.id,
    itemConcurrentDuplicate.id,
  );
  const competingPictures = await givePictures(
    businessA.id,
    orderA.id,
    itemConcurrentCompeting.id,
  );
  const rollbackPictures = await givePictures(businessA.id, orderA.id, itemRollback.id);
  const raceEditPictures = await givePictures(businessA.id, orderA.id, itemRaceEdit.id);
  const raceImagePictures = await givePictures(businessA.id, orderA.id, itemRaceImage.id);
  await givePictures(businessB.id, orderB.id, itemB.id);

  const itemNoStyle = await createItem(orderA.id, customerA.id, "Draft without style picture", {
    price: new Prisma.Decimal("81.00"),
    deliveryDate: new Date("2030-02-07T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const noStyleFabricPointer = await createAsset(
    businessA.id,
    orderA.id,
    itemNoStyle.id,
    "FABRIC",
  );
  await createPointer(businessA.id, orderA.id, itemNoStyle.id, "FABRIC", noStyleFabricPointer.id);

  const itemNoFabric = await createItem(orderA.id, customerA.id, "Draft without fabric picture", {
    price: new Prisma.Decimal("82.00"),
    deliveryDate: new Date("2030-02-08T00:00:00.000Z"),
    measurementVersionId: measurementA.id,
    revision: 0,
  });
  const noFabricStylePointer = await createAsset(
    businessA.id,
    orderA.id,
    itemNoFabric.id,
    "STYLE",
  );
  await createPointer(businessA.id, orderA.id, itemNoFabric.id, "STYLE", noFabricStylePointer.id);

  // A ready item used only for strict request validation and conflict checks.
  stage = "authorization boundaries are enforced before any agreement write";
  const authRequest = submissionRequest(
    itemBasic.revision,
    basicPictures.fabric.id,
    basicPictures.style.id,
  );
  const authorizationCases: Array<
    [string, VerifiedSessionInput, string, string, number]
  > = [
    ["anonymous", null, orderA.id, itemBasic.id, 401],
    ["unverified tailor", session(userIds[0], "TAILOR", false), orderA.id, itemBasic.id, 403],
    ["client capability", session(userIds[0], "CLIENT"), orderA.id, itemBasic.id, 403],
    ["no capability", session(userIds[0], "NONE"), orderA.id, itemBasic.id, 403],
    ["tailor without a business", session(userIds[2]), orderA.id, itemBasic.id, 409],
    ["another business's order", session(userIds[1]), orderA.id, itemBasic.id, 404],
    ["another business's order and item", session(userIds[0]), orderB.id, itemB.id, 404],
    ["another order's item", session(userIds[0]), orderA.id, itemB.id, 404],
    ["invalid order identifier", session(userIds[0]), "bad order id!", itemBasic.id, 404],
    ["invalid item identifier", session(userIds[0]), orderA.id, "bad item id!", 404],
    ["unknown order", session(userIds[0]), randomUUID(), itemBasic.id, 404],
    ["unknown item", session(userIds[0]), orderA.id, randomUUID(), 404],
  ];
  for (const [label, authSession, orderId, itemId, expected] of authorizationCases) {
    testCase = label;
    await assert.rejects(
      submitAgreementVersion(db, authSession, orderId, itemId, authRequest),
      status(expected),
      label,
    );
  }
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemBasic.id } }), 0);
  assert.equal(await db.agreementVersionImage.count({ where: { clothingItemId: itemBasic.id } }), 0);
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemB.id } }), 0);
  assert.equal(await db.agreementVersionImage.count({ where: { clothingItemId: itemB.id } }), 0);

  stage = "strict submission requests reject extra or malformed fields before persistence";
  const validationRequest = submissionRequest(
    itemValidation.revision,
    validationPictures.fabric.id,
    validationPictures.style.id,
  );
  for (const [label, invalid] of [
    ["extra field", { ...validationRequest, description: "Injected term" }],
    ["negative revision", { ...validationRequest, expectedRevision: -1 }],
    ["malformed asset identifier", { ...validationRequest, expectedFabricAssetId: "bad id" }],
    ["short idempotency key", { ...validationRequest, idempotencyKey: "short" }],
  ] as const) {
    testCase = label;
    await assert.rejects(
      submitAgreementVersion(db, session(userIds[0]), orderA.id, itemValidation.id, invalid),
      status(400),
      label,
    );
  }
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemValidation.id } }), 0);

  stage = "stale revisions and mismatched expected pictures are conflicts";
  const conflictRequests = [
    ["stale revision", submissionRequest(1, validationPictures.fabric.id, validationPictures.style.id)],
    ["wrong fabric asset", submissionRequest(2, "other-fabric-asset", validationPictures.style.id)],
    ["wrong style asset", submissionRequest(2, validationPictures.fabric.id, "other-style-asset")],
  ] as const;
  for (const [label, conflictRequest] of conflictRequests) {
    testCase = label;
    await assert.rejects(
      submitAgreementVersion(
        db,
        session(userIds[0]),
        orderA.id,
        itemValidation.id,
        conflictRequest,
      ),
      status(409),
      label,
    );
  }
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemValidation.id } }), 0);
  assert.equal(
    await db.agreementVersionImage.count({ where: { clothingItemId: itemValidation.id } }),
    0,
  );

  stage = "current draft requirements are revalidated under the lock";
  const draftRejections: Array<{ label: string; itemId: string; request: ReturnType<typeof submissionRequest> }> = [
    {
      label: "missing price, date, measurement and pictures",
      itemId: itemMissing.id,
      request: submissionRequest(0, "missing-fabric-asset", "missing-style-asset"),
    },
    {
      label: "empty measurement version",
      itemId: itemEmptyMeasurement.id,
      request: submissionRequest(
        0,
        emptyMeasurementPictures.fabric.id,
        emptyMeasurementPictures.style.id,
      ),
    },
    {
      label: "blank stored description",
      itemId: itemBlankDescription.id,
      request: submissionRequest(
        0,
        blankDescriptionPictures.fabric.id,
        blankDescriptionPictures.style.id,
      ),
    },
    {
      label: "over-limit general notes",
      itemId: itemLongNotes.id,
      request: submissionRequest(0, longNotesPictures.fabric.id, longNotesPictures.style.id),
    },
    {
      label: "missing style picture",
      itemId: itemNoStyle.id,
      request: submissionRequest(0, noStyleFabricPointer.id, "missing-style-asset"),
    },
    {
      label: "missing fabric picture",
      itemId: itemNoFabric.id,
      request: submissionRequest(0, "missing-fabric-asset", noFabricStylePointer.id),
    },
  ];
  for (const rejection of draftRejections) {
    testCase = rejection.label;
    await assert.rejects(
      submitAgreementVersion(
        db,
        session(userIds[0]),
        orderA.id,
        rejection.itemId,
        rejection.request,
      ),
      status(409),
      rejection.label,
    );
    assert.equal(
      await db.agreementVersion.count({ where: { clothingItemId: rejection.itemId } }),
      0,
      rejection.label,
    );
    assert.equal(
      await db.agreementVersionImage.count({ where: { clothingItemId: rejection.itemId } }),
      0,
      rejection.label,
    );
  }
  testCase = "over-limit fabric notes";
  await assert.rejects(
    () => db.clothingItem.update({
      where: { id: itemLongNotes.id },
      data: {
        notes: null,
        fabricNotes: "f".repeat(1001),
        styleNotes: null,
      },
    }),
    (error: unknown) =>
      prismaCode(error) === "P2039" &&
      driverCause(error)?.originalCode === "23514" &&
      (
        constraintName(error) === "ClothingItem_fabric_notes_length_check" ||
        driverText(error).includes('constraint "ClothingItem_fabric_notes_length_check"')
      ),
    "over-limit fabric notes must be rejected by PostgreSQL",
  );

  testCase = "over-limit style notes";
  await assert.rejects(
    () => db.clothingItem.update({
      where: { id: itemLongNotes.id },
      data: {
        notes: null,
        fabricNotes: null,
        styleNotes: "s".repeat(1001),
      },
    }),
    (error: unknown) =>
      prismaCode(error) === "P2039" &&
      driverCause(error)?.originalCode === "23514" &&
      (
        constraintName(error) === "ClothingItem_style_notes_length_check" ||
        driverText(error).includes('constraint "ClothingItem_style_notes_length_check"')
      ),
    "over-limit style notes must be rejected by PostgreSQL",
  );
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemLongNotes.id } }), 0);
  assert.equal(
    await db.agreementVersionImage.count({ where: { clothingItemId: itemLongNotes.id } }),
    0,
  );

  stage = "successful submission snapshots exact historical terms and both image references";
  const basicKey = "basic-" + randomUUID();
  const basicRequest = submissionRequest(
    itemBasic.revision,
    basicPictures.fabric.id,
    basicPictures.style.id,
    basicKey,
  );
  const basicAgreement = await submitAgreementVersion(
    db,
    session(userIds[0]),
    orderA.id,
    itemBasic.id,
    basicRequest,
  );
  const expectedBasicFingerprint = agreementSubmissionFingerprint({
    businessId: businessA.id,
    orderId: orderA.id,
    clothingItemId: itemBasic.id,
    expectedRevision: basicRequest.expectedRevision,
    expectedFabricAssetId: basicRequest.expectedFabricAssetId,
    expectedStyleAssetId: basicRequest.expectedStyleAssetId,
    idempotencyKey: basicRequest.idempotencyKey,
  });
  assert.equal(basicAgreement.businessId, businessA.id);
  assert.equal(basicAgreement.customerId, customerA.id);
  assert.equal(basicAgreement.orderId, orderA.id);
  assert.equal(basicAgreement.clothingItemId, itemBasic.id);
  assert.equal(basicAgreement.version, 1);
  assert.equal(basicAgreement.state, "SUBMITTED");
  assert.equal(basicAgreement.description, "Exact reviewed draft terms");
  assert.equal(basicAgreement.notes, "Exact general note.");
  assert.equal(basicAgreement.fabricNotes, "Exact fabric note.");
  assert.equal(basicAgreement.styleNotes, "Exact style note.");
  assert.equal(basicAgreement.price.toFixed(2), "1234.56");
  assert.equal(basicAgreement.deliveryDate.toISOString().slice(0, 10), "2030-01-15");
  assert.equal(basicAgreement.measurementVersionId, measurementA.id);
  assert.equal(basicAgreement.sourceRevision, 3);
  assert.equal(basicAgreement.idempotencyKey, basicKey);
  assert.equal(basicAgreement.requestFingerprint, expectedBasicFingerprint);
  assert.ok(basicAgreement.submittedAt instanceof Date);

  const basicImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: basicAgreement.id },
    orderBy: { kind: "asc" },
  });
  assert.deepEqual(
    basicImages.map((image) => ({
      businessId: image.businessId,
      orderId: image.orderId,
      clothingItemId: image.clothingItemId,
      kind: image.kind,
      assetId: image.assetId,
    })),
    [
      {
        businessId: businessA.id,
        orderId: orderA.id,
        clothingItemId: itemBasic.id,
        kind: "FABRIC",
        assetId: basicPictures.fabric.id,
      },
      {
        businessId: businessA.id,
        orderId: orderA.id,
        clothingItemId: itemBasic.id,
        kind: "STYLE",
        assetId: basicPictures.style.id,
      },
    ],
  );
  const [storedBasic] = await db.$queryRaw<Array<{ price: string; deliveryDate: string }>>`
    SELECT "price"::text AS "price", "deliveryDate"::text AS "deliveryDate"
    FROM "AgreementVersion"
    WHERE "id" = ${basicAgreement.id}
  `;
  assert.equal(storedBasic.price, "1234.56");
  assert.equal(storedBasic.deliveryDate, "2030-01-15");

  stage = "historical snapshot remains unchanged after draft edits, pointer replacement and identical retries";
  const replacementFabric = await createAsset(
    businessA.id,
    orderA.id,
    itemBasic.id,
    "FABRIC",
  );
  const replacementStyle = await createAsset(businessA.id, orderA.id, itemBasic.id, "STYLE");
  const editedDraft = await updateClothingItem(
    db,
    session(userIds[0]),
    orderA.id,
    itemBasic.id,
    {
      revision: 3,
      description: "Edited draft after submission",
      notes: "Edited general note.",
      fabricNotes: "Edited fabric note.",
      styleNotes: "Edited style note.",
      price: "999.99",
      deliveryDate: "2031-02-01",
      measurementVersionId: measurementA2.id,
    },
  );
  assert.equal(editedDraft.revision, 4);
  assert.equal(editedDraft.description, "Edited draft after submission");
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemBasic.id, kind: "FABRIC" } },
    data: { assetId: replacementFabric.id },
  });
  await db.clothingItemImage.update({
    where: { clothingItemId_kind: { clothingItemId: itemBasic.id, kind: "STYLE" } },
    data: { assetId: replacementStyle.id },
  });

  const persistedBasic = await db.agreementVersion.findUniqueOrThrow({
    where: { id: basicAgreement.id },
  });
  assert.equal(persistedBasic.description, "Exact reviewed draft terms");
  assert.equal(persistedBasic.notes, "Exact general note.");
  assert.equal(persistedBasic.fabricNotes, "Exact fabric note.");
  assert.equal(persistedBasic.styleNotes, "Exact style note.");
  assert.equal(persistedBasic.price.toFixed(2), "1234.56");
  assert.equal(persistedBasic.deliveryDate.toISOString().slice(0, 10), "2030-01-15");
  assert.equal(persistedBasic.measurementVersionId, measurementA.id);
  assert.equal(persistedBasic.sourceRevision, 3);
  assert.equal(persistedBasic.requestFingerprint, expectedBasicFingerprint);
  const persistedBasicImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: basicAgreement.id },
    orderBy: { kind: "asc" },
  });
  assert.deepEqual(
    persistedBasicImages.map((image) => ({ kind: image.kind, assetId: image.assetId })),
    [
      { kind: "FABRIC", assetId: basicPictures.fabric.id },
      { kind: "STYLE", assetId: basicPictures.style.id },
    ],
  );
  const currentPointers = await db.clothingItemImage.findMany({
    where: { clothingItemId: itemBasic.id },
    orderBy: { kind: "asc" },
  });
  assert.deepEqual(
    currentPointers.map((pointer) => ({ kind: pointer.kind, assetId: pointer.assetId })),
    [
      { kind: "FABRIC", assetId: replacementFabric.id },
      { kind: "STYLE", assetId: replacementStyle.id },
    ],
  );
  const editedReadiness = await getAgreementDraftReadiness(
    db,
    session(userIds[0]),
    orderA.id,
    itemBasic.id,
  );
  assert.equal(editedReadiness.ready, true);
  assert.equal(editedReadiness.revision, 4);
  assert.equal(editedReadiness.fabricAssetId, replacementFabric.id);
  assert.equal(editedReadiness.styleAssetId, replacementStyle.id);

  const basicRetry = await submitAgreementVersion(
    db,
    session(userIds[0]),
    orderA.id,
    itemBasic.id,
    basicRequest,
  );
  assert.equal(basicRetry.id, basicAgreement.id);
  assert.equal(basicRetry.version, 1);
  assert.equal(basicRetry.description, "Exact reviewed draft terms");
  assert.equal(basicRetry.price.toFixed(2), "1234.56");
  assert.equal(basicRetry.deliveryDate.toISOString().slice(0, 10), "2030-01-15");
  assert.equal(basicRetry.measurementVersionId, measurementA.id);
  assert.equal(basicRetry.sourceRevision, 3);
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemBasic.id } }), 1);
  assert.equal(await db.agreementVersionImage.count({ where: { clothingItemId: itemBasic.id } }), 2);

  for (const conflictRetry of [
    { ...basicRequest, expectedRevision: 4 },
    { ...basicRequest, expectedFabricAssetId: replacementFabric.id },
    { ...basicRequest, expectedStyleAssetId: replacementStyle.id },
  ]) {
    await assert.rejects(
      submitAgreementVersion(db, session(userIds[0]), orderA.id, itemBasic.id, conflictRetry),
      status(409),
    );
  }
  await assert.rejects(
    submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemBasic.id,
      submissionRequest(4, replacementFabric.id, replacementStyle.id),
    ),
    status(409),
  );
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemBasic.id } }), 1);
  assert.equal(await db.agreementVersionImage.count({ where: { clothingItemId: itemBasic.id } }), 2);
  assert.equal(
    (await db.agreementVersion.findUniqueOrThrow({ where: { id: basicAgreement.id } })).description,
    "Exact reviewed draft terms",
  );

  stage = "concurrent identical submissions return one original version";
  const duplicateKey = "duplicate-" + randomUUID();
  const duplicateRequest = submissionRequest(
    itemConcurrentDuplicate.revision,
    duplicatePictures.fabric.id,
    duplicatePictures.style.id,
    duplicateKey,
  );
  const [firstDuplicate, secondDuplicate] = await Promise.all([
    submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemConcurrentDuplicate.id,
      duplicateRequest,
    ),
    submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemConcurrentDuplicate.id,
      duplicateRequest,
    ),
  ]);
  assert.equal(firstDuplicate.id, secondDuplicate.id);
  assert.equal(firstDuplicate.version, 1);
  assert.equal(firstDuplicate.idempotencyKey, duplicateKey);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemConcurrentDuplicate.id } }),
    1,
  );
  const duplicateImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: firstDuplicate.id },
  });
  assert.equal(duplicateImages.length, 2);
  assert.deepEqual(duplicateImages.map((image) => image.kind).sort(), ["FABRIC", "STYLE"]);

  stage = "concurrent competing submissions allow only one submitted version";
  const competingSettled = await Promise.allSettled([
    submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemConcurrentCompeting.id,
      submissionRequest(
        itemConcurrentCompeting.revision,
        competingPictures.fabric.id,
        competingPictures.style.id,
      ),
    ),
    submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemConcurrentCompeting.id,
      submissionRequest(
        itemConcurrentCompeting.revision,
        competingPictures.fabric.id,
        competingPictures.style.id,
      ),
    ),
  ]);
  const competingFulfilled = competingSettled.filter(
    (result): result is PromiseFulfilledResult<SubmittedAgreement> => result.status === "fulfilled",
  );
  const competingRejected = competingSettled.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(competingFulfilled.length, 1);
  assert.equal(competingRejected.length, 1);
  assert.equal(status(409)(competingRejected[0].reason), true);
  const competingWinner = competingFulfilled[0].value;
  assert.equal(competingWinner.version, 1);
  assert.equal(
    await db.agreementVersion.count({ where: { clothingItemId: itemConcurrentCompeting.id } }),
    1,
  );
  const competingImages = await db.agreementVersionImage.findMany({
    where: { agreementVersionId: competingWinner.id },
  });
  assert.equal(competingImages.length, 2);
  assert.deepEqual(competingImages.map((image) => image.kind).sort(), ["FABRIC", "STYLE"]);

  stage = "transaction failure after image persistence rolls back all writes and allows retry";
  const rollbackFailingDb = databaseFailingAfterAgreementImages(
    db,
    "Synthetic rollback failure after agreement images",
  );
  const rollbackKey = "rollback-" + randomUUID();
  const rollbackRequest = submissionRequest(
    itemRollback.revision,
    rollbackPictures.fabric.id,
    rollbackPictures.style.id,
    rollbackKey,
  );
  await assert.rejects(
    submitAgreementVersion(
      rollbackFailingDb,
      session(userIds[0]),
      orderA.id,
      itemRollback.id,
      rollbackRequest,
    ),
    /Synthetic rollback failure after agreement images/,
  );
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemRollback.id } }), 0);
  assert.equal(
    await db.agreementVersionImage.count({ where: { clothingItemId: itemRollback.id } }),
    0,
  );
  const rollbackItemAfterFailure = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemRollback.id },
  });
  assert.equal(rollbackItemAfterFailure.revision, 1);
  assert.equal(rollbackItemAfterFailure.description, "Synthetic rollback agreement draft");
  assert.equal(rollbackItemAfterFailure.price?.toFixed(2), "70.00");
  const rollbackAgreement = await submitAgreementVersion(
    db,
    session(userIds[0]),
    orderA.id,
    itemRollback.id,
    rollbackRequest,
  );
  assert.equal(rollbackAgreement.version, 1);
  assert.equal(rollbackAgreement.idempotencyKey, rollbackKey);
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemRollback.id } }), 1);
  assert.equal(
    await db.agreementVersionImage.count({ where: { agreementVersionId: rollbackAgreement.id } }),
    2,
  );

  stage = "submission waits on the clothing-item lock and rejects a stale revision after a concurrent draft edit";
  let releaseEditHold = () => {};
  const editHoldDone = new Promise<void>((resolve) => {
    releaseEditHold = resolve;
  });
  let markEditLocked = () => {};
  const editLocked = new Promise<void>((resolve) => {
    markEditLocked = resolve;
  });
  const holdingEdit = db.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItem"
        WHERE "id" = ${itemRaceEdit.id} AND "orderId" = ${orderA.id}
        FOR UPDATE`;
      assert.equal(rows[0]?.id, itemRaceEdit.id);
      markEditLocked();
      await editHoldDone;
      await transaction.clothingItem.update({
        where: { id: itemRaceEdit.id },
        data: {
          description: "Edited while submission waited",
          price: new Prisma.Decimal("321.00"),
          revision: { increment: 1 },
        },
      });
    },
    { timeout: 15_000 },
  );
  let editWaiting: ReturnType<typeof submitAgreementVersion> | undefined;
  try {
    await editLocked;
    editWaiting = submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemRaceEdit.id,
      submissionRequest(0, raceEditPictures.fabric.id, raceEditPictures.style.id),
    );
    await waitForBlockedBackend();
  } catch (error) {
    releaseEditHold();
    await holdingEdit.catch(() => {});
    await editWaiting?.catch(() => {});
    throw error;
  }
  releaseEditHold();
  await holdingEdit;
  await assert.rejects(editWaiting!, status(409));
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemRaceEdit.id } }), 0);
  const editedDuringLock = await db.clothingItem.findUniqueOrThrow({
    where: { id: itemRaceEdit.id },
  });
  assert.equal(editedDuringLock.revision, 1);
  assert.equal(editedDuringLock.description, "Edited while submission waited");

  stage = "submission waits on the clothing-item lock and rejects replaced current pictures";
  const raceReplacementFabric = await createAsset(
    businessA.id,
    orderA.id,
    itemRaceImage.id,
    "FABRIC",
  );
  let releaseImageHold = () => {};
  const imageHoldDone = new Promise<void>((resolve) => {
    releaseImageHold = resolve;
  });
  let markImageLocked = () => {};
  const imageLocked = new Promise<void>((resolve) => {
    markImageLocked = resolve;
  });
  const holdingImage = db.$transaction(
    async (transaction) => {
      const rows = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItem"
        WHERE "id" = ${itemRaceImage.id} AND "orderId" = ${orderA.id}
        FOR UPDATE`;
      assert.equal(rows[0]?.id, itemRaceImage.id);
      markImageLocked();
      await imageHoldDone;
      await transaction.clothingItemImage.update({
        where: { clothingItemId_kind: { clothingItemId: itemRaceImage.id, kind: "FABRIC" } },
        data: { assetId: raceReplacementFabric.id },
      });
    },
    { timeout: 15_000 },
  );
  let imageWaiting: ReturnType<typeof submitAgreementVersion> | undefined;
  try {
    await imageLocked;
    imageWaiting = submitAgreementVersion(
      db,
      session(userIds[0]),
      orderA.id,
      itemRaceImage.id,
      submissionRequest(0, raceImagePictures.fabric.id, raceImagePictures.style.id),
    );
    await waitForBlockedBackend();
  } catch (error) {
    releaseImageHold();
    await holdingImage.catch(() => {});
    await imageWaiting?.catch(() => {});
    throw error;
  }
  releaseImageHold();
  await holdingImage;
  await assert.rejects(imageWaiting!, status(409));
  assert.equal(await db.agreementVersion.count({ where: { clothingItemId: itemRaceImage.id } }), 0);
  const replacedPointer = await db.clothingItemImage.findUniqueOrThrow({
    where: { clothingItemId_kind: { clothingItemId: itemRaceImage.id, kind: "FABRIC" } },
  });
  assert.equal(replacedPointer.assetId, raceReplacementFabric.id);
} catch (error) {
  failed = true;
  const detail =
    error instanceof SanitizedTestFailure
      ? error.message
      : sanitizedDiagnostic(testCase, error) +
        (error instanceof AssertionError
          ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
          : "");
  console.error("Agreement submission integration check failed: " + detail);
} finally {
  try {
    const storedAgreements = await db.agreementVersion.findMany({
      where: { clothingItemId: { in: itemIds } },
      select: { id: true },
    });
    const cleanupAgreementIds = storedAgreements.map((row) => row.id);
    if (cleanupAgreementIds.length) {
      await db.agreementVersionImage.deleteMany({
        where: { agreementVersionId: { in: cleanupAgreementIds } },
      });
      await db.agreementVersion.deleteMany({ where: { id: { in: cleanupAgreementIds } } });
    }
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
      "Agreement submission fixture cleanup failed; review this test's synthetic fixtures. " +
        sanitizedDiagnostic("fixture cleanup", error),
    );
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log(
  "Guarded agreement-submission integration passed: strict request validation, authorization boundaries, draft requirement revalidation, exact immutable snapshots, idempotent retries and conflicts, concurrent duplicate and competing submissions, transaction rollback, lock-serialized draft edits and picture replacement, and historical integrity after draft changes. Only synthetic fixtures were used.",
);
