import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import {
  agreementSubmissionFingerprint,
  submitAgreementVersion,
} from "../../src/modules/agreement/service.ts";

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

type BusinessRow = { id: string; ownerId: string };
type OrderRow = { id: string; businessId: string; customerId: string };
type ItemRow = {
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
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};
type MeasurementRow = {
  id: string;
  businessId: string;
  customerId: string;
  entries: number;
};
type ImageKind = "FABRIC" | "STYLE";
type PointerRow = {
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
type AgreementRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: "SUBMITTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  price: Prisma.Decimal;
  deliveryDate: Date;
  measurementVersionId: string;
  sourceRevision: number;
  idempotencyKey: string;
  requestFingerprint: string;
  submittedAt: Date;
};
type AgreementImageRow = {
  id: string;
  agreementVersionId: string;
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKind;
  assetId: string;
  createdAt: Date;
};
type AgreementCreateData = Omit<AgreementRow, "id" | "submittedAt">;
type AgreementImageCreateData = Omit<AgreementImageRow, "id" | "createdAt">;

function defaultItem(overrides: Partial<ItemRow> = {}): ItemRow {
  return {
    id: "item-1",
    orderId: "order-1",
    customerId: "customer-1",
    description: "Draft garment",
    notes: "General note.",
    fabricNotes: "Fabric note.",
    styleNotes: "Style note.",
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    revision: 4,
    createdAt: stamp,
    updatedAt: stamp,
    ...overrides,
  };
}

