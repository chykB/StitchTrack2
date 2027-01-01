import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import {
  handleClientChangeRequestWithdrawalRequest,
  handleClientChangeRequestsRequest,
  handleItemAmendmentsRequest,
  handleItemChangeRequestDeclineRequest,
  handleItemChangeRequestsRequest,
  type AgreementHttpDependencies,
} from "../../src/modules/agreement/handler.ts";
import {
  parseAgreementAmendmentSubmission,
  parseAgreementChangeRequestDecline,
  parseAgreementChangeRequestHttpCreate,
  parseAgreementChangeRequestWithdrawal,
} from "../../src/modules/agreement/validation.ts";
import {
  clientSession,
  createFixture,
  DECIDED_AT,
  tailorSession,
} from "../helpers/agreement-amendments-fixture.ts";

const ORIGIN = "http://localhost:3000";
const ITEM_CHANGE_REQUESTS =
  "/api/orders/order-1/items/item-1/change-requests";
const ITEM_DECLINE =
  "/api/orders/order-1/items/item-1/change-requests/request-1/decline";
const ITEM_AMENDMENTS = "/api/orders/order-1/items/item-1/amendments";
const CLIENT_CHANGE_REQUESTS =
  "/api/client/relationships/relationship-1/change-requests";
const CLIENT_WITHDRAW =
  "/api/client/relationships/relationship-1/change-requests/request-1/withdraw";

function addDecision(
  f: ReturnType<typeof createFixture>,
  versionId: string,
  state: "APPROVED" | "REJECTED" | "WITHDRAWN",
) {
  f.state.decisions.push({
    id: `decision-${f.state.decisions.length + 1}`,
    agreementVersionId: versionId,
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    outcome: state,
    actorType: state === "WITHDRAWN" ? "TAILOR" : "CLIENT",
    actorUserId: state === "WITHDRAWN" ? "tailor-1" : "client-1",
    clientRelationshipId: state === "WITHDRAWN" ? null : "relationship-1",
    reason:
      state === "WITHDRAWN"
        ? "Withdrawn by tailor."
        : state === "REJECTED"
          ? "Rejected by client."
          : null,
    decidedAt: DECIDED_AT,
  });
}

function seedApprovedItem(f = createFixture()) {
  const base = f.addVersion({
    id: "version-base",
    version: 1,
    state: "APPROVED",
  });
  addDecision(f, base.id, "APPROVED");
  f.state.item!.effectiveAgreementVersionId = base.id;
  return { f, base };
}

