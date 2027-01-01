import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { CLIENT_TERMS_VERSION } from "../../src/modules/client-auth/terms.ts";
import { FakeImageProvider } from "../../src/modules/image/fake-provider.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";
import {
  agreementSubmissionFingerprint,
} from "../../src/modules/agreement/service.ts";
import {
  handleClientAgreementImageRequest,
  handleClientAgreementRequest,
  handleClientAgreementsRequest,
  handleItemAgreementImageRequest,
  handleItemAgreementReadinessRequest,
  handleItemAgreementRequest,
  handleItemAgreementsRequest,
  type AgreementHttpDependencies,
} from "../../src/modules/agreement/handler.ts";

const ORIGIN = "http://localhost:3000";
const STAMP = new Date("2026-01-02T03:04:05.000Z");
const MEASUREMENT_RECORDED_AT = new Date("2025-12-01T10:20:30.000Z");
const IDEMPOTENCY_KEY = "client-idempotency-key-1234";
const SUBMISSION = {
  expectedRevision: 9,
  expectedFabricAssetId: "asset-fabric",
  expectedStyleAssetId: "asset-style",
  idempotencyKey: IDEMPOTENCY_KEY,
};

const tailorSession = (
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
): VerifiedSessionInput => ({
  user: { id: "tailor-1", emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});

const clientSession = (
  capability: "CLIENT" | "TAILOR" | "NONE" = "CLIENT",
): VerifiedSessionInput =>
  ({
    user: { id: "client-1", emailVerified: true },
    session: {
      id: "session-1",
      expiresAt: new Date(Date.now() + 60_000),
      capability,
    },
  }) as VerifiedSessionInput;

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function matchesWhere(row: object, where: object) {
  const record = row as Record<string, unknown>;
  return Object.entries(where as Record<string, unknown>).every(
    ([key, value]) => record[key] === value,
  );
}

function seededAsset(
  provider: FakeImageProvider,
  options: {
    businessId: string;
    orderId: string;
    clothingItemId: string;
    kind: "FABRIC" | "STYLE";
    suffix: string;
  },
) {
  const originalBytes = new TextEncoder().encode("original-" + options.suffix);
  const previewBytes = new TextEncoder().encode("preview-" + options.suffix);
  const originalId = "provider/" + options.suffix + "/original";
  const previewId = "provider/" + options.suffix + "/preview";
  provider.seed({
    publicId: originalId,
    bytes: originalBytes,
    format: "jpeg",
    width: 40,
    height: 30,
    contentType: "image/jpeg",
    version: 1,
  });
  provider.seed({
    publicId: previewId,
    bytes: previewBytes,
    format: "webp",
    width: 20,
    height: 15,
    contentType: "image/webp",
    version: 1,
  });
  return {
    row: {
      id: "asset-" + options.kind.toLowerCase(),
      businessId: options.businessId,
      orderId: options.orderId,
      clothingItemId: options.clothingItemId,
      kind: options.kind,
      providerEnvironment: provider.environment,
      originalProviderPublicId: originalId,
      originalProviderAssetId: "provider-asset-original-" + options.suffix,
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: originalBytes.length,
      originalSha256: sha256(originalBytes),
      previewProviderPublicId: previewId,
      previewProviderAssetId: "provider-asset-preview-" + options.suffix,
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: previewBytes.length,
      previewSha256: sha256(previewBytes),
      createdAt: STAMP,
    },
    files: { original: originalBytes, preview: previewBytes },
  };
}

function createFixture() {
  const provider = new FakeImageProvider("fake:test");
  const fabric = seededAsset(provider, {
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    kind: "FABRIC",
    suffix: "fabric",
  });
  const style = seededAsset(provider, {
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    kind: "STYLE",
    suffix: "style",
  });
  const measurement = {
    id: "measurement-1",
    businessId: "business-1",
    customerId: "customer-1",
    version: 3,
    unit: "CENTIMETRES" as const,
    note: "Submitted measurement note.",
    recordedAt: MEASUREMENT_RECORDED_AT,
    entries: [
      { name: "Chest", value: new Prisma.Decimal("98.50") },
      { name: "Waist", value: new Prisma.Decimal("84.25") },
    ],
  };
  const fingerprint = agreementSubmissionFingerprint({
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    expectedRevision: SUBMISSION.expectedRevision,
    expectedFabricAssetId: SUBMISSION.expectedFabricAssetId,
    expectedStyleAssetId: SUBMISSION.expectedStyleAssetId,
    idempotencyKey: SUBMISSION.idempotencyKey,
  });
  const agreement = {
    id: "agreement-1",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    version: 2,
    state: "SUBMITTED" as const,
    description: "Submitted description",
    notes: "Submitted general note.",
    fabricNotes: "Submitted fabric note.",
    styleNotes: "Submitted style note.",
    price: new Prisma.Decimal("1234.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    sourceRevision: 9,
    idempotencyKey: IDEMPOTENCY_KEY,
    requestFingerprint: fingerprint,
    submittedAt: STAMP,
  };

  const state = {
    calls: [] as string[],
    transactions: 0,
    business: { id: "business-1", ownerId: "tailor-1" },
    order: { id: "order-1", businessId: "business-1", customerId: "customer-1" },
    item: {
      id: "item-1",
      orderId: "order-1",
      customerId: "customer-1",
      effectiveAgreementVersionId: null as string | null,
      description: "Submitted draft description",
      notes: null as string | null,
      fabricNotes: null as string | null,
      styleNotes: null as string | null,
      price: new Prisma.Decimal("1234.50"),
      deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
      measurementVersionId: "measurement-1",
      revision: 9,
    },
    session: {
      id: "session-1",
      userId: "client-1",
      capability: "CLIENT",
      expiresAt: new Date(Date.now() + 60_000),
    } as { id: string; userId: string; capability: string; expiresAt: Date } | null,
    user: {
      id: "client-1",
      email: "client@example.invalid",
      emailVerified: true,
    } as { id: string; email: string; emailVerified: boolean } | null,
    verifiedEmail: {
      id: "verified-1",
      userId: "client-1",
      email: "client@example.invalid",
    } as { id: string; userId: string; email: string } | null,
    terms: [
      { id: "terms-1", userId: "client-1", termsVersion: CLIENT_TERMS_VERSION },
    ],
    relationship: {
      id: "relationship-1",
      businessId: "business-1",
      customerId: "customer-1",
      userId: "client-1",
      verifiedEmailId: "verified-1",
      email: "client@example.invalid",
      state: "ACTIVE",
      authorizedAt: STAMP,
    } as {
      id: string;
      businessId: string;
      customerId: string;
      userId: string;
      verifiedEmailId: string;
      email: string;
      state: string;
      authorizedAt: Date;
    } | null,
    agreement,
    agreementImages: [
      {
        id: "agreement-image-fabric",
        agreementVersionId: agreement.id,
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "FABRIC" as const,
        assetId: fabric.row.id,
        createdAt: STAMP,
        asset: fabric.row,
      },
      {
        id: "agreement-image-style",
        agreementVersionId: agreement.id,
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "STYLE" as const,
        assetId: style.row.id,
        createdAt: STAMP,
        asset: style.row,
      },
    ],
    pointers: {
      FABRIC: {
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "FABRIC" as const,
        assetId: fabric.row.id,
        asset: fabric.row,
      },
      STYLE: {
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "STYLE" as const,
        assetId: style.row.id,
        asset: style.row,
      },
    },
    failAgreementRead: false,
  };

  const enrichAgreement = () => ({
    ...state.agreement,
    measurementVersion: measurement,
    clothingItem: state.item,
    decision: null,
    images: state.agreementImages.map((image) => ({ ...image })),
  });

  const database = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) => {
        state.calls.push("business.findUnique");
        return state.business.ownerId === where.ownerId ? state.business : null;
      },
    },
    order: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("order.findFirst");
        return matchesWhere(state.order, where) ? state.order : null;
      },
    },
    clothingItem: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clothingItem.findFirst");
        return matchesWhere(state.item, where) ? state.item : null;
      },
    },
    measurementVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("measurementVersion.findFirst");
        return matchesWhere(measurement, where)
          ? { id: measurement.id, _count: { entries: measurement.entries.length } }
          : null;
      },
    },
    clothingItemImage: {
      findUnique: async ({
        where,
      }: {
        where: { clothingItemId_kind: { clothingItemId: string; kind: "FABRIC" | "STYLE" } };
      }) => {
        state.calls.push("clothingItemImage.findUnique");
        return where.clothingItemId_kind.clothingItemId === "item-1"
          ? state.pointers[where.clothingItemId_kind.kind]
          : null;
      },
    },
    session: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        state.calls.push("session.findUnique");
        return state.session && state.session.id === where.id ? state.session : null;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        state.calls.push("user.findUnique");
        return state.user && state.user.id === where.id ? state.user : null;
      },
    },
    verifiedEmail: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("verifiedEmail.findFirst");
        return state.verifiedEmail && matchesWhere(state.verifiedEmail, where)
          ? state.verifiedEmail
          : null;
      },
    },
    clientTermsAcceptance: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clientTermsAcceptance.findFirst");
        return state.terms.find((row) => matchesWhere(row, where)) ?? null;
      },
    },
    clientRelationship: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clientRelationship.findFirst");
        return state.relationship && matchesWhere(state.relationship, where)
          ? state.relationship
          : null;
      },
    },
    agreementVersion: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.findMany");
        if (state.failAgreementRead) throw new Error("sensitive database failure");
        return matchesWhere(state.agreement, where) ? [enrichAgreement()] : [];
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.findFirst");
        if (state.failAgreementRead) throw new Error("sensitive database failure");
        return matchesWhere(state.agreement, where) ? enrichAgreement() : null;
      },
      findUnique: async ({
        where,
      }: {
        where: {
          clothingItemId_idempotencyKey: {
            clothingItemId: string;
            idempotencyKey: string;
          };
        };
      }) => {
        state.calls.push("agreementVersion.findUnique");
        const key = where.clothingItemId_idempotencyKey;
        return state.agreement.clothingItemId === key.clothingItemId &&
          state.agreement.idempotencyKey === key.idempotencyKey
          ? state.agreement
          : null;
      },
    },
    agreementVersionImage: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersionImage.findMany");
        return state.agreementImages
          .filter((image) => matchesWhere(image, where))
          .map((image) => ({ kind: image.kind, assetId: image.assetId }));
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersionImage.findFirst");
        const row = state.agreementImages.find((image) =>
          matchesWhere(image, where),
        );
        return row ? { ...row, asset: row.asset } : null;
      },
    },
    $queryRaw: async () => {
      state.calls.push("$queryRaw");
      return [{ id: "item-1" }];
    },
    $transaction: async (
      callback: (transaction: unknown) => Promise<unknown>,
    ) => {
      state.transactions += 1;
      return callback(database);
    },
  };

  const storage: ImageStorage = { provider, environment: "test" };
  let sessionValue: VerifiedSessionInput = tailorSession();
  const dependencies: AgreementHttpDependencies = {
    session: async () => sessionValue,
    database: () => database as never,
    storage: () => storage,
    origin: ORIGIN,
  };

  const expectedProfile = {
    id: agreement.id,
    orderId: agreement.orderId,
    clothingItemId: agreement.clothingItemId,
    version: agreement.version,
    state: "SUBMITTED" as const,
    effective: false,
    decision: null,
    description: agreement.description,
    notes: agreement.notes,
    fabricNotes: agreement.fabricNotes,
    styleNotes: agreement.styleNotes,
    price: "1234.50",
    deliveryDate: "2030-01-15",
    measurement: {
      id: measurement.id,
      version: measurement.version,
      unit: measurement.unit,
      note: measurement.note,
      recordedAt: MEASUREMENT_RECORDED_AT.toISOString(),
      entries: [
        { name: "Chest", value: "98.50" },
        { name: "Waist", value: "84.25" },
      ],
    },
    images: {
      fabric: {
        kind: "FABRIC" as const,
        original: { format: "jpeg", width: 40, height: 30, bytes: fabric.files.original.length },
        preview: { format: "webp", width: 20, height: 15, bytes: fabric.files.preview.length },
      },
      style: {
        kind: "STYLE" as const,
        original: { format: "jpeg", width: 40, height: 30, bytes: style.files.original.length },
        preview: { format: "webp", width: 20, height: 15, bytes: style.files.preview.length },
      },
    },
    submittedAt: STAMP.toISOString(),
  };

  return {
    state,
    database,
    dependencies,
    expectedProfile,
    files: {
      fabric: fabric.files,
      style: style.files,
    },
    useSession(value: VerifiedSessionInput) {
      sessionValue = value;
    },
  };
}

