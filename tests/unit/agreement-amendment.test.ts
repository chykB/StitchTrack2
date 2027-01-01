import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import {
  agreementAmendmentFingerprint,
  agreementSubmissionFingerprint,
  approveAgreementVersion,
  getItemAgreementHistory,
  rejectAgreementVersion,
  submitAgreementAmendment,
  withdrawAgreementVersion,
} from "../../src/modules/agreement/service.ts";
import { parseAgreementAmendmentSubmission } from "../../src/modules/agreement/validation.ts";
import {
  clientSession,
  createFixture,
  status,
  STAMP,
  tailorSession,
} from "../helpers/agreement-amendments-fixture.ts";

function seedBase(f = createFixture(), options: { revision?: number } = {}) {
  if (options.revision !== undefined) f.state.item!.revision = options.revision;
  const base = f.addVersion({ id: "version-base", version: 1, state: "APPROVED" });
  f.state.item!.effectiveAgreementVersionId = base.id;
  return { f, base };
}

function amendmentInput(
  f: ReturnType<typeof createFixture>,
  baseId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    expectedRevision: f.state.item!.revision,
    expectedFabricAssetId: "asset-fabric",
    expectedStyleAssetId: "asset-style",
    expectedEffectiveAgreementVersionId: baseId,
    reason: "  Sleeves too long.  ",
    changeRequestId: null,
    idempotencyKey: "amendment-" + "a".repeat(16),
    ...overrides,
  };
}

function fingerprintFor(
  f: ReturnType<typeof createFixture>,
  baseId: string,
  overrides: Record<string, unknown> = {},
) {
  const input = amendmentInput(f, baseId, overrides);
  return agreementAmendmentFingerprint({
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    expectedRevision: input.expectedRevision,
    expectedFabricAssetId: input.expectedFabricAssetId,
    expectedStyleAssetId: input.expectedStyleAssetId,
    expectedEffectiveAgreementVersionId: input.expectedEffectiveAgreementVersionId,
    reason: input.reason,
    changeRequestId: input.changeRequestId as string | null,
    idempotencyKey: input.idempotencyKey,
  });
}

test("amendment submission parser enforces strict tokens, reason and optional request link", () => {
  const valid = {
    expectedRevision: 4,
    expectedFabricAssetId: "asset-fabric",
    expectedStyleAssetId: "asset-style",
    expectedEffectiveAgreementVersionId: "version-1",
    reason: "  Sleeves too long.  ",
    idempotencyKey: "amendment-123456",
  };
  assert.deepEqual(parseAgreementAmendmentSubmission(valid), {
    ...valid,
    reason: "Sleeves too long.",
    changeRequestId: null,
  });
  assert.deepEqual(
    parseAgreementAmendmentSubmission({ ...valid, changeRequestId: "request-1" }),
    {
      ...valid,
      reason: "Sleeves too long.",
      changeRequestId: "request-1",
    },
  );
  const invalid: unknown[] = [
    null,
    { ...valid, expectedRevision: -1 },
    { ...valid, expectedFabricAssetId: "bad asset!" },
    { ...valid, expectedStyleAssetId: 5 },
    { ...valid, expectedEffectiveAgreementVersionId: "" },
    { ...valid, reason: "   " },
    { ...valid, reason: "a".repeat(501) },
    { ...valid, reason: "Bad\u0000reason" },
    { ...valid, changeRequestId: "bad request!" },
    { ...valid, idempotencyKey: "short" },
    { ...valid, extra: true },
  ];
  for (const input of invalid) {
    assert.throws(() => parseAgreementAmendmentSubmission(input), status(400));
  }
});