function httpFixture(
  session: VerifiedSessionInput = clientSession(),
  f = createFixture(),
) {
  let sessionValue = session;
  const counts = { session: 0 };
  const dependencies: AgreementHttpDependencies = {
    session: async () => {
      counts.session += 1;
      return sessionValue;
    },
    database: () => f.database as never,
    storage: () => ({}) as never,
    origin: ORIGIN,
  };
  return {
    f,
    dependencies,
    counts,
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
  method = "POST",
  headers: Record<string, string> = {},
) {
  return new Request(ORIGIN + path, {
    method,
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
}

function assertClientHeaders(response: Response) {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
}

function assertNoInternalHistoryFields(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const forbidden of [
    "businessId",
    "customerId",
    "submittedByUserId",
    "clientRelationshipId",
    "resolvedByUserId",
    "recordedByUserId",
    "idempotencyKey",
    "requestFingerprint",
    '"client-1"',
    '"tailor-1"',
    '"relationship-1"',
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
}

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    orderId: "order-1",
    itemId: "item-1",
    message: "  Please shorten the sleeves.  ",
    idempotencyKey: "client-request-" + "a".repeat(16),
    ...overrides,
  };
}

function amendmentBody(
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
    idempotencyKey: "amendment-" + "a".repeat(16),
    ...overrides,
  };
}

test("change-request and amendment HTTP parsers enforce strict fields, trimming and bounds", () => {
  assert.deepEqual(
    parseAgreementChangeRequestHttpCreate({
      orderId: "order-1",
      itemId: "item-1",
      message: "  Please adjust the hem.  ",
      idempotencyKey: "change-request-123456",
    }),
    {
      orderId: "order-1",
      itemId: "item-1",
      message: "Please adjust the hem.",
      idempotencyKey: "change-request-123456",
    },
  );
  assert.deepEqual(parseAgreementChangeRequestDecline({}), { reason: null });
  assert.deepEqual(parseAgreementChangeRequestDecline({ reason: "  No.  " }), {
    reason: "No.",
  });
  assert.equal(parseAgreementChangeRequestWithdrawal({}), undefined);
  assert.deepEqual(
    parseAgreementAmendmentSubmission({
      expectedRevision: 5,
      expectedFabricAssetId: "asset-fabric",
      expectedStyleAssetId: "asset-style",
      expectedEffectiveAgreementVersionId: "version-base",
      reason: "  Changed terms.  ",
      idempotencyKey: "amendment-1234567890",
    }),
    {
      expectedRevision: 5,
      expectedFabricAssetId: "asset-fabric",
      expectedStyleAssetId: "asset-style",
      expectedEffectiveAgreementVersionId: "version-base",
      reason: "Changed terms.",
      changeRequestId: null,
      idempotencyKey: "amendment-1234567890",
    },
  );

  for (const input of [
    null,
    {},
    createBody({ orderId: "bad id!" }),
    createBody({ itemId: "" }),
    createBody({ message: "   " }),
    createBody({ message: "a".repeat(501) }),
    createBody({ message: "Bad\u0000message" }),
    createBody({ idempotencyKey: "short" }),
    createBody({ extra: true }),
    createBody({ state: "DECLINED" }),
  ]) {
    assert.throws(
      () => parseAgreementChangeRequestHttpCreate(input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
      JSON.stringify(input),
    );
  }

  for (const input of [
    null,
    { reason: "   " },
    { reason: "a".repeat(501) },
    { reason: "Bad\u0001reason" },
    { reason: null, state: "DECLINED" },
  ]) {
    assert.throws(
      () => parseAgreementChangeRequestDecline(input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
      JSON.stringify(input),
    );
  }

  for (const input of [null, { reason: "No" }, { extra: true }]) {
    assert.throws(
      () => parseAgreementChangeRequestWithdrawal(input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
      JSON.stringify(input),
    );
  }

  const validAmendment = {
    expectedRevision: 5,
    expectedFabricAssetId: "asset-fabric",
    expectedStyleAssetId: "asset-style",
    expectedEffectiveAgreementVersionId: "version-base",
    reason: "Changed terms.",
    changeRequestId: null,
    idempotencyKey: "amendment-1234567890",
  };
  for (const input of [
    null,
    {},
    { ...validAmendment, extra: true },
    { ...validAmendment, reason: "  " },
    { ...validAmendment, reason: "a".repeat(501) },
    { ...validAmendment, reason: "Bad\u0000reason" },
    { ...validAmendment, expectedRevision: -1 },
    { ...validAmendment, expectedFabricAssetId: "bad id!" },
    { ...validAmendment, expectedEffectiveAgreementVersionId: "bad id!" },
    { ...validAmendment, changeRequestId: "bad id!" },
    { ...validAmendment, idempotencyKey: "short" },
  ]) {
    assert.throws(
      () => parseAgreementAmendmentSubmission(input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
      JSON.stringify(input),
    );
  }
});

test("new agreement endpoints enforce methods, query rejection, origin, JSON and size guards", async () => {
  const { f, dependencies, counts, useSession } = httpFixture(
    tailorSession(),
  );
  const { base } = seedApprovedItem(f);
  useSession(clientSession());

  const methodChecks: Array<Promise<Response>> = [
    handleItemChangeRequestsRequest(
      mutationRequest(ITEM_CHANGE_REQUESTS, "{}"),
      dependencies,
      "order-1",
      "item-1",
    ),
    handleItemChangeRequestDeclineRequest(
      getRequest(ITEM_DECLINE),
      dependencies,
      "order-1",
      "item-1",
      "request-1",
    ),
    handleItemAmendmentsRequest(
      getRequest(ITEM_AMENDMENTS),
      dependencies,
      "order-1",
      "item-1",
    ),
    handleClientChangeRequestsRequest(
      mutationRequest(CLIENT_CHANGE_REQUESTS, "{}", "PUT"),
      dependencies,
      "relationship-1",
    ),
    handleClientChangeRequestWithdrawalRequest(
      getRequest(CLIENT_WITHDRAW),
      dependencies,
      "relationship-1",
      "request-1",
    ),
  ];
  for (const response of await Promise.all(methodChecks)) {
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  const query = await handleItemChangeRequestsRequest(
    getRequest(ITEM_CHANGE_REQUESTS + "?state=OPEN"),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(query.status, 400);
  assert.deepEqual(await query.json(), {
    error: "Unexpected query parameters.",
  });

  counts.session = 0;
  const crossOrigin = await Promise.all([
    handleItemChangeRequestDeclineRequest(
      mutationRequest(ITEM_DECLINE, JSON.stringify({}), "POST", {
        origin: "https://evil.example",
      }),
      dependencies,
      "order-1",
      "item-1",
      "request-1",
    ),
    handleItemAmendmentsRequest(
      mutationRequest(
        ITEM_AMENDMENTS,
        JSON.stringify(amendmentBody(f, base.id)),
        "POST",
        { origin: "https://evil.example" },
      ),
      dependencies,
      "order-1",
      "item-1",
    ),
    handleClientChangeRequestsRequest(
      mutationRequest(
        CLIENT_CHANGE_REQUESTS,
        JSON.stringify(createBody()),
        "POST",
        { origin: "https://evil.example" },
      ),
      dependencies,
      "relationship-1",
    ),
    handleClientChangeRequestWithdrawalRequest(
      mutationRequest(
        CLIENT_WITHDRAW,
        JSON.stringify({}),
        "POST",
        { origin: "https://evil.example" },
      ),
      dependencies,
      "relationship-1",
      "request-1",
    ),
  ]);
  for (const [index, response] of crossOrigin.entries()) {
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (index >= 2) assertClientHeaders(response);
    assert.deepEqual(await response.json(), {
      error: "Request origin is not permitted.",
    });
  }
  assert.equal(counts.session, 0);
  assert.equal(f.state.transactions, 0);

  const malformed = await handleClientChangeRequestsRequest(
    mutationRequest(CLIENT_CHANGE_REQUESTS, "{not-json"),
    dependencies,
    "relationship-1",
  );
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), {
    error: "Send a valid JSON agreement request.",
  });
  assertClientHeaders(malformed);

  useSession(tailorSession());
  const wrongContentType = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(amendmentBody(f, base.id)),
      "POST",
      { "content-type": "text/plain" },
    ),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(wrongContentType.status, 400);

  useSession(clientSession());
  const oversized = await handleClientChangeRequestWithdrawalRequest(
    mutationRequest(
      CLIENT_WITHDRAW,
      JSON.stringify({ padding: "a".repeat(9000) }),
    ),
    dependencies,
    "relationship-1",
    "request-1",
  );
  assert.equal(oversized.status, 400);
  assertClientHeaders(oversized);

  useSession(tailorSession());
  const invalidDecline = await handleItemChangeRequestDeclineRequest(
    mutationRequest(
      ITEM_DECLINE,
      JSON.stringify({ reason: "a".repeat(501) }),
    ),
    dependencies,
    "order-1",
    "item-1",
    "request-1",
  );
  assert.equal(invalidDecline.status, 400);

  useSession(clientSession());
  const invalidWithdrawal = await handleClientChangeRequestWithdrawalRequest(
    mutationRequest(CLIENT_WITHDRAW, JSON.stringify({ reason: "No." })),
    dependencies,
    "relationship-1",
    "request-1",
  );
  assert.equal(invalidWithdrawal.status, 400);

  useSession(tailorSession());
  const invalidAmendment = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify({ ...amendmentBody(f, base.id), extra: true }),
    ),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(invalidAmendment.status, 400);
  assert.equal(f.state.transactions, 0);
  assert.equal(f.state.writes.length, 0);

  const unauthenticated = await handleItemChangeRequestsRequest(
    getRequest(ITEM_CHANGE_REQUESTS),
    { ...dependencies, session: async () => null },
    "order-1",
    "item-1",
  );
  assert.equal(unauthenticated.status, 401);
  assert.deepEqual(await unauthenticated.json(), {
    error: "Sign in to continue.",
  });

  useSession(clientSession());
  const clientOnTailor = await handleItemChangeRequestDeclineRequest(
    mutationRequest(ITEM_DECLINE, JSON.stringify({})),
    dependencies,
    "order-1",
    "item-1",
    "request-1",
  );
  assert.equal(clientOnTailor.status, 403);
  assert.deepEqual(await clientOnTailor.json(), {
    error: "Tailor access required.",
  });

  useSession(clientSession());
  const tailorOnClient = await handleClientChangeRequestsRequest(
    getRequest(CLIENT_CHANGE_REQUESTS),
    { ...dependencies, session: async () => tailorSession() },
    "relationship-1",
  );
  assert.equal(tailorOnClient.status, 403);
  assertClientHeaders(tailorOnClient);
  assert.deepEqual(await tailorOnClient.json(), {
    error: "Client access required.",
  });
});

test("tailor and client history endpoints return allowlisted derived profiles", async () => {
  const { f, base } = seedApprovedItem();
  const predicted = f.addVersion({
    id: "version-proposed",
    version: 2,
    state: "SUBMITTED",
    description: "Proposed amendment.",
  });
  const request = f.addChangeRequest({
    id: "request-proposed",
    effectiveAgreementVersionId: base.id,
    message: "Please propose an amendment.",
  });
  f.addAmendment({
    id: "amendment-proposed",
    agreementVersionId: predicted.id,
    baseAgreementVersionId: base.id,
    changeRequestId: request.id,
    reason: "Proposed amendment.",
  });

  const { dependencies, useSession } = httpFixture(tailorSession(), f);
  const tailorResponse = await handleItemChangeRequestsRequest(
    getRequest(ITEM_CHANGE_REQUESTS),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(tailorResponse.status, 200);
  assert.equal(tailorResponse.headers.get("cache-control"), "no-store");
  const tailorBody = (await tailorResponse.json()) as {
    history: {
      versions: Array<{ id: string; effective: boolean }>;
      changeRequests: Array<Record<string, unknown>>;
      amendments: Array<Record<string, unknown>>;
    };
  };
  assert.deepEqual(
    Object.keys(tailorBody.history).sort(),
    ["amendments", "changeRequests", "versions"],
  );
  assert.equal(tailorBody.history.versions.length, 2);
  assert.equal(tailorBody.history.changeRequests[0].status, "PROPOSED");
  assert.equal(tailorBody.history.amendments[0].status, "PROPOSED");
  assert.deepEqual(Object.keys(tailorBody.history.changeRequests[0]).sort(), [
    "clothingItemId",
    "createdAt",
    "effectiveAgreementVersionId",
    "id",
    "message",
    "orderId",
    "resolutionReason",
    "resolvedAt",
    "state",
    "status",
  ]);
  assert.deepEqual(Object.keys(tailorBody.history.amendments[0]).sort(), [
    "agreementVersionId",
    "baseAgreementVersionId",
    "baseVersion",
    "changeRequestId",
    "clothingItemId",
    "createdAt",
    "effective",
    "id",
    "orderId",
    "reason",
    "status",
    "version",
  ]);
  assertNoInternalHistoryFields(tailorBody);

  const foreignTailor = await handleItemChangeRequestsRequest(
    getRequest(ITEM_CHANGE_REQUESTS),
    { ...dependencies, session: async () => tailorSession("tailor-2") },
    "order-1",
    "item-1",
  );
  assert.equal(foreignTailor.status, 409);

  useSession(clientSession());
  const clientResponse = await handleClientChangeRequestsRequest(
    getRequest(CLIENT_CHANGE_REQUESTS),
    dependencies,
    "relationship-1",
  );
  assert.equal(clientResponse.status, 200);
  assertClientHeaders(clientResponse);
  const clientBody = await clientResponse.json();
  assert.deepEqual(clientBody, tailorBody);
  assertNoInternalHistoryFields(clientBody);

  const foreignRelationship = await handleClientChangeRequestsRequest(
    getRequest("/api/client/relationships/missing/change-requests"),
    dependencies,
    "missing",
  );
  assert.equal(foreignRelationship.status, 404);
  assertClientHeaders(foreignRelationship);

  f.state.relationship!.state = "REVOKED";
  const revoked = await handleClientChangeRequestsRequest(
    getRequest(CLIENT_CHANGE_REQUESTS),
    dependencies,
    "relationship-1",
  );
  assert.equal(revoked.status, 404);
  assertClientHeaders(revoked);

  const { f: broken, base: brokenBase } = seedApprovedItem();
  broken.addChangeRequest({
    id: "request-broken",
    effectiveAgreementVersionId: "missing-version",
  });
  const unavailable = await handleItemChangeRequestsRequest(
    getRequest(ITEM_CHANGE_REQUESTS),
    {
      ...dependencies,
      session: async () => tailorSession(),
      database: () => broken.database as never,
    },
    "order-1",
    "item-1",
  );
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    error: "A stored agreement record is unavailable.",
  });
  assert.ok(brokenBase.id);
});

test("client change-request HTTP create and withdrawal enforce scope, idempotency and allowlists", async () => {
  const { f, base } = seedApprovedItem();
  const { dependencies, useSession } = httpFixture(clientSession(), f);
  useSession(clientSession());

  const created = await handleClientChangeRequestsRequest(
    mutationRequest(
      CLIENT_CHANGE_REQUESTS,
      JSON.stringify(createBody()),
    ),
    dependencies,
    "relationship-1",
  );
  assert.equal(created.status, 201);
  assertClientHeaders(created);
  const createdBody = (await created.json()) as {
    changeRequest: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(createdBody.changeRequest).sort(), [
    "clothingItemId",
    "createdAt",
    "effectiveAgreementVersionId",
    "id",
    "message",
    "orderId",
    "resolutionReason",
    "resolvedAt",
    "state",
    "status",
  ]);
  assert.equal(createdBody.changeRequest.message, "Please shorten the sleeves.");
  assert.equal(createdBody.changeRequest.effectiveAgreementVersionId, base.id);
  assert.equal(createdBody.changeRequest.state, "OPEN");
  assert.equal(createdBody.changeRequest.status, "OPEN");
  assertNoInternalHistoryFields(createdBody);
  assert.equal(f.state.changeRequests.length, 1);
  const stored = f.state.changeRequests[0];
  assert.equal(stored.submittedByUserId, "client-1");
  assert.equal(stored.clientRelationshipId, "relationship-1");
  assert.equal(stored.effectiveAgreementVersionId, base.id);

  const retry = await handleClientChangeRequestsRequest(
    mutationRequest(
      CLIENT_CHANGE_REQUESTS,
      JSON.stringify({
        ...createBody(),
        message: "Please shorten the sleeves.",
      }),
    ),
    dependencies,
    "relationship-1",
  );
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), createdBody);
  assert.equal(f.state.changeRequests.length, 1);

  const conflict = await handleClientChangeRequestsRequest(
    mutationRequest(
      CLIENT_CHANGE_REQUESTS,
      JSON.stringify(createBody({ message: "A different message." })),
    ),
    dependencies,
    "relationship-1",
  );
  assert.equal(conflict.status, 409);
  assertClientHeaders(conflict);

  const wrongScope = await handleClientChangeRequestsRequest(
    mutationRequest(
      CLIENT_CHANGE_REQUESTS,
      JSON.stringify(
        createBody({
          itemId: "missing-item",
          idempotencyKey: "client-request-" + "b".repeat(16),
        }),
      ),
    ),
    dependencies,
    "relationship-1",
  );
  assert.equal(wrongScope.status, 404);
  assert.equal(f.state.changeRequests.length, 1);

  const requestId = stored.id;
  const withdrawPath = `/api/client/relationships/relationship-1/change-requests/${requestId}/withdraw`;
  const withdrawn = await handleClientChangeRequestWithdrawalRequest(
    mutationRequest(withdrawPath, JSON.stringify({})),
    dependencies,
    "relationship-1",
    requestId,
  );
  assert.equal(withdrawn.status, 200);
  assertClientHeaders(withdrawn);
  const withdrawnBody = (await withdrawn.json()) as {
    changeRequest: Record<string, unknown>;
  };
  assert.equal(withdrawnBody.changeRequest.id, requestId);
  assert.equal(withdrawnBody.changeRequest.state, "WITHDRAWN");
  assert.equal(withdrawnBody.changeRequest.status, "WITHDRAWN");
  assert.equal(withdrawnBody.changeRequest.resolutionReason, null);
  assert.equal(typeof withdrawnBody.changeRequest.resolvedAt, "string");
  assertNoInternalHistoryFields(withdrawnBody);
  const withdrawnStored = f.state.changeRequests.find(
    (row) => row.id === requestId,
  );
  assert.ok(withdrawnStored);
  assert.equal(withdrawnStored.state, "WITHDRAWN");
  assert.equal(withdrawnStored.resolvedByUserId, "client-1");
  assert.equal(withdrawnStored.resolutionReason, null);
  assert.equal(f.state.writes.length, 2);

  const retryWithdraw = await handleClientChangeRequestWithdrawalRequest(
    mutationRequest(withdrawPath, JSON.stringify({})),
    dependencies,
    "relationship-1",
    requestId,
  );
  assert.equal(retryWithdraw.status, 200);
  assert.deepEqual(await retryWithdraw.json(), withdrawnBody);
  assert.equal(f.state.writes.length, 2);

  const hiddenRequest = f.addChangeRequest({
    id: "request-linked",
    effectiveAgreementVersionId: base.id,
  });
  const linked = f.addVersion({
    id: "version-linked",
    version: 2,
    state: "SUBMITTED",
    description: "Linked amendment.",
  });
  f.addAmendment({
    id: "amendment-linked",
    agreementVersionId: linked.id,
    baseAgreementVersionId: base.id,
    changeRequestId: hiddenRequest.id,
  });
  const blockedWithdraw = await handleClientChangeRequestWithdrawalRequest(
    mutationRequest(
      `/api/client/relationships/relationship-1/change-requests/${hiddenRequest.id}/withdraw`,
      JSON.stringify({}),
    ),
    dependencies,
    "relationship-1",
    hiddenRequest.id,
  );
  assert.equal(blockedWithdraw.status, 409);
  assert.deepEqual(await blockedWithdraw.json(), {
    error:
      "This change request cannot be withdrawn while a linked amendment is pending or approved.",
  });
  assert.equal(hiddenRequest.state, "OPEN");

  const foreignRelationship = await handleClientChangeRequestsRequest(
    getRequest("/api/client/relationships/missing/change-requests"),
    dependencies,
    "missing",
  );
  assert.equal(foreignRelationship.status, 404);
});

