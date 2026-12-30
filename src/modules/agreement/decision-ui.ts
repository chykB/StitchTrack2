import {
  AGREEMENT_DECISION_REASON_MAX,
  type AgreementDecisionActorTypeValue,
  type AgreementDecisionOutcomeValue,
  type AgreementVersionProfile,
  type AgreementVersionStateValue,
} from "./types.ts";

export type AgreementSummaryStatus =
  | "NONE"
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "WITHDRAWN";

export type AgreementSubmissionBlock = "pending" | "approved" | null;

export type AgreementVersionSummary = {
  latest: AgreementVersionProfile | null;
  effective: AgreementVersionProfile | null;
  pending: AgreementVersionProfile | null;
  latestDecision: AgreementVersionProfile | null;
  status: AgreementSummaryStatus;
};

const UNSUPPORTED_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function agreementStateLabel(state: AgreementVersionStateValue): string {
  switch (state) {
    case "SUBMITTED":
      return "Pending decision";
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected";
    case "WITHDRAWN":
      return "Withdrawn";
  }
}

export function agreementOutcomeLabel(
  outcome: AgreementDecisionOutcomeValue,
): string {
  switch (outcome) {
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected";
    case "WITHDRAWN":
      return "Withdrawn";
  }
}

export function agreementActorLabel(
  actorType: AgreementDecisionActorTypeValue,
): string {
  return actorType === "CLIENT" ? "Client" : "Tailor";
}

export function summarizeAgreementVersions(
  agreements: AgreementVersionProfile[],
): AgreementVersionSummary {
  const ordered = [...agreements].sort((left, right) => {
    if (right.version !== left.version) return right.version - left.version;
    const submitted = right.submittedAt.localeCompare(left.submittedAt);
    return submitted !== 0 ? submitted : right.id.localeCompare(left.id);
  });
  const latest = ordered[0] ?? null;
  const effective = agreements.find((agreement) => agreement.effective) ?? null;
  const pending =
    ordered.find((agreement) => agreement.state === "SUBMITTED") ?? null;
  const latestDecision =
    ordered.find((agreement) => agreement.decision !== null) ?? null;
  const status: AgreementSummaryStatus = pending
    ? "PENDING"
    : effective
      ? "APPROVED"
      : latest?.state === "REJECTED"
        ? "REJECTED"
        : latest?.state === "WITHDRAWN"
          ? "WITHDRAWN"
          : "NONE";

  return { latest, effective, pending, latestDecision, status };
}

export function agreementStatusLabel(status: AgreementSummaryStatus): string {
  switch (status) {
    case "NONE":
      return "No submitted agreement version yet";
    case "PENDING":
      return "Awaiting client decision";
    case "APPROVED":
      return "Approved";
    case "REJECTED":
      return "Rejected — awaiting revised submission";
    case "WITHDRAWN":
      return "Withdrawn — awaiting revised submission";
  }
}

// Approval permanently blocks resubmission until amendments exist. The
// server repeats this policy transactionally; this helper only keeps the
// browser form and its guidance consistent with that policy.
export function agreementSubmissionBlock(
  agreements: AgreementVersionProfile[],
): AgreementSubmissionBlock {
  if (agreements.some((agreement) => agreement.state === "APPROVED")) {
    return "approved";
  }
  if (agreements.some((agreement) => agreement.state === "SUBMITTED")) {
    return "pending";
  }
  return null;
}

export function canClientDecide(agreement: AgreementVersionProfile): boolean {
  return agreement.state === "SUBMITTED" && agreement.decision === null;
}

export function canTailorWithdraw(agreement: AgreementVersionProfile): boolean {
  return agreement.state === "SUBMITTED" && agreement.decision === null;
}

export function validateDecisionReason(
  value: string,
  required: boolean,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return required ? "Enter a reason." : null;
  if (trimmed.length > AGREEMENT_DECISION_REASON_MAX) {
    return "Use 500 characters or fewer.";
  }
  if (UNSUPPORTED_CONTROLS.test(trimmed)) {
    return "Remove unsupported characters.";
  }
  return null;
}

export function clientDecisionPayload(
  decision: "APPROVED" | "REJECTED",
  reason: string,
): { decision: "APPROVED" } | { decision: "REJECTED"; reason?: string } {
  if (decision === "APPROVED") return { decision: "APPROVED" };
  const trimmed = reason.trim();
  return trimmed
    ? { decision: "REJECTED", reason: trimmed }
    : { decision: "REJECTED" };
}

export function withdrawalPayload(reason: string): { reason: string } {
  return { reason: reason.trim() };
}

export function apiErrorMessage(payload: unknown, fallback: string): string {
  return payload &&
    typeof payload === "object" &&
    typeof (payload as { error?: unknown }).error === "string"
    ? (payload as { error: string }).error
    : fallback;
}
