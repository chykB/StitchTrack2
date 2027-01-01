import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getClientAgreementHistory,
  getClientRelationshipAgreementHistory,
  getItemAgreementHistory,
} from "../../src/modules/agreement/service.ts";
import {
  clientSession,
  createFixture,
  DECIDED_AT,
  status,
  tailorSession,
} from "../helpers/agreement-amendments-fixture.ts";

function addDecision(
  f: ReturnType<typeof createFixture>,
  versionId: string,
  state: "APPROVED" | "REJECTED" | "WITHDRAWN",
) {
  const id = `decision-${f.state.decisions.length + 1}`;
  f.state.decisions.push({
    id,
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

function addVersionWithDecision(
  f: ReturnType<typeof createFixture>,
  overrides: Partial<Parameters<ReturnType<typeof createFixture>["addVersion"]>[0]> & {
    state: "APPROVED" | "REJECTED" | "WITHDRAWN";
  },
) {
  const version = f.addVersion(overrides);
  addDecision(f, version.id, overrides.state);
  return version;
}

function seedHistory() {
  const f = createFixture();
  const base = addVersionWithDecision(f, {
    id: "version-base",
    version: 1,
    state: "APPROVED",
    description: "Base agreement",
  });
  f.state.item!.effectiveAgreementVersionId = base.id;

  f.addChangeRequest({
    id: "request-open",
    effectiveAgreementVersionId: base.id,
    message: "Open request with no proposal.",
  });

  const proposed = f.addVersion({
    id: "version-proposed",
    version: 2,
    state: "SUBMITTED",
    description: "Proposed change",
  });
  const requestProposed = f.addChangeRequest({
    id: "request-proposed",
    effectiveAgreementVersionId: base.id,
    message: "Request with a proposed amendment.",
  });
  f.addAmendment({
    id: "amendment-proposed",
    agreementVersionId: proposed.id,
    baseAgreementVersionId: base.id,
    changeRequestId: requestProposed.id,
    reason: "Proposed amendment.",
  });

  const rejected = addVersionWithDecision(f, {
    id: "version-rejected",
    version: 3,
    state: "REJECTED",
    description: "Rejected change",
  });
  const requestRejected = f.addChangeRequest({
    id: "request-rejected",
    effectiveAgreementVersionId: base.id,
    message: "Request after rejected attempt.",
  });
  f.addAmendment({
    id: "amendment-rejected",
    agreementVersionId: rejected.id,
    baseAgreementVersionId: base.id,
    changeRequestId: requestRejected.id,
    reason: "Rejected amendment.",
  });

  const withdrawn = addVersionWithDecision(f, {
    id: "version-withdrawn",
    version: 4,
    state: "WITHDRAWN",
    description: "Withdrawn change",
  });
  const requestWithdrawnAttempt = f.addChangeRequest({
    id: "request-after-withdrawn-attempt",
    effectiveAgreementVersionId: base.id,
    message: "Request after withdrawn attempt.",
  });
  f.addAmendment({
    id: "amendment-withdrawn",
    agreementVersionId: withdrawn.id,
    baseAgreementVersionId: base.id,
    changeRequestId: requestWithdrawnAttempt.id,
    reason: "Withdrawn amendment.",
  });

  f.addChangeRequest({
    id: "request-declined",
    effectiveAgreementVersionId: base.id,
    message: "Declined request.",
    state: "DECLINED",
    resolutionReason: "Not possible.",
    resolvedByUserId: "tailor-1",
    resolvedAt: DECIDED_AT,
  });
  f.addChangeRequest({
    id: "request-withdrawn",
    effectiveAgreementVersionId: base.id,
    message: "Withdrawn request.",
    state: "WITHDRAWN",
    resolvedByUserId: "client-1",
    resolvedAt: DECIDED_AT,
  });

  const effective = addVersionWithDecision(f, {
    id: "version-effective",
    version: 5,
    state: "APPROVED",
    description: "Effective amendment",
  });
  f.state.item!.effectiveAgreementVersionId = effective.id;
  const requestResolvedEffective = f.addChangeRequest({
    id: "request-resolved-effective",
    effectiveAgreementVersionId: base.id,
    message: "Request resolved by approval.",
  });
  f.addAmendment({
    id: "amendment-effective",
    agreementVersionId: effective.id,
    baseAgreementVersionId: base.id,
    changeRequestId: requestResolvedEffective.id,
    reason: "Effective amendment.",
  });

  const superseded = addVersionWithDecision(f, {
    id: "version-superseded",
    version: 6,
    state: "APPROVED",
    description: "Historical approved amendment",
  });
  const requestResolvedSuperseded = f.addChangeRequest({
    id: "request-resolved-superseded",
    effectiveAgreementVersionId: base.id,
    message: "Request resolved by a superseded approval.",
  });
  f.addAmendment({
    id: "amendment-superseded",
    agreementVersionId: superseded.id,
    baseAgreementVersionId: base.id,
    changeRequestId: requestResolvedSuperseded.id,
    reason: "Superseded amendment.",
  });

  return { f, base };
}

test("agreement history returns allowlisted profiles with derived request and amendment statuses", async () => {
  const { f } = seedHistory();
  const history = await getItemAgreementHistory(
    f.database as never,
    tailorSession(),
    "order-1",
    "item-1",
  );

  assert.equal(history.versions.length, 6);
  assert.equal(history.versions.find((version) => version.id === "version-effective")?.effective, true);
  assert.equal(history.versions.find((version) => version.id === "version-base")?.effective, false);
  assert.equal(history.versions.find((version) => version.id === "version-superseded")?.effective, false);

  const requests = new Map(history.changeRequests.map((request) => [request.id, request]));
  assert.deepEqual(
    Object.fromEntries([...requests].map(([id, request]) => [id, request.status])),
    {
      "request-open": "OPEN",
      "request-proposed": "PROPOSED",
      "request-rejected": "OPEN",
      "request-after-withdrawn-attempt": "OPEN",
      "request-declined": "DECLINED",
      "request-withdrawn": "WITHDRAWN",
      "request-resolved-effective": "RESOLVED",
      "request-resolved-superseded": "RESOLVED",
    },
  );
  assert.equal(
    requests.get("request-proposed")?.effectiveAgreementVersionId,
    "version-base",
  );
  assert.deepEqual(Object.keys(requests.get("request-open")!).sort(), [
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

  const amendments = new Map(
    history.amendments.map((amendment) => [amendment.id, amendment]),
  );
  assert.deepEqual(
    Object.fromEntries(
      [...amendments].map(([id, amendment]) => [
        id,
        [amendment.status, amendment.effective, amendment.version, amendment.baseVersion],
      ]),
    ),
    {
      "amendment-proposed": ["PROPOSED", false, 2, 1],
      "amendment-rejected": ["REJECTED", false, 3, 1],
      "amendment-withdrawn": ["WITHDRAWN", false, 4, 1],
      "amendment-effective": ["EFFECTIVE", true, 5, 1],
      "amendment-superseded": ["SUPERSEDED", false, 6, 1],
    },
  );
  assert.deepEqual(Object.keys(amendments.get("amendment-effective")!).sort(), [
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

  const serialized = JSON.stringify(history);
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

  const clientItemHistory = await getClientAgreementHistory(
    f.database as never,
    clientSession(),
    "relationship-1",
    "order-1",
    "item-1",
  );
  assert.deepEqual(clientItemHistory, history);

  const relationshipHistory = await getClientRelationshipAgreementHistory(
    f.database as never,
    clientSession(),
    "relationship-1",
  );
  assert.deepEqual(relationshipHistory, history);
});

test("agreement history enforces authorized scope and rejects inconsistent stored metadata", async () => {
  const { f } = seedHistory();
  await assert.rejects(
    getItemAgreementHistory(
      f.database as never,
      tailorSession("tailor-2"),
      "order-1",
      "item-1",
    ),
    status(409),
  );
  await assert.rejects(
    getClientAgreementHistory(
      f.database as never,
      clientSession(),
      "relationship-1",
      "order-1",
      "item-2",
    ),
    status(404),
  );
  if (f.state.relationship) f.state.relationship.state = "REVOKED";
  await assert.rejects(
    getClientRelationshipAgreementHistory(
      f.database as never,
      clientSession(),
      "relationship-1",
    ),
    status(404),
  );

  const missingOriginal = seedHistory();
  missingOriginal.f.state.changeRequests.find(
    (request) => request.id === "request-open",
  )!.effectiveAgreementVersionId = "missing-version";
  await assert.rejects(
    getItemAgreementHistory(
      missingOriginal.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
    ),
    status(503),
  );

  const unapprovedBase = seedHistory();
  unapprovedBase.f.state.amendments.find(
    (amendment) => amendment.id === "amendment-proposed",
  )!.baseAgreementVersionId = "version-proposed";
  await assert.rejects(
    getItemAgreementHistory(
      unapprovedBase.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
    ),
    status(503),
  );

  const missingRequest = seedHistory();
  missingRequest.f.state.amendments.find(
    (amendment) => amendment.id === "amendment-proposed",
  )!.changeRequestId = "missing-request";
  await assert.rejects(
    getItemAgreementHistory(
      missingRequest.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
    ),
    status(503),
  );

  const nonApprovedOriginal = seedHistory();
  nonApprovedOriginal.f.state.changeRequests.find(
    (request) => request.id === "request-open",
  )!.effectiveAgreementVersionId = "version-proposed";
  await assert.rejects(
    getItemAgreementHistory(
      nonApprovedOriginal.f.database as never,
      tailorSession(),
      "order-1",
      "item-1",
    ),
    status(503),
  );
});
