import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agreementChangeRequestFingerprint,
  createClientAgreementChangeRequest,
  declineAgreementChangeRequest,
  withdrawClientAgreementChangeRequest,
} from "../../src/modules/agreement/service.ts";
import {
  parseAgreementChangeRequestCreate,
  parseAgreementChangeRequestDecline,
  parseAgreementChangeRequestWithdrawal,
} from "../../src/modules/agreement/validation.ts";
import {
  clientSession,
  createFixture,
  status,
  STAMP,
  tailorSession,
} from "../helpers/agreement-amendments-fixture.ts";

const createInput = (overrides: Record<string, unknown> = {}) => ({
  message: "  Please change the sleeve length.  ",
  idempotencyKey: "change-request-" + "a".repeat(16),
  ...overrides,
});

function seedApprovedItem(f = createFixture()) {
  const base = f.addVersion({ id: "version-base", version: 1, state: "APPROVED" });
  f.state.item!.effectiveAgreementVersionId = base.id;
  f.state.item!.revision = 5;
  return { f, base };
}

test("change request parsers enforce strict fields, trimming, bounds and control characters", () => {
  assert.deepEqual(
    parseAgreementChangeRequestCreate({
      message: "  Please adjust the hem.  ",
      idempotencyKey: "change-request-123",
    }),
    { message: "Please adjust the hem.", idempotencyKey: "change-request-123" },
  );
  assert.doesNotThrow(() => parseAgreementChangeRequestWithdrawal({}));
  assert.deepEqual(parseAgreementChangeRequestDecline({}), { reason: null });
  assert.deepEqual(parseAgreementChangeRequestDecline({ reason: null }), {
    reason: null,
  });
  assert.deepEqual(
    parseAgreementChangeRequestDecline({ reason: "  Not possible.  " }),
    { reason: "Not possible." },
  );

  const invalidCreate: unknown[] = [
    null,
    {},
    { message: "Valid", idempotencyKey: "change-request-123", extra: true },
    { message: "   ", idempotencyKey: "change-request-123" },
    { message: "a".repeat(501), idempotencyKey: "change-request-123" },
    { message: "Bad\u0000message", idempotencyKey: "change-request-123" },
    { message: "Valid", idempotencyKey: "bad key!" },
  ];
  for (const input of invalidCreate) {
    assert.throws(() => parseAgreementChangeRequestCreate(input), status(400));
  }
  for (const input of [
    null,
    { reason: "Not allowed" },
    { extra: true },
    { message: "Hidden" },
  ]) {
    assert.throws(() => parseAgreementChangeRequestWithdrawal(input), status(400));
  }
  for (const input of [
    null,
    { reason: "   " },
    { reason: "a".repeat(501) },
    { reason: "Bad\u0001reason" },
    { reason: "Valid", state: "WITHDRAWN" },
  ]) {
    assert.throws(() => parseAgreementChangeRequestDecline(input), status(400));
  }
});

test("change request fingerprint is deterministic, normalized and scope-bound", () => {
  const base = {
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    clientRelationshipId: "relationship-1",
    message: "  Please shorten the hem.  ",
    idempotencyKey: "request-key-123456",
  };
  const first = agreementChangeRequestFingerprint(base);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(
    first,
    agreementChangeRequestFingerprint({ ...base, message: "Please shorten the hem." }),
  );
  for (const field of [
    "businessId",
    "customerId",
    "orderId",
    "clothingItemId",
    "clientRelationshipId",
    "message",
    "idempotencyKey",
  ] as const) {
    assert.notEqual(
      agreementChangeRequestFingerprint({ ...base, [field]: base[field] + "-other" }),
      first,
      field,
    );
  }
});