test("amendment fingerprint is versioned, normalized and bound to every request token", () => {
  const f = createFixture();
  const base = {
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    expectedRevision: 4,
    expectedFabricAssetId: "asset-fabric",
    expectedStyleAssetId: "asset-style",
    expectedEffectiveAgreementVersionId: "version-base",
    reason: "  Sleeves too long.  ",
    changeRequestId: "request-1" as string | null,
    idempotencyKey: "amendment-123456",
  };
  const first = agreementAmendmentFingerprint(base);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(
    first,
    agreementAmendmentFingerprint({ ...base, reason: "Sleeves too long." }),
  );
  for (const field of [
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "expectedEffectiveAgreementVersionId",
    "reason",
    "changeRequestId",
    "idempotencyKey",
  ] as const) {
    assert.notEqual(
      agreementAmendmentFingerprint({
        ...base,
        [field]: `${base[field]}-other`,
      }),
      first,
      field,
    );
  }
  assert.notEqual(
    agreementAmendmentFingerprint({ ...base, expectedRevision: 5 }),
    first,
  );
  assert.notEqual(
    agreementAmendmentFingerprint({ ...base, expectedFabricAssetId: "asset-2" }),
    first,
  );
  assert.notEqual(
    agreementAmendmentFingerprint({ ...base, changeRequestId: null }),
    first,
  );
  // Versioned fingerprints distinguish amendments from Task 11 submissions
  // sharing the per-item agreement-version idempotency key namespace.
  assert.notEqual(
    first,
    agreementSubmissionFingerprint({
      businessId: base.businessId,
      orderId: base.orderId,
      clothingItemId: base.clothingItemId,
      expectedRevision: base.expectedRevision,
      expectedFabricAssetId: base.expectedFabricAssetId,
      expectedStyleAssetId: base.expectedStyleAssetId,
      idempotencyKey: base.idempotencyKey,
    }),
  );
  assert.equal(f.state.versions.length, 0);
});

test("tailor amendment submission atomically creates the replacement version, images and amendment link", async () => {
  const { f, base } = seedBase();
  const request = f.addChangeRequest({
    id: "request-open",
    effectiveAgreementVersionId: base.id,
  });
  f.state.item!.description = "Updated garment description";
  f.state.item!.revision = 5;
  const input = amendmentInput(f, base.id, {
    changeRequestId: request.id,
    reason: "  Sleeves too long.  ",
  });

  const created = await submitAgreementAmendment(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    input,
  );

  assert.equal(created.state, "SUBMITTED");
  assert.equal(created.version, 2);
  assert.equal(created.description, "Updated garment description");
  assert.equal(created.sourceRevision, 5);
  assert.equal(created.idempotencyKey, input.idempotencyKey);
  assert.equal(
    created.requestFingerprint,
    fingerprintFor(f, base.id, {
      changeRequestId: request.id,
      reason: "Sleeves too long.",
      expectedRevision: 5,
    }),
  );
  assert.equal(f.state.versions.length, 2);
  assert.equal(f.state.versionImages.length, 4);
  assert.deepEqual(
    f.state.versionImages
      .filter((image) => image.agreementVersionId === created.id)
      .map((image) => [image.kind, image.assetId]),
    [
      ["FABRIC", "asset-fabric"],
      ["STYLE", "asset-style"],
    ],
  );
  assert.equal(f.state.amendments.length, 1);
  assert.deepEqual(
    {
      businessId: f.state.amendments[0].businessId,
      customerId: f.state.amendments[0].customerId,
      orderId: f.state.amendments[0].orderId,
      clothingItemId: f.state.amendments[0].clothingItemId,
      agreementVersionId: f.state.amendments[0].agreementVersionId,
      baseAgreementVersionId: f.state.amendments[0].baseAgreementVersionId,
      changeRequestId: f.state.amendments[0].changeRequestId,
      reason: f.state.amendments[0].reason,
      recordedByUserId: f.state.amendments[0].recordedByUserId,
      createdAt: f.state.amendments[0].createdAt,
    },
    {
      businessId: "business-1",
      customerId: "customer-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      agreementVersionId: created.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
      reason: "Sleeves too long.",
      recordedByUserId: "tailor-1",
      createdAt: STAMP,
    },
  );
  assert.deepEqual(
    f.state.calls.filter((call) => call.startsWith("lock.")),
    ["lock.item", "lock.images"],
  );
  assert.deepEqual(f.state.writes, [
    "agreementVersion.create",
    "agreementVersionImage.createMany",
    "agreementAmendment.create",
  ]);
  assert.equal(f.state.changeRequests[0].state, "OPEN");
});

test("amendment submission rejects a no-op that changes no agreement term", async () => {
  const { f, base } = seedBase();
  const request = f.addChangeRequest({ id: "request-open" });
  await assert.rejects(
    submitAgreementAmendment(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(f, base.id, { changeRequestId: request.id }),
    ),
    status(409),
  );
  assert.equal(f.state.versions.length, 1);
  assert.equal(f.state.versionImages.length, 2);
  assert.equal(f.state.amendments.length, 0);
  assert.equal(f.state.writes.length, 0);
  assert.equal(f.state.changeRequests[0].state, "OPEN");
});