function pointer(kind: ImageKind, assetId: string, overrides: Partial<PointerRow> = {}): PointerRow {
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

const request = (overrides: Record<string, unknown> = {}) => ({
  expectedRevision: 4,
  expectedFabricAssetId: "asset-fabric",
  expectedStyleAssetId: "asset-style",
  idempotencyKey: "a".repeat(16),
  ...overrides,
});

type RequestShape = ReturnType<typeof request>;

function fingerprintFor(overrides: Partial<RequestShape> = {}, scope: {
  businessId?: string;
  orderId?: string;
  clothingItemId?: string;
} = {}) {
  const input = request(overrides);
  return agreementSubmissionFingerprint({
    businessId: scope.businessId ?? "business-1",
    orderId: scope.orderId ?? "order-1",
    clothingItemId: scope.clothingItemId ?? "item-1",
    expectedRevision: input.expectedRevision,
    expectedFabricAssetId: input.expectedFabricAssetId,
    expectedStyleAssetId: input.expectedStyleAssetId,
    idempotencyKey: input.idempotencyKey,
  });
}

function agreementRow(overrides: Partial<AgreementRow> = {}): AgreementRow {
  return {
    id: "agreement-existing",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    version: 1,
    state: "SUBMITTED",
    description: "Original submitted terms",
    notes: "Original notes",
    fabricNotes: "Original fabric notes",
    styleNotes: "Original style notes",
    price: new Prisma.Decimal("125.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    sourceRevision: 4,
    idempotencyKey: "a".repeat(16),
    requestFingerprint: fingerprintFor(),
    submittedAt: stamp,
    ...overrides,
  };
}

const p2002 = (target = "AgreementVersion_clothingItemId_idempotencyKey_key") => ({
  code: "P2002",
  meta: { target },
});

type FixtureOptions = {
  business?: BusinessRow | null;
  order?: OrderRow | null;
  item?: Partial<ItemRow> | null;
  measurement?: MeasurementRow | null;
  fabric?: PointerRow | null;
  style?: PointerRow | null;
  agreements?: AgreementRow[];
  failImageCreate?: boolean;
  raceAgreement?: AgreementRow;
  agreementCreateP2002?: boolean;
};

function fixture(options: FixtureOptions = {}) {
  const state = {
    business:
      options.business === undefined
        ? { id: "business-1", ownerId: "owner" }
        : options.business,
    order:
      options.order === undefined
        ? { id: "order-1", businessId: "business-1", customerId: "customer-1" }
        : options.order,
    item:
      options.item === null
        ? null
        : defaultItem(options.item ?? {}),
    measurement:
      options.measurement === undefined
        ? { id: "measurement-1", businessId: "business-1", customerId: "customer-1", entries: 1 }
        : options.measurement,
    fabric:
      options.fabric === undefined ? pointer("FABRIC", "asset-fabric") : options.fabric,
    style:
      options.style === undefined ? pointer("STYLE", "asset-style") : options.style,
    agreements: [...(options.agreements ?? [])],
    images: [] as AgreementImageRow[],
  };
  const calls: string[] = [];
  const writes: Array<{ type: string; data: unknown }> = [];
  let agreementSequence = 1;
  let imageSequence = 1;
  let chain = Promise.resolve();

  const findAgreementByKey = (where: {
    clothingItemId_idempotencyKey: { clothingItemId: string; idempotencyKey: string };
  }) => {
    const key = where.clothingItemId_idempotencyKey;
    return (
      state.agreements.find(
        (row) =>
          row.clothingItemId === key.clothingItemId && row.idempotencyKey === key.idempotencyKey,
      ) ?? null
    );
  };

  const transactionClient = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) => {
        calls.push("business.findUnique");
        return state.business && state.business.ownerId === where.ownerId
          ? state.business
          : null;
      },
    },
    order: {
      findFirst: async ({ where }: { where: { id: string; businessId: string } }) => {
        calls.push("order.findFirst");
        return state.order &&
          state.order.id === where.id &&
          state.order.businessId === where.businessId
          ? state.order
          : null;
      },
    },
    clothingItem: {
      findFirst: async ({ where }: { where: { id: string; orderId: string } }) => {
        calls.push("item.findFirst");
        return state.item &&
          state.item.id === where.id &&
          state.item.orderId === where.orderId
          ? state.item
          : null;
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      const [itemId, orderId] = values;
      if (query.includes('FROM "ClothingItemImage"')) {
        calls.push("lock.images");
        return state.item && state.item.id === itemId && state.item.orderId === orderId
          ? [{ id: "pointer-fabric" }, { id: "pointer-style" }]
          : [];
      }
      calls.push("lock.item");
      return state.item && state.item.id === itemId && state.item.orderId === orderId
        ? [{ id: itemId }]
        : [];
    },
    agreementVersion: {
      findUnique: async ({
        where,
      }: {
        where: { clothingItemId_idempotencyKey: { clothingItemId: string; idempotencyKey: string } };
      }) => {
        calls.push("agreement.findUnique");
        return findAgreementByKey(where);
      },
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: {
          clothingItemId: string;
          state?: "SUBMITTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
        };
        orderBy?: { version: "desc" };
      }) => {
        calls.push("agreement.findFirst");
        if (where.state) {
          const unresolved = state.agreements.find(
            (row) => row.clothingItemId === where.clothingItemId && row.state === where.state,
          );
          return unresolved ? { id: unresolved.id } : null;
        }
        if (orderBy?.version === "desc") {
          const latest = state.agreements
            .filter((row) => row.clothingItemId === where.clothingItemId)
            .sort((left, right) => right.version - left.version)[0];
          return latest ? { version: latest.version } : null;
        }
        return null;
      },
      create: async ({ data }: { data: AgreementCreateData }) => {
        calls.push("agreement.create");
        if (options.agreementCreateP2002 || options.raceAgreement) throw p2002();
        const row: AgreementRow = {
          id: "agreement-" + agreementSequence++,
          submittedAt: stamp,
          ...data,
        };
        state.agreements.push(row);
        writes.push({ type: "agreement.create", data });
        return row;
      },
    },
    agreementVersionImage: {
      createMany: async ({ data }: { data: AgreementImageCreateData[] }) => {
        calls.push("agreementImage.createMany");
        if (options.failImageCreate) throw new Error("Synthetic image persistence failure");
        const rows = data.map((entry) => ({
          id: "agreement-image-" + imageSequence++,
          createdAt: stamp,
          ...entry,
        }));
        state.images.push(...rows);
        writes.push({ type: "agreementImage.createMany", data });
        return { count: rows.length };
      },
    },
    measurementVersion: {
      findFirst: async ({
        where,
      }: {
        where: { id: string; customerId: string; businessId: string };
      }) => {
        calls.push("measurement.findFirst");
        const measurement = state.measurement;
        if (
          !measurement ||
          measurement.id !== where.id ||
          measurement.customerId !== where.customerId ||
          measurement.businessId !== where.businessId
        ) {
          return null;
        }
        return { id: measurement.id, _count: { entries: measurement.entries } };
      },
    },
    clothingItemImage: {
      findUnique: async ({
        where,
      }: {
        where: { clothingItemId_kind: { clothingItemId: string; kind: ImageKind } };
      }) => {
        calls.push("image.findUnique");
        return where.clothingItemId_kind.kind === "FABRIC" ? state.fabric : state.style;
      },
    },
  };

  const database = {
    ...transactionClient,
    agreementVersion: {
      ...transactionClient.agreementVersion,
      findUnique: async ({
        where,
      }: {
        where: { clothingItemId_idempotencyKey: { clothingItemId: string; idempotencyKey: string } };
      }) => {
        calls.push("agreement.findUnique.outer");
        if (options.raceAgreement) {
          const key = where.clothingItemId_idempotencyKey;
          if (
            options.raceAgreement.clothingItemId === key.clothingItemId &&
            options.raceAgreement.idempotencyKey === key.idempotencyKey
          ) {
            return options.raceAgreement;
          }
        }
        return findAgreementByKey(where);
      },
    },
    $transaction: async <T>(run: (client: typeof transactionClient) => Promise<T>): Promise<T> => {
      const previous = chain;
      let release!: () => void;
      chain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      const agreementsBefore = state.agreements;
      const imagesBefore = state.images;
      const writesBefore = writes.length;
      state.agreements = [...agreementsBefore];
      state.images = [...imagesBefore];
      try {
        return await run(transactionClient);
      } catch (error) {
        state.agreements = agreementsBefore;
        state.images = imagesBefore;
        writes.length = writesBefore;
        throw error;
      } finally {
        release();
      }
    },
  };

  return { database, state, calls, writes };
}

