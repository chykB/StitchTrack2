import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AgreementAmendmentProfile,
  AgreementChangeRequestProfile,
  AgreementVersionProfile,
  AgreementVersionStateValue,
} from "../../src/modules/agreement/types.ts";
import {
  agreementAmendmentBlock,
  AMENDMENT_CHANGE_REQUEST_PARAM,
  amendmentPreparationHref,
  amendmentStatusLabel,
  amendmentSubmissionPayload,
  canClientRequestChanges,
  canClientWithdrawChangeRequest,
  canPrepareAmendmentForRequest,
  canTailorDeclineChangeRequest,
  canTailorLinkChangeRequest,
  changeRequestCreatePayload,
  changeRequestDeclinePayload,
  changeRequestStatusLabel,
  changeRequestWithdrawalPayload,
  changedAgreementTerms,
  effectiveAgreement,
  eligibleChangeRequestsForAmendment,
  pendingAgreement,
  selectedChangeRequestForAmendment,
  summarizeChangeRequestStatuses,
  validateAmendmentReason,
  validateChangeRequestDeclineReason,
  validateChangeRequestMessage,
} from "../../src/modules/agreement/amendment-ui.ts";

function version(
  value: number,
  state: AgreementVersionStateValue,
  options: { id?: string; effective?: boolean } = {},
): AgreementVersionProfile {
  return {
    id: options.id ?? "agreement-" + value,
    orderId: "order-1",
    clothingItemId: "item-1",
    version: value,
    state,
    effective: options.effective ?? false,
    description: "Synthetic jacket",
    notes: "Keep the lining",
    fabricNotes: "Linen",
    styleNotes: "Slim lapel",
    price: "1250.00",
    deliveryDate: "2030-02-01",
    submittedAt: "2026-01-0" + value + "T10:00:00.000Z",
    measurement: {
      id: "measurement-1",
      version: 2,
      unit: "CENTIMETRES",
      note: "Customer measurements",
      recordedAt: "2025-12-01T10:00:00.000Z",
      entries: [{ name: "Chest", value: "98.50" }],
    },
    images: {
      fabric: {
        kind: "FABRIC",
        original: { format: "jpeg", width: 40, height: 30, bytes: 100 },
        preview: { format: "webp", width: 40, height: 30, bytes: 50 },
      },
      style: {
        kind: "STYLE",
        original: { format: "png", width: 20, height: 20, bytes: 80 },
        preview: { format: "webp", width: 20, height: 20, bytes: 40 },
      },
    },
    decision: null,
  };
}

function amendment(
  status: AgreementAmendmentProfile["status"],
  options: {
    id?: string;
    changeRequestId?: string | null;
    baseVersion?: number;
    version?: number;
  } = {},
): AgreementAmendmentProfile {
  return {
    id: options.id ?? "amendment-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    agreementVersionId: "version-" + (options.version ?? 2),
    version: options.version ?? 2,
    baseAgreementVersionId: "agreement-1",
    baseVersion: options.baseVersion ?? 1,
    changeRequestId:
      options.changeRequestId === undefined
        ? "request-1"
        : options.changeRequestId,
    reason: "Adjust the sleeve length.",
    status,
    effective: status === "EFFECTIVE",
    createdAt: "2026-01-10T10:00:00.000Z",
  };
}

function changeRequest(
  options: Partial<AgreementChangeRequestProfile> = {},
): AgreementChangeRequestProfile {
  return {
    id: "request-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    effectiveAgreementVersionId: "agreement-1",
    message: "Please adjust the sleeve length.",
    state: "OPEN",
    status: "OPEN",
    resolutionReason: null,
    resolvedAt: null,
    createdAt: "2026-01-05T10:00:00.000Z",
    ...options,
  };
}

function draft() {
  return {
    description: "Synthetic jacket",
    notes: "Keep the lining",
    fabricNotes: "Linen",
    styleNotes: "Slim lapel",
    proposedPrice: "1250.00",
    proposedDeliveryDate: "2030-02-01",
    measurementVersion: { id: "measurement-1" },
  };
}