test("amendment submission accepts a change to each snapshotted agreement term", async () => {
  const mutations: Array<{
    label: string;
    mutate: (f: ReturnType<typeof createFixture>) => Record<string, unknown>;
  }> = [
    {
      label: "description",
      mutate: (f) => {
        f.state.item!.description = "Changed description";
        return {};
      },
    },
    {
      label: "notes",
      mutate: (f) => {
        f.state.item!.notes = "Changed general note.";
        return {};
      },
    },
    {
      label: "fabric notes",
      mutate: (f) => {
        f.state.item!.fabricNotes = "Changed fabric note.";
        return {};
      },
    },
    {
      label: "style notes",
      mutate: (f) => {
        f.state.item!.styleNotes = "Changed style note.";
        return {};
      },
    },
    {
      label: "price",
      mutate: (f) => {
        f.state.item!.price = new Prisma.Decimal("140.25");
        return {};
      },
    },
    {
      label: "delivery date",
      mutate: (f) => {
        f.state.item!.deliveryDate = new Date("2030-02-20T00:00:00.000Z");
        return {};
      },
    },
    {
      label: "measurement version",
      mutate: (f) => {
        f.state.measurements.push({
          id: "measurement-2",
          businessId: "business-1",
          customerId: "customer-1",
          version: 2,
          unit: "CENTIMETRES",
          note: "Updated measurement.",
          recordedAt: STAMP,
          entries: [{ name: "Chest", value: "99.00" }],
        });
        f.state.item!.measurementVersionId = "measurement-2";
        return {};
      },
    },
    {
      label: "fabric picture",
      mutate: (f) => {
        const existing = f.state.assets.find((asset) => asset.id === "asset-fabric")!;
        f.state.assets.push({
          ...existing,
          id: "asset-fabric-2",
          originalBytes: 456,
        });
        f.state.pointers.find(
          (pointer) => pointer.kind === "FABRIC",
        )!.assetId = "asset-fabric-2";
        return { expectedFabricAssetId: "asset-fabric-2" };
      },
    },
    {
      label: "style picture",
      mutate: (f) => {
        const existing = f.state.assets.find((asset) => asset.id === "asset-style")!;
        f.state.assets.push({
          ...existing,
          id: "asset-style-2",
          originalBytes: 456,
        });
        f.state.pointers.find(
          (pointer) => pointer.kind === "STYLE",
        )!.assetId = "asset-style-2";
        return { expectedStyleAssetId: "asset-style-2" };
      },
    },
  ];

  for (const entry of mutations) {
    const { f, base } = seedBase();
    const overrides = entry.mutate(f);
    f.state.item!.revision = 5;
    const created = await submitAgreementAmendment(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(f, base.id, overrides),
    );
    assert.equal(created.state, "SUBMITTED", entry.label);
    assert.equal(f.state.amendments.length, 1, entry.label);
    assert.equal(f.state.amendments[0].baseAgreementVersionId, base.id, entry.label);
  }
});