test("submission fingerprint is deterministic, scope-bound and changes with request data", () => {
  const base = fingerprintFor();
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(base, fingerprintFor());
  assert.notEqual(base, fingerprintFor({ expectedRevision: 5 }));
  assert.notEqual(base, fingerprintFor({ expectedFabricAssetId: "asset-other" }));
  assert.notEqual(base, fingerprintFor({ expectedStyleAssetId: "asset-other" }));
  assert.notEqual(base, fingerprintFor({ idempotencyKey: "b".repeat(16) }));
  assert.notEqual(base, fingerprintFor({}, { clothingItemId: "item-2" }));
  assert.notEqual(base, fingerprintFor({}, { orderId: "order-2" }));
  assert.notEqual(base, fingerprintFor({}, { businessId: "business-2" }));
});

test("malformed submission requests are rejected before any transaction or database access", async () => {
  let transactions = 0;
  const database = {
    $transaction: async () => {
      transactions += 1;
      throw new Error("transaction must not start");
    },
  };
  for (const invalid of [
    { ...request(), extra: true },
    { ...request(), description: "Injected term" },
    { ...request(), expectedRevision: -1 },
    { ...request(), expectedFabricAssetId: "bad id" },
    { ...request(), idempotencyKey: "short" },
  ]) {
    await assert.rejects(
      submitAgreementVersion(database as never, identity(), "order-1", "item-1", invalid),
      status(400),
    );
  }
  assert.equal(transactions, 0);
});

