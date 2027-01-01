import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { CLIENT_TERMS_VERSION } from "../../src/modules/client-auth/terms.ts";
import {
  approveAgreementVersion,
  rejectAgreementVersion,
  withdrawAgreementVersion,
} from "../../src/modules/agreement/service.ts";
import {
  parseAgreementApprovalRequest,
  parseAgreementRejectionRequest,
  parseAgreementWithdrawalRequest,
} from "../../src/modules/agreement/validation.ts";

const STAMP = new Date("2026-01-02T03:04:05.000Z");
const DECIDED_AT = new Date("2026-02-03T04:05:06.000Z");

const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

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

const tailorSession = (
  id = "tailor-1",
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});

type VersionState = "SUBMITTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
type DecisionOutcome = "APPROVED" | "REJECTED" | "WITHDRAWN";
type ActorType = "CLIENT" | "TAILOR";

type VersionAmendment = {
  agreementVersionId: string;
  baseAgreementVersionId: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
};

type VersionRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: VersionState;
  amendment?: VersionAmendment | null;
};

type DecisionRow = {
  id: string;
  agreementVersionId: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  outcome: DecisionOutcome;
  actorType: ActorType;
  actorUserId: string;
  clientRelationshipId: string | null;
  reason: string | null;
  decidedAt: Date;
};

type FixtureOptions = {
  failPointerUpdate?: boolean;
  createP2002?: boolean;
  raceDecision?: DecisionRow | null;
};

function matchesWhere(row: object, where: object) {
  const record = row as Record<string, unknown>;
  return Object.entries(where as Record<string, unknown>).every(
    ([key, value]) => record[key] === value,
  );
}

function createDecisionRow(overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    id: "decision-existing",
    agreementVersionId: "agreement-1",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    outcome: "APPROVED",
    actorType: "CLIENT",
    actorUserId: "client-1",
    clientRelationshipId: "relationship-1",
    reason: null,
    decidedAt: DECIDED_AT,
    ...overrides,
  };
}

