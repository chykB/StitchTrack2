import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { CLIENT_TERMS_VERSION } from "../../src/modules/client-auth/terms.ts";
import { FakeImageProvider } from "../../src/modules/image/fake-provider.ts";
import type { ImageProvider, ProviderDownload } from "../../src/modules/image/provider-types.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";
import {
  getClientAgreementVersion,
  getClientRelationshipAgreementVersion,
  getItemAgreementVersion,
  listClientAgreementVersions,
  listClientRelationshipAgreementVersions,
  listItemAgreementVersions,
  readClientAgreementImage,
  readClientRelationshipAgreementImage,
  readItemAgreementImage,
} from "../../src/modules/agreement/service.ts";

const STAMP = new Date("2026-01-02T03:04:05.000Z");
const MEASUREMENT_RECORDED_AT = new Date("2025-12-01T10:20:30.000Z");

const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

const tailorSession = (
  id = "tailor-1",
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});

const clientSession = (options: {
  userId?: string;
  sessionId?: string;
  capability?: "TAILOR" | "CLIENT" | "NONE";
  verified?: boolean;
  expiresAt?: Date;
} = {}): VerifiedSessionInput =>
  ({
    user: {
      id: options.userId ?? "client-1",
      emailVerified: options.verified ?? true,
    },
    session: {
      id: options.sessionId ?? "session-1",
      expiresAt: options.expiresAt ?? new Date(Date.now() + 60_000),
      capability: options.capability ?? "CLIENT",
    },
  }) as VerifiedSessionInput;

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

type ImageKind = "FABRIC" | "STYLE";

type SeededFile = {
  publicId: string;
  bytes: Uint8Array;
  format: "jpeg" | "webp";
  width: number;
  height: number;
  length: number;
  sha256: string;
  contentType: string;
};

function seedFile(
  provider: FakeImageProvider,
  publicId: string,
  text: string,
  format: "jpeg" | "webp",
  contentType: string,
  width: number,
  height: number,
): SeededFile {
  const bytes = new TextEncoder().encode(text);
  provider.seed({
    publicId,
    bytes,
    format,
    width,
    height,
    contentType,
    version: 1,
  });
  return {
    publicId,
    bytes,
    format,
    width,
    height,
    length: bytes.length,
    sha256: sha256(bytes),
    contentType,
  };
}

function createAsset(
  provider: FakeImageProvider,
  options: {
    businessId: string;
    orderId: string;
    clothingItemId: string;
    kind: ImageKind;
    suffix: string;
    originalWidth?: number;
    originalHeight?: number;
    previewWidth?: number;
    previewHeight?: number;
  },
) {
  const original = seedFile(
    provider,
    "provider-secret/" + options.suffix + "/original",
    "original-" + options.suffix,
    "jpeg",
    "image/jpeg",
    options.originalWidth ?? 40,
    options.originalHeight ?? 30,
  );
  const preview = seedFile(
    provider,
    "provider-secret/" + options.suffix + "/preview",
    "preview-" + options.suffix,
    "webp",
    "image/webp",
    options.previewWidth ?? 20,
    options.previewHeight ?? 15,
  );
  return {
    row: {
      id: "asset-" + options.suffix,
      businessId: options.businessId,
      orderId: options.orderId,
      clothingItemId: options.clothingItemId,
      kind: options.kind,
      providerEnvironment: provider.environment,
      originalProviderPublicId: original.publicId,
      originalProviderAssetId: "provider-secret-asset-" + options.suffix + "-original",
      originalProviderVersion: 1,
      originalFormat: original.format,
      originalWidth: original.width,
      originalHeight: original.height,
      originalBytes: original.length,
      originalSha256: original.sha256,
      previewProviderPublicId: preview.publicId,
      previewProviderAssetId: "provider-secret-asset-" + options.suffix + "-preview",
      previewProviderVersion: 1,
      previewFormat: preview.format,
      previewWidth: preview.width,
      previewHeight: preview.height,
      previewBytes: preview.length,
      previewSha256: preview.sha256,
      createdAt: STAMP,
    },
    files: { original, preview },
  };
}

function matchesWhere(row: object, where: object) {
  const record = row as Record<string, unknown>;
  return Object.entries(where as Record<string, unknown>).every(
    ([key, value]) => record[key] === value,
  );
}

