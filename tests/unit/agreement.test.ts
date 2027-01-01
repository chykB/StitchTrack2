import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { getAgreementDraftReadiness } from "../../src/modules/agreement/service.ts";
import {
  agreementSubmissionRequestSchema,
  parseAgreementSubmissionRequest,
} from "../../src/modules/agreement/validation.ts";

const identity = (
  id = "owner",
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});

const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

const stamp = new Date("2026-01-02T03:04:05.000Z");

type ClothingItemRow = {
  id: string;
  orderId: string;
  customerId: string;
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  price: Prisma.Decimal | null;
  deliveryDate: Date | null;
  measurementVersionId: string | null;
  effectiveAgreementVersionId: string | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

function clothingItem(overrides: Partial<ClothingItemRow> = {}): ClothingItemRow {
  return {
    id: "item-1",
    orderId: "order-1",
    customerId: "customer-1",
    description: "Draft garment",
    notes: null,
    fabricNotes: null,
    styleNotes: null,
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    effectiveAgreementVersionId: null,
    revision: 4,
    createdAt: stamp,
    updatedAt: stamp,
    ...overrides,
  };
}

type ImageKind = "FABRIC" | "STYLE";

type ImagePointerRow = {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKind;
  assetId: string;
  asset: {
    id: string;
    businessId: string;
    orderId: string;
    clothingItemId: string;
    kind: ImageKind;
  };
};

function imagePointer(
  kind: ImageKind,
  assetId: string,
  overrides: Partial<ImagePointerRow> = {},
): ImagePointerRow {
  const businessId = overrides.businessId ?? "business-1";
  const orderId = overrides.orderId ?? "order-1";
  const clothingItemId = overrides.clothingItemId ?? "item-1";
  const pointerKind = overrides.kind ?? kind;
  return {
    businessId,
    orderId,
    clothingItemId,
    kind,
    assetId,
    asset: {
      id: assetId,
      businessId,
      orderId,
      clothingItemId,
      kind: pointerKind,
    },
    ...overrides,
  };
}

type DatabaseOverrides = {
  business?: { id: string } | null;
  order?: { id: string; customerId: string } | null;
  item?: ClothingItemRow | null;
  measurement?: { id: string; _count: { entries: number } } | null;
  measurementLookup?: () => Promise<{ id: string; _count: { entries: number } } | null>;
  fabric?: ImagePointerRow | null;
  style?: ImagePointerRow | null;
  uploadLookup?: () => Promise<unknown>;
  effectiveImages?: Array<{ kind: ImageKind; assetId: string }> | Error;
  effectiveImagesLookup?: (args: {
    where: {
      agreementVersionId: string;
      businessId: string;
      orderId: string;
      clothingItemId: string;
    };
    select: { kind: true; assetId: true };
  }) => Promise<Array<{ kind: ImageKind; assetId: string }>>;
};

function database(overrides: DatabaseOverrides = {}) {
  const business = overrides.business === undefined ? { id: "business-1" } : overrides.business;
  const order =
    overrides.order === undefined ? { id: "order-1", customerId: "customer-1" } : overrides.order;
  const item = overrides.item === undefined ? clothingItem() : overrides.item;
  const measurement =
    overrides.measurement === undefined
      ? { id: "measurement-1", _count: { entries: 1 } }
      : overrides.measurement;
  const fabric =
    overrides.fabric === undefined ? imagePointer("FABRIC", "asset-fabric") : overrides.fabric;
  const style =
    overrides.style === undefined ? imagePointer("STYLE", "asset-style") : overrides.style;
  const effectiveImages =
    overrides.effectiveImages === undefined
      ? [
          { kind: "FABRIC" as const, assetId: "asset-fabric" },
          { kind: "STYLE" as const, assetId: "asset-style" },
        ]
      : overrides.effectiveImages;
  return {
    business: { findUnique: async () => business },
    order: { findFirst: async () => order },
    clothingItem: { findFirst: async () => item },
    measurementVersion: {
      findFirst: overrides.measurementLookup ?? (async () => measurement),
    },
    clothingItemImage: {
      findUnique: async (args: { where: { clothingItemId_kind: { kind: ImageKind } } }) =>
        args.where.clothingItemId_kind.kind === "FABRIC" ? fabric : style,
    },
    agreementVersionImage: {
      findMany:
        overrides.effectiveImagesLookup ??
        (async () => {
          if (effectiveImages instanceof Error) throw effectiveImages;
          return effectiveImages;
        }),
    },
    imageUploadOperation: {
      findFirst: overrides.uploadLookup ?? (async () => null),
    },
  };
}

test("readiness reports satisfied requirements, revision and committed image asset IDs", async () => {
  const readiness = await getAgreementDraftReadiness(database() as never, identity(), "order-1", "item-1");
  assert.deepEqual(readiness, {
    orderId: "order-1",
    clothingItemId: "item-1",
    revision: 4,
    ready: true,
    fabricAssetId: "asset-fabric",
    styleAssetId: "asset-style",
    effectivePictureChanges: null,
    requirements: {
      description: "SATISFIED",
      measurementVersion: "SATISFIED",
      fabricImage: "SATISFIED",
      styleImage: "SATISFIED",
      price: "SATISFIED",
      deliveryDate: "SATISFIED",
    },
  });
});

test("readiness compares draft pictures with the effective agreement by exact asset identity", async () => {
  let compared: unknown = null;
  const matching = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ effectiveAgreementVersionId: "agreement-1" }),
      effectiveImagesLookup: async (args) => {
        compared = args;
        return [
          { kind: "FABRIC", assetId: "asset-fabric" },
          { kind: "STYLE", assetId: "asset-style" },
        ];
      },
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.deepEqual(compared, {
    where: {
      agreementVersionId: "agreement-1",
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
    },
    select: { kind: true, assetId: true },
  });
  assert.deepEqual(matching.effectivePictureChanges, {
    fabric: false,
    style: false,
  });

  // Replacing a picture with a different asset is detected by asset identity
  // even when its format, dimensions and file size match the effective picture.
  const replacement = imagePointer("FABRIC", "replacement-fabric-asset");
  const changed = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ effectiveAgreementVersionId: "agreement-1" }),
      fabric: replacement,
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.deepEqual(changed.effectivePictureChanges, {
    fabric: true,
    style: false,
  });
  assert.equal(JSON.stringify(changed).includes('"asset-fabric"'), false);

  // Incomplete draft pictures or missing effective picture evidence are
  // conservatively reported as changes so the service remains the authority.
  for (const images of [
    [{ kind: "FABRIC" as const, assetId: "asset-fabric" }],
    [
      { kind: "FABRIC" as const, assetId: "asset-fabric" },
      { kind: "STYLE" as const, assetId: "asset-style" },
      { kind: "STYLE" as const, assetId: "asset-style" },
    ],
  ]) {
    const malformed = await getAgreementDraftReadiness(
      database({
        item: clothingItem({ effectiveAgreementVersionId: "agreement-1" }),
        effectiveImages: images,
      }) as never,
      identity(),
      "order-1",
      "item-1",
    );
    assert.deepEqual(malformed.effectivePictureChanges, {
      fabric: true,
      style: true,
    });
  }
  const missingDraft = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ effectiveAgreementVersionId: "agreement-1" }),
      fabric: null,
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.deepEqual(missingDraft.effectivePictureChanges, {
    fabric: true,
    style: false,
  });
});