test("submission requires verified tailor capability and exact business, order and item scope", async () => {
  const cases: Array<[string, FixtureOptions, VerifiedSessionInput, number, string, string]> = [
    ["anonymous", {}, null, 401, "order-1", "item-1"],
    ["unverified tailor", {}, identity("owner", "TAILOR", false), 403, "order-1", "item-1"],
    ["client capability", {}, identity("owner", "CLIENT"), 403, "order-1", "item-1"],
    ["no tailor capability", {}, identity("owner", "NONE"), 403, "order-1", "item-1"],
    [
      "tailor without a business",
      { business: null },
      identity("owner"),
      409,
      "order-1",
      "item-1",
    ],
    [
      "another business's order",
      { order: { id: "order-1", businessId: "business-2", customerId: "customer-1" } },
      identity("owner"),
      404,
      "order-1",
      "item-1",
    ],
    [
      "another owner's item",
      { item: { orderId: "order-2" } },
      identity("owner"),
      404,
      "order-1",
      "item-1",
    ],
    ["invalid order identifier", {}, identity("owner"), 404, "bad order!", "item-1"],
    ["invalid item identifier", {}, identity("owner"), 404, "order-1", "bad item!"],
  ];

  for (const [label, options, session, expected, orderId, itemId] of cases) {
    const f = fixture(options);
    await assert.rejects(
      submitAgreementVersion(f.database as never, session, orderId, itemId, request()),
      status(expected),
      label,
    );
    assert.equal(f.state.agreements.length, 0, label);
    assert.equal(f.state.images.length, 0, label);
    assert.equal(f.writes.length, 0, label);
  }
});

test("submission locks the item, snapshots exact terms and creates both image references atomically", async () => {
  const item = defaultItem({
    description: "Exact reviewed draft",
    notes: null,
    fabricNotes: "Exact fabric note.",
    styleNotes: "Exact style note.",
    price: new Prisma.Decimal("0.10"),
    deliveryDate: new Date("2024-02-29T00:00:00.000Z"),
    revision: 4,
  });
  const f = fixture({ item });
  const input = request();
  const result = await submitAgreementVersion(
    f.database as never,
    identity(),
    "order-1",
    "item-1",
    input,
  );
  const expectedFingerprint = fingerprintFor();

  assert.equal(result.version, 1);
  assert.equal(result.state, "SUBMITTED");
  assert.equal(result.businessId, "business-1");
  assert.equal(result.customerId, "customer-1");
  assert.equal(result.orderId, "order-1");
  assert.equal(result.clothingItemId, "item-1");
  assert.equal(result.description, item.description);
  assert.equal(result.notes, null);
  assert.equal(result.fabricNotes, item.fabricNotes);
  assert.equal(result.styleNotes, item.styleNotes);
  assert.equal(result.price === item.price, true);
  assert.equal(result.price.toFixed(2), "0.10");
  assert.equal(result.deliveryDate, item.deliveryDate);
  assert.equal(result.deliveryDate.toISOString().slice(0, 10), "2024-02-29");
  assert.equal(result.measurementVersionId, "measurement-1");
  assert.equal(result.sourceRevision, 4);
  assert.equal(result.idempotencyKey, input.idempotencyKey);
  assert.equal(result.requestFingerprint, expectedFingerprint);
  assert.ok(result.submittedAt instanceof Date);

  assert.equal(f.state.agreements.length, 1);
  assert.equal(f.state.images.length, 2);
  assert.deepEqual(
    f.state.images.map((image) => ({
      agreementVersionId: image.agreementVersionId,
      businessId: image.businessId,
      orderId: image.orderId,
      clothingItemId: image.clothingItemId,
      kind: image.kind,
      assetId: image.assetId,
    })),
    [
      {
        agreementVersionId: result.id,
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "FABRIC",
        assetId: "asset-fabric",
      },
      {
        agreementVersionId: result.id,
        businessId: "business-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        kind: "STYLE",
        assetId: "asset-style",
      },
    ],
  );
  assert.equal(f.state.item?.revision, 4);
  assert.equal(f.state.item?.description, item.description);
  assert.equal(f.state.item?.price === item.price, true);
  assert.equal(
    f.calls.filter((call) => call.includes("update") || call.includes("delete")).length,
    0,
  );
  const lockIndex = f.calls.indexOf("lock.item");
  const imageLockIndex = f.calls.indexOf("lock.images");
  assert.ok(lockIndex > 0);
  assert.ok(f.calls.indexOf("agreement.findFirst") > lockIndex);
  assert.ok(imageLockIndex > lockIndex);
  assert.ok(f.calls.indexOf("measurement.findFirst") > imageLockIndex);
  assert.ok(f.calls.indexOf("agreement.create") > imageLockIndex);
  assert.ok(f.calls.indexOf("agreementImage.createMany") > imageLockIndex);
});