test("tailor change-request decline enforces optional reason, idempotency and active-link refusal", async () => {
  const { f, base } = seedApprovedItem();
  const request = f.addChangeRequest({
    id: "request-1",
    effectiveAgreementVersionId: base.id,
  });
  const { dependencies } = httpFixture(tailorSession(), f);

  const declined = await handleItemChangeRequestDeclineRequest(
    mutationRequest(
      ITEM_DECLINE,
      JSON.stringify({ reason: "  Cannot make that change.  " }),
    ),
    dependencies,
    "order-1",
    "item-1",
    request.id,
  );
  assert.equal(declined.status, 200);
  assert.equal(declined.headers.get("cache-control"), "no-store");
  const declinedBody = (await declined.json()) as {
    changeRequest: Record<string, unknown>;
  };
  assert.equal(declinedBody.changeRequest.id, request.id);
  assert.equal(declinedBody.changeRequest.state, "DECLINED");
  assert.equal(declinedBody.changeRequest.status, "DECLINED");
  assert.equal(
    declinedBody.changeRequest.resolutionReason,
    "Cannot make that change.",
  );
  assertNoInternalHistoryFields(declinedBody);
  assert.equal(request.state, "DECLINED");
  assert.equal(request.resolvedByUserId, "tailor-1");
  assert.equal(request.resolutionReason, "Cannot make that change.");

  const retry = await handleItemChangeRequestDeclineRequest(
    mutationRequest(
      ITEM_DECLINE,
      JSON.stringify({ reason: " Cannot make that change. " }),
    ),
    dependencies,
    "order-1",
    "item-1",
    request.id,
  );
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), declinedBody);
  assert.equal(f.state.writes.length, 1);

  const conflict = await handleItemChangeRequestDeclineRequest(
    mutationRequest(
      ITEM_DECLINE,
      JSON.stringify({ reason: "A different reason." }),
    ),
    dependencies,
    "order-1",
    "item-1",
    request.id,
  );
  assert.equal(conflict.status, 409);
  assert.equal(f.state.writes.length, 1);

  const omitted = f.addChangeRequest({
    id: "request-plain",
    effectiveAgreementVersionId: base.id,
  });
  const plainDecline = await handleItemChangeRequestDeclineRequest(
    mutationRequest(ITEM_DECLINE, JSON.stringify({})),
    dependencies,
    "order-1",
    "item-1",
    omitted.id,
  );
  assert.equal(plainDecline.status, 200);
  const plainBody = (await plainDecline.json()) as {
    changeRequest: Record<string, unknown>;
  };
  assert.equal(plainBody.changeRequest.state, "DECLINED");
  assert.equal(plainBody.changeRequest.resolutionReason, null);
  assert.equal(omitted.resolutionReason, null);

  const linkedRequest = f.addChangeRequest({
    id: "request-linked",
    effectiveAgreementVersionId: base.id,
  });
  const linkedVersion = f.addVersion({
    id: "version-linked",
    version: 2,
    state: "SUBMITTED",
    description: "Linked amendment.",
  });
  f.addAmendment({
    id: "amendment-linked",
    agreementVersionId: linkedVersion.id,
    baseAgreementVersionId: base.id,
    changeRequestId: linkedRequest.id,
  });
  const blocked = await handleItemChangeRequestDeclineRequest(
    mutationRequest(ITEM_DECLINE, JSON.stringify({})),
    dependencies,
    "order-1",
    "item-1",
    linkedRequest.id,
  );
  assert.equal(blocked.status, 409);
  assert.equal(linkedRequest.state, "OPEN");

  const failing = seedApprovedItem();
  const failingRequest = failing.f.addChangeRequest({
    id: "request-failing",
    effectiveAgreementVersionId: failing.base.id,
  });
  failing.f.state.beforeMutation = () => {
    throw new Error("sensitive database failure");
  };
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const unavailable = await handleItemChangeRequestDeclineRequest(
      mutationRequest(ITEM_DECLINE, JSON.stringify({})),
      {
        ...dependencies,
        database: () => failing.f.database as never,
      },
      "order-1",
      "item-1",
      failingRequest.id,
    );
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("cache-control"), "no-store");
    const body = await unavailable.json();
    assert.deepEqual(body, {
      error: "Agreement details are temporarily unavailable. Please try again.",
    });
    assert.equal(JSON.stringify(body).includes("sensitive"), false);
    assert.deepEqual(logs, [["agreement_request_failed"]]);
    assert.equal(failingRequest.state, "OPEN");
  } finally {
    console.error = originalError;
  }
});

