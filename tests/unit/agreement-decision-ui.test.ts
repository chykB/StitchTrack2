import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  AgreementVersionProfile,
  AgreementVersionStateValue,
} from "../../src/modules/agreement/types.ts";
import {
  agreementActorLabel,
  agreementOutcomeLabel,
  agreementStateLabel,
  agreementStatusLabel,
  agreementSubmissionBlock,
  apiErrorMessage,
  canClientDecide,
  canTailorWithdraw,
  clientDecisionPayload,
  summarizeAgreementVersions,
  validateDecisionReason,
  withdrawalPayload,
} from "../../src/modules/agreement/decision-ui.ts";

function version(
  value: number,
  state: AgreementVersionStateValue,
  options: {
    id?: string;
    effective?: boolean;
    submittedAt?: string;
    decision?: AgreementVersionProfile["decision"];
  } = {},
): AgreementVersionProfile {
  const base: AgreementVersionProfile = {
    id: options.id ?? "agreement-" + value,
    orderId: "order-1",
    clothingItemId: "item-1",
    version: value,
    state,
    effective: options.effective ?? false,
    description: "Synthetic agreement description",
    notes: "Synthetic agreement notes",
    fabricNotes: null,
    styleNotes: null,
    price: "100.00",
    deliveryDate: "2030-01-01",
    submittedAt: options.submittedAt ?? "2026-01-0" + value + "T10:00:00.000Z",
    measurement: {
      id: "measurement-1",
      version: 1,
      unit: "CENTIMETRES" as const,
      note: null,
      recordedAt: "2025-12-01T10:00:00.000Z",
      entries: [{ name: "Chest", value: "90.00" }],
    },
    images: {
      fabric: {
        kind: "FABRIC" as const,
        original: {
          format: "jpeg",
          width: 40,
          height: 30,
          bytes: 100,
        },
        preview: {
          format: "webp",
          width: 40,
          height: 30,
          bytes: 50,
        },
      },
      style: {
        kind: "STYLE" as const,
        original: {
          format: "png",
          width: 20,
          height: 20,
          bytes: 80,
        },
        preview: {
          format: "webp",
          width: 20,
          height: 20,
          bytes: 40,
        },
      },
    },
    decision: options.decision ?? null,
  };
  return base;
}

const approvedDecision = {
  outcome: "APPROVED" as const,
  actorType: "CLIENT" as const,
  reason: null,
  decidedAt: "2026-02-01T12:00:00.000Z",
};

const rejectedDecision = {
  outcome: "REJECTED" as const,
  actorType: "CLIENT" as const,
  reason: "Adjust the sleeve length.",
  decidedAt: "2026-02-02T12:00:00.000Z",
};

const withdrawnDecision = {
  outcome: "WITHDRAWN" as const,
  actorType: "TAILOR" as const,
  reason: "Measurement selection changed.",
  decidedAt: "2026-02-03T12:00:00.000Z",
};

test("decision labels distinguish pending, terminal and actor states", () => {
  assert.equal(agreementStateLabel("SUBMITTED"), "Pending decision");
  assert.equal(agreementStateLabel("APPROVED"), "Approved");
  assert.equal(agreementStateLabel("REJECTED"), "Rejected");
  assert.equal(agreementStateLabel("WITHDRAWN"), "Withdrawn");
  assert.equal(agreementOutcomeLabel("APPROVED"), "Approved");
  assert.equal(agreementOutcomeLabel("REJECTED"), "Rejected");
  assert.equal(agreementOutcomeLabel("WITHDRAWN"), "Withdrawn");
  assert.equal(agreementActorLabel("CLIENT"), "Client");
  assert.equal(agreementActorLabel("TAILOR"), "Tailor");
  assert.equal(agreementStatusLabel("NONE"), "No submitted agreement version yet");
  assert.equal(agreementStatusLabel("PENDING"), "Awaiting client decision");
  assert.equal(agreementStatusLabel("APPROVED"), "Approved");
  assert.equal(
    agreementStatusLabel("REJECTED"),
    "Rejected \u2014 awaiting revised submission",
  );
  assert.equal(
    agreementStatusLabel("WITHDRAWN"),
    "Withdrawn \u2014 awaiting revised submission",
  );
});