function createFixture(options: FixtureOptions = {}) {
  const state = {
    calls: [] as string[],
    writes: [] as string[],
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
    item: {
      id: "item-1",
      orderId: "order-1",
      customerId: "customer-1",
      effectiveAgreementVersionId: null as string | null,
    } as {
      id: string;
      orderId: string;
      customerId: string;
      effectiveAgreementVersionId: string | null;
    } | null,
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
    versions: [
      {
        id: "agreement-1",
        businessId: "business-1",
        customerId: "customer-1",
        orderId: "order-1",
        clothingItemId: "item-1",
        version: 1,
        state: "SUBMITTED",
      },
    ] as VersionRow[],
    decisions: [] as DecisionRow[],
    decisionSequence: 1,
    raceDecision: options.raceDecision ?? null,
    beforeP2002Throw: null as (() => void) | null,
  };

  const findRelationship = (where: Record<string, unknown>) =>
    state.relationship && matchesWhere(state.relationship, where)
      ? state.relationship
      : null;

  const transactionClient = {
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
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { effectiveAgreementVersionId: string };
      }) => {
        state.calls.push("clothingItem.updateMany");
        if (options.failPointerUpdate) {
          throw new Error("Synthetic pointer update failure");
        }
        if (!state.item || !matchesWhere(state.item, where)) return { count: 0 };
        state.item.effectiveAgreementVersionId = data.effectiveAgreementVersionId;
        state.writes.push("clothingItem.updateMany");
        return { count: 1 };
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
        return findRelationship(where);
      },
    },
    agreementVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.findFirst");
        const row = state.versions.find((entry) => matchesWhere(entry, where));
        if (!row) return null;
        return {
          ...row,
          decision:
            state.decisions.find((decision) => decision.agreementVersionId === row.id) ??
            null,
          amendment: row.amendment ?? null,
        };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { state: VersionState };
      }) => {
        state.calls.push("agreementVersion.updateMany");
        const row = state.versions.find((entry) => matchesWhere(entry, where));
        if (!row) return { count: 0 };
        row.state = data.state;
        state.writes.push("agreementVersion.updateMany");
        return { count: 1 };
      },
    },
    agreementDecision: {
      create: async ({ data }: { data: Omit<DecisionRow, "id" | "decidedAt"> }) => {
        state.calls.push("agreementDecision.create");
        if (options.createP2002) {
          state.beforeP2002Throw?.();
          throw { code: "P2002" };
        }
        const row: DecisionRow = {
          id: "decision-" + state.decisionSequence++,
          decidedAt: DECIDED_AT,
          ...data,
        };
        state.decisions.push(row);
        state.writes.push("agreementDecision.create");
        return row;
      },
      findUnique: async ({ where }: { where: { agreementVersionId: string } }) => {
        state.calls.push("agreementDecision.findUnique");
        if (state.raceDecision) return state.raceDecision;
        return (
          state.decisions.find(
            (decision) => decision.agreementVersionId === where.agreementVersionId,
          ) ?? null
        );
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) {
        state.calls.push("lock.user");
        return state.user && state.user.id === values[0] ? [state.user] : [];
      }
      if (sql.includes('FROM "Customer"')) {
        state.calls.push("lock.customer");
        const [customerId, businessId] = values;
        if (
          !state.item ||
          !state.business ||
          state.item.customerId !== customerId ||
          state.business.id !== businessId
        ) {
          throw new RequestError(404, "Customer not found.");
        }
        return [{ id: customerId, email: "client@example.invalid" }];
      }
      if (sql.includes('FROM "ClientRelationship"')) {
        state.calls.push("lock.relationship");
        return state.relationship && state.relationship.id === values[0]
          ? [state.relationship]
          : [];
      }
      if (sql.includes('FROM "ClothingItem"')) {
        state.calls.push("lock.item");
        const [itemId, orderId, customerId] = values;
        return state.item &&
          state.item.id === itemId &&
          state.item.orderId === orderId &&
          state.item.customerId === customerId
          ? [{ id: itemId }]
          : [];
      }
      throw new Error("Unexpected raw query in agreement decision test.");
    },
  };

  const database = {
    ...transactionClient,
    $transaction: async <T>(
      run: (client: typeof transactionClient) => Promise<T>,
    ): Promise<T> => {
      state.transactions += 1;
      const versionsBefore = state.versions.map((row) => ({ ...row }));
      const decisionsBefore = state.decisions.map((row) => ({ ...row }));
      const itemBefore = state.item ? { ...state.item } : null;
      const writesBefore = state.writes.length;
      try {
        return await run(transactionClient);
      } catch (error) {
        state.versions = versionsBefore;
        state.decisions = decisionsBefore;
        state.item = itemBefore;
        state.writes.length = writesBefore;
        throw error;
      }
    },
  };

  return { state, database };
}

type Fixture = ReturnType<typeof createFixture>;

function lockCalls(f: Fixture) {
  return f.state.calls.filter((call) => call.startsWith("lock."));
}

test("decision request parsers enforce strict fields, reason bounds and nonblank reasons", () => {
  assert.doesNotThrow(() => parseAgreementApprovalRequest({}));
  assert.throws(() => parseAgreementApprovalRequest({ reason: "No." }), status(400));
  assert.throws(() => parseAgreementApprovalRequest({ extra: true }), status(400));
  assert.deepEqual(parseAgreementRejectionRequest({}), { reason: null });
  assert.deepEqual(parseAgreementRejectionRequest({ reason: null }), { reason: null });
  assert.deepEqual(parseAgreementRejectionRequest({ reason: "  Adjust length.  " }), {
    reason: "Adjust length.",
  });
  assert.deepEqual(parseAgreementWithdrawalRequest({ reason: "  Replaced fabric.  " }), {
    reason: "Replaced fabric.",
  });
  const invalidParsers: Array<[string, () => unknown]> = [
    ["reject blank", () => parseAgreementRejectionRequest({ reason: "   " })],
    ["reject empty", () => parseAgreementRejectionRequest({ reason: "" })],
    [
      "reject over limit",
      () => parseAgreementRejectionRequest({ reason: "a".repeat(501) }),
    ],
    ["reject control", () => parseAgreementRejectionRequest({ reason: "Bad\u0000reason" })],
    [
      "reject extra field",
      () => parseAgreementRejectionRequest({ reason: "Valid", outcome: "APPROVED" }),
    ],
    ["withdraw missing", () => parseAgreementWithdrawalRequest({})],
    ["withdraw null", () => parseAgreementWithdrawalRequest({ reason: null })],
    ["withdraw blank", () => parseAgreementWithdrawalRequest({ reason: " \n\t " })],
    [
      "withdraw over limit",
      () => parseAgreementWithdrawalRequest({ reason: "a".repeat(501) }),
    ],
    [
      "withdraw control",
      () => parseAgreementWithdrawalRequest({ reason: "Bad\u0001reason" }),
    ],
    [
      "withdraw extra field",
      () => parseAgreementWithdrawalRequest({ reason: "Valid", actorType: "CLIENT" }),
    ],
  ];
  for (const [label, parse] of invalidParsers) {
    assert.throws(parse, status(400), label);
  }
});