test("submission allocates the next version after rejected or withdrawn agreements", async () => {
  for (const state of ["REJECTED", "WITHDRAWN"] as const) {
    const historical = agreementRow({
      id: "agreement-" + state.toLowerCase(),
      version: 3,
      idempotencyKey: state.toLowerCase() + "-" + "a".repeat(10),
      state,
    });
    const f = fixture({ agreements: [historical] });
    const result = await submitAgreementVersion(
      f.database as never,
      identity(),
      "order-1",
      "item-1",
      request(),
    );
    assert.equal(result.version, 4, state);
    assert.equal(f.state.agreements.length, 2, state);
  }

  const overflow = agreementRow({
    id: "agreement-max",
    version: 2147483647,
    idempotencyKey: "max-" + "a".repeat(12),
    state: "REJECTED",
  });
  const atLimit = fixture({ agreements: [overflow] });
  await assert.rejects(
    submitAgreementVersion(atLimit.database as never, identity(), "order-1", "item-1", request()),
    status(409),
  );
  assert.equal(atLimit.state.agreements.length, 1);
  assert.equal(atLimit.state.images.length, 0);
});

test("submission is blocked after an approved agreement while its original retry stays idempotent", async () => {
  const approved = agreementRow({
    id: "agreement-approved",
    version: 1,
    state: "APPROVED",
  });
  const f = fixture({ agreements: [approved] });
  await assert.rejects(
    submitAgreementVersion(
      f.database as never,
      identity(),
      "order-1",
      "item-1",
      request({ idempotencyKey: "new-" + "d".repeat(13) }),
    ),
    (error: unknown) =>
      status(409)(error) &&
      error instanceof RequestError &&
      error.message ===
        "This clothing item already has an approved agreement. Revisions require an amendment.",
  );
  assert.equal(f.state.agreements.length, 1);
  assert.equal(f.state.agreements[0], approved);
  assert.equal(f.state.images.length, 0);
  assert.equal(f.writes.length, 0);

  const retry = await submitAgreementVersion(
    f.database as never,
    identity(),
    "order-1",
    "item-1",
    request(),
  );
  assert.equal(retry, approved);
  assert.equal(f.state.agreements.length, 1);
  assert.equal(f.state.images.length, 0);
  assert.equal(f.writes.length, 0);
});

test("identical retry returns the original version before evaluating the edited draft", async () => {
  const original = agreementRow();
  const f = fixture({
    agreements: [original],
    item: {
      description: "Edited draft",
      price: new Prisma.Decimal("999.99"),
      measurementVersionId: null,
      revision: 9,
    },
    fabric: null,
    style: null,
    measurement: null,
  });
  const result = await submitAgreementVersion(
    f.database as never,
    identity(),
    "order-1",
    "item-1",
    request(),
  );
  assert.equal(result, original);
  assert.equal(result.description, "Original submitted terms");
  assert.equal(result.price.toFixed(2), "125.50");
  assert.equal(f.state.agreements.length, 1);
  assert.equal(f.state.images.length, 0);
  assert.equal(f.writes.length, 0);
  assert.equal(f.calls.includes("measurement.findFirst"), false);
  assert.equal(f.calls.includes("agreement.create"), false);
  assert.equal(f.calls.includes("agreementImage.createMany"), false);
});