test("summaries select the latest version, effective version, pending version and latest decision", () => {
  const empty = summarizeAgreementVersions([]);
  assert.equal(empty.latest, null);
  assert.equal(empty.effective, null);
  assert.equal(empty.pending, null);
  assert.equal(empty.latestDecision, null);
  assert.equal(empty.status, "NONE");

  const pending = version(2, "SUBMITTED");
  const withdrawn = version(1, "WITHDRAWN", { decision: withdrawnDecision });
  const awaiting = summarizeAgreementVersions([withdrawn, pending]);
  assert.equal(awaiting.latest?.version, 2);
  assert.equal(awaiting.effective, null);
  assert.equal(awaiting.pending?.version, 2);
  assert.equal(awaiting.latestDecision?.version, 1);
  assert.equal(awaiting.status, "PENDING");

  const effective = version(3, "APPROVED", {
    effective: true,
    decision: approvedDecision,
  });
  const approved = summarizeAgreementVersions([withdrawn, effective]);
  assert.equal(approved.latest?.version, 3);
  assert.equal(approved.effective?.version, 3);
  assert.equal(approved.pending, null);
  assert.equal(approved.latestDecision?.version, 3);
  assert.equal(approved.status, "APPROVED");

  const rejected = version(1, "REJECTED", { decision: rejectedDecision });
  const rejectedSummary = summarizeAgreementVersions([rejected]);
  assert.equal(rejectedSummary.status, "REJECTED");
  assert.equal(rejectedSummary.latestDecision?.decision?.reason, "Adjust the sleeve length.");

  const withdrawnOnly = version(1, "WITHDRAWN", { decision: withdrawnDecision });
  const withdrawnSummary = summarizeAgreementVersions([withdrawnOnly]);
  assert.equal(withdrawnSummary.status, "WITHDRAWN");
  assert.equal(withdrawnSummary.latestDecision?.decision?.reason, "Measurement selection changed.");

  assert.equal(summarizeAgreementVersions([pending, version(2, "SUBMITTED")]).latest?.version, 2);
});

test("decision actions are available only for undecided pending versions", () => {
  const pending = version(1, "SUBMITTED");
  assert.equal(canClientDecide(pending), true);
  assert.equal(canTailorWithdraw(pending), true);

  for (const state of ["APPROVED", "REJECTED", "WITHDRAWN"] as const) {
    const decided = version(1, state, {
      decision:
        state === "APPROVED"
          ? approvedDecision
          : state === "REJECTED"
            ? rejectedDecision
            : withdrawnDecision,
    });
    assert.equal(canClientDecide(decided), false, state);
    assert.equal(canTailorWithdraw(decided), false, state);
  }

  const inconsistent = version(1, "SUBMITTED", { decision: rejectedDecision });
  assert.equal(canClientDecide(inconsistent), false);
  assert.equal(canTailorWithdraw(inconsistent), false);
});

test("resubmission blocks for pending or approved history and reopens after rejection or withdrawal", () => {
  assert.equal(agreementSubmissionBlock([]), null);
  assert.equal(
    agreementSubmissionBlock([version(1, "REJECTED", { decision: rejectedDecision })]),
    null,
  );
  assert.equal(
    agreementSubmissionBlock([version(1, "WITHDRAWN", { decision: withdrawnDecision })]),
    null,
  );
  assert.equal(agreementSubmissionBlock([version(1, "SUBMITTED")]), "pending");
  assert.equal(agreementSubmissionBlock([version(1, "APPROVED", { decision: approvedDecision })]), "approved");
  assert.equal(
    agreementSubmissionBlock([
      version(1, "WITHDRAWN", { decision: withdrawnDecision }),
      version(2, "SUBMITTED"),
    ]),
    "pending",
  );
  assert.equal(
    agreementSubmissionBlock([
      version(1, "REJECTED", { decision: rejectedDecision }),
      version(2, "APPROVED", { effective: true, decision: approvedDecision }),
      version(3, "REJECTED", { decision: rejectedDecision }),
    ]),
    "approved",
  );
});

test("reason validation enforces trimmed optional and required 500-character rules", () => {
  assert.equal(validateDecisionReason("", false), null);
  assert.equal(validateDecisionReason("   ", false), null);
  assert.equal(validateDecisionReason("  Valid reason.  ", false), null);
  assert.equal(validateDecisionReason("", true), "Enter a reason.");
  assert.equal(validateDecisionReason(" \n\t ", true), "Enter a reason.");
  assert.equal(validateDecisionReason("x".repeat(500), true), null);
  assert.equal(
    validateDecisionReason("x".repeat(501), true),
    "Use 500 characters or fewer.",
  );
  assert.equal(
    validateDecisionReason("Line one\nLine two", false),
    null,
  );
  assert.equal(
    validateDecisionReason("Bad\u0000reason", false),
    "Remove unsupported characters.",
  );
  assert.equal(
    validateDecisionReason("Bad\u007freason", true),
    "Remove unsupported characters.",
  );
});

test("decision payloads use the approved client discriminator and trim reasons", () => {
  assert.deepEqual(clientDecisionPayload("APPROVED", "ignored"), {
    decision: "APPROVED",
  });
  assert.deepEqual(clientDecisionPayload("REJECTED", ""), {
    decision: "REJECTED",
  });
  assert.deepEqual(clientDecisionPayload("REJECTED", "   "), {
    decision: "REJECTED",
  });
  assert.deepEqual(clientDecisionPayload("REJECTED", "  Adjust hem  "), {
    decision: "REJECTED",
    reason: "Adjust hem",
  });
  assert.deepEqual(withdrawalPayload("  Remeasuring customer  "), {
    reason: "Remeasuring customer",
  });
});

test("API error messages are read only from string error fields", () => {
  assert.equal(apiErrorMessage({ error: "Conflict message." }, "fallback"), "Conflict message.");
  assert.equal(apiErrorMessage({ error: { message: "hidden" } }, "fallback"), "fallback");
  assert.equal(apiErrorMessage({}, "fallback"), "fallback");
  assert.equal(apiErrorMessage(null, "fallback"), "fallback");
  assert.equal(apiErrorMessage("text", "fallback"), "fallback");
});