function createFixture() {
  const provider = new FakeImageProvider("fake:test");
  const fabricAsset = createAsset(provider, {
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    kind: "FABRIC",
    suffix: "fabric-1",
  });
  const styleAsset = createAsset(provider, {
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    kind: "STYLE",
    suffix: "style-1",
  });

  const measurementRow = {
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

  const agreementRow = {
    id: "agreement-1",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    version: 2,
    state: "SUBMITTED" as
      | "SUBMITTED"
      | "APPROVED"
      | "REJECTED"
      | "WITHDRAWN"
      | string,
    description: "Submitted description",
    notes: "Submitted general note.",
    fabricNotes: "Submitted fabric note.",
    styleNotes: "Submitted style note.",
    price: new Prisma.Decimal("1234.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    sourceRevision: 7,
    idempotencyKey: "secret-idempotency-key-1234",
    requestFingerprint: "f".repeat(64),
    submittedAt: STAMP,
  };

  const agreementImageRows = [
    {
      id: "agreement-image-fabric",
      agreementVersionId: agreementRow.id,
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "FABRIC" as const,
      assetId: fabricAsset.row.id,
      createdAt: STAMP,
      asset: fabricAsset.row,
    },
    {
      id: "agreement-image-style",
      agreementVersionId: agreementRow.id,
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "STYLE" as const,
      assetId: styleAsset.row.id,
      createdAt: STAMP,
      asset: styleAsset.row,
    },
  ];

  const draftItem = {
    id: "item-1",
    orderId: "order-1",
    customerId: "customer-1",
    description: "Mutable draft description",
    notes: "Mutable draft notes",
    fabricNotes: "Mutable draft fabric notes",
    styleNotes: "Mutable draft style notes",
    price: new Prisma.Decimal("9.99"),
    deliveryDate: new Date("2031-12-31T00:00:00.000Z"),
    measurementVersionId: "measurement-draft",
    revision: 9,
    effectiveAgreementVersionId: null as string | null,
  };

  type AgreementDecisionFixture = {
    id: string;
    agreementVersionId: string;
    businessId: string;
    customerId: string;
    orderId: string;
    clothingItemId: string;
    outcome: "APPROVED" | "REJECTED" | "WITHDRAWN";
    actorType: "CLIENT" | "TAILOR";
    actorUserId: string;
    clientRelationshipId: string | null;
    reason: string | null;
    decidedAt: Date;
  };

  const state = {
    calls: [] as string[],
    transactions: 0,
    business: { id: "business-1", ownerId: "tailor-1" } as {
      id: string;
      ownerId: string;
    } | null,
    order: {
      id: "order-1",
      businessId: "business-1",
      customerId: "customer-1",
    } as { id: string; businessId: string; customerId: string } | null,
    item: draftItem as typeof draftItem | null,
    session: {
      id: "session-1",
      userId: "client-1",
      capability: "CLIENT",
      expiresAt: new Date(Date.now() + 60_000),
    } as
      | {
          id: string;
          userId: string;
          capability: string;
          expiresAt: Date;
        }
      | null,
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
      {
        id: "terms-1",
        userId: "client-1",
        termsVersion: CLIENT_TERMS_VERSION,
      },
    ] as Array<{ id: string; userId: string; termsVersion: string }>,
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
    measurements: {
      [measurementRow.id]: measurementRow,
    } as Record<string, typeof measurementRow>,
    agreements: [agreementRow] as Array<typeof agreementRow>,
    agreementImages: agreementImageRows as Array<(typeof agreementImageRows)[number]>,
    decisions: [] as AgreementDecisionFixture[],
  };

  const enrichAgreement = (row: (typeof state.agreements)[number]) => ({
    ...row,
    measurementVersion: state.measurements[row.measurementVersionId] ?? null,
    clothingItem: state.item,
    decision:
      state.decisions.find((decision) => decision.agreementVersionId === row.id) ?? null,
    images: state.agreementImages
      .filter((image) => image.agreementVersionId === row.id)
      .map((image) => ({ ...image })),
  });

  const database = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) => {
        state.calls.push("business.findUnique");
        return state.business && state.business.ownerId === where.ownerId
          ? state.business
          : null;
      },
    },
    order: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("order.findFirst");
        return state.order && matchesWhere(state.order, where) ? state.order : null;
      },
    },
    clothingItem: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clothingItem.findFirst");
        return state.item && matchesWhere(state.item, where) ? state.item : null;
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
      findMany: async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: Array<{ version?: "desc"; id?: "desc" }>;
      }) => {
        state.calls.push("agreementVersion.findMany");
        const rows = state.agreements.filter((row) => matchesWhere(row, where)).map(enrichAgreement);
        if (orderBy?.some((order) => order.version === "desc")) {
          rows.sort((left, right) =>
            right.version === left.version
              ? right.id.localeCompare(left.id)
              : right.version - left.version,
          );
        }
        return rows;
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.findFirst");
        const row = state.agreements.find((entry) => matchesWhere(entry, where));
        return row ? enrichAgreement(row) : null;
      },
    },
    agreementVersionImage: {
      findFirst: async ({
        where,
      }: {
        where: Record<string, unknown>;
        include?: { asset: true };
      }) => {
        state.calls.push("agreementVersionImage.findFirst");
        const row = state.agreementImages.find((image) => matchesWhere(image, where));
        return row ? { ...row, asset: row.asset } : null;
      },
    },
    clothingItemImage: {
      findUnique: async () => {
        state.calls.push("clothingItemImage.findUnique");
        throw new Error("Historical retrieval must not read current image pointers.");
      },
    },
    $transaction: async () => {
      state.transactions += 1;
      throw new Error("Read-only retrieval must not start a transaction.");
    },
  };

  const storage: ImageStorage = { provider, environment: "test" };

  const expectedProfile = {
    id: agreementRow.id,
    orderId: agreementRow.orderId,
    clothingItemId: agreementRow.clothingItemId,
    version: agreementRow.version,
    state: "SUBMITTED" as const,
    effective: false,
    decision: null,
    description: agreementRow.description,
    notes: agreementRow.notes,
    fabricNotes: agreementRow.fabricNotes,
    styleNotes: agreementRow.styleNotes,
    price: "1234.50",
    deliveryDate: "2030-01-15",
    measurement: {
      id: measurementRow.id,
      version: measurementRow.version,
      unit: measurementRow.unit,
      note: measurementRow.note,
      recordedAt: MEASUREMENT_RECORDED_AT.toISOString(),
      entries: [
        { name: "Chest", value: "98.50" },
        { name: "Waist", value: "84.25" },
      ],
    },
    images: {
      fabric: {
        kind: "FABRIC" as const,
        original: {
          format: fabricAsset.files.original.format,
          width: fabricAsset.files.original.width,
          height: fabricAsset.files.original.height,
          bytes: fabricAsset.files.original.length,
        },
        preview: {
          format: fabricAsset.files.preview.format,
          width: fabricAsset.files.preview.width,
          height: fabricAsset.files.preview.height,
          bytes: fabricAsset.files.preview.length,
        },
      },
      style: {
        kind: "STYLE" as const,
        original: {
          format: styleAsset.files.original.format,
          width: styleAsset.files.original.width,
          height: styleAsset.files.original.height,
          bytes: styleAsset.files.original.length,
        },
        preview: {
          format: styleAsset.files.preview.format,
          width: styleAsset.files.preview.width,
          height: styleAsset.files.preview.height,
          bytes: styleAsset.files.preview.length,
        },
      },
    },
    submittedAt: STAMP.toISOString(),
  };

  return {
    state,
    database,
    provider,
    storage,
    files: {
      fabric: fabricAsset.files,
      style: styleAsset.files,
    },
    expectedProfile,
  };
}