test("decision services reject malformed input and identifiers before any transaction", async () => {
  let transactions = 0;
  const database = {
    $transaction: async () => {
      transactions += 1;
      throw new Error("transaction must not start");
    },
  };
  const invalidCalls: Array<() => Promise<unknown>> = [
    () => approveAgreementVersion(database as never, clientSession(), "relationship-1", "agreement-1", { reason: "No." }),
    () => approveAgreementVersion(database as never, clientSession(), "relationship-1", "agreement-1", null),
    () => rejectAgreementVersion(database as never, clientSession(), "relationship-1", "agreement-1", { reason: " " }),
    () => rejectAgreementVersion(database as never, clientSession(), "relationship-1", "agreement-1", { reason: "a".repeat(501) }),
    () => rejectAgreementVersion(database as never, clientSession(), "relationship-1", "agreement-1", { reason: "Valid", extra: true }),
    () => withdrawAgreementVersion(database as never, tailorSession(), "order-1", "item-1", "agreement-1", {}),
    () => withdrawAgreementVersion(database as never, tailorSession(), "order-1", "item-1", "agreement-1", { reason: "  " }),
    () => withdrawAgreementVersion(database as never, tailorSession(), "order-1", "item-1", "agreement-1", { reason: "Valid", extra: true }),
    () => approveAgreementVersion(database as never, clientSession(), "relationship-1", "bad version id!", {}),
    () => rejectAgreementVersion(database as never, clientSession(), "relationship-1", "bad version id!", {}),
    () => withdrawAgreementVersion(database as never, tailorSession(), "order-1", "item-1", "bad version id!", { reason: "Valid" }),
  ];
  for (const call of invalidCalls) {
    await assert.rejects(call());
  }
  assert.equal(transactions, 0);
});

test("client approval authorizes under User -> Customer -> ClientRelationship -> ClothingItem locks and commits atomically", async () => {
  const f = createFixture();
  const result = await approveAgreementVersion(
    f.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );

  assert.deepEqual(result, {
    agreementVersionId: "agreement-1",
    outcome: "APPROVED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.deepEqual(Object.keys(result).sort(), [
    "actorType",
    "agreementVersionId",
    "decidedAt",
    "outcome",
    "reason",
  ]);
  assert.deepEqual(lockCalls(f), [
    "lock.user",
    "lock.customer",
    "lock.relationship",
    "lock.item",
  ]);
  assert.equal(f.state.decisions.length, 1);
  assert.deepEqual(f.state.decisions[0], {
    id: "decision-1",
    agreementVersionId: "agreement-1",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    outcome: "APPROVED",
    actorType: "CLIENT",
    actorUserId: "client-1",
    clientRelationshipId: "relationship-1",
    reason: null,
    decidedAt: DECIDED_AT,
  });
  assert.equal(f.state.versions[0].state, "APPROVED");
  assert.equal(f.state.item?.effectiveAgreementVersionId, "agreement-1");
  assert.deepEqual(f.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
    "clothingItem.updateMany",
  ]);
  assert.equal(
    f.state.calls.includes("clothingItem.updateMany"),
    true,
  );
});

