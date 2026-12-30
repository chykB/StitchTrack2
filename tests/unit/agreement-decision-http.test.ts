import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { CLIENT_TERMS_VERSION } from "../../src/modules/client-auth/terms.ts";
import {
  handleClientAgreementDecisionRequest,
  handleItemAgreementWithdrawalRequest,
  type AgreementHttpDependencies,
} from "../../src/modules/agreement/handler.ts";
import { parseAgreementClientDecisionRequest } from "../../src/modules/agreement/validation.ts";
import { RequestError } from "../../src/lib/request.ts";

const ORIGIN = "http://localhost:3000";
const STAMP = new Date("2026-01-02T03:04:05.000Z");
const RECORDED_AT = new Date("2025-12-01T10:20:30.000Z");
const DECIDED_AT = new Date("2026-02-03T04:05:06.000Z");

type VersionState = "SUBMITTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
type DecisionOutcome = "APPROVED" | "REJECTED" | "WITHDRAWN";
type ActorType = "CLIENT" | "TAILOR";

type VersionRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: VersionState;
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

function matchesWhere(row: object, where: object) {
  const record = row as Record<string, unknown>;
  return Object.entries(where as Record<string, unknown>).every(
    ([key, value]) => record[key] === value,
  );
}

const clientSession = (
  capability: "CLIENT" | "TAILOR" | "NONE" = "CLIENT",
  verified = true,
): VerifiedSessionInput =>
  ({
    user: { id: "client-1", emailVerified: verified },
    session: {
      id: "session-1",
      expiresAt: new Date(Date.now() + 60_000),
      capability,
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

function createFixture() {
  const measurement = {
    id: "measurement-1",
    businessId: "business-1",
    customerId: "customer-1",
    version: 3,
    unit: "CENTIMETRES" as const,
    note: "Historical measurement note.",
    recordedAt: RECORDED_AT,
    entries: [
      { name: "Chest", value: new Prisma.Decimal("98.50") },
      { name: "Waist", value: new Prisma.Decimal("84.25") },
    ],
  };
  const version: VersionRow = {
    id: "agreement-1",
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    version: 1,
    state: "SUBMITTED",
    description: "Submitted description",
    notes: "Submitted general note.",
    fabricNotes: "Submitted fabric note.",
    styleNotes: "Submitted style note.",
    price: new Prisma.Decimal("1234.50"),
    deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
    measurementVersionId: "measurement-1",
    sourceRevision: 9,
    idempotencyKey: "secret-idempotency-key",
    requestFingerprint: "secret-request-fingerprint",
    submittedAt: STAMP,
  };
  const state = {
    calls: [] as string[],
    writes: [] as string[],
    transactions: 0,
    failAgreementRead: false,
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
      { id: "terms-1", userId: "client-1", termsVersion: CLIENT_TERMS_VERSION },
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
    versions: [version],
    decisions: [] as DecisionRow[],
    decisionSequence: 1,
  };

  const images = (["FABRIC", "STYLE"] as const).map((kind) => ({
    id: "agreement-image-" + kind.toLowerCase(),
    agreementVersionId: version.id,
    businessId: version.businessId,
    orderId: version.orderId,
    clothingItemId: version.clothingItemId,
    kind,
    assetId: "asset-" + kind.toLowerCase(),
    asset: {
      id: "asset-" + kind.toLowerCase(),
      businessId: version.businessId,
      orderId: version.orderId,
      clothingItemId: version.clothingItemId,
      kind,
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 100,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: 50,
    },
  }));

  const enrichVersion = (row: VersionRow) => ({
    ...row,
    measurementVersion: measurement,
    clothingItem: state.item,
    decision:
      state.decisions.find((decision) => decision.agreementVersionId === row.id) ?? null,
    images,
  });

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
        if (!state.item || !matchesWhere(state.item, where)) return { count: 0 };
        state.item.effectiveAgreementVersionId = data.effectiveAgreementVersionId;
        state.writes.push("clothingItem.updateMany");
        return { count: 1 };
      },
    },
    session: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        state.calls.push("session.findUnique");
        return state.session && state.session.id === where.id
          ? state.session
          : null;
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
        return state.versions.filter((row) => matchesWhere(row, where)).map(enrichVersion);
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.findFirst");
        if (state.failAgreementRead) throw new Error("sensitive database failure");
        const row = state.versions.find((entry) => matchesWhere(entry, where));
        return row ? enrichVersion(row) : null;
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
      throw new Error("Unexpected raw query in decision HTTP test.");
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

  let sessionValue: VerifiedSessionInput = clientSession();
  const dependencies: AgreementHttpDependencies = {
    session: async () => sessionValue,
    database: () => database as never,
    storage: () => ({}) as never,
    origin: ORIGIN,
  };

  return {
    state,
    dependencies,
    useSession(value: VerifiedSessionInput) {
      sessionValue = value;
    },
  };
}

function postRequest(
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

const decisionPath = "/api/client/relationships/relationship-1/agreements/agreement-1/decision";
const withdrawalPath = "/api/orders/order-1/items/item-1/agreements/agreement-1/withdraw";

function assertClientHeaders(response: Response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
}

function assertAgreementAllowlist(body: unknown) {
  const agreement = (body as { agreement: Record<string, unknown> }).agreement;
  assert.deepEqual(Object.keys(agreement).sort(), [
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
  const serialized = JSON.stringify(body);
  for (const forbidden of [
    "actorUserId",
    "clientRelationshipId",
    "relationship-1",
    "business-1",
    "customer-1",
    "client-1",
    "tailor-1",
    "secret-idempotency-key",
    "secret-request-fingerprint",
    "sourceRevision",
    "providerEnvironment",
    "originalProviderPublicId",
    "asset-fabric",
    "asset-style",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
}

test("client decision parser enforces exact decisions and reason limits", () => {
  assert.deepEqual(parseAgreementClientDecisionRequest({ decision: "APPROVED" }), {
    decision: "APPROVED",
  });
  assert.deepEqual(parseAgreementClientDecisionRequest({ decision: "REJECTED" }), {
    decision: "REJECTED",
    reason: null,
  });
  assert.deepEqual(
    parseAgreementClientDecisionRequest({
      decision: "REJECTED",
      reason: "  Adjust the sleeves.  ",
    }),
    { decision: "REJECTED", reason: "Adjust the sleeves." },
  );

  for (const input of [
    {},
    null,
    [],
    { outcome: "APPROVED" },
    { decision: "APPROVED", outcome: "APPROVED" },
    { decision: "REJECTED", outcome: "REJECTED", reason: "Valid reason." },
    { decision: "APPROVED", reason: "No." },
    { decision: "APPROVED", reason: null },
    { decision: "APPROVED", extra: true },
    { decision: "REJECTED", reason: "   " },
    { decision: "REJECTED", reason: "a".repeat(501) },
    { decision: "REJECTED", reason: "Bad\u0000reason" },
    { decision: "REJECTED", extra: true },
    { decision: "WITHDRAWN", reason: "Tailors withdraw." },
  ]) {
    assert.throws(
      () => parseAgreementClientDecisionRequest(input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
      JSON.stringify(input),
    );
  }
});

test("client approval returns the refreshed allowlisted profile and supports exact retries", async () => {
  const f = createFixture();
  const response = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(response.status, 200);
  assertClientHeaders(response);
  const body = await response.json();
  assertAgreementAllowlist(body);
  assert.deepEqual((body as { agreement: { decision: unknown } }).agreement.decision, {
    outcome: "APPROVED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.equal((body as { agreement: { state: string } }).agreement.state, "APPROVED");
  assert.equal((body as { agreement: { effective: boolean } }).agreement.effective, true);
  assert.equal(f.state.transactions, 1);
  assert.equal(f.state.versions[0].state, "APPROVED");
  assert.equal(f.state.item?.effectiveAgreementVersionId, "agreement-1");
  assert.equal(f.state.decisions.length, 1);
  assert.deepEqual(f.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
    "clothingItem.updateMany",
  ]);

  const writesAfterApproval = f.state.writes.length;
  const retry = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), body);
  assert.equal(f.state.decisions.length, 1);
  assert.equal(f.state.writes.length, writesAfterApproval);

  const conflict = await handleClientAgreementDecisionRequest(
    postRequest(
      decisionPath,
      JSON.stringify({ decision: "REJECTED", reason: "Changed mind." }),
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(conflict.status, 409);
  assertClientHeaders(conflict);
  assert.deepEqual(await conflict.json(), {
    error: "This agreement version has already been decided.",
  });
  assert.equal(f.state.writes.length, writesAfterApproval);

  const withdrawalConflict = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawalPath, JSON.stringify({ reason: "Cannot ship." }), {
      cookie: "tailor",
    }),
    { ...f.dependencies, session: async () => tailorSession() },
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(withdrawalConflict.status, 409);
  assert.equal(withdrawalConflict.headers.get("cache-control"), "no-store");
  assert.deepEqual(await withdrawalConflict.json(), {
    error: "This agreement version has already been decided.",
  });
  assert.equal(f.state.writes.length, writesAfterApproval);
});

test("client rejection accepts an optional trimmed reason and retries idempotently", async () => {
  const f = createFixture();
  const response = await handleClientAgreementDecisionRequest(
    postRequest(
      decisionPath,
      JSON.stringify({ decision: "REJECTED", reason: "  Shorten the sleeves.  " }),
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(response.status, 200);
  assertClientHeaders(response);
  const body = await response.json();
  assertAgreementAllowlist(body);
  assert.equal((body as { agreement: { state: string } }).agreement.state, "REJECTED");
  assert.equal((body as { agreement: { effective: boolean } }).agreement.effective, false);
  assert.deepEqual((body as { agreement: { decision: unknown } }).agreement.decision, {
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: "Shorten the sleeves.",
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.equal(f.state.decisions[0].reason, "Shorten the sleeves.");
  assert.equal(f.state.decisions[0].actorUserId, "client-1");
  assert.equal(f.state.decisions[0].clientRelationshipId, "relationship-1");
  assert.equal(f.state.item?.effectiveAgreementVersionId, null);
  assert.deepEqual(f.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
  ]);

  const retry = await handleClientAgreementDecisionRequest(
    postRequest(
      decisionPath,
      JSON.stringify({ decision: "REJECTED", reason: " Shorten the sleeves. " }),
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), body);
  assert.equal(f.state.decisions.length, 1);

  const changedReason = await handleClientAgreementDecisionRequest(
    postRequest(
      decisionPath,
      JSON.stringify({ decision: "REJECTED", reason: "A different reason." }),
    ),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(changedReason.status, 409);

  const withoutReason = createFixture();
  const omitted = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "REJECTED" })),
    withoutReason.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(omitted.status, 200);
  const omittedBody = await omitted.json();
  assert.deepEqual((omittedBody as { agreement: { decision: unknown } }).agreement.decision, {
    outcome: "REJECTED",
    actorType: "CLIENT",
    reason: null,
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.equal(withoutReason.state.decisions[0].reason, null);

  const conflict = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
    withoutReason.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(conflict.status, 409);
});

test("tailor withdrawal requires a reason, returns the refreshed profile and rejects conflicts", async () => {
  const f = createFixture();
  f.useSession(tailorSession());
  const response = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawalPath,
      JSON.stringify({ reason: "  Supplier discontinued the fabric.  " }),
    ),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  assertAgreementAllowlist(body);
  assert.equal((body as { agreement: { state: string } }).agreement.state, "WITHDRAWN");
  assert.equal((body as { agreement: { effective: boolean } }).agreement.effective, false);
  assert.deepEqual((body as { agreement: { decision: unknown } }).agreement.decision, {
    outcome: "WITHDRAWN",
    actorType: "TAILOR",
    reason: "Supplier discontinued the fabric.",
    decidedAt: DECIDED_AT.toISOString(),
  });
  assert.equal(f.state.decisions[0].actorUserId, "tailor-1");
  assert.equal(f.state.decisions[0].clientRelationshipId, null);
  assert.equal(f.state.decisions[0].reason, "Supplier discontinued the fabric.");
  assert.equal(f.state.item?.effectiveAgreementVersionId, null);
  assert.deepEqual(f.state.writes, [
    "agreementDecision.create",
    "agreementVersion.updateMany",
  ]);

  const retry = await handleItemAgreementWithdrawalRequest(
    postRequest(
      withdrawalPath,
      JSON.stringify({ reason: " Supplier discontinued the fabric. " }),
    ),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), body);
  assert.equal(f.state.decisions.length, 1);

  const conflict = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawalPath, JSON.stringify({ reason: "Another reason." })),
    f.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: "This agreement version has already been decided.",
  });

  f.useSession(clientSession());
  const clientConflict = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
    f.dependencies,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(clientConflict.status, 409);
});

test("decision endpoints enforce methods, query rejection, origin, strict JSON and size limits", async () => {
  const f = createFixture();
  let sessionCalls = 0;
  const deps: AgreementHttpDependencies = {
    ...f.dependencies,
    session: async (headers) => {
      sessionCalls += 1;
      return f.dependencies.session(headers);
    },
  };

  const wrongMethod = await handleClientAgreementDecisionRequest(
    new Request(ORIGIN + decisionPath, { method: "GET" }),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(wrongMethod.status, 405);
  assertClientHeaders(wrongMethod);
  assert.deepEqual(await wrongMethod.json(), { error: "Method not allowed." });

  const query = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath + "?decision=APPROVED", JSON.stringify({ decision: "APPROVED" })),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(query.status, 400);
  assertClientHeaders(query);
  assert.deepEqual(await query.json(), { error: "Unexpected query parameters." });

  const crossOrigin = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" }), {
      origin: "https://evil.example",
    }),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(crossOrigin.status, 403);
  assertClientHeaders(crossOrigin);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });
  assert.equal(sessionCalls, 0);

  const malformed = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, "{not-json"),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });

  const wrongContentType = await handleClientAgreementDecisionRequest(
    postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" }), {
      "content-type": "text/plain",
    }),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(wrongContentType.status, 400);

  const oversized = await handleClientAgreementDecisionRequest(
    postRequest(
      decisionPath,
      JSON.stringify({ decision: "REJECTED", reason: "a".repeat(9000) }),
    ),
    deps,
    "relationship-1",
    "agreement-1",
  );
  assert.equal(oversized.status, 400);
  assert.deepEqual(await oversized.json(), {
    error: "Send a valid JSON agreement request.",
  });

  const invalidClientBodies = [
    {},
    null,
    { outcome: "APPROVED" },
    { decision: "APPROVED", outcome: "APPROVED" },
    { decision: "REJECTED", outcome: "REJECTED", reason: "Valid reason." },
    { decision: "APPROVED", reason: "Not allowed." },
    { decision: "APPROVED", reason: null },
    { decision: "APPROVED", extra: true },
    { decision: "REJECTED", reason: "   " },
    { decision: "REJECTED", reason: "a".repeat(501) },
    { decision: "REJECTED", reason: "Bad\u0000reason" },
    { decision: "REJECTED", extra: true },
    { decision: "WITHDRAWN", reason: "Wrong endpoint." },
  ];
  for (const body of invalidClientBodies) {
    const response = await handleClientAgreementDecisionRequest(
      postRequest(decisionPath, JSON.stringify(body)),
      deps,
      "relationship-1",
      "agreement-1",
    );
    assert.equal(response.status, 400, JSON.stringify(body));
    assertClientHeaders(response);
  }

  const invalidWithdrawalBodies = [
    {},
    { reason: null },
    { reason: "" },
    { reason: " \n\t " },
    { reason: "a".repeat(501) },
    { reason: "Bad\u0001reason" },
    { reason: "Valid", outcome: "WITHDRAWN" },
    { reason: "Valid", actorType: "TAILOR" },
  ];
  for (const body of invalidWithdrawalBodies) {
    const response = await handleItemAgreementWithdrawalRequest(
      postRequest(withdrawalPath, JSON.stringify(body)),
      { ...deps, session: async () => tailorSession() },
      "order-1",
      "item-1",
      "agreement-1",
    );
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  assert.equal(f.state.transactions, 0);
  assert.equal(f.state.writes.length, 0);
  assert.equal(f.state.decisions.length, 0);
  assert.equal(f.state.versions[0].state, "SUBMITTED");
});