test("amendment submission validates draft tokens, eligibility and effective pointer before writing", async () => {
  const cases: Array<{
    label: string;
    setup: (f: ReturnType<typeof createFixture>, baseId: string) => {
      inputOverrides?: Record<string, unknown>;
      expected: number;
    };
  }> = [
    {
      label: "stale revision",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        return { inputOverrides: { expectedRevision: 3 }, expected: 409 };
      },
    },
    {
      label: "stale picture token",
      setup: () => ({
        inputOverrides: { expectedFabricAssetId: "asset-stale" },
        expected: 409,
      }),
    },
    {
      label: "invalid draft picture pointer",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        f.state.pointers.find((pointer) => pointer.kind === "STYLE")!.orderId =
          "order-2";
        return { expected: 409 };
      },
    },
    {
      label: "incomplete draft measurement",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        f.state.item!.measurementVersionId = null;
        return { expected: 409 };
      },
    },
    {
      label: "pending submitted version",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        f.addVersion({ id: "pending-version", version: 2, state: "SUBMITTED" });
        return { expected: 409 };
      },
    },
    {
      label: "no effective agreement",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        f.state.item!.effectiveAgreementVersionId = null;
        return { expected: 409 };
      },
    },
    {
      label: "stale expected effective version",
      setup: (f, baseId) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        const newer = f.addVersion({
          id: "version-newer",
          version: 2,
          state: "APPROVED",
          description: "Another approved version",
        });
        f.state.item!.effectiveAgreementVersionId = newer.id;
        return {
          inputOverrides: { expectedEffectiveAgreementVersionId: baseId },
          expected: 409,
        };
      },
    },
    {
      label: "linked effective version is not approved",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        f.state.versions[0].state = "REJECTED";
        return { expected: 409 };
      },
    },
    {
      label: "closed linked request",
      setup: (f, baseId) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        const request = f.addChangeRequest({
          id: "request-closed",
          effectiveAgreementVersionId: baseId,
          state: "DECLINED",
          resolutionReason: "No.",
          resolvedByUserId: "tailor-1",
          resolvedAt: STAMP,
        });
        return {
          inputOverrides: { changeRequestId: request.id },
          expected: 409,
        };
      },
    },
    {
      label: "missing linked request",
      setup: (f) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        return {
          inputOverrides: { changeRequestId: "missing-request" },
          expected: 404,
        };
      },
    },
    {
      label: "linked request already has approved amendment",
      setup: (f, baseId) => {
        f.state.item!.description = "Changed description";
        f.state.item!.revision = 5;
        const request = f.addChangeRequest({
          id: "request-linked",
          effectiveAgreementVersionId: baseId,
        });
        const approved = f.addVersion({
          id: "version-approved-amendment",
          version: 2,
          state: "APPROVED",
          description: "Prior approved amendment",
        });
        f.addAmendment({
          id: "amendment-prior",
          agreementVersionId: approved.id,
          baseAgreementVersionId: baseId,
          changeRequestId: request.id,
        });
        return {
          inputOverrides: { changeRequestId: request.id },
          expected: 409,
        };
      },
    },
  ];

  for (const entry of cases) {
    const { f, base } = seedBase();
    const { inputOverrides = {}, expected } = entry.setup(f, base.id);
    const initialAmendmentCount = f.state.amendments.length;
    await assert.rejects(
      submitAgreementAmendment(
        f.database as never,
        tailorSession(),
        "order-1",
        "item-1",
        amendmentInput(f, base.id, {
          expectedEffectiveAgreementVersionId: base.id,
          ...inputOverrides,
        }),
      ),
      status(expected),
      entry.label,
    );
    assert.equal(f.state.amendments.length, initialAmendmentCount, entry.label);
    assert.equal(f.state.writes.length, 0, entry.label);
  }
});