type Fixture = ReturnType<typeof createFixture>;

function providerWithDownload(
  provider: ImageProvider,
  result: () => Promise<ProviderDownload> | ProviderDownload,
): ImageProvider {
  return {
    environment: provider.environment,
    upload: (input) => provider.upload(input),
    inspect: (publicId) => provider.inspect(publicId),
    download: async () => result(),
  };
}

test("tailor list and get return exact allowlisted immutable terms without draft or provider metadata", async () => {
  const f = createFixture();
  const list = await listItemAgreementVersions(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
  );
  assert.deepEqual(list, [f.expectedProfile]);
  const profile = await getItemAgreementVersion(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.deepEqual(profile, f.expectedProfile);

  assert.deepEqual(Object.keys(profile).sort(), [
    "clothingItemId",
    "decision",
    "deliveryDate",
    "description",
    "effective",
    "fabricNotes",
    "id",
    "images",
    "measurement",
    "notes",
    "orderId",
    "price",
    "state",
    "styleNotes",
    "submittedAt",
    "version",
  ]);
  assert.deepEqual(Object.keys(profile.measurement).sort(), [
    "entries",
    "id",
    "note",
    "recordedAt",
    "unit",
    "version",
  ]);
  assert.deepEqual(Object.keys(profile.measurement.entries[0]).sort(), ["name", "value"]);
  assert.deepEqual(Object.keys(profile.images).sort(), ["fabric", "style"]);
  assert.deepEqual(Object.keys(profile.images.fabric).sort(), ["kind", "original", "preview"]);
  assert.deepEqual(Object.keys(profile.images.fabric.original).sort(), [
    "bytes",
    "format",
    "height",
    "width",
  ]);

  const serialized = JSON.stringify({ profile, list });
  for (const forbidden of [
    "Mutable draft description",
    "Mutable draft notes",
    "9.99",
    "secret-idempotency-key-1234",
    "f".repeat(64),
    "provider-secret",
    "providerEnvironment",
    "originalProviderPublicId",
    "previewProviderPublicId",
    "assetId",
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "businessId",
    "customerId",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(f.state.transactions, 0);
  assert.equal(f.state.calls.includes("clothingItemImage.findUnique"), false);
});

test("retrieval includes decided history with effective status and allowlisted decision metadata", async () => {
  const f = createFixture();
  const base = f.state.agreements[0];
  const baseImages = f.state.agreementImages.filter(
    (image) => image.agreementVersionId === base.id,
  );
  f.state.agreements = [];
  f.state.agreementImages = [];
  f.state.decisions = [];
  const decisionTime = new Date("2026-02-03T04:05:06.000Z");

  const addVersion = (options: {
    id: string;
    version: number;
    state: "APPROVED" | "REJECTED" | "WITHDRAWN";
    outcome: "APPROVED" | "REJECTED" | "WITHDRAWN";
    actorType: "CLIENT" | "TAILOR";
    reason: string | null;
    decidedAt: Date;
  }) => {
    const row = {
      ...base,
      id: options.id,
      version: options.version,
      state: options.state,
    };
    f.state.agreements.push(row);
    for (const image of baseImages) {
      f.state.agreementImages.push({
        ...image,
        id: image.id + "-" + options.id,
        agreementVersionId: options.id,
      });
    }
    f.state.decisions.push({
      id: "internal-decision-" + options.id,
      agreementVersionId: options.id,
      businessId: row.businessId,
      customerId: row.customerId,
      orderId: row.orderId,
      clothingItemId: row.clothingItemId,
      outcome: options.outcome,
      actorType: options.actorType,
      actorUserId: "internal-actor-user-id",
      clientRelationshipId:
        options.actorType === "CLIENT" ? "internal-relationship-id" : null,
      reason: options.reason,
      decidedAt: options.decidedAt,
    });
    return row;
  };

  const rejected = addVersion({
    id: "agreement-rejected",
    version: 1,
    state: "REJECTED",
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: "Please shorten the sleeves.",
    decidedAt: decisionTime,
  });
  addVersion({
    id: "agreement-withdrawn",
    version: 2,
    state: "WITHDRAWN",
    outcome: "WITHDRAWN",
    actorType: "TAILOR",
    reason: "Fabric is unavailable.",
    decidedAt: decisionTime,
  });
  const approved = addVersion({
    id: "agreement-approved",
    version: 3,
    state: "APPROVED",
    outcome: "APPROVED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: decisionTime,
  });
  f.state.item!.effectiveAgreementVersionId = approved.id;

  const list = await listItemAgreementVersions(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
  );
  assert.deepEqual(
    list.map((profile) => ({
      id: profile.id,
      state: profile.state,
      effective: profile.effective,
      decision: profile.decision,
    })),
    [
      {
        id: "agreement-approved",
        state: "APPROVED",
        effective: true,
        decision: {
          outcome: "APPROVED",
          actorType: "CLIENT",
          reason: null,
          decidedAt: decisionTime.toISOString(),
        },
      },
      {
        id: "agreement-withdrawn",
        state: "WITHDRAWN",
        effective: false,
        decision: {
          outcome: "WITHDRAWN",
          actorType: "TAILOR",
          reason: "Fabric is unavailable.",
          decidedAt: decisionTime.toISOString(),
        },
      },
      {
        id: "agreement-rejected",
        state: "REJECTED",
        effective: false,
        decision: {
          outcome: "REJECTED",
          actorType: "CLIENT",
          reason: "Please shorten the sleeves.",
          decidedAt: decisionTime.toISOString(),
        },
      },
    ],
  );

  for (const profile of list) {
    assert.equal(profile.decision !== null, true);
    assert.deepEqual(Object.keys(profile.decision!).sort(), [
      "actorType",
      "decidedAt",
      "outcome",
      "reason",
    ]);
  }
  const relationshipList = await listClientRelationshipAgreementVersions(
    f.database as never,
    clientSession(),
    "relationship-1",
  );
  assert.deepEqual(
    relationshipList.map((profile) => profile.id),
    ["agreement-approved", "agreement-withdrawn", "agreement-rejected"],
  );
  const relationshipGet = await getClientRelationshipAgreementVersion(
    f.database as never,
    clientSession(),
    "relationship-1",
    rejected.id,
  );
  assert.equal(relationshipGet.decision?.reason, "Please shorten the sleeves.");

  const serialized = JSON.stringify({ list, relationshipList, relationshipGet });
  for (const forbidden of [
    "internal-actor-user-id",
    "internal-relationship-id",
    "internal-decision-",
    "actorUserId",
    "clientRelationshipId",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }

  const decidedImage = await readItemAgreementImage(
    f.database as never,
    f.storage,
    tailorSession(),
    "order-1",
    "item-1",
    approved.id,
    "FABRIC",
    "original",
  );
  assert.deepEqual(decidedImage.bytes, f.files.fabric.original.bytes);
  assert.equal(f.state.transactions, 0);
});

test("retrieval rejects inconsistent decided-version metadata safely", async () => {
  const cases: Array<{
    label: string;
    mutate: (f: Fixture) => void;
    expected: number;
  }> = [
    {
      label: "approved version without decision",
      mutate: (f) => {
        f.state.agreements[0].state = "APPROVED";
      },
      expected: 503,
    },
    {
      label: "submitted version with decision",
      mutate: (f) => {
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "REJECTED",
          actorType: "CLIENT",
          actorUserId: "client-1",
          clientRelationshipId: "relationship-1",
          reason: null,
          decidedAt: STAMP,
        });
      },
      expected: 503,
    },
    {
      label: "decision outcome does not match version state",
      mutate: (f) => {
        f.state.agreements[0].state = "APPROVED";
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "REJECTED",
          actorType: "CLIENT",
          actorUserId: "client-1",
          clientRelationshipId: "relationship-1",
          reason: null,
          decidedAt: STAMP,
        });
      },
      expected: 503,
    },
    {
      label: "approval with reason",
      mutate: (f) => {
        f.state.agreements[0].state = "APPROVED";
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "APPROVED",
          actorType: "CLIENT",
          actorUserId: "client-1",
          clientRelationshipId: "relationship-1",
          reason: "Not allowed.",
          decidedAt: STAMP,
        });
      },
      expected: 503,
    },
    {
      label: "withdrawal without reason",
      mutate: (f) => {
        f.state.agreements[0].state = "WITHDRAWN";
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "WITHDRAWN",
          actorType: "TAILOR",
          actorUserId: "tailor-1",
          clientRelationshipId: null,
          reason: null,
          decidedAt: STAMP,
        });
      },
      expected: 503,
    },
    {
      label: "decision actor type does not match outcome",
      mutate: (f) => {
        f.state.agreements[0].state = "WITHDRAWN";
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "WITHDRAWN",
          actorType: "CLIENT",
          actorUserId: "client-1",
          clientRelationshipId: "relationship-1",
          reason: "Invalid actor.",
          decidedAt: STAMP,
        });
      },
      expected: 503,
    },
    {
      label: "effective pointer targets a rejected version",
      mutate: (f) => {
        f.state.agreements[0].state = "REJECTED";
        f.state.decisions.push({
          id: "decision-invalid",
          agreementVersionId: f.state.agreements[0].id,
          businessId: "business-1",
          customerId: "customer-1",
          orderId: "order-1",
          clothingItemId: "item-1",
          outcome: "REJECTED",
          actorType: "CLIENT",
          actorUserId: "client-1",
          clientRelationshipId: "relationship-1",
          reason: "Rejected.",
          decidedAt: STAMP,
        });
        f.state.item!.effectiveAgreementVersionId = f.state.agreements[0].id;
      },
      expected: 503,
    },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      getItemAgreementVersion(
        f.database as never,
        tailorSession(),
        "order-1",
        "item-1",
        "agreement-1",
      ),
      status(entry.expected),
      entry.label,
    );
  }
});