function getRequest(path: string, headers: Record<string, string> = {}) {
  return new Request(ORIGIN + path, { method: "GET", headers });
}

function mutationRequest(
  path: string,
  body: string,
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body,
  });
}

test("tailor readiness endpoint returns the advisory draft state with no-store", async () => {
  const f = createFixture();
  const response = await handleItemAgreementReadinessRequest(
    getRequest("/api/orders/order-1/items/item-1/agreement/readiness"),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    readiness: {
      orderId: "order-1",
      clothingItemId: "item-1",
      revision: 9,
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
    },
  });

  const query = await handleItemAgreementReadinessRequest(
    getRequest("/api/orders/order-1/items/item-1/agreement/readiness?draft=1"),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(query.status, 400);
  assert.equal(query.headers.get("cache-control"), "no-store");
  assert.deepEqual(await query.json(), { error: "Unexpected query parameters." });

  const method = await handleItemAgreementReadinessRequest(
    new Request(ORIGIN + "/api/readiness", { method: "POST" }),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("cache-control"), "no-store");
});

test("tailor readiness reports exact picture changes against the effective agreement without exposing asset IDs", async () => {
  const f = createFixture();
  f.state.item.effectiveAgreementVersionId = f.state.agreement.id;
  const unchanged = await handleItemAgreementReadinessRequest(
    getRequest("/api/orders/order-1/items/item-1/agreement/readiness"),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(unchanged.status, 200);
  const unchangedBody = (await unchanged.json()) as {
    readiness: { effectivePictureChanges: { fabric: boolean; style: boolean } };
  };
  assert.deepEqual(unchangedBody.readiness.effectivePictureChanges, {
    fabric: false,
    style: false,
  });

  const replacement = {
    ...f.state.pointers.FABRIC,
    assetId: "replacement-fabric-asset",
    asset: {
      ...f.state.pointers.FABRIC.asset,
      id: "replacement-fabric-asset",
    },
  };
  f.state.pointers.FABRIC = replacement;
  const changed = await handleItemAgreementReadinessRequest(
    getRequest("/api/orders/order-1/items/item-1/agreement/readiness"),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(changed.status, 200);
  const changedBody = await changed.json();
  assert.deepEqual(
    (changedBody as { readiness: { effectivePictureChanges: unknown } }).readiness
      .effectivePictureChanges,
    { fabric: true, style: false },
  );
  const serialized = JSON.stringify(changedBody);
  // The replaced effective picture asset ID stays server-side. The unchanged
  // style draft ID matches the existing readiness concurrency token field.
  assert.equal(serialized.includes(f.state.agreementImages[0].assetId), false);
  assert.deepEqual(
    Object.keys(
      (changedBody as { readiness: { effectivePictureChanges: object } }).readiness
        .effectivePictureChanges,
    ).sort(),
    ["fabric", "style"],
  );
});

test("tailor agreement list and detail return only strict allowlisted profiles", async () => {
  const f = createFixture();
  const list = await handleItemAgreementsRequest(
    getRequest("/api/orders/order-1/items/item-1/agreements"),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  const listBody = await list.json();
  assert.deepEqual(listBody, { agreements: [f.expectedProfile] });
  for (const forbidden of [
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "providerEnvironment",
  ]) {
    assert.equal(JSON.stringify(listBody).includes(forbidden), false);
  }

  const detail = await handleItemAgreementRequest(
    getRequest("/api/orders/order-1/items/item-1/agreements/agreement-1"),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(detail.status, 200);
  assert.deepEqual(await detail.json(), { agreement: f.expectedProfile });

  const missing = await handleItemAgreementRequest(
    getRequest("/api/orders/order-1/items/item-1/agreements/missing-version"),
    f.dependencies,
    "order-1",
    "item-1",
    "missing-version",
  );
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Agreement version not found." });

  const wrongMethod = await handleItemAgreementRequest(
    new Request(ORIGIN + "/api/agreements/agreement-1", { method: "DELETE" }),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("cache-control"), "no-store");
});

test("tailor submission enforces origin, strict body validation and allowlisted response mapping", async () => {
  const f = createFixture();
  let sessionCalls = 0;
  const deps: AgreementHttpDependencies = {
    ...f.dependencies,
    session: async () => {
      sessionCalls += 1;
      return tailorSession();
    },
  };

  const crossOrigin = await handleItemAgreementsRequest(
    mutationRequest(
      "/api/orders/order-1/items/item-1/agreements",
      JSON.stringify(SUBMISSION),
      { origin: "https://evil.example" },
    ),
    deps,
    "order-1",
    "item-1",
  );
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });
  assert.equal(sessionCalls, 0);
  assert.equal(f.state.transactions, 0);

  const malformed = await handleItemAgreementsRequest(
    mutationRequest("/api/orders/order-1/items/item-1/agreements", "{not-json"),
    deps,
    "order-1",
    "item-1",
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });
  assert.equal(f.state.transactions, 0);

  const invalid = await handleItemAgreementsRequest(
    mutationRequest(
      "/api/orders/order-1/items/item-1/agreements",
      JSON.stringify({ expectedRevision: 9, extra: "not allowed" }),
    ),
    deps,
    "order-1",
    "item-1",
  );
  assert.equal(invalid.status, 400);
  assert.equal(f.state.transactions, 0);
  assert.match((await invalid.json()).error, /expected revision/);

  const success = await handleItemAgreementsRequest(
    mutationRequest("/api/orders/order-1/items/item-1/agreements", JSON.stringify(SUBMISSION)),
    deps,
    "order-1",
    "item-1",
  );
  assert.equal(success.status, 201);
  assert.equal(success.headers.get("cache-control"), "no-store");
  const successBody = await success.json();
  assert.deepEqual(successBody, { agreement: f.expectedProfile });
  for (const forbidden of [
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
  ]) {
    assert.equal(JSON.stringify(successBody).includes(forbidden), false);
  }
  assert.equal(f.state.transactions, 1);
});

test("tailor submission maps disagreements and unexpected failures to sanitized responses", async () => {
  const f = createFixture();
  f.state.agreement.requestFingerprint = "0".repeat(64);
  const conflict = await handleItemAgreementsRequest(
    mutationRequest("/api/orders/order-1/items/item-1/agreements", JSON.stringify(SUBMISSION)),
    f.dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.headers.get("cache-control"), "no-store");
  assert.deepEqual(await conflict.json(), {
    error:
      "This submission request identifier was already used for a different agreement submission.",
  });

  const g = createFixture();
  g.state.failAgreementRead = true;
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const unavailable = await handleItemAgreementsRequest(
      getRequest("/api/orders/order-1/items/item-1/agreements"),
      g.dependencies,
      "order-1",
      "item-1",
    );
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("cache-control"), "no-store");
    const body = await unavailable.json();
    assert.deepEqual(body, {
      error: "Agreement details are temporarily unavailable. Please try again.",
    });
    assert.equal(JSON.stringify(body).includes("sensitive"), false);
    assert.deepEqual(logs, [["agreement_request_failed"]]);
  } finally {
    console.error = originalError;
  }
});