test("reused idempotency keys with different request data are conflicts", async () => {
  for (const changed of [
    { expectedRevision: 5 },
    { expectedFabricAssetId: "asset-fabric-new" },
    { expectedStyleAssetId: "asset-style-new" },
  ]) {
    const existing = agreementRow();
    const f = fixture({ agreements: [existing] });
    await assert.rejects(
      submitAgreementVersion(
        f.database as never,
        identity(),
        "order-1",
        "item-1",
        request(changed),
      ),
      status(409),
      JSON.stringify(changed),
    );
    assert.equal(f.state.agreements.length, 1);
    assert.equal(f.state.agreements[0], existing);
    assert.equal(f.state.images.length, 0);
    assert.equal(f.writes.length, 0);
  }

  const wrongScope = agreementRow({ businessId: "business-2" });
  const f = fixture({ agreements: [wrongScope] });
  await assert.rejects(
    submitAgreementVersion(f.database as never, identity(), "order-1", "item-1", request()),
    status(409),
  );
  assert.equal(f.writes.length, 0);
});

test("a new submission is rejected while an unresolved submitted agreement exists", async () => {
  const existing = agreementRow({ idempotencyKey: "previous-" + "b".repeat(8) });
  const f = fixture({ agreements: [existing] });
  await assert.rejects(
    submitAgreementVersion(
      f.database as never,
      identity(),
      "order-1",
      "item-1",
      request({ idempotencyKey: "new-" + "c".repeat(13) }),
    ),
    status(409),
  );
  assert.equal(f.state.agreements.length, 1);
  assert.equal(f.state.agreements[0], existing);
  assert.equal(f.state.images.length, 0);
  assert.equal(f.writes.length, 0);
});

test("submission revalidates every draft requirement under the lock", async () => {
  const invalidCases: Array<[string, FixtureOptions, Record<string, unknown>?]> = [
    ["stale revision", {}, { expectedRevision: 3 }],
    ["wrong expected fabric", {}, { expectedFabricAssetId: "asset-other" }],
    ["wrong expected style", {}, { expectedStyleAssetId: "asset-other" }],
    [
      "missing fabric pointer",
      { fabric: null },
      { expectedFabricAssetId: "asset-fabric" },
    ],
    [
      "invalid fabric asset scope",
      { fabric: pointer("FABRIC", "asset-fabric", { asset: { ...pointer("FABRIC", "asset-fabric").asset, kind: "STYLE" } }) },
      { expectedFabricAssetId: "asset-fabric" },
    ],
    ["missing style pointer", { style: null }, { expectedStyleAssetId: "asset-style" }],
    ["description whitespace", { item: { description: "   " } }],
    ["description too long", { item: { description: "a".repeat(501) } }],
    ["description control character", { item: { description: "Shirt\u0000" } }],
    ["missing price", { item: { price: null } }],
    ["zero price", { item: { price: new Prisma.Decimal("0.00") } }],
    ["negative price", { item: { price: new Prisma.Decimal("-1.00") } }],
    ["missing delivery date", { item: { deliveryDate: null } }],
    ["invalid delivery date", { item: { deliveryDate: new Date(Number.NaN) } }],
    ["missing measurement pointer", { item: { measurementVersionId: null } }],
    ["measurement for another customer", { measurement: { id: "measurement-1", businessId: "business-1", customerId: "customer-2", entries: 1 } }],
    ["measurement for another business", { measurement: { id: "measurement-1", businessId: "business-2", customerId: "customer-1", entries: 1 } }],
    ["measurement version missing", { measurement: null }],
    ["empty measurement version", { measurement: { id: "measurement-1", businessId: "business-1", customerId: "customer-1", entries: 0 } }],
    ["notes over limit", { item: { notes: "n".repeat(2001) } }],
    ["fabric notes over limit", { item: { fabricNotes: "f".repeat(1001) } }],
    ["style notes over limit", { item: { styleNotes: "s".repeat(1001) } }],
    ["notes blank string", { item: { notes: "   " } }],
    ["notes unsupported control", { item: { styleNotes: "Bad\u0001" } }],
  ];

  for (const [label, options, inputOverrides] of invalidCases) {
    const f = fixture(options);
    const itemBefore = f.state.item;
    await assert.rejects(
      submitAgreementVersion(
        f.database as never,
        identity(),
        "order-1",
        "item-1",
        request(inputOverrides),
      ),
      status(409),
      label,
    );
    assert.equal(f.state.agreements.length, 0, label);
    assert.equal(f.state.images.length, 0, label);
    assert.equal(f.writes.length, 0, label);
    assert.equal(f.state.item, itemBefore, label);
  }
});