test("readiness distinguishes missing required values from invalid ones", async () => {
  let measurementLookups = 0;
  const missingMeasurement = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ measurementVersionId: null }),
      measurementLookup: async () => {
        measurementLookups += 1;
        return null;
      },
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(measurementLookups, 0);
  assert.equal(missingMeasurement.ready, false);
  assert.equal(missingMeasurement.requirements.measurementVersion, "MISSING");

  const missingPrice = await getAgreementDraftReadiness(
    database({ item: clothingItem({ price: null }) }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(missingPrice.ready, false);
  assert.equal(missingPrice.requirements.price, "MISSING");

  const missingDeliveryDate = await getAgreementDraftReadiness(
    database({ item: clothingItem({ deliveryDate: null }) }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(missingDeliveryDate.ready, false);
  assert.equal(missingDeliveryDate.requirements.deliveryDate, "MISSING");

  const missingFabric = await getAgreementDraftReadiness(
    database({ fabric: null }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(missingFabric.ready, false);
  assert.equal(missingFabric.requirements.fabricImage, "MISSING");
  assert.equal(missingFabric.requirements.styleImage, "SATISFIED");
  assert.equal(missingFabric.fabricAssetId, null);
  assert.equal(missingFabric.styleAssetId, "asset-style");

  const missingStyle = await getAgreementDraftReadiness(
    database({ style: null }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(missingStyle.ready, false);
  assert.equal(missingStyle.requirements.fabricImage, "SATISFIED");
  assert.equal(missingStyle.requirements.styleImage, "MISSING");
  assert.equal(missingStyle.fabricAssetId, "asset-fabric");
  assert.equal(missingStyle.styleAssetId, null);
});

test("readiness reports invalid stored draft values using the existing field rules", async () => {
  for (const description of ["   ", "a".repeat(501), "Shirt\u0000"]) {
    const readiness = await getAgreementDraftReadiness(
      database({ item: clothingItem({ description }) }) as never,
      identity(),
      "order-1",
      "item-1",
    );
    assert.equal(readiness.ready, false);
    assert.equal(readiness.requirements.description, "INVALID", JSON.stringify(description));
  }

  for (const price of ["0.00", "-1.00"]) {
    const readiness = await getAgreementDraftReadiness(
      database({ item: clothingItem({ price: new Prisma.Decimal(price) }) }) as never,
      identity(),
      "order-1",
      "item-1",
    );
    assert.equal(readiness.ready, false);
    assert.equal(readiness.requirements.price, "INVALID", price);
  }

  const invalidDate = await getAgreementDraftReadiness(
    database({ item: clothingItem({ deliveryDate: new Date(Number.NaN) }) }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(invalidDate.ready, false);
  assert.equal(invalidDate.requirements.deliveryDate, "INVALID");

  const missingMeasurementVersion = await getAgreementDraftReadiness(
    database({ measurement: null }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(missingMeasurementVersion.ready, false);
  assert.equal(missingMeasurementVersion.requirements.measurementVersion, "INVALID");
});

test("readiness rejects an empty measurement version", async () => {
  const readiness = await getAgreementDraftReadiness(
    database({ measurement: { id: "measurement-1", _count: { entries: 0 } } }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(readiness.ready, false);
  assert.equal(readiness.requirements.measurementVersion, "INVALID");
  assert.equal(readiness.requirements.description, "SATISFIED");
  assert.equal(readiness.requirements.fabricImage, "SATISFIED");
  assert.equal(readiness.requirements.styleImage, "SATISFIED");
  assert.equal(readiness.requirements.price, "SATISFIED");
  assert.equal(readiness.requirements.deliveryDate, "SATISFIED");
});

test("readiness rejects measurement and image references outside exact scope or kind", async () => {
  const fabric = imagePointer("FABRIC", "asset-fabric");
  const mismatches: Array<[string, Partial<ImagePointerRow>]> = [
    ["business", { businessId: "business-2" }],
    ["order", { orderId: "order-2" }],
    ["clothing item", { clothingItemId: "item-2" }],
    ["kind", { kind: "STYLE" }],
    ["asset id", { assetId: "other-asset" }],
    ["asset business", { asset: { ...fabric.asset, businessId: "business-2" } }],
    ["asset order", { asset: { ...fabric.asset, orderId: "order-2" } }],
    ["asset clothing item", { asset: { ...fabric.asset, clothingItemId: "item-2" } }],
    ["asset kind", { asset: { ...fabric.asset, kind: "STYLE" } }],
  ];

  for (const [label, overrides] of mismatches) {
    const readiness = await getAgreementDraftReadiness(
      database({ fabric: { ...fabric, ...overrides } }) as never,
      identity(),
      "order-1",
      "item-1",
    );
    assert.equal(readiness.ready, false, label);
    assert.equal(readiness.requirements.fabricImage, "INVALID", label);
    assert.equal(readiness.fabricAssetId, null, label);
    assert.equal(readiness.styleAssetId, "asset-style", label);
  }
});

test("only a committed current pointer satisfies picture readiness, never upload state", async () => {
  let uploadLookups = 0;
  const readiness = await getAgreementDraftReadiness(
    database({
      fabric: null,
      style: null,
      uploadLookup: async () => {
        uploadLookups += 1;
        return { id: "operation-1", state: "UPLOADED", resultAssetId: "asset-pending" };
      },
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(readiness.ready, false);
  assert.equal(readiness.requirements.fabricImage, "MISSING");
  assert.equal(readiness.requirements.styleImage, "MISSING");
  assert.equal(readiness.fabricAssetId, null);
  assert.equal(readiness.styleAssetId, null);
  assert.equal(uploadLookups, 0);
});

test("readiness requires verified tailor capability, business ownership and item scope", async () => {
  await assert.rejects(
    getAgreementDraftReadiness(database() as never, null, "order-1", "item-1"),
    status(401),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database() as never, identity("owner", "TAILOR", false), "order-1", "item-1"),
    status(403),
  );
  const inaccessible = {
    business: {
      findUnique: async () => {
        throw new Error("database must not be accessed for a client session");
      },
    },
  };
  await assert.rejects(
    getAgreementDraftReadiness(inaccessible as never, identity("client", "CLIENT"), "order-1", "item-1"),
    status(403),
  );
  await assert.rejects(
    getAgreementDraftReadiness(inaccessible as never, identity("owner", "NONE"), "order-1", "item-1"),
    status(403),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database({ business: null }) as never, identity(), "order-1", "item-1"),
    status(409),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database({ order: null }) as never, identity(), "order-1", "item-1"),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database({ item: null }) as never, identity(), "order-1", "item-1"),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database() as never, identity(), "bad order!", "item-1"),
    status(404),
  );
  await assert.rejects(
    getAgreementDraftReadiness(database() as never, identity(), "order-1", "bad item!"),
    status(404),
  );
});

test("readiness exposes current values so an older submission request is visibly stale", async () => {
  const first = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ revision: 3 }),
      fabric: imagePointer("FABRIC", "asset-old"),
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  const request = parseAgreementSubmissionRequest({
    expectedRevision: first.revision,
    expectedFabricAssetId: first.fabricAssetId!,
    expectedStyleAssetId: first.styleAssetId!,
    idempotencyKey: "a".repeat(16),
  });
  const current = await getAgreementDraftReadiness(
    database({
      item: clothingItem({ revision: 4 }),
      fabric: imagePointer("FABRIC", "asset-new"),
    }) as never,
    identity(),
    "order-1",
    "item-1",
  );
  assert.equal(request.expectedRevision, 3);
  assert.equal(current.revision, 4);
  assert.notEqual(current.revision, request.expectedRevision);
  assert.equal(current.fabricAssetId, "asset-new");
  assert.notEqual(current.fabricAssetId, request.expectedFabricAssetId);
});

test("submission request validation accepts exactly the four expected fields", () => {
  const valid = {
    expectedRevision: 0,
    expectedFabricAssetId: "fabric_asset-1",
    expectedStyleAssetId: "style_asset-1",
    idempotencyKey: "a".repeat(16),
  };
  assert.equal(agreementSubmissionRequestSchema.safeParse(valid).success, true);
  assert.deepEqual(parseAgreementSubmissionRequest(valid), valid);

  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, expectedRevision: 2147483647 }).success,
    true,
  );
  assert.equal(
    agreementSubmissionRequestSchema.safeParse({
      ...valid,
      expectedFabricAssetId: "a".repeat(128),
      expectedStyleAssetId: "b".repeat(128),
      idempotencyKey: "c".repeat(128),
    }).success,
    true,
  );

  for (const field of [
    "expectedRevision",
    "expectedFabricAssetId",
    "expectedStyleAssetId",
    "idempotencyKey",
  ] as const) {
    const missing: Record<string, unknown> = { ...valid };
    delete missing[field];
    assert.equal(agreementSubmissionRequestSchema.safeParse(missing).success, false, `missing ${field}`);
  }

  for (const value of [-1, 2147483648, 1.5, "0", null]) {
    assert.equal(
      agreementSubmissionRequestSchema.safeParse({ ...valid, expectedRevision: value }).success,
      false,
      `revision ${String(value)}`,
    );
  }
  for (const value of ["", "a".repeat(129), "asset id", "asset/id", 7]) {
    assert.equal(
      agreementSubmissionRequestSchema.safeParse({ ...valid, expectedFabricAssetId: value }).success,
      false,
      `fabric asset ${String(value)}`,
    );
    assert.equal(
      agreementSubmissionRequestSchema.safeParse({ ...valid, expectedStyleAssetId: value }).success,
      false,
      `style asset ${String(value)}`,
    );
  }
  for (const value of ["a".repeat(15), "a".repeat(129), "key with spaces", "key/with/slash", 16]) {
    assert.equal(
      agreementSubmissionRequestSchema.safeParse({ ...valid, idempotencyKey: value }).success,
      false,
      `idempotency key ${String(value)}`,
    );
  }

  assert.equal(
    agreementSubmissionRequestSchema.safeParse({ ...valid, description: "Unexpected term" }).success,
    false,
  );
  assert.equal(agreementSubmissionRequestSchema.safeParse({ ...valid, extra: true }).success, false);
  assert.throws(
    () => parseAgreementSubmissionRequest({ ...valid, extra: true }),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );
});