test("tailor historical image proxy delivers verified bytes with private headers", async () => {
  const f = createFixture();
  const response = await handleItemAgreementImageRequest(
    getRequest(
      "/api/orders/order-1/items/item-1/agreements/agreement-1/images/fabric/preview",
    ),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
    "fabric",
    "preview",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("cdn-cache-control"), "no-store");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    Buffer.from(f.files.fabric.preview),
  );

  const missing = await handleItemAgreementImageRequest(
    getRequest(
      "/api/orders/order-1/items/item-1/agreements/missing/images/fabric/original",
    ),
    f.dependencies,
    "order-1",
    "item-1",
    "missing",
    "fabric",
    "original",
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.deepEqual(await missing.json(), { error: "Picture not found." });
});

test("client agreement list, detail and images enforce persisted relationship authorization", async () => {
  const f = createFixture();
  f.useSession(clientSession());

  const list = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-1/agreements"),
    f.dependencies,
    "relationship-1",
  );
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.equal(list.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await list.json(), { agreements: [f.expectedProfile] });

  const detail = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/relationship-1/agreements/agreement-1",
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(detail.status, 200);
  assert.equal(detail.headers.get("cache-control"), "no-store");
  assert.equal(detail.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await detail.json(), { agreement: f.expectedProfile });

  const image = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/relationship-1/agreements/agreement-1/images/fabric/original",
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
    "fabric",
    "original",
  );
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal(image.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(image.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(
    Buffer.from(await image.arrayBuffer()),
    Buffer.from(f.files.fabric.original),
  );

  const wrongMethod = await handleClientAgreementsRequest(
    new Request(ORIGIN + "/api/client/relationships/relationship-1/agreements", {
      method: "POST",
    }),
    f.dependencies,
    "relationship-1",
  );
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("cache-control"), "no-store");
  assert.equal(wrongMethod.headers.get("referrer-policy"), "no-referrer");

  const wrongCapability = createFixture();
  wrongCapability.useSession(clientSession("TAILOR"));
  const denied = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-1/agreements"),
    wrongCapability.dependencies,
    "relationship-1",
  );
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "Client access required." });
  assert.equal(
    wrongCapability.state.calls.some((call) => call.startsWith("agreementVersion")),
    false,
  );

  f.state.relationship!.state = "REVOKED";
  const revokedList = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-1/agreements"),
    f.dependencies,
    "relationship-1",
  );
  assert.equal(revokedList.status, 404);
  assert.equal(revokedList.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await revokedList.json(), { error: "Relationship not found." });

  const revokedDetail = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/relationship-1/agreements/agreement-1",
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(revokedDetail.status, 404);
  assert.deepEqual(await revokedDetail.json(), { error: "Relationship not found." });

  const revokedImage = await handleClientAgreementImageRequest(
    getRequest(
      "/api/client/relationships/relationship-1/agreements/agreement-1/images/fabric/preview",
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
    "fabric",
    "preview",
  );
  assert.equal(revokedImage.status, 404);
  assert.equal(revokedImage.headers.get("cache-control"), "no-store");
  assert.equal(revokedImage.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(await revokedImage.json(), { error: "Relationship not found." });
});