test("client list and get return the same immutable snapshot inside the authorized relationship", async () => {
  const f = createFixture();
  const list = await listClientAgreementVersions(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
  );
  assert.deepEqual(list, [f.expectedProfile]);
  const profile = await getClientAgreementVersion(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.deepEqual(profile, f.expectedProfile);
  assert.ok(f.state.calls.includes("session.findUnique"));
  assert.ok(f.state.calls.includes("verifiedEmail.findFirst"));
  assert.ok(f.state.calls.includes("clientTermsAcceptance.findFirst"));
  assert.ok(f.state.calls.includes("clientRelationship.findFirst"));
  assert.equal(f.state.transactions, 0);
});

test("tailor retrieval rejects unauthorized, cross-business and invalid scope without transactions", async () => {
  const cases: Array<{
    label: string;
    mutate: (f: Fixture) => void;
    session: VerifiedSessionInput;
    orderId: string;
    itemId: string;
    expected: number;
  }> = [
    { label: "anonymous", mutate: () => {}, session: null, orderId: "order-1", itemId: "item-1", expected: 401 },
    { label: "unverified tailor", mutate: () => {}, session: tailorSession("tailor-1", "TAILOR", false), orderId: "order-1", itemId: "item-1", expected: 403 },
    { label: "client capability", mutate: () => {}, session: tailorSession("tailor-1", "CLIENT"), orderId: "order-1", itemId: "item-1", expected: 403 },
    { label: "no capability", mutate: () => {}, session: tailorSession("tailor-1", "NONE"), orderId: "order-1", itemId: "item-1", expected: 403 },
    {
      label: "tailor without business",
      mutate: (f) => { f.state.business = null; },
      session: tailorSession(),
      orderId: "order-1",
      itemId: "item-1",
      expected: 409,
    },
    {
      label: "another business's order",
      mutate: (f) => {
        if (f.state.order) f.state.order.businessId = "business-2";
      },
      session: tailorSession(),
      orderId: "order-1",
      itemId: "item-1",
      expected: 404,
    },
    {
      label: "order's item belongs to another order",
      mutate: (f) => {
        if (f.state.item) f.state.item.orderId = "order-2";
      },
      session: tailorSession(),
      orderId: "order-1",
      itemId: "item-1",
      expected: 404,
    },
    {
      label: "item customer differs from order customer",
      mutate: (f) => {
        if (f.state.item) f.state.item.customerId = "customer-2";
      },
      session: tailorSession(),
      orderId: "order-1",
      itemId: "item-1",
      expected: 404,
    },
    { label: "invalid order identifier", mutate: () => {}, session: tailorSession(), orderId: "bad order!", itemId: "item-1", expected: 404 },
    { label: "invalid item identifier", mutate: () => {}, session: tailorSession(), orderId: "order-1", itemId: "bad item!", expected: 404 },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      listItemAgreementVersions(
        f.database as never,
        entry.session,
        entry.orderId,
        entry.itemId,
      ),
      status(entry.expected),
      entry.label,
    );
    assert.equal(f.state.transactions, 0, entry.label);
    assert.equal(f.state.calls.includes("clothingItemImage.findUnique"), false, entry.label);
  }

  const unknown = createFixture();
  await assert.rejects(
    getItemAgreementVersion(
      unknown.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-unrelated",
    ),
    status(404),
  );
  await assert.rejects(
    getItemAgreementVersion(
      unknown.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "bad version id!",
    ),
    status(404),
  );
});