test("amendment and change request labels distinguish derived lifecycle states", () => {
  assert.equal(
    amendmentStatusLabel("PROPOSED"),
    "Proposed \u2014 awaiting client decision",
  );
  assert.equal(amendmentStatusLabel("EFFECTIVE"), "Effective amendment");
  assert.equal(
    amendmentStatusLabel("SUPERSEDED"),
    "Historical approved amendment",
  );
  assert.equal(amendmentStatusLabel("REJECTED"), "Rejected");
  assert.equal(amendmentStatusLabel("WITHDRAWN"), "Withdrawn");

  assert.equal(changeRequestStatusLabel("OPEN"), "Open");
  assert.equal(
    changeRequestStatusLabel("PROPOSED"),
    "Amendment proposed \u2014 awaiting client decision",
  );
  assert.equal(
    changeRequestStatusLabel("RESOLVED"),
    "Resolved by approved amendment",
  );
  assert.equal(changeRequestStatusLabel("DECLINED"), "Declined");
  assert.equal(changeRequestStatusLabel("WITHDRAWN"), "Withdrawn");

  assert.equal(summarizeChangeRequestStatuses([]), "None submitted");
  assert.equal(
    summarizeChangeRequestStatuses([
      changeRequest({ id: "request-open", status: "OPEN" }),
      changeRequest({ id: "request-proposed", status: "PROPOSED" }),
      changeRequest({ id: "request-resolved", status: "RESOLVED" }),
      changeRequest({ id: "request-declined", status: "DECLINED" }),
      changeRequest({ id: "request-withdrawn", status: "WITHDRAWN" }),
    ]),
    "1 open, 1 awaiting client decision, 1 resolved, 1 declined, 1 withdrawn",
  );
});

test("effective and pending selection and amendment eligibility blocks are derived from versions", () => {
  const empty = agreementAmendmentBlock([]);
  assert.equal(empty, "no-effective");
  assert.equal(effectiveAgreement([]), null);
  assert.equal(pendingAgreement([]), null);
  assert.equal(canClientRequestChanges([]), false);

  const rejected = version(1, "REJECTED");
  assert.equal(effectiveAgreement([rejected]), null);
  assert.equal(canClientRequestChanges([rejected]), false);
  assert.equal(agreementAmendmentBlock([rejected]), "no-effective");

  const effective = version(1, "APPROVED", { effective: true });
  assert.equal(effectiveAgreement([rejected, effective])?.id, "agreement-1");
  assert.equal(pendingAgreement([rejected, effective]), null);
  assert.equal(canClientRequestChanges([rejected, effective]), true);
  assert.equal(agreementAmendmentBlock([rejected, effective]), null);

  const pending = version(2, "SUBMITTED");
  assert.equal(pendingAgreement([pending, effective])?.id, "agreement-2");
  assert.equal(agreementAmendmentBlock([pending, effective]), "pending");
  // A client can still request changes against the effective agreement while
  // an amendment is pending for decision.
  assert.equal(canClientRequestChanges([pending, effective]), true);

  const supersededApproved = version(2, "APPROVED");
  assert.equal(effectiveAgreement([effective, supersededApproved])?.id, "agreement-1");
  assert.equal(agreementAmendmentBlock([supersededApproved]), "no-effective");
  assert.equal(agreementAmendmentBlock([supersededApproved, pending, effective]), "pending");
});

test("open change request actions require no pending or approved linked amendment", () => {
  const open = changeRequest();
  assert.equal(canClientWithdrawChangeRequest(open, []), true);
  assert.equal(canTailorDeclineChangeRequest(open, []), true);
  assert.equal(canTailorLinkChangeRequest(open, []), true);
  assert.deepEqual(eligibleChangeRequestsForAmendment([open], []), [open]);

  for (const status of ["REJECTED", "WITHDRAWN"] as const) {
    const history = [amendment(status)];
    assert.equal(canClientWithdrawChangeRequest(open, history), true, status);
    assert.equal(canTailorDeclineChangeRequest(open, history), true, status);
    assert.equal(canTailorLinkChangeRequest(open, history), true, status);
    assert.deepEqual(eligibleChangeRequestsForAmendment([open], history), [open]);
  }

  for (const status of ["PROPOSED", "EFFECTIVE", "SUPERSEDED"] as const) {
    const history = [amendment(status)];
    assert.equal(canClientWithdrawChangeRequest(open, history), false, status);
    assert.equal(canTailorDeclineChangeRequest(open, history), false, status);
    assert.equal(canTailorLinkChangeRequest(open, history), false, status);
    assert.deepEqual(eligibleChangeRequestsForAmendment([open], history), []);
  }

  // A linked amendment for a different request does not block this request.
  const otherLinked = amendment("PROPOSED", { changeRequestId: "request-other" });
  assert.equal(canClientWithdrawChangeRequest(open, [otherLinked]), true);
  assert.equal(canTailorDeclineChangeRequest(open, [otherLinked]), true);

  // Unlinked amendments never affect request actions.
  const unlinked = amendment("PROPOSED", { changeRequestId: null });
  assert.equal(canClientWithdrawChangeRequest(open, [unlinked]), true);

  for (const request of [
    changeRequest({ state: "DECLINED", status: "DECLINED" }),
    changeRequest({ state: "WITHDRAWN", status: "WITHDRAWN" }),
    changeRequest({ state: "OPEN", status: "PROPOSED" }),
    changeRequest({ state: "OPEN", status: "RESOLVED" }),
    changeRequest({ state: "DECLINED", status: "OPEN" }),
  ]) {
    assert.equal(canClientWithdrawChangeRequest(request, []), false, request.status);
    assert.equal(canTailorDeclineChangeRequest(request, []), false, request.status);
    assert.equal(canTailorLinkChangeRequest(request, []), false, request.status);
  }

  const eligible = changeRequest({ id: "request-eligible" });
  const declined = changeRequest({
    id: "request-declined",
    state: "DECLINED",
    status: "DECLINED",
  });
  assert.deepEqual(
    eligibleChangeRequestsForAmendment([declined, eligible], []).map((item) => item.id),
    ["request-eligible"],
  );
});