test("client agreement access rejects expired sessions, missing Terms and unrelated scopes", async () => {
  const expired = createFixture();
  expired.useSession(clientSession());
  expired.state.session!.expiresAt = new Date(Date.now() - 1_000);
  const expiredResponse = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-1/agreements"),
    expired.dependencies,
    "relationship-1",
  );
  assert.equal(expiredResponse.status, 401);
  assert.deepEqual(await expiredResponse.json(), { error: "Sign in to continue." });

  const terms = createFixture();
  terms.useSession(clientSession());
  terms.state.terms = [];
  const termsResponse = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-1/agreements"),
    terms.dependencies,
    "relationship-1",
  );
  assert.equal(termsResponse.status, 403);
  assert.deepEqual(await termsResponse.json(), {
    error: "Accept the current client terms to continue.",
  });

  const other = createFixture();
  other.useSession(clientSession());
  const otherRelationship = await handleClientAgreementsRequest(
    getRequest("/api/client/relationships/relationship-2/agreements"),
    other.dependencies,
    "relationship-2",
  );
  assert.equal(otherRelationship.status, 404);
  assert.deepEqual(await otherRelationship.json(), { error: "Relationship not found." });

  const otherVersion = await handleClientAgreementRequest(
    getRequest(
      "/api/client/relationships/relationship-1/agreements/other-version",
    ),
    other.dependencies,
    "relationship-1",
    "other-version",
  );
  assert.equal(otherVersion.status, 404);
  assert.deepEqual(await otherVersion.json(), {
    error: "Agreement version not found.",
  });
  assert.equal(other.state.transactions, 0);
});

test("client agreement error responses are sanitized and never leak database details", async () => {
  const f = createFixture();
  f.useSession(clientSession());
  f.state.failAgreementRead = true;
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const response = await handleClientAgreementsRequest(
      getRequest("/api/client/relationships/relationship-1/agreements"),
      f.dependencies,
      "relationship-1",
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const body = await response.json();
    assert.deepEqual(body, {
      error: "Agreement details are temporarily unavailable. Please try again.",
    });
    assert.equal(JSON.stringify(body).includes("sensitive"), false);
    assert.deepEqual(logs, [["agreement_request_failed"]]);
  } finally {
    console.error = originalError;
  }
});