test("tailor amendment HTTP submission returns allowlisted replacement profiles and sanitizes failures", async () => {
  const { f, base } = seedApprovedItem();
  const request = f.addChangeRequest({
    id: "request-open",
    effectiveAgreementVersionId: base.id,
  });
  f.state.item!.description = "Amended garment description";
  f.state.item!.revision = 5;
  const { dependencies } = httpFixture(tailorSession(), f);

  const submitted = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(
        amendmentBody(f, base.id, { changeRequestId: request.id }),
      ),
    ),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(submitted.status, 201);
  assert.equal(submitted.headers.get("cache-control"), "no-store");
  const submittedBody = (await submitted.json()) as {
    agreement: Record<string, unknown>;
    amendment: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(submittedBody).sort(), [
    "agreement",
    "amendment",
  ]);
  assert.deepEqual(Object.keys(submittedBody.amendment).sort(), [
    "agreementVersionId",
    "baseAgreementVersionId",
    "baseVersion",
    "changeRequestId",
    "clothingItemId",
    "createdAt",
    "effective",
    "id",
    "orderId",
    "reason",
    "status",
    "version",
  ]);
  assert.equal(submittedBody.amendment.version, 2);
  assert.equal(submittedBody.amendment.baseVersion, 1);
  assert.equal(submittedBody.amendment.changeRequestId, request.id);
  assert.equal(submittedBody.amendment.reason, "Sleeves too long.");
  assert.equal(submittedBody.amendment.status, "PROPOSED");
  assert.equal(submittedBody.amendment.effective, false);
  assert.equal(submittedBody.agreement.version, 2);
  assert.equal(submittedBody.agreement.state, "SUBMITTED");
  assert.equal(submittedBody.agreement.effective, false);
  assert.equal(
    submittedBody.agreement.description,
    "Amended garment description",
  );
  assert.deepEqual(Object.keys(submittedBody.agreement).sort(), [
    "amendment",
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
  const serialized = JSON.stringify(submittedBody);
  for (const forbidden of [
    "businessId",
    "customerId",
    "recordedByUserId",
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    '"tailor-1"',
    '"relationship-1"',
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
  assert.equal(f.state.versions.length, 2);
  assert.equal(f.state.amendments.length, 1);
  assert.equal(
    f.state.amendments[0].recordedByUserId,
    "tailor-1",
  );
  assert.equal(f.state.amendments[0].reason, "Sleeves too long.");

  const retry = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(
        amendmentBody(f, base.id, {
          changeRequestId: request.id,
          reason: "Sleeves too long.",
        }),
      ),
    ),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(retry.status, 201);
  assert.deepEqual(await retry.json(), submittedBody);
  assert.equal(f.state.versions.length, 2);
  assert.equal(f.state.amendments.length, 1);

  const conflict = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(
        amendmentBody(f, base.id, {
          changeRequestId: request.id,
          reason: "A conflicting reason.",
        }),
      ),
    ),
    dependencies,
    "order-1",
    "item-1",
  );
  assert.equal(conflict.status, 409);
  assert.equal(f.state.versions.length, 2);

  const noop = seedApprovedItem();
  const noopResponse = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(amendmentBody(noop.f, noop.base.id)),
    ),
    { ...dependencies, database: () => noop.f.database as never },
    "order-1",
    "item-1",
  );
  assert.equal(noopResponse.status, 409);
  assert.deepEqual(await noopResponse.json(), {
    error: "The proposed amendment does not change any agreement terms.",
  });
  assert.equal(noop.f.state.versions.length, 1);
  assert.equal(noop.f.state.amendments.length, 0);

  const stale = seedApprovedItem();
  stale.f.state.item!.description = "Changed after the token.";
  stale.f.state.item!.revision = 6;
  const staleResponse = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(
        amendmentBody(stale.f, stale.base.id, { expectedRevision: 5 }),
      ),
    ),
    { ...dependencies, database: () => stale.f.database as never },
    "order-1",
    "item-1",
  );
  assert.equal(staleResponse.status, 409);
  assert.equal(stale.f.state.versions.length, 1);

  const closedFixture = seedApprovedItem();
  const closed = closedFixture.f.addChangeRequest({
    id: "request-closed",
    effectiveAgreementVersionId: closedFixture.base.id,
    state: "DECLINED",
    resolutionReason: "No.",
    resolvedByUserId: "tailor-1",
    resolvedAt: DECIDED_AT,
  });
  const closedResponse = await handleItemAmendmentsRequest(
    mutationRequest(
      ITEM_AMENDMENTS,
      JSON.stringify(
        amendmentBody(closedFixture.f, closedFixture.base.id, {
          changeRequestId: closed.id,
          idempotencyKey: "amendment-" + "b".repeat(16),
        }),
      ),
    ),
    { ...dependencies, database: () => closedFixture.f.database as never },
    "order-1",
    "item-1",
  );
  assert.equal(closedResponse.status, 409);
  assert.deepEqual(await closedResponse.json(), {
    error: "This change request is no longer open.",
  });

  const failing = seedApprovedItem();
  failing.f.state.item!.description = "Changed before failure.";
  failing.f.state.item!.revision = 5;
  failing.f.state.beforeMutation = (label) => {
    if (label === "agreementAmendment.create") {
      throw new Error("sensitive database failure");
    }
  };
  const originalError = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    const unavailable = await handleItemAmendmentsRequest(
      mutationRequest(
        ITEM_AMENDMENTS,
        JSON.stringify(amendmentBody(failing.f, failing.base.id)),
      ),
      { ...dependencies, database: () => failing.f.database as never },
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
    assert.equal(failing.f.state.versions.length, 1);
    assert.equal(failing.f.state.amendments.length, 0);
    assert.equal(failing.f.state.versionImages.length, 2);
  } finally {
    console.error = originalError;
  }
});