test("decision endpoints enforce capability, persisted authorization and exact scope", async () => {
  const cases: Array<{
    label: string;
    mutate?: (f: ReturnType<typeof createFixture>) => void;
    session: VerifiedSessionInput;
    expected: number;
    message?: string;
  }> = [
    {
      label: "unauthenticated client decision",
      session: null as unknown as VerifiedSessionInput,
      expected: 401,
      message: "Sign in to continue.",
    },
    {
      label: "tailor on client decision endpoint",
      session: tailorSession(),
      expected: 403,
      message: "Client access required.",
    },
    {
      label: "unverified client",
      session: clientSession("CLIENT", false),
      expected: 403,
      message: "Verify your email to continue.",
    },
    {
      label: "revoked relationship",
      mutate: (f) => {
        if (f.state.relationship) f.state.relationship.state = "REVOKED";
      },
      session: clientSession(),
      expected: 404,
      message: "Relationship not found.",
    },
    {
      label: "missing terms",
      mutate: (f) => {
        f.state.terms = [];
      },
      session: clientSession(),
      expected: 403,
      message: "Accept the current client terms to continue.",
    },
    {
      label: "version outside relationship scope",
      mutate: (f) => {
        f.state.versions[0].customerId = "customer-2";
      },
      session: clientSession(),
      expected: 404,
      message: "Agreement version not found.",
    },
  ];

  for (const entry of cases) {
    const f = createFixture();
    entry.mutate?.(f);
    f.useSession(entry.session);
    const response = await handleClientAgreementDecisionRequest(
      postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
      f.dependencies,
      "relationship-1",
      "agreement-1",
    );
    assert.equal(response.status, entry.expected, entry.label);
    assertClientHeaders(response);
    assert.deepEqual(await response.json(), { error: entry.message }, entry.label);
    assert.equal(f.state.decisions.length, 0, entry.label);
    assert.equal(f.state.versions[0].state, "SUBMITTED", entry.label);
  }

  const forbiddenVersion = createFixture();
  const invalidVersion = await handleClientAgreementDecisionRequest(
    postRequest(
      "/api/client/relationships/relationship-1/agreements/bad%20id/decision",
      JSON.stringify({ decision: "APPROVED" }),
    ),
    forbiddenVersion.dependencies,
    "relationship-1",
    "bad id!",
  );
  assert.equal(invalidVersion.status, 404);
  assert.deepEqual(await invalidVersion.json(), {
    error: "Agreement version not found.",
  });
  assert.equal(forbiddenVersion.state.transactions, 0);

  const withdrawalCases: Array<{
    label: string;
    mutate?: (f: ReturnType<typeof createFixture>) => void;
    session: VerifiedSessionInput;
    orderId?: string;
    itemId?: string;
    expected: number;
    message: string;
  }> = [
    {
      label: "unauthenticated withdrawal",
      session: null as unknown as VerifiedSessionInput,
      expected: 401,
      message: "Sign in to continue.",
    },
    {
      label: "client capability withdrawal",
      session: clientSession(),
      expected: 403,
      message: "Tailor access required.",
    },
    {
      label: "unverified tailor",
      session: tailorSession("tailor-1", "TAILOR", false),
      expected: 403,
      message: "Verify your email to continue.",
    },
    {
      label: "tailor without business",
      mutate: (f) => {
        f.state.business = null;
      },
      session: tailorSession(),
      expected: 409,
      message: "Set up your business before managing customers.",
    },
    {
      label: "wrong order",
      session: tailorSession(),
      orderId: "order-2",
      expected: 404,
      message: "Order not found.",
    },
    {
      label: "wrong item",
      session: tailorSession(),
      itemId: "item-2",
      expected: 404,
      message: "Clothing item not found.",
    },
    {
      label: "version outside item scope",
      mutate: (f) => {
        f.state.versions[0].clothingItemId = "item-2";
      },
      session: tailorSession(),
      expected: 404,
      message: "Agreement version not found.",
    },
  ];

  for (const entry of withdrawalCases) {
    const f = createFixture();
    entry.mutate?.(f);
    f.useSession(entry.session);
    const response = await handleItemAgreementWithdrawalRequest(
      postRequest(withdrawalPath, JSON.stringify({ reason: "Valid withdrawal." })),
      f.dependencies,
      entry.orderId ?? "order-1",
      entry.itemId ?? "item-1",
      "agreement-1",
    );
    assert.equal(response.status, entry.expected, entry.label);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: entry.message }, entry.label);
    assert.equal(f.state.decisions.length, 0, entry.label);
    assert.equal(f.state.versions[0].state, "SUBMITTED", entry.label);
  }

  const crossOriginWithdrawal = createFixture();
  const crossOrigin = await handleItemAgreementWithdrawalRequest(
    postRequest(withdrawalPath, JSON.stringify({ reason: "Valid." }), {
      origin: "https://evil.example",
    }),
    crossOriginWithdrawal.dependencies,
    "order-1",
    "item-1",
    "agreement-1",
  );
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await crossOrigin.json(), {
    error: "Request origin is not permitted.",
  });
  assert.equal(crossOriginWithdrawal.state.transactions, 0);
});

test("decision failures return sanitized errors and private headers", async () => {
  const f = createFixture();
  f.state.failAgreementRead = true;
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const response = await handleClientAgreementDecisionRequest(
      postRequest(decisionPath, JSON.stringify({ decision: "APPROVED" })),
      f.dependencies,
      "relationship-1",
      "agreement-1",
    );
    assert.equal(response.status, 503);
    assertClientHeaders(response);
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