test("client change request creation authorizes, locks in order and records the exact effective version", async () => {
  const { f, base } = seedApprovedItem();
  const input = createInput();
  const result = await createClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    input,
  );

  assert.deepEqual(result, {
    id: "request-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    effectiveAgreementVersionId: base.id,
    message: "Please change the sleeve length.",
    createdAt: STAMP.toISOString(),
  });
  assert.deepEqual(Object.keys(result).sort(), [
    "clothingItemId",
    "createdAt",
    "effectiveAgreementVersionId",
    "id",
    "message",
    "orderId",
  ]);
  assert.equal(f.state.changeRequests.length, 1);
  assert.deepEqual(
    {
      state: f.state.changeRequests[0].state,
      submittedByUserId: f.state.changeRequests[0].submittedByUserId,
      clientRelationshipId: f.state.changeRequests[0].clientRelationshipId,
      requestFingerprint: f.state.changeRequests[0].requestFingerprint,
    },
    {
      state: "OPEN",
      submittedByUserId: "client-1",
      clientRelationshipId: "relationship-1",
      requestFingerprint: agreementChangeRequestFingerprint({
        businessId: "business-1",
        customerId: "customer-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        clientRelationshipId: "relationship-1",
        message: "Please change the sleeve length.",
        idempotencyKey: input.idempotencyKey,
      }),
    },
  );
  assert.deepEqual(
    f.state.calls.filter((call) => call.startsWith("lock.")),
    ["lock.user", "lock.customer", "lock.relationship", "lock.item"],
  );
  assert.deepEqual(f.state.writes, ["agreementChangeRequest.create"]);

  // Multiple open requests are permitted when exact idempotency does not match.
  await createClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    createInput({
      message: "Please also adjust the collar.",
      idempotencyKey: "change-request-" + "b".repeat(16),
    }),
  );
  assert.equal(f.state.changeRequests.length, 2);
});

test("client change request creation requires an effective approved agreement in exact scope", async () => {
  const missing = seedApprovedItem();
  missing.f.state.item!.effectiveAgreementVersionId = null;
  await assert.rejects(
    createClientAgreementChangeRequest(
      missing.f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      createInput(),
    ),
    status(409),
  );
  assert.equal(missing.f.state.changeRequests.length, 0);
  assert.equal(missing.f.state.writes.length, 0);

  const unapproved = seedApprovedItem();
  unapproved.f.state.versions[0].state = "SUBMITTED";
  await assert.rejects(
    createClientAgreementChangeRequest(
      unapproved.f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      createInput(),
    ),
    status(409),
  );
  assert.equal(unapproved.f.state.changeRequests.length, 0);

  const wrongScope = seedApprovedItem();
  await assert.rejects(
    createClientAgreementChangeRequest(
      wrongScope.f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-2",
      createInput(),
    ),
    status(404),
  );
  assert.equal(wrongScope.f.state.changeRequests.length, 0);

  const cases: Array<{
    label: string;
    mutate: (f: ReturnType<typeof createFixture>) => void;
    session?: ReturnType<typeof clientSession>;
    expected: number;
  }> = [
    {
      label: "unverified in-memory session",
      mutate: () => {},
      session: clientSession({ verified: false }),
      expected: 403,
    },
    {
      label: "tailor capability",
      mutate: () => {},
      session: clientSession({ capability: "TAILOR" }),
      expected: 403,
    },
    {
      label: "expired session",
      mutate: () => {},
      session: clientSession({ expiresAt: new Date(Date.now() - 1_000) }),
      expected: 401,
    },
    {
      label: "missing persisted session",
      mutate: (f) => {
        f.state.session = null;
      },
      expected: 401,
    },
    {
      label: "missing Terms acceptance",
      mutate: (f) => {
        f.state.terms = [];
      },
      expected: 403,
    },
    {
      label: "revoked relationship",
      mutate: (f) => {
        if (f.state.relationship) f.state.relationship.state = "REVOKED";
      },
      expected: 404,
    },
    {
      label: "relationship belongs to another customer",
      mutate: (f) => {
        if (f.state.relationship) f.state.relationship.customerId = "customer-2";
      },
      expected: 404,
    },
    {
      label: "order belongs to another business",
      mutate: (f) => {
        if (f.state.order) f.state.order.businessId = "business-2";
      },
      expected: 404,
    },
  ];
  for (const entry of cases) {
    const { f } = seedApprovedItem();
    entry.mutate(f);
    await assert.rejects(
      createClientAgreementChangeRequest(
        f.database as never,
        entry.session ?? clientSession(),
        "relationship-1",
        "order-1",
        "item-1",
        createInput(),
      ),
      status(entry.expected),
      entry.label,
    );
    assert.equal(f.state.changeRequests.length, 0, entry.label);
    assert.equal(f.state.writes.length, 0, entry.label);
  }
});

test("client change request creation rejects malformed requests before any transaction", async () => {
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
    { message: "Valid", idempotencyKey: "short" },
    { message: " ", idempotencyKey: "change-request-123" },
    { message: "Valid", idempotencyKey: "change-request-123", extra: true },
  ]) {
    await assert.rejects(
      createClientAgreementChangeRequest(
        database as never,
        clientSession(),
        "relationship-1",
        "order-1",
        "item-1",
        input,
      ),
      status(400),
    );
  }
  assert.equal(transactions, 0);
});