test("prepare amendment actions follow eligibility blocks and retain the selected request", () => {
  const eligible = changeRequest({ id: "request-eligible" });
  const declined = changeRequest({
    id: "request-declined",
    state: "DECLINED",
    status: "DECLINED",
  });
  assert.equal(canPrepareAmendmentForRequest(eligible, [], null), true);
  assert.equal(canPrepareAmendmentForRequest(eligible, [], "pending"), false);
  assert.equal(canPrepareAmendmentForRequest(eligible, [], "no-effective"), false);
  assert.equal(canPrepareAmendmentForRequest(declined, [], null), false);
  assert.equal(
    canPrepareAmendmentForRequest(
      eligible,
      [amendment("PROPOSED", { changeRequestId: eligible.id })],
      null,
    ),
    false,
  );
  assert.equal(
    canPrepareAmendmentForRequest(
      eligible,
      [amendment("REJECTED", { changeRequestId: eligible.id })],
      null,
    ),
    true,
  );
  assert.equal(
    canPrepareAmendmentForRequest(
      eligible,
      [amendment("EFFECTIVE", { changeRequestId: "request-other" })],
      null,
    ),
    true,
  );

  const href = amendmentPreparationHref(
    "order/with spaces",
    "item/with spaces",
    "request/with spaces",
  );
  assert.equal(
    href,
    "/workspace/orders/order%2Fwith%20spaces/items/item%2Fwith%20spaces?" +
      AMENDMENT_CHANGE_REQUEST_PARAM +
      "=request%2Fwith%20spaces#edit-item-heading",
  );
  assert.equal(AMENDMENT_CHANGE_REQUEST_PARAM, "changeRequest");

  const requests = [declined, eligible];
  assert.equal(
    selectedChangeRequestForAmendment("request-eligible", requests)?.id,
    "request-eligible",
  );
  assert.equal(
    selectedChangeRequestForAmendment(["request-eligible", "request-declined"], requests)?.id,
    "request-eligible",
  );
  assert.equal(
    selectedChangeRequestForAmendment("request-declined", [eligible]),
    null,
  );
  assert.equal(
    selectedChangeRequestForAmendment("request-missing", requests),
    null,
  );
  assert.equal(selectedChangeRequestForAmendment("", requests), null);
  assert.equal(selectedChangeRequestForAmendment(undefined, requests), null);
});

test("change request and amendment text validation enforces required optional and 500-character rules", () => {
  assert.equal(validateChangeRequestMessage(""), "Enter a change request message.");
  assert.equal(validateChangeRequestMessage(" \n\t "), "Enter a change request message.");
  assert.equal(validateChangeRequestMessage("  Shorten sleeves.  "), null);
  assert.equal(validateChangeRequestMessage("x".repeat(500)), null);
  assert.equal(
    validateChangeRequestMessage("x".repeat(501)),
    "Use 500 characters or fewer.",
  );
  assert.equal(
    validateChangeRequestMessage("Bad\u0000message"),
    "Remove unsupported characters.",
  );

  assert.equal(validateAmendmentReason(""), "Enter an amendment reason.");
  assert.equal(validateAmendmentReason("   "), "Enter an amendment reason.");
  assert.equal(validateAmendmentReason("  Move the hem up.  "), null);
  assert.equal(validateAmendmentReason("Line one\nLine two"), null);
  assert.equal(validateAmendmentReason("x".repeat(500)), null);
  assert.equal(validateAmendmentReason("x".repeat(501)), "Use 500 characters or fewer.");
  assert.equal(validateAmendmentReason("Bad\u007freason"), "Remove unsupported characters.");

  assert.equal(validateChangeRequestDeclineReason(""), null);
  assert.equal(validateChangeRequestDeclineReason("   "), null);
  assert.equal(validateChangeRequestDeclineReason("  Not needed.  "), null);
  assert.equal(validateChangeRequestDeclineReason("Line one\nLine two"), null);
  assert.equal(validateChangeRequestDeclineReason("x".repeat(500)), null);
  assert.equal(
    validateChangeRequestDeclineReason("x".repeat(501)),
    "Use 500 characters or fewer.",
  );
  assert.equal(
    validateChangeRequestDeclineReason("Bad\u0000reason"),
    "Remove unsupported characters.",
  );
});