test("a failure after version creation rolls back the version, images and draft", async () => {
  const f = fixture({ failImageCreate: true });
  const itemBefore = {
    ...f.state.item!,
    price: f.state.item!.price?.toFixed(2),
  };
  await assert.rejects(
    submitAgreementVersion(f.database as never, identity(), "order-1", "item-1", request()),
    /Synthetic image persistence failure/,
  );
  assert.deepEqual(
    { ...f.state.item!, price: f.state.item!.price?.toFixed(2) },
    itemBefore,
  );
  assert.equal(f.state.agreements.length, 0);
  assert.equal(f.state.images.length, 0);
  assert.equal(f.writes.length, 0);
  assert.ok(f.calls.includes("agreement.create"));
  assert.ok(f.calls.includes("agreementImage.createMany"));
});

test("a losing insert race re-reads the committed key and applies fingerprint comparison", async () => {
  const raced = agreementRow();
  const same = fixture({ raceAgreement: raced });
  const returned = await submitAgreementVersion(
    same.database as never,
    identity(),
    "order-1",
    "item-1",
    request(),
  );
  assert.equal(returned, raced);
  assert.equal(same.state.agreements.length, 0);
  assert.equal(same.state.images.length, 0);
  assert.ok(same.calls.includes("agreement.findUnique.outer"));

  const different = fixture({ raceAgreement: agreementRow({ requestFingerprint: "f".repeat(64) }) });
  await assert.rejects(
    submitAgreementVersion(different.database as never, identity(), "order-1", "item-1", request()),
    status(409),
  );
  assert.equal(different.state.agreements.length, 0);

  const missing = fixture({ agreementCreateP2002: true });
  await assert.rejects(
    submitAgreementVersion(missing.database as never, identity(), "order-1", "item-1", request()),
    status(409),
  );
  assert.equal(missing.state.agreements.length, 0);
});

test("concurrent duplicate and competing submissions serialize under the item lock", async () => {
  const duplicate = fixture();
  const [first, second] = await Promise.all([
    submitAgreementVersion(duplicate.database as never, identity(), "order-1", "item-1", request()),
    submitAgreementVersion(duplicate.database as never, identity(), "order-1", "item-1", request()),
  ]);
  assert.equal(first.id, second.id);
  assert.equal(duplicate.state.agreements.length, 1);
  assert.equal(duplicate.state.images.length, 2);

  const competing = fixture();
  const settled = await Promise.allSettled([
    submitAgreementVersion(
      competing.database as never,
      identity(),
      "order-1",
      "item-1",
      request({ idempotencyKey: "first-" + "a".repeat(10) }),
    ),
    submitAgreementVersion(
      competing.database as never,
      identity(),
      "order-1",
      "item-1",
      request({ idempotencyKey: "second-" + "b".repeat(9) }),
    ),
  ]);
  const fulfilled = settled.filter((item) => item.status === "fulfilled");
  const rejected = settled.filter((item) => item.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(
    rejected[0].status === "rejected" && status(409)(rejected[0].reason),
    true,
  );
  assert.equal(competing.state.agreements.length, 1);
  assert.equal(competing.state.images.length, 2);
});