test("change request retries are idempotent by normalized message and survive later changes", async () => {
  const { f, base } = seedApprovedItem();
  const input = createInput();
  const original = await createClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    input,
  );

  // Later changes to the item/effective pointer or request resolution do not
  // alter the immutable retry result.
  const newer = f.addVersion({ id: "version-newer", version: 2, state: "APPROVED" });
  f.state.item!.effectiveAgreementVersionId = newer.id;
  f.state.changeRequests[0].state = "DECLINED";
  f.state.changeRequests[0].resolutionReason = "Declined.";
  f.state.changeRequests[0].resolvedByUserId = "tailor-1";
  f.state.changeRequests[0].resolvedAt = STAMP;

  const retry = await createClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    createInput({ message: "Please change the sleeve length." }),
  );
  assert.deepEqual(retry, original);
  assert.equal(f.state.changeRequests.length, 1);
  assert.equal(f.state.writes.filter((write) => write === "agreementChangeRequest.create").length, 1);
  assert.notEqual(newer.id, base.id);

  await assert.rejects(
    createClientAgreementChangeRequest(
      f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      createInput({ message: "A different request message." }),
    ),
    status(409),
  );
  assert.equal(f.state.changeRequests.length, 1);
});

test("change request creation recovers only exact committed P2002 races", async () => {
  const matched = seedApprovedItem(createFixture({ competitorChangeRequest: "match" }));
  const result = await createClientAgreementChangeRequest(
    matched.f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
    createInput(),
  );
  assert.equal(result.id.startsWith("race-request-"), true);
  assert.equal(matched.f.state.changeRequests.length, 1);
  assert.equal(matched.f.state.transactions, 1);

  const conflicted = seedApprovedItem(createFixture({ competitorChangeRequest: "conflict" }));
  await assert.rejects(
    createClientAgreementChangeRequest(
      conflicted.f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-1",
      createInput(),
    ),
    status(409),
  );
  assert.equal(conflicted.f.state.changeRequests.length, 1);
});

test("client withdrawal records no reason, is idempotent and rejects conflicts", async () => {
  const { f, base } = seedApprovedItem();
  const request = f.addChangeRequest({ effectiveAgreementVersionId: base.id });
  const result = await withdrawClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    request.id,
    {},
  );
  assert.deepEqual(result, {
    id: request.id,
    orderId: "order-1",
    clothingItemId: "item-1",
    state: "WITHDRAWN",
    resolutionReason: null,
    resolvedAt: result.resolvedAt,
  });
  assert.equal(Number.isNaN(new Date(result.resolvedAt).getTime()), false);
  assert.equal(f.state.changeRequests[0].state, "WITHDRAWN");
  assert.equal(f.state.changeRequests[0].resolvedByUserId, "client-1");
  assert.equal(f.state.changeRequests[0].resolutionReason, null);
  assert.deepEqual(f.state.writes, ["agreementChangeRequest.updateMany"]);
  assert.deepEqual(
    f.state.calls.filter((call) => call.startsWith("lock.")),
    ["lock.user", "lock.customer", "lock.relationship", "lock.item"],
  );

  const retry = await withdrawClientAgreementChangeRequest(
    f.database as never,
    clientSession(),
    "relationship-1",
    request.id,
    {},
  );
  assert.deepEqual(retry, result);
  assert.equal(
    f.state.writes.filter((write) => write === "agreementChangeRequest.updateMany").length,
    1,
  );

  f.state.changeRequests[0].resolvedByUserId = "client-2";
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      f.database as never,
      clientSession(),
      "relationship-1",
      request.id,
      {},
    ),
    status(409),
  );
});

test("client withdrawal validates exact scope and request state", async () => {
  let transactions = 0;
  const database = {
    $transaction: async () => {
      transactions += 1;
      throw new Error("transaction must not start");
    },
  };
  for (const input of [{ reason: "No" }, null, { extra: true }]) {
    await assert.rejects(
      withdrawClientAgreementChangeRequest(
        database as never,
        clientSession(),
        "relationship-1",
        "request-1",
        input,
      ),
      status(400),
    );
  }
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      database as never,
      clientSession(),
      "relationship-1",
      "bad request id!",
      {},
    ),
    status(404),
  );
  assert.equal(transactions, 0);

  const declined = seedApprovedItem();
  declined.f.addChangeRequest({
    id: "request-declined",
    state: "DECLINED",
    resolutionReason: "No.",
    resolvedByUserId: "tailor-1",
    resolvedAt: STAMP,
  });
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      declined.f.database as never,
      clientSession(),
      "relationship-1",
      "request-declined",
      {},
    ),
    status(409),
  );

  const withdrawnByOther = seedApprovedItem();
  withdrawnByOther.f.addChangeRequest({
    id: "request-other",
    state: "WITHDRAWN",
    resolvedByUserId: "client-2",
    resolvedAt: STAMP,
  });
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      withdrawnByOther.f.database as never,
      clientSession(),
      "relationship-1",
      "request-other",
      {},
    ),
    status(409),
  );

  const wrongScope = seedApprovedItem();
  wrongScope.f.addChangeRequest({ id: "request-1" });
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      wrongScope.f.database as never,
      clientSession(),
      "relationship-1",
      "missing-request",
      {},
    ),
    status(404),
  );
});