test("change request and amendment payload builders trim reasons and preserve expected fields", () => {
  assert.deepEqual(changeRequestCreatePayload("  Please adjust the hem.  ", "key-1"), {
    message: "Please adjust the hem.",
    idempotencyKey: "key-1",
  });
  assert.deepEqual(changeRequestDeclinePayload("   "), {});
  assert.deepEqual(changeRequestDeclinePayload("  Not feasible.  "), {
    reason: "Not feasible.",
  });
  assert.deepEqual(changeRequestWithdrawalPayload(), {});

  assert.deepEqual(
    amendmentSubmissionPayload({
      expectedRevision: 4,
      expectedFabricAssetId: "fabric-asset",
      expectedStyleAssetId: "style-asset",
      expectedEffectiveAgreementVersionId: "agreement-1",
      reason: "  Adjust sleeve length.  ",
      changeRequestId: "request-1",
      idempotencyKey: "amendment-key",
    }),
    {
      expectedRevision: 4,
      expectedFabricAssetId: "fabric-asset",
      expectedStyleAssetId: "style-asset",
      expectedEffectiveAgreementVersionId: "agreement-1",
      reason: "Adjust sleeve length.",
      changeRequestId: "request-1",
      idempotencyKey: "amendment-key",
    },
  );
  assert.deepEqual(
    amendmentSubmissionPayload({
      expectedRevision: 4,
      expectedFabricAssetId: "fabric-asset",
      expectedStyleAssetId: "style-asset",
      expectedEffectiveAgreementVersionId: "agreement-1",
      reason: "Tailor initiated change.",
      changeRequestId: null,
      idempotencyKey: "amendment-key-2",
    }),
    {
      expectedRevision: 4,
      expectedFabricAssetId: "fabric-asset",
      expectedStyleAssetId: "style-asset",
      expectedEffectiveAgreementVersionId: "agreement-1",
      reason: "Tailor initiated change.",
      changeRequestId: null,
      idempotencyKey: "amendment-key-2",
    },
  );
});

test("changedAgreementTerms detects every snapshotted term and identifies no-op drafts", () => {
  const effective = version(1, "APPROVED", { effective: true });
  const unchangedPictures = { fabric: false, style: false };
  assert.deepEqual(changedAgreementTerms(draft(), unchangedPictures, effective), []);

  const changes: Array<[string, ReturnType<typeof draft>]> = [
    ["Description", { ...draft(), description: "Changed jacket" }],
    ["Notes", { ...draft(), notes: "Changed notes" }],
    ["Fabric notes", { ...draft(), fabricNotes: "Changed fabric notes" }],
    ["Style notes", { ...draft(), styleNotes: "Changed style notes" }],
    ["Price", { ...draft(), proposedPrice: "1300.00" }],
    ["Delivery date", { ...draft(), proposedDeliveryDate: "2030-03-01" }],
    [
      "Measurement version",
      { ...draft(), measurementVersion: { id: "measurement-2" } },
    ],
  ];
  for (const [label, changed] of changes) {
    assert.deepEqual(
      changedAgreementTerms(changed, unchangedPictures, effective),
      [label],
      label,
    );
  }

  // The server identifies pictures by exact asset reference, not metadata. A
  // replacement with identical format, dimensions and bytes still arrives as a
  // picture change flag and must not be mistaken for an unchanged picture.
  assert.deepEqual(
    changedAgreementTerms(draft(), { fabric: true, style: false }, effective),
    ["Fabric picture"],
  );
  assert.deepEqual(
    changedAgreementTerms(draft(), { fabric: false, style: true }, effective),
    ["Style picture"],
  );
  assert.deepEqual(
    changedAgreementTerms(
      { ...draft(), notes: "Changed notes" },
      { fabric: true, style: true },
      effective,
    ),
    ["Notes", "Fabric picture", "Style picture"],
  );

  // Unchanged pictures with no other term changes still produce the no-op
  // result that disables submission and lets the service reject a no-op.
  assert.deepEqual(
    changedAgreementTerms(
      { ...draft(), notes: null, measurementVersion: null },
      unchangedPictures,
      effective,
    ),
    ["Notes", "Measurement version"],
  );
  assert.deepEqual(changedAgreementTerms(draft(), unchangedPictures, effective), []);
});