test("amendment submission can link a new attempt to a request whose earlier amendment was rejected or withdrawn", async () => {
  for (const previousState of ["REJECTED", "WITHDRAWN"] as const) {
    const { f, base } = seedBase();
    const request = f.addChangeRequest({ id: "request-open" });
    const previous = f.addVersion({
      id: "version-previous",
      version: 2,
      state: previousState,
      description: "Earlier attempt",
    });
    f.addAmendment({
      id: "amendment-previous",
      agreementVersionId: previous.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    f.state.item!.description = "New attempt description";
    f.state.item!.revision = 5;
    const created = await submitAgreementAmendment(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(f, base.id, {
        changeRequestId: request.id,
        idempotencyKey: "amendment-" + previousState.toLowerCase(),
      }),
    );
    assert.equal(created.state, "SUBMITTED", previousState);
    assert.equal(f.state.amendments.length, 2, previousState);
    assert.equal(f.state.changeRequests[0].state, "OPEN", previousState);
  }
});

test("amendment retries are idempotent before eligibility checks and conflicting reuse returns 409", async () => {
  const { f, base } = seedBase();
  f.state.item!.description = "Updated description";
  f.state.item!.revision = 5;
  const input = amendmentInput(f, base.id);
  const original = await submitAgreementAmendment(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    input,
  );

  // Later draft and pointer changes do not break the immutable retry.
  f.state.item!.description = "Later unrelated draft";
  f.state.item!.revision = 9;
  f.state.item!.effectiveAgreementVersionId = "another-effective-version";
  const retry = await submitAgreementAmendment(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    input,
  );
  assert.deepEqual(retry, original);
  assert.equal(f.state.versions.length, 2);
  assert.equal(f.state.amendments.length, 1);
  assert.equal(
    f.state.writes.filter((write) => write === "agreementVersion.create").length,
    1,
  );

  for (const conflicting of [
    { ...input, reason: "Different reason." },
    { ...input, expectedRevision: 4 },
    { ...input, changeRequestId: "request-other" },
  ]) {
    await assert.rejects(
      submitAgreementAmendment(
        f.database as never,
        tailorSession(),
        "order-1",
        "item-1",
        conflicting,
      ),
      status(409),
    );
  }
  assert.equal(f.state.versions.length, 2);

  const reused = seedBase();
  reused.f.state.item!.description = "Updated description";
  reused.f.state.item!.revision = 5;
  const key = "amendment-" + "z".repeat(16);
  reused.f.addVersion({
    id: "initial-version",
    version: 2,
    state: "REJECTED",
    idempotencyKey: key,
    requestFingerprint: "c".repeat(64),
  });
  reused.f.state.item!.effectiveAgreementVersionId = reused.base.id;
  await assert.rejects(
    submitAgreementAmendment(
      reused.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(reused.f, reused.base.id, { idempotencyKey: key }),
    ),
    status(409),
  );
});

test("amendment submission rolls back version, image and amendment writes on failure", async () => {
  const failAmendment = seedBase(createFixture({ failAmendmentCreate: true }));
  failAmendment.f.state.item!.description = "Updated description";
  failAmendment.f.state.item!.revision = 5;
  await assert.rejects(
    submitAgreementAmendment(
      failAmendment.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(failAmendment.f, failAmendment.base.id),
    ),
    /Synthetic amendment creation failure/,
  );
  assert.equal(failAmendment.f.state.versions.length, 1);
  assert.equal(failAmendment.f.state.versionImages.length, 2);
  assert.equal(failAmendment.f.state.amendments.length, 0);
  assert.equal(failAmendment.f.state.writes.length, 0);

  const failImage = seedBase(createFixture({ failImageCreate: true }));
  failImage.f.state.item!.description = "Updated description";
  failImage.f.state.item!.revision = 5;
  await assert.rejects(
    submitAgreementAmendment(
      failImage.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(failImage.f, failImage.base.id),
    ),
    /Synthetic image creation failure/,
  );
  assert.equal(failImage.f.state.versions.length, 1);
  assert.equal(failImage.f.state.versionImages.length, 2);
  assert.equal(failImage.f.state.amendments.length, 0);
  assert.equal(failImage.f.state.writes.length, 0);
});

test("amendment submission recovers exact P2002 races and rejects conflicting ones", async () => {
  const matched = seedBase(createFixture({ competitorVersion: "match" }));
  matched.f.state.item!.description = "Updated description";
  matched.f.state.item!.revision = 5;
  const matchedInput = amendmentInput(matched.f, matched.base.id);
  const result = await submitAgreementAmendment(
    matched.f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    matchedInput,
  );
  assert.equal(result.id.startsWith("race-version-"), true);
  assert.equal(result.state, "SUBMITTED");
  assert.equal(matched.f.state.versions.length, 2);
  assert.equal(matched.f.state.versionImages.length, 2);
  assert.equal(matched.f.state.amendments.length, 0);
  assert.equal(matched.f.state.transactions, 1);
  assert.equal(
    result.requestFingerprint,
    fingerprintFor(matched.f, matched.base.id, {
      expectedRevision: 5,
      reason: "Sleeves too long.",
    }),
  );

  const conflicted = seedBase(createFixture({ competitorVersion: "conflict" }));
  conflicted.f.state.item!.description = "Updated description";
  conflicted.f.state.item!.revision = 5;
  await assert.rejects(
    submitAgreementAmendment(
      conflicted.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(conflicted.f, conflicted.base.id),
    ),
    status(409),
  );
  assert.equal(conflicted.f.state.versions.length, 2);
  assert.equal(conflicted.f.state.amendments.length, 0);
});

test("rejected or withdrawn amendments preserve the effective pointer and leave linked requests actionable", async () => {
  for (const outcome of ["REJECTED", "WITHDRAWN"] as const) {
    const { f, base } = seedBase();
    f.state.decisions.push({
      id: "decision-base",
      agreementVersionId: base.id,
      businessId: "business-1",
      customerId: "customer-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      outcome: "APPROVED",
      actorType: "CLIENT",
      actorUserId: "client-1",
      clientRelationshipId: "relationship-1",
      reason: null,
      decidedAt: STAMP,
    });
    const request = f.addChangeRequest({ id: "request-1" });
    f.addChangeRequest({ id: "request-other" });
    const proposed = f.addVersion({
      id: "version-proposed",
      version: 2,
      state: "SUBMITTED",
      description: "Proposed change",
    });
    f.addAmendment({
      id: "amendment-proposed",
      agreementVersionId: proposed.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    f.state.item!.description = "Proposed change";
    f.state.item!.revision = 5;

    const decision =
      outcome === "REJECTED"
        ? await rejectAgreementVersion(
            f.database as never,
            clientSession(),
            "relationship-1",
            proposed.id,
            { reason: "  Not this version.  " },
          )
        : await withdrawAgreementVersion(
            f.database as never,
            tailorSession(),
            "order-1",
            "item-1",
            proposed.id,
            { reason: "  Withdrawn by tailor.  " },
          );
    assert.equal(decision.outcome, outcome);
    assert.equal(
      f.state.versions.find((version) => version.id === proposed.id)?.state,
      outcome,
    );
    assert.equal(f.state.item!.effectiveAgreementVersionId, base.id);
    assert.equal(
      f.state.changeRequests.find((row) => row.id === request.id)?.state,
      "OPEN",
    );

    const replacement = await submitAgreementAmendment(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      amendmentInput(f, base.id, {
        changeRequestId: request.id,
        reason: "Replacement attempt.",
        idempotencyKey: "amendment-" + outcome.toLowerCase() + "-retry",
      }),
    );
    assert.equal(replacement.state, "SUBMITTED");
    assert.equal(replacement.version, 3);
    assert.equal(f.state.changeRequests.find((row) => row.id === request.id)?.state, "OPEN");

    const approved = await approveAgreementVersion(
      f.database as never,
      clientSession(),
      "relationship-1",
      replacement.id,
      {},
    );
    assert.equal(approved.outcome, "APPROVED");
    assert.equal(f.state.item!.effectiveAgreementVersionId, replacement.id);
    assert.equal(
      f.state.changeRequests.find((row) => row.id === request.id)?.state,
      "OPEN",
    );

    const history = await getItemAgreementHistory(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
    );
    const requestStatuses = Object.fromEntries(
      history.changeRequests.map((row) => [row.id, row.status]),
    );
    assert.deepEqual(requestStatuses, {
      "request-1": "RESOLVED",
      "request-other": "OPEN",
    });
    const amendmentStatuses = Object.fromEntries(
      history.amendments.map((row) => [row.id, row.status]),
    );
    assert.equal(amendmentStatuses["amendment-proposed"], outcome);
    const effectiveAmendment = history.amendments.find(
      (row) => row.agreementVersionId === replacement.id,
    );
    assert.equal(effectiveAmendment?.status, "EFFECTIVE");
    assert.equal(effectiveAmendment?.effective, true);
    assert.equal(effectiveAmendment?.id, "amendment-2");
  }
});

test("amendment submission rejects malformed input before any transaction and enforces tailor scope", async () => {
  let transactions = 0;
  const database = {
    $transaction: async () => {
      transactions += 1;
      throw new Error("transaction must not start");
    },
  };
  for (const input of [
    null,
    {},
    { ...amendmentInput(createFixture(), "version-base"), reason: "   " },
    { ...amendmentInput(createFixture(), "version-base"), expectedRevision: -1 },
    { ...amendmentInput(createFixture(), "version-base"), extra: true },
  ]) {
    await assert.rejects(
      submitAgreementAmendment(
        database as never,
        tailorSession(),
        "order-1",
        "item-1",
        input,
      ),
      status(400),
    );
  }
  assert.equal(transactions, 0);

  const { f, base } = seedBase();
  f.state.item!.description = "Updated description";
  f.state.item!.revision = 5;
  for (const [label, session, orderId, itemId, expected] of [
    ["client capability", clientSession(), "order-1", "item-1", 403],
    ["unverified", tailorSession("tailor-1", "TAILOR", false), "order-1", "item-1", 403],
    ["foreign tailor", tailorSession("tailor-2"), "order-1", "item-1", 409],
    ["wrong order", tailorSession(), "order-2", "item-1", 404],
    ["wrong item", tailorSession(), "order-1", "item-2", 404],
  ] as const) {
    await assert.rejects(
      submitAgreementAmendment(
        f.database as never,
        session,
        orderId,
        itemId,
        amendmentInput(f, base.id),
      ),
      status(expected),
      label,
    );
  }
  assert.equal(f.state.versions.length, 1);
  assert.equal(f.state.writes.length, 0);
});