test("amendment approval verifies its stored base under the item lock while replays remain idempotent", async () => {
  const stale = createFixture();
  stale.state.versions[0].amendment = {
    agreementVersionId: "agreement-1",
    baseAgreementVersionId: "agreement-base",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
  };
  stale.state.item!.effectiveAgreementVersionId = "agreement-newer";
  await assert.rejects(
    approveAgreementVersion(
      stale.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(stale.state.decisions.length, 0);
  assert.equal(stale.state.versions[0].state, "SUBMITTED");
  assert.equal(stale.state.item?.effectiveAgreementVersionId, "agreement-newer");
  assert.equal(stale.state.writes.length, 0);

  const current = createFixture();
  current.state.versions[0].amendment = {
    agreementVersionId: "agreement-1",
    baseAgreementVersionId: "agreement-base",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
  };
  current.state.item!.effectiveAgreementVersionId = "agreement-base";
  const result = await approveAgreementVersion(
    current.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.equal(result.outcome, "APPROVED");
  assert.equal(current.state.versions[0].state, "APPROVED");
  assert.equal(current.state.item?.effectiveAgreementVersionId, "agreement-1");

  // A later amendment supersedes the pointer, but the original decision replay
  // returns before the stale-base check and preserves the original result.
  current.state.item!.effectiveAgreementVersionId = "agreement-later";
  const replay = await approveAgreementVersion(
    current.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.deepEqual(replay, result);
  assert.equal(current.state.decisions.length, 1);
  assert.equal(current.state.item?.effectiveAgreementVersionId, "agreement-later");
  assert.equal(current.state.writes.includes("clothingItem.updateMany"), true);
});

test("client decisions reject invalid session, identity, Terms, relationship and exact scope without writes", async () => {
  const cases: Array<{
    label: string;
    mutate: (f: Fixture) => void;
    session?: VerifiedSessionInput;
    relationshipId?: string;
    versionId?: string;
    expected: number;
  }> = [
    {
      label: "anonymous",
      mutate: () => {},
      session: null as unknown as VerifiedSessionInput,
      expected: 401,
    },
    {
      label: "unverified in-memory identity",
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
      label: "no capability",
      mutate: () => {},
      session: clientSession({ capability: "NONE" }),
      expected: 403,
    },
    {
      label: "expired in-memory session",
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
      label: "persisted session belongs to another user",
      mutate: (f) => {
        if (f.state.session) f.state.session.userId = "client-2";
      },
      expected: 401,
    },
    {
      label: "persisted session expired",
      mutate: (f) => {
        if (f.state.session) f.state.session.expiresAt = new Date(Date.now() - 1_000);
      },
      expected: 401,
    },
    {
      label: "persisted session lacks CLIENT capability",
      mutate: (f) => {
        if (f.state.session) f.state.session.capability = "TAILOR";
      },
      expected: 401,
    },
    {
      label: "missing persisted user",
      mutate: (f) => {
        f.state.user = null;
      },
      expected: 403,
    },
    {
      label: "persisted user unverified",
      mutate: (f) => {
        if (f.state.user) f.state.user.emailVerified = false;
      },
      expected: 403,
    },
    {
      label: "missing VerifiedEmail",
      mutate: (f) => {
        f.state.verifiedEmail = null;
      },
      expected: 403,
    },
    {
      label: "VerifiedEmail address differs",
      mutate: (f) => {
        if (f.state.verifiedEmail) f.state.verifiedEmail.email = "other@example.invalid";
      },
      expected: 403,
    },
    {
      label: "missing current Terms",
      mutate: (f) => {
        f.state.terms = [];
      },
      expected: 403,
    },
    {
      label: "stale Terms only",
      mutate: (f) => {
        f.state.terms = [
          { id: "terms-old", userId: "client-1", termsVersion: "old-terms" },
        ];
      },
      expected: 403,
    },
    {
      label: "missing relationship",
      mutate: (f) => {
        f.state.relationship = null;
      },
      expected: 404,
    },
    {
      label: "revoked relationship",
      mutate: (f) => {
        if (f.state.relationship) f.state.relationship.state = "REVOKED";
      },
      expected: 404,
    },
    {
      label: "relationship belongs to another user",
      mutate: (f) => {
        if (f.state.relationship) f.state.relationship.userId = "client-2";
      },
      expected: 404,
    },
    {
      label: "relationship customer differs from order",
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
    {
      label: "item customer differs from order",
      mutate: (f) => {
        if (f.state.item) f.state.item.customerId = "customer-2";
      },
      expected: 404,
    },
    {
      label: "version belongs to another customer scope",
      mutate: (f) => {
        f.state.versions[0].customerId = "customer-2";
      },
      expected: 404,
    },
    {
      label: "invalid relationship identifier",
      mutate: () => {},
      relationshipId: "bad relationship!",
      expected: 404,
    },
    {
      label: "invalid version identifier",
      mutate: () => {},
      versionId: "bad version id!",
      expected: 404,
    },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      rejectAgreementVersion(
        f.database as never,
        entry.session === undefined ? clientSession() : entry.session,
        entry.relationshipId ?? "relationship-1",
        entry.versionId ?? "agreement-1",
        { reason: "Valid rejection." },
      ),
      status(entry.expected),
      entry.label,
    );
    assert.equal(f.state.decisions.length, 0, entry.label);
    assert.equal(f.state.versions[0].state, "SUBMITTED", entry.label);
    assert.equal(f.state.item?.effectiveAgreementVersionId, null, entry.label);
    assert.equal(f.state.writes.length, 0, entry.label);
  }
});

test("client rejection stores an optional trimmed reason and leaves the effective pointer untouched", async () => {
  const noReason = createFixture();
  noReason.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const noReasonResult = await rejectAgreementVersion(
    noReason.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.equal(noReasonResult.outcome, "REJECTED");
  assert.equal(noReasonResult.reason, null);
  assert.equal(noReason.state.versions[0].state, "REJECTED");
  assert.equal(noReason.state.item?.effectiveAgreementVersionId, "earlier-approved-version");
  assert.deepEqual(noReason.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
  ]);

  const nullReason = createFixture();
  const nullResult = await rejectAgreementVersion(
    nullReason.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: null },
  );
  assert.equal(nullResult.reason, null);
  assert.equal(nullReason.state.decisions[0].reason, null);

  const withReason = createFixture();
  withReason.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const withReasonResult = await rejectAgreementVersion(
    withReason.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: "  Please shorten the sleeves.  " },
  );
  assert.equal(withReasonResult.reason, "Please shorten the sleeves.");
  assert.equal(withReason.state.decisions[0].reason, "Please shorten the sleeves.");
  assert.equal(withReason.state.versions[0].state, "REJECTED");
  assert.equal(withReason.state.item?.effectiveAgreementVersionId, "earlier-approved-version");
  assert.equal(withReason.state.writes.includes("clothingItem.updateMany"), false);
});

test("tailor withdrawal requires ownership and records a trimmed client-visible reason without moving the pointer", async () => {
  const f = createFixture();
  f.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const result = await withdrawAgreementVersion(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    { reason: "  Supplier discontinued the fabric.  " },
  );
  assert.deepEqual(result, {
    agreementVersionId: "agreement-1",
    outcome: "WITHDRAWN",
    actorType: "TAILOR",
    reason: "Supplier discontinued the fabric.",
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.deepEqual(lockCalls(f), ["lock.item"]);
  assert.equal(f.state.decisions.length, 1);
  assert.equal(f.state.decisions[0].actorType, "TAILOR");
  assert.equal(f.state.decisions[0].actorUserId, "tailor-1");
  assert.equal(f.state.decisions[0].clientRelationshipId, null);
  assert.equal(f.state.decisions[0].reason, "Supplier discontinued the fabric.");
  assert.equal(f.state.versions[0].state, "WITHDRAWN");
  assert.equal(f.state.item?.effectiveAgreementVersionId, "earlier-approved-version");
  assert.deepEqual(f.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
  ]);
  assert.equal(Object.keys(result).includes("actorUserId"), false);
});

test("tailor withdrawal rejects unauthorized, unowned and mismatched scope without writes", async () => {
  const cases: Array<{
    label: string;
    mutate: (f: Fixture) => void;
    session: VerifiedSessionInput;
    orderId?: string;
    itemId?: string;
    versionId?: string;
    expected: number;
  }> = [
    {
      label: "anonymous",
      mutate: () => {},
      session: null as unknown as VerifiedSessionInput,
      expected: 401,
    },
    {
      label: "unverified tailor",
      mutate: () => {},
      session: tailorSession("tailor-1", "TAILOR", false),
      expected: 403,
    },
    {
      label: "client capability",
      mutate: () => {},
      session: tailorSession("tailor-1", "CLIENT"),
      expected: 403,
    },
    {
      label: "no capability",
      mutate: () => {},
      session: tailorSession("tailor-1", "NONE"),
      expected: 403,
    },
    {
      label: "tailor without business",
      mutate: (f) => {
        f.state.business = null;
      },
      session: tailorSession(),
      expected: 409,
    },
    {
      label: "another tailor's business",
      mutate: (f) => {
        f.state.business = { id: "business-2", ownerId: "tailor-2" };
      },
      session: tailorSession(),
      expected: 409,
    },
    {
      label: "order from another business",
      mutate: (f) => {
        if (f.state.order) f.state.order.businessId = "business-2";
      },
      session: tailorSession(),
      expected: 404,
    },
    {
      label: "item from another order",
      mutate: (f) => {
        if (f.state.item) f.state.item.orderId = "order-2";
      },
      session: tailorSession(),
      expected: 404,
    },
    {
      label: "item customer differs from order",
      mutate: (f) => {
        if (f.state.item) f.state.item.customerId = "customer-2";
      },
      session: tailorSession(),
      expected: 404,
    },
    {
      label: "version outside item scope",
      mutate: (f) => {
        f.state.versions[0].clothingItemId = "item-2";
      },
      session: tailorSession(),
      expected: 404,
    },
    {
      label: "invalid version identifier",
      mutate: () => {},
      session: tailorSession(),
      versionId: "bad version id!",
      expected: 404,
    },
    {
      label: "invalid order identifier",
      mutate: () => {},
      session: tailorSession(),
      orderId: "bad order!",
      expected: 404,
    },
    {
      label: "invalid item identifier",
      mutate: () => {},
      session: tailorSession(),
      itemId: "bad item!",
      expected: 404,
    },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate(f);
    await assert.rejects(
      withdrawAgreementVersion(
        f.database as never,
        entry.session,
        entry.orderId ?? "order-1",
        entry.itemId ?? "item-1",
        entry.versionId ?? "agreement-1",
        { reason: "Valid withdrawal." },
      ),
      status(entry.expected),
      entry.label,
    );
    assert.equal(f.state.decisions.length, 0, entry.label);
    assert.equal(f.state.versions[0].state, "SUBMITTED", entry.label);
    assert.equal(f.state.item?.effectiveAgreementVersionId, null, entry.label);
    assert.equal(f.state.writes.length, 0, entry.label);
  }
});

test("same-actor retries are idempotent while conflicting terminal decisions are rejected", async () => {
  const approved = createFixture();
  const first = await approveAgreementVersion(
    approved.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  const writesAfterApproval = approved.state.writes.length;
  approved.state.item!.effectiveAgreementVersionId = "newer-amendment-version";
  const retry = await approveAgreementVersion(
    approved.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.deepEqual(retry, first);
  assert.equal(approved.state.decisions.length, 1);
  assert.equal(approved.state.writes.length, writesAfterApproval);
  assert.equal(
    approved.state.item?.effectiveAgreementVersionId,
    "newer-amendment-version",
  );

  await assert.rejects(
    rejectAgreementVersion(
      approved.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  await assert.rejects(
    withdrawAgreementVersion(
      approved.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      { reason: "Cannot withdraw approved terms." },
    ),
    status(409),
  );
  assert.equal(approved.state.decisions.length, 1);
  assert.equal(approved.state.writes.length, writesAfterApproval);

  const rejected = createFixture();
  rejected.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const rejectedFirst = await rejectAgreementVersion(
    rejected.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: " Original reason. " },
  );
  assert.equal(rejectedFirst.reason, "Original reason.");
  const rejectedWrites = rejected.state.writes.length;
  const identicalReasonRetry = await rejectAgreementVersion(
    rejected.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: "Original reason." },
  );
  assert.deepEqual(identicalReasonRetry, rejectedFirst);
  const equivalentReasonRetry = await rejectAgreementVersion(
    rejected.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: "  Original reason.  " },
  );
  assert.deepEqual(equivalentReasonRetry, rejectedFirst);
  await assert.rejects(
    rejectAgreementVersion(
      rejected.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: "Changed reason." },
    ),
    status(409),
  );
  await assert.rejects(
    rejectAgreementVersion(
      rejected.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(rejected.state.decisions[0].reason, "Original reason.");
  assert.equal(rejected.state.versions[0].state, "REJECTED");
  assert.equal(
    rejected.state.item?.effectiveAgreementVersionId,
    "earlier-approved-version",
  );
  await assert.rejects(
    approveAgreementVersion(
      rejected.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(rejected.state.writes.length, rejectedWrites);

  const secondRelationship = createFixture();
  await rejectAgreementVersion(
    secondRelationship.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  if (secondRelationship.state.relationship) {
    secondRelationship.state.relationship.id = "relationship-2";
  }
  await assert.rejects(
    rejectAgreementVersion(
      secondRelationship.database as never,
      clientSession(),
      "relationship-2",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(secondRelationship.state.decisions.length, 1);
});

test("rejection retries distinguish an absent reason from a newly supplied reason", async () => {
  const absent = createFixture();
  absent.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const absentFirst = await rejectAgreementVersion(
    absent.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.equal(absentFirst.reason, null);
  const absentWrites = absent.state.writes.length;

  const absentRetry = await rejectAgreementVersion(
    absent.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.deepEqual(absentRetry, absentFirst);
  const explicitNullRetry = await rejectAgreementVersion(
    absent.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: null },
  );
  assert.deepEqual(explicitNullRetry, absentFirst);
  await assert.rejects(
    rejectAgreementVersion(
      absent.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: "Newly supplied reason." },
    ),
    status(409),
  );
  assert.equal(absent.state.decisions.length, 1);
  assert.equal(absent.state.decisions[0].reason, null);
  assert.equal(absent.state.versions[0].state, "REJECTED");
  assert.equal(
    absent.state.item?.effectiveAgreementVersionId,
    "earlier-approved-version",
  );
  assert.equal(absent.state.writes.length, absentWrites);

  const present = createFixture();
  present.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const presentFirst = await rejectAgreementVersion(
    present.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: "Supplied reason." },
  );
  assert.equal(presentFirst.reason, "Supplied reason.");
  const presentWrites = present.state.writes.length;
  await assert.rejects(
    rejectAgreementVersion(
      present.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  await assert.rejects(
    rejectAgreementVersion(
      present.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: null },
    ),
    status(409),
  );
  assert.equal(present.state.decisions.length, 1);
  assert.equal(present.state.decisions[0].reason, "Supplied reason.");
  assert.equal(present.state.versions[0].state, "REJECTED");
  assert.equal(
    present.state.item?.effectiveAgreementVersionId,
    "earlier-approved-version",
  );
  assert.equal(present.state.writes.length, presentWrites);
});

test("withdrawal retries require the same normalized reason without altering history", async () => {
  const f = createFixture();
  f.state.item!.effectiveAgreementVersionId = "earlier-approved-version";
  const first = await withdrawAgreementVersion(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    { reason: "  Supplier discontinued the fabric.  " },
  );
  assert.equal(first.reason, "Supplier discontinued the fabric.");
  const writesAfterFirst = f.state.writes.length;

  const identicalRetry = await withdrawAgreementVersion(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    { reason: "Supplier discontinued the fabric." },
  );
  assert.deepEqual(identicalRetry, first);
  const equivalentRetry = await withdrawAgreementVersion(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    { reason: "\tSupplier discontinued the fabric.  " },
  );
  assert.deepEqual(equivalentRetry, first);
  await assert.rejects(
    withdrawAgreementVersion(
      f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      { reason: "Different withdrawal reason." },
    ),
    status(409),
  );
  assert.equal(f.state.decisions.length, 1);
  assert.equal(f.state.decisions[0].reason, "Supplier discontinued the fabric.");
  assert.equal(f.state.versions[0].state, "WITHDRAWN");
  assert.equal(f.state.item?.effectiveAgreementVersionId, "earlier-approved-version");
  assert.equal(f.state.writes.length, writesAfterFirst);
});

test("decision writes roll back atomically when the effective-pointer update fails", async () => {
  const f = createFixture({ failPointerUpdate: true });
  await assert.rejects(
    approveAgreementVersion(
      f.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    /Synthetic pointer update failure/,
  );
  assert.equal(f.state.decisions.length, 0);
  assert.equal(f.state.versions[0].state, "SUBMITTED");
  assert.equal(f.state.item?.effectiveAgreementVersionId, null);
  assert.equal(f.state.writes.length, 0);
});

test("P2002 decision races recover only identical committed decisions", async () => {
  const same = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow(),
  });
  const recovered = await approveAgreementVersion(
    same.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    {},
  );
  assert.equal(recovered.outcome, "APPROVED");
  assert.equal(same.state.decisions.length, 0);
  assert.equal(same.state.writes.length, 0);
  assert.equal(same.state.calls.includes("agreementDecision.findUnique"), true);

  const sameRejection = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "REJECTED",
      reason: "Committed rejection reason.",
    }),
  });
  const recoveredRejection = await rejectAgreementVersion(
    sameRejection.database as never,
    clientSession(),
    "relationship-1",
    "agreement-1",
    { reason: "  Committed rejection reason.  " },
  );
  assert.equal(recoveredRejection.outcome, "REJECTED");
  assert.equal(recoveredRejection.reason, "Committed rejection reason.");
  assert.equal(sameRejection.state.decisions.length, 0);
  assert.equal(sameRejection.state.writes.length, 0);

  const sameWithdrawal = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "WITHDRAWN",
      actorType: "TAILOR",
      actorUserId: "tailor-1",
      clientRelationshipId: null,
      reason: "Committed withdrawal reason.",
    }),
  });
  const recoveredWithdrawal = await withdrawAgreementVersion(
    sameWithdrawal.database as never,
    tailorSession(),
    "order-1",
    "item-1",
    "agreement-1",
    { reason: "Committed withdrawal reason." },
  );
  assert.equal(recoveredWithdrawal.outcome, "WITHDRAWN");
  assert.equal(recoveredWithdrawal.reason, "Committed withdrawal reason.");
  assert.equal(sameWithdrawal.state.writes.length, 0);

  const conflict = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({ outcome: "REJECTED", reason: "Other outcome." }),
  });
  await assert.rejects(
    approveAgreementVersion(
      conflict.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(conflict.state.writes.length, 0);

  const conflictingRejectionReason = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "REJECTED",
      reason: "Committed rejection reason.",
    }),
  });
  await assert.rejects(
    rejectAgreementVersion(
      conflictingRejectionReason.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: "Different rejection reason." },
    ),
    status(409),
  );
  assert.equal(conflictingRejectionReason.state.decisions.length, 0);
  assert.equal(conflictingRejectionReason.state.writes.length, 0);
  assert.equal(
    conflictingRejectionReason.state.calls.includes("agreementDecision.findUnique"),
    true,
  );

  const conflictingWithdrawalReason = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "WITHDRAWN",
      actorType: "TAILOR",
      actorUserId: "tailor-1",
      clientRelationshipId: null,
      reason: "Committed withdrawal reason.",
    }),
  });
  await assert.rejects(
    withdrawAgreementVersion(
      conflictingWithdrawalReason.database as never,
      tailorSession(),
      "order-1",
      "item-1",
      "agreement-1",
      { reason: "Different withdrawal reason." },
    ),
    status(409),
  );
  assert.equal(conflictingWithdrawalReason.state.writes.length, 0);

  const suppliedAfterAbsent = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({ outcome: "REJECTED", reason: null }),
  });
  await assert.rejects(
    rejectAgreementVersion(
      suppliedAfterAbsent.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: "Newly supplied reason." },
    ),
    status(409),
  );
  assert.equal(suppliedAfterAbsent.state.writes.length, 0);

  const absentAfterSupplied = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "REJECTED",
      reason: "Committed rejection reason.",
    }),
  });
  await assert.rejects(
    rejectAgreementVersion(
      absentAfterSupplied.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(absentAfterSupplied.state.writes.length, 0);

  const unauthorizedRecovery = createFixture({
    createP2002: true,
    raceDecision: createDecisionRow({
      outcome: "REJECTED",
      reason: "Committed rejection reason.",
    }),
  });
  unauthorizedRecovery.state.beforeP2002Throw = () => {
    if (unauthorizedRecovery.state.relationship) {
      unauthorizedRecovery.state.relationship.state = "REVOKED";
    }
  };
  await assert.rejects(
    rejectAgreementVersion(
      unauthorizedRecovery.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      { reason: "Committed rejection reason." },
    ),
    status(404),
  );
  assert.equal(unauthorizedRecovery.state.writes.length, 0);
  assert.equal(
    unauthorizedRecovery.state.calls.includes("agreementDecision.findUnique"),
    false,
  );

  const missing = createFixture({ createP2002: true });
  await assert.rejects(
    approveAgreementVersion(
      missing.database as never,
      clientSession(),
      "relationship-1",
      "agreement-1",
      {},
    ),
    status(409),
  );
  assert.equal(missing.state.decisions.length, 0);
  assert.equal(missing.state.writes.length, 0);
});