test("client retrieval enforces persisted session, verified identity, Terms, active relationship and exact scope", async () => {
  type ClientCase = {
    label: string;
    mutate: (f: Fixture) => void;
    session: VerifiedSessionInput;
    relationshipId?: string;
    orderId?: string;
    itemId?: string;
    expected: number;
  };

  const cases: ClientCase[] = [
    { label: "anonymous", mutate: () => {}, session: null, expected: 401 },
    { label: "in-memory expired session", mutate: () => {}, session: clientSession({ expiresAt: new Date(Date.now() - 1_000) }), expected: 401 },
    { label: "unverified in-memory identity", mutate: () => {}, session: clientSession({ verified: false }), expected: 403 },
    { label: "tailor capability", mutate: () => {}, session: clientSession({ capability: "TAILOR" }), expected: 403 },
    { label: "no capability", mutate: () => {}, session: clientSession({ capability: "NONE" }), expected: 403 },
    {
      label: "missing persisted session",
      mutate: (f) => { f.state.session = null; },
      session: clientSession(),
      expected: 401,
    },
    {
      label: "persisted session belongs to another user",
      mutate: (f) => { if (f.state.session) f.state.session.userId = "client-2"; },
      session: clientSession(),
      expected: 401,
    },
    {
      label: "persisted session expired",
      mutate: (f) => { if (f.state.session) f.state.session.expiresAt = new Date(Date.now() - 1_000); },
      session: clientSession(),
      expected: 401,
    },
    {
      label: "persisted session lacks CLIENT capability",
      mutate: (f) => { if (f.state.session) f.state.session.capability = "TAILOR"; },
      session: clientSession(),
      expected: 401,
    },
    {
      label: "missing persisted user",
      mutate: (f) => { f.state.user = null; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "persisted user email unverified",
      mutate: (f) => { if (f.state.user) f.state.user.emailVerified = false; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "persisted user email missing",
      mutate: (f) => { if (f.state.user) f.state.user.email = "   "; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "missing VerifiedEmail",
      mutate: (f) => { f.state.verifiedEmail = null; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "VerifiedEmail belongs to another user",
      mutate: (f) => { if (f.state.verifiedEmail) f.state.verifiedEmail.userId = "client-2"; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "VerifiedEmail address differs",
      mutate: (f) => { if (f.state.verifiedEmail) f.state.verifiedEmail.email = "other@example.invalid"; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "missing current Terms acceptance",
      mutate: (f) => { f.state.terms = []; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "stale Terms version only",
      mutate: (f) => { f.state.terms = [{ id: "terms-old", userId: "client-1", termsVersion: "old-terms" }]; },
      session: clientSession(),
      expected: 403,
    },
    {
      label: "missing relationship",
      mutate: (f) => { f.state.relationship = null; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "revoked relationship",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.state = "REVOKED"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "relationship belongs to another user",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.userId = "client-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "relationship email differs",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.email = "other@example.invalid"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "relationship VerifiedEmail differs",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.verifiedEmailId = "verified-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "relationship customer differs from order customer",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.customerId = "customer-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "relationship business differs from order business",
      mutate: (f) => { if (f.state.relationship) f.state.relationship.businessId = "business-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "order belongs to another business",
      mutate: (f) => { if (f.state.order) f.state.order.businessId = "business-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "order belongs to another customer",
      mutate: (f) => { if (f.state.order) f.state.order.customerId = "customer-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "item belongs to another order",
      mutate: (f) => { if (f.state.item) f.state.item.orderId = "order-2"; },
      session: clientSession(),
      expected: 404,
    },
    {
      label: "item belongs to another customer",
      mutate: (f) => { if (f.state.item) f.state.item.customerId = "customer-2"; },
      session: clientSession(),
      expected: 404,
    },
    { label: "invalid relationship identifier", mutate: () => {}, session: clientSession(), relationshipId: "bad relationship!", expected: 404 },
    { label: "invalid order identifier", mutate: () => {}, session: clientSession(), orderId: "bad order!", expected: 404 },
    { label: "invalid item identifier", mutate: () => {}, session: clientSession(), itemId: "bad item!", expected: 404 },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      listClientAgreementVersions(
        f.database as never,
        entry.session,
        entry.relationshipId ?? "relationship-1",
        entry.orderId ?? "order-1",
        entry.itemId ?? "item-1",
      ),
      status(entry.expected),
      entry.label,
    );
    assert.equal(f.state.transactions, 0, entry.label);
    assert.equal(f.state.calls.includes("clothingItemImage.findUnique"), false, entry.label);
  }

  const unknown = createFixture();
  await assert.rejects(
    getClientAgreementVersion(
      unknown.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "agreement-unrelated",
    ),
    status(404),
  );
  await assert.rejects(
    getClientAgreementVersion(
      unknown.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "bad version id!",
    ),
    status(404),
  );
});

test("historical image delivery reads AgreementVersionImage assets for tailor and client without current pointers", async () => {
  const f = createFixture();
  const tailorOriginal = await readItemAgreementImage(
    f.database as never,
    f.storage,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    "FABRIC",
    "original",
  );
  assert.deepEqual(tailorOriginal.bytes, f.files.fabric.original.bytes);
  assert.equal(tailorOriginal.contentType, "image/jpeg");
  assert.equal(tailorOriginal.filename, "fabric-original.jpg");

  const tailorPreview = await readItemAgreementImage(
    f.database as never,
    f.storage,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    "fabric",
    "preview",
  );
  assert.deepEqual(tailorPreview.bytes, f.files.fabric.preview.bytes);
  assert.equal(tailorPreview.contentType, "image/webp");
  assert.equal(tailorPreview.filename, "fabric-preview.webp");

  const clientStyle = await readClientAgreementImage(
    f.database as never,
    f.storage,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    "agreement-1",
    "STYLE",
    "original",
  );
  assert.deepEqual(clientStyle.bytes, f.files.style.original.bytes);
  assert.equal(clientStyle.contentType, "image/jpeg");
  assert.equal(clientStyle.filename, "style-original.jpg");

  assert.ok(
    f.state.calls.filter((call) => call === "agreementVersionImage.findFirst").length >= 6,
  );
  assert.ok(
    f.state.calls.filter((call) => call === "agreementVersion.findFirst").length >= 6,
  );
  assert.equal(f.state.calls.includes("clothingItemImage.findUnique"), false);
  assert.equal(f.state.transactions, 0);
});

test("historical image delivery rejects invalid kinds, variants and asset references before provider access", async () => {
  for (const [kind, variant] of [
    ["OTHER", "original"],
    ["FABRIC", "thumbnail"],
    ["", "preview"],
    [undefined, "original"],
  ] as const) {
    const f = createFixture();
    await assert.rejects(
      readItemAgreementImage(
        f.database as never,
        f.storage,
        tailorSession(),
        "order-1",
        "item-1",
        "agreement-1",
        kind,
        variant,
      ),
      status(404),
      String(kind) + "/" + String(variant),
    );
    assert.equal(f.state.calls.includes("agreementVersion.findFirst"), false);
    assert.equal(f.state.transactions, 0);
  }

  const client = createFixture();
  await assert.rejects(
    readClientAgreementImage(
      client.database as never,
      client.storage,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "agreement-1",
      "OTHER",
      "original",
    ),
    status(404),
  );

  const invalidReferences: Array<{
    label: string;
    mutate: (f: Fixture) => void;
  }> = [
    {
      label: "missing agreement image reference",
      mutate: (f) => { f.state.agreementImages = []; },
    },
    {
      label: "asset id mismatch",
      mutate: (f) => { f.state.agreementImages[0].assetId = "other-asset"; },
    },
    {
      label: "asset kind mismatch",
      mutate: (f) => {
        (f.state.agreementImages[0].asset as { kind: ImageKind }).kind = "STYLE";
      },
    },
    {
      label: "asset business mismatch",
      mutate: (f) => { f.state.agreementImages[0].asset.businessId = "business-2"; },
    },
    {
      label: "asset order mismatch",
      mutate: (f) => { f.state.agreementImages[0].asset.orderId = "order-2"; },
    },
    {
      label: "asset item mismatch",
      mutate: (f) => { f.state.agreementImages[0].asset.clothingItemId = "item-2"; },
    },
    {
      label: "agreement image scope mismatch",
      mutate: (f) => { f.state.agreementImages[0].clothingItemId = "item-2"; },
    },
  ];

  for (const entry of invalidReferences) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      readItemAgreementImage(
        f.database as never,
        f.storage,
        tailorSession(),
        "order-1",
        "item-1",
        "agreement-1",
        "FABRIC",
        "original",
      ),
      status(404),
      entry.label,
    );
    assert.equal(f.state.transactions, 0, entry.label);
  }

  const missingImage = createFixture();
  missingImage.state.agreementImages = [];
  await assert.rejects(
    getItemAgreementVersion(
      missingImage.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
    ),
    status(503),
  );
});

test("provider failures and byte integrity failures are sanitized and never release bytes", async () => {
  const failed = createFixture();
  failed.provider.failNextDownload = "error";
  await assert.rejects(
    readItemAgreementImage(
      failed.database as never,
      failed.storage,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(502)(error) &&
      error instanceof RequestError &&
      error.message === "The picture is temporarily unavailable. Please try again.",
  );

  const recovered = await readItemAgreementImage(
    failed.database as never,
    failed.storage,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    "FABRIC",
    "original",
  );
  assert.deepEqual(recovered.bytes, failed.files.fabric.original.bytes);

  const missingProvider = new FakeImageProvider("fake:test");
  const missingStorage: ImageStorage = { provider: missingProvider, environment: "test" };
  await assert.rejects(
    readItemAgreementImage(
      failed.database as never,
      missingStorage,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    status(502),
  );

  const integrityCases: Array<{
    label: string;
    result: (f: Fixture) => ProviderDownload;
  }> = [
    {
      label: "wrong byte length",
      result: () => ({
        status: "found",
        bytes: new TextEncoder().encode("short"),
        contentType: "image/jpeg",
      }),
    },
    {
      label: "wrong content type",
      result: (f) => ({
        status: "found",
        bytes: f.files.fabric.original.bytes,
        contentType: "image/png",
      }),
    },
    {
      label: "wrong SHA-256 with matching length",
      result: (f) => {
        const bytes = new Uint8Array(f.files.fabric.original.bytes);
        bytes[0] = bytes[0] === 0 ? 1 : 0;
        return {
          status: "found",
          bytes,
          contentType: "image/jpeg",
        };
      },
    },
  ];

  for (const entry of integrityCases) {
    const f = createFixture();
    const tampered = providerWithDownload(f.provider, () => entry.result(f));
    await assert.rejects(
      readItemAgreementImage(
        f.database as never,
        { provider: tampered, environment: "test" },
        tailorSession(),
        "order-1",
        "item-1",
        "agreement-1",
        "FABRIC",
        "original",
      ),
      (error: unknown) =>
        status(502)(error) &&
        error instanceof RequestError &&
        error.message === "The picture could not be verified. Please try again.",
      entry.label,
    );
    assert.equal(f.state.transactions, 0, entry.label);
  }

  const environmentMismatch = createFixture();
  await assert.rejects(
    readItemAgreementImage(
      environmentMismatch.database as never,
      {
        provider: new FakeImageProvider("fake:other"),
        environment: "test",
      },
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    status(503),
  );
});

test("historical image revalidation rejects ownership and asset reference changes during provider retrieval", async () => {
  const ownershipChanged = createFixture();
  const ownershipProvider = providerWithDownload(ownershipChanged.provider, async () => {
    if (ownershipChanged.state.order) {
      ownershipChanged.state.order.businessId = "business-2";
    }
    return {
      status: "found",
      bytes: ownershipChanged.files.fabric.original.bytes,
      contentType: "image/jpeg",
    };
  });
  await assert.rejects(
    readItemAgreementImage(
      ownershipChanged.database as never,
      { provider: ownershipProvider, environment: "test" },
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Order not found.",
  );
  assert.equal(ownershipChanged.state.transactions, 0);

  const referenceChanged = createFixture();
  const referenceProvider = providerWithDownload(referenceChanged.provider, async () => {
    referenceChanged.state.agreementImages[0].assetId = "asset-swapped-during-download";
    return {
      status: "found",
      bytes: referenceChanged.files.fabric.original.bytes,
      contentType: "image/jpeg",
    };
  });
  await assert.rejects(
    readItemAgreementImage(
      referenceChanged.database as never,
      { provider: referenceProvider, environment: "test" },
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Picture not found.",
  );
  assert.equal(referenceChanged.state.transactions, 0);
});

test("client authorization is revalidated after provider retrieval before bytes are released", async () => {
  const revocation = createFixture();
  const revocationProvider = providerWithDownload(revocation.provider, async () => {
    revocation.state.relationship!.state = "REVOKED";
    return {
      status: "found",
      bytes: revocation.files.fabric.original.bytes,
      contentType: "image/jpeg",
    };
  });
  await assert.rejects(
    readClientAgreementImage(
      revocation.database as never,
      { provider: revocationProvider, environment: "test" },
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Relationship not found.",
  );
  assert.equal(revocation.state.relationship?.state, "REVOKED");
  assert.equal(revocation.state.transactions, 0);

  const termsRemoval = createFixture();
  const termsProvider = providerWithDownload(termsRemoval.provider, async () => {
    termsRemoval.state.terms = [];
    return {
      status: "found",
      bytes: termsRemoval.files.fabric.original.bytes,
      contentType: "image/jpeg",
    };
  });
  await assert.rejects(
    readClientAgreementImage(
      termsRemoval.database as never,
      { provider: termsProvider, environment: "test" },
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(403)(error) &&
      error instanceof RequestError &&
      error.message === "Accept the current client terms to continue.",
  );

  const sessionExpiry = createFixture();
  const sessionProvider = providerWithDownload(sessionExpiry.provider, async () => {
    sessionExpiry.state.session!.expiresAt = new Date(Date.now() - 1_000);
    return {
      status: "found",
      bytes: sessionExpiry.files.fabric.original.bytes,
      contentType: "image/jpeg",
    };
  });
  await assert.rejects(
    readClientAgreementImage(
      sessionExpiry.database as never,
      { provider: sessionProvider, environment: "test" },
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      "agreement-1",
      "FABRIC",
      "original",
    ),
    (error: unknown) =>
      status(401)(error) &&
      error instanceof RequestError &&
      error.message === "Sign in to continue.",
  );
});

test("relationship-scoped client retrieval lists only that relationship's agreement profiles", async () => {
  const f = createFixture();
  const base = f.state.agreements[0];
  f.state.agreements.push(
    { ...base, id: "agreement-other-business", businessId: "business-2" } as never,
    { ...base, id: "agreement-other-customer", customerId: "customer-2" } as never,
  );

  const list = await listClientRelationshipAgreementVersions(
    f.database as never,
    clientSession(),
    "relationship-1",
  );
  assert.deepEqual(list, [f.expectedProfile]);
  const profile = await getClientRelationshipAgreementVersion(
    f.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
  );
  assert.deepEqual(profile, f.expectedProfile);
  assert.equal("idempotencyKey" in profile, false);
  assert.equal("requestFingerprint" in profile, false);
  assert.equal("sourceRevision" in profile, false);
  assert.equal(f.state.transactions, 0);

  await assert.rejects(
    () =>
      getClientRelationshipAgreementVersion(
        f.database as never,
        clientSession(),
        "relationship-1",
        "agreement-other-business",
      ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Agreement version not found.",
  );
  f.state.relationship!.state = "REVOKED";
  await assert.rejects(
    () =>
      listClientRelationshipAgreementVersions(
        f.database as never,
        clientSession(),
        "relationship-1",
      ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Relationship not found.",
  );
  await assert.rejects(
    () =>
      getClientRelationshipAgreementVersion(
        f.database as never,
        clientSession(),
        "relationship-1",
        "agreement-1",
      ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Relationship not found.",
  );
});

test("relationship-scoped historical image delivery authorizes the exact relationship and version", async () => {
  const f = createFixture();
  const preview = await readClientRelationshipAgreementImage(
    f.database as never,
    f.storage,
    clientSession(),
    "relationship-1",
    "agreement-1",
    "FABRIC",
    "preview",
  );
  assert.deepEqual(Buffer.from(preview.bytes), Buffer.from(f.files.fabric.preview.bytes));
  assert.equal(preview.contentType, "image/webp");

  const original = await readClientRelationshipAgreementImage(
    f.database as never,
    f.storage,
    clientSession(),
    "relationship-1",
    "agreement-1",
    "STYLE",
    "original",
  );
  assert.deepEqual(Buffer.from(original.bytes), Buffer.from(f.files.style.original.bytes));

  await assert.rejects(
    () =>
      readClientRelationshipAgreementImage(
        f.database as never,
        f.storage,
        clientSession(),
        "relationship-1",
        "agreement-missing",
        "FABRIC",
        "original",
      ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Picture not found.",
  );

  f.state.relationship!.state = "REVOKED";
  await assert.rejects(
    () =>
      readClientRelationshipAgreementImage(
        f.database as never,
        f.storage,
        clientSession(),
        "relationship-1",
        "agreement-1",
        "FABRIC",
        "original",
      ),
    (error: unknown) =>
      status(404)(error) &&
      error instanceof RequestError &&
      error.message === "Relationship not found.",
  );
});