test("linked submitted or approved amendments block withdrawal while rejected or withdrawn attempts do not", async () => {
  for (const versionState of ["SUBMITTED", "APPROVED"] as const) {
    const { f, base } = seedApprovedItem();
    const request = f.addChangeRequest({ id: "request-1" });
    const amendmentVersion = f.addVersion({
      id: "version-amendment",
      version: 2,
      state: versionState,
    });
    f.addAmendment({
      id: "amendment-1",
      agreementVersionId: amendmentVersion.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    await assert.rejects(
      withdrawClientAgreementChangeRequest(
        f.database as never,
        clientSession(),
        "relationship-1",
        "request-1",
        {},
      ),
      status(409),
      versionState,
    );
    assert.equal(f.state.changeRequests[0].state, "OPEN");
    assert.equal(f.state.writes.length, 0);
  }

  for (const versionState of ["REJECTED", "WITHDRAWN"] as const) {
    const { f, base } = seedApprovedItem();
    const request = f.addChangeRequest({ id: "request-1" });
    const amendmentVersion = f.addVersion({
      id: "version-amendment",
      version: 2,
      state: versionState,
    });
    f.addAmendment({
      id: "amendment-1",
      agreementVersionId: amendmentVersion.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    const result = await withdrawClientAgreementChangeRequest(
      f.database as never,
      clientSession(),
      "relationship-1",
      "request-1",
      {},
    );
    assert.equal(result.state, "WITHDRAWN", versionState);
    assert.equal(f.state.changeRequests[0].state, "WITHDRAWN", versionState);
  }
});

test("tailor decline accepts an optional trimmed reason and is actor/reason idempotent", async () => {
  const { f } = seedApprovedItem();
  const request = f.addChangeRequest({ id: "request-1" });
  const result = await declineAgreementChangeRequest(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    request.id,
    { reason: "  Fabric unavailable.  " },
  );
  assert.deepEqual(result, {
    id: request.id,
    orderId: "order-1",
    clothingItemId: "item-1",
    state: "DECLINED",
    resolutionReason: "Fabric unavailable.",
    resolvedAt: result.resolvedAt,
  });
  assert.equal(f.state.changeRequests[0].state, "DECLINED");
  assert.equal(f.state.changeRequests[0].resolvedByUserId, "tailor-1");
  assert.deepEqual(f.state.writes, ["agreementChangeRequest.updateMany"]);
  assert.deepEqual(
    f.state.calls.filter((call) => call.startsWith("lock.")),
    ["lock.item"],
  );

  const retry = await declineAgreementChangeRequest(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    request.id,
    { reason: "Fabric unavailable." },
  );
  assert.deepEqual(retry, result);
  assert.equal(
    f.state.writes.filter((write) => write === "agreementChangeRequest.updateMany").length,
    1,
  );

  await assert.rejects(
    declineAgreementChangeRequest(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      request.id,
      { reason: "Different reason." },
    ),
    status(409),
  );
  await assert.rejects(
    declineAgreementChangeRequest(
      f.database as never,
      tailorSession("tailor-2"),
      "order-1",
      "item-1",
      request.id,
      { reason: "Fabric unavailable." },
    ),
    status(409),
  );

  const noReason = seedApprovedItem();
  const noReasonRequest = noReason.f.addChangeRequest({ id: "request-no-reason" });
  const noReasonResult = await declineAgreementChangeRequest(
    noReason.f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    noReasonRequest.id,
    {},
  );
  assert.equal(noReasonResult.resolutionReason, null);
  assert.equal(noReason.f.state.changeRequests[0].state, "DECLINED");
  assert.equal(noReason.f.state.changeRequests[0].resolutionReason, null);
  await assert.rejects(
    declineAgreementChangeRequest(
      noReason.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      noReasonRequest.id,
      { reason: "Now with reason." },
    ),
    // The stored request is already DECLINED without a reason, so a new reason
    // is a conflicting resolution.
    status(409),
  );
});

test("tailor decline enforces authorization, validation and linked amendment state", async () => {
  let transactions = 0;
  const database = {
    $transaction: async () => {
      transactions += 1;
      throw new Error("transaction must not start");
    },
  };
  for (const input of [{ reason: " " }, { reason: "a".repeat(501) }, null, { reason: "Valid", extra: true }]) {
    await assert.rejects(
      declineAgreementChangeRequest(
        database as never,
        tailorSession(),
        "order-1",
        "item-1",
        "request-1",
        input,
      ),
      status(400),
    );
  }
  await assert.rejects(
    declineAgreementChangeRequest(
      database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "bad request id!",
      {},
    ),
    status(404),
  );
  assert.equal(transactions, 0);

  const unverified = seedApprovedItem();
  unverified.f.addChangeRequest({ id: "request-1" });
  for (const [label, session, expected] of [
    ["client capability", clientSession(), 403],
    ["unverified", tailorSession("tailor-1", "TAILOR", false), 403],
    ["none capability", tailorSession("tailor-1", "NONE"), 403],
  ] as const) {
    await assert.rejects(
      declineAgreementChangeRequest(
        unverified.f.database as never,
        session,
        "order-1",
        "item-1",
        "request-1",
        {},
      ),
      status(expected),
      label,
    );
  }
  assert.equal(unverified.f.state.writes.length, 0);

  const foreign = seedApprovedItem();
  foreign.f.addChangeRequest({ id: "request-1" });
  await assert.rejects(
    declineAgreementChangeRequest(
      foreign.f.database as never,
      tailorSession("tailor-2"),
      "order-1",
      "item-1",
      "request-1",
      {},
    ),
    status(409),
  );
  await assert.rejects(
    declineAgreementChangeRequest(
      foreign.f.database as never,
      tailorSession(),
      "order-1",
      "item-2",
      "request-1",
      {},
    ),
    status(404),
  );

  for (const versionState of ["SUBMITTED", "APPROVED"] as const) {
    const { f, base } = seedApprovedItem();
    const request = f.addChangeRequest({ id: "request-1" });
    const amendmentVersion = f.addVersion({
      id: "version-amendment",
      version: 2,
      state: versionState,
    });
    f.addAmendment({
      agreementVersionId: amendmentVersion.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    await assert.rejects(
      declineAgreementChangeRequest(
        f.database as never,
        tailorSession(),
        "order-1",
        "item-1",
        "request-1",
        {},
      ),
      status(409),
      versionState,
    );
    assert.equal(f.state.changeRequests[0].state, "OPEN");
  }

  for (const versionState of ["REJECTED", "WITHDRAWN"] as const) {
    const { f, base } = seedApprovedItem();
    const request = f.addChangeRequest({ id: "request-1" });
    const amendmentVersion = f.addVersion({
      id: "version-amendment",
      version: 2,
      state: versionState,
    });
    f.addAmendment({
      agreementVersionId: amendmentVersion.id,
      baseAgreementVersionId: base.id,
      changeRequestId: request.id,
    });
    const result = await declineAgreementChangeRequest(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "request-1",
      { reason: null },
    );
    assert.equal(result.state, "DECLINED", versionState);
  }
});

test("request transitions reject guarded conditional update races without overwriting the winner", async () => {
  const declined = seedApprovedItem();
  declined.f.addChangeRequest({ id: "request-1" });
  declined.f.state.rejectNextRequestUpdate = true;
  await assert.rejects(
    declineAgreementChangeRequest(
      declined.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "request-1",
      {},
    ),
    status(409),
  );
  assert.equal(declined.f.state.changeRequests[0].state, "OPEN");
  assert.equal(declined.f.state.writes.length, 0);

  const withdrawn = seedApprovedItem();
  withdrawn.f.addChangeRequest({ id: "request-1" });
  withdrawn.f.state.rejectNextRequestUpdate = true;
  await assert.rejects(
    withdrawClientAgreementChangeRequest(
      withdrawn.f.database as never,
      clientSession(),
      "relationship-1",
      "request-1",
      {},
    ),
    status(409),
  );
  assert.equal(withdrawn.f.state.changeRequests[0].state, "OPEN");
  assert.equal(withdrawn.f.state.writes.length, 0);
});
