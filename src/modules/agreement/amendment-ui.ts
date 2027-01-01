import {
  AGREEMENT_CHANGE_TEXT_MAX,
  type AgreementAmendmentProfile,
  type AgreementAmendmentStatus,
  type AgreementChangeRequestProfile,
  type AgreementChangeRequestStatus,
  type AgreementEffectivePictureChanges,
  type AgreementVersionProfile,
} from "./types.ts";

export type AgreementAmendmentBlock = "pending" | "no-effective" | null;

export const AMENDMENT_CHANGE_REQUEST_PARAM = "changeRequest";

const UNSUPPORTED_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function amendmentStatusLabel(status: AgreementAmendmentStatus): string {
  switch (status) {
    case "PROPOSED":
      return "Proposed \u2014 awaiting client decision";
    case "EFFECTIVE":
      return "Effective amendment";
    case "SUPERSEDED":
      return "Historical approved amendment";
    case "REJECTED":
      return "Rejected";
    case "WITHDRAWN":
      return "Withdrawn";
  }
}

export function changeRequestStatusLabel(
  status: AgreementChangeRequestStatus,
): string {
  switch (status) {
    case "OPEN":
      return "Open";
    case "PROPOSED":
      return "Amendment proposed \u2014 awaiting client decision";
    case "RESOLVED":
      return "Resolved by approved amendment";
    case "DECLINED":
      return "Declined";
    case "WITHDRAWN":
      return "Withdrawn";
  }
}

export function summarizeChangeRequestStatuses(
  requests: readonly AgreementChangeRequestProfile[],
): string {
  const counts: Record<AgreementChangeRequestStatus, number> = {
    OPEN: 0,
    PROPOSED: 0,
    RESOLVED: 0,
    DECLINED: 0,
    WITHDRAWN: 0,
  };
  for (const request of requests) counts[request.status] += 1;
  const parts: string[] = [];
  if (counts.OPEN) parts.push(counts.OPEN + " open");
  if (counts.PROPOSED) parts.push(counts.PROPOSED + " awaiting client decision");
  if (counts.RESOLVED) parts.push(counts.RESOLVED + " resolved");
  if (counts.DECLINED) parts.push(counts.DECLINED + " declined");
  if (counts.WITHDRAWN) parts.push(counts.WITHDRAWN + " withdrawn");
  return parts.length > 0 ? parts.join(", ") : "None submitted";
}

export function effectiveAgreement(
  versions: readonly AgreementVersionProfile[],
): AgreementVersionProfile | null {
  return versions.find((version) => version.effective) ?? null;
}

export function pendingAgreement(
  versions: readonly AgreementVersionProfile[],
): AgreementVersionProfile | null {
  return versions.find((version) => version.state === "SUBMITTED") ?? null;
}

// Initial submission and amendment submission share the one pending-version
// restriction. Amendments additionally require an effective approved version.
export function agreementAmendmentBlock(
  versions: readonly AgreementVersionProfile[],
): AgreementAmendmentBlock {
  if (versions.some((version) => version.state === "SUBMITTED")) return "pending";
  if (!effectiveAgreement(versions)) return "no-effective";
  return null;
}

export function canClientRequestChanges(
  versions: readonly AgreementVersionProfile[],
): boolean {
  return effectiveAgreement(versions) !== null;
}

function hasActiveLinkedAmendment(
  requestId: string,
  amendments: readonly AgreementAmendmentProfile[],
): boolean {
  return amendments.some(
    (amendment) =>
      amendment.changeRequestId === requestId &&
      (amendment.status === "PROPOSED" ||
        amendment.status === "EFFECTIVE" ||
        amendment.status === "SUPERSEDED"),
  );
}

function isOpenActionableChangeRequest(
  request: AgreementChangeRequestProfile,
  amendments: readonly AgreementAmendmentProfile[],
): boolean {
  return (
    request.state === "OPEN" &&
    request.status === "OPEN" &&
    !hasActiveLinkedAmendment(request.id, amendments)
  );
}

export function canClientWithdrawChangeRequest(
  request: AgreementChangeRequestProfile,
  amendments: readonly AgreementAmendmentProfile[],
): boolean {
  return isOpenActionableChangeRequest(request, amendments);
}

export function canTailorDeclineChangeRequest(
  request: AgreementChangeRequestProfile,
  amendments: readonly AgreementAmendmentProfile[],
): boolean {
  return isOpenActionableChangeRequest(request, amendments);
}

export function canTailorLinkChangeRequest(
  request: AgreementChangeRequestProfile,
  amendments: readonly AgreementAmendmentProfile[],
): boolean {
  return isOpenActionableChangeRequest(request, amendments);
}

export function eligibleChangeRequestsForAmendment(
  requests: readonly AgreementChangeRequestProfile[],
  amendments: readonly AgreementAmendmentProfile[],
): AgreementChangeRequestProfile[] {
  return requests.filter((request) =>
    canTailorLinkChangeRequest(request, amendments),
  );
}

export function canPrepareAmendmentForRequest(
  request: AgreementChangeRequestProfile,
  amendments: readonly AgreementAmendmentProfile[],
  block: AgreementAmendmentBlock,
): boolean {
  return block === null && canTailorLinkChangeRequest(request, amendments);
}

export function amendmentPreparationHref(
  orderId: string,
  itemId: string,
  requestId: string,
): string {
  return (
    "/workspace/orders/" +
    encodeURIComponent(orderId) +
    "/items/" +
    encodeURIComponent(itemId) +
    "?" +
    AMENDMENT_CHANGE_REQUEST_PARAM +
    "=" +
    encodeURIComponent(requestId) +
    "#edit-item-heading"
  );
}

export function selectedChangeRequestForAmendment(
  value: string | string[] | undefined,
  eligibleRequests: readonly AgreementChangeRequestProfile[],
): AgreementChangeRequestProfile | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate) return null;
  return (
    eligibleRequests.find((request) => request.id === candidate) ?? null
  );
}

function validateChangeText(
  value: string,
  required: boolean,
  requiredMessage: string,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return required ? requiredMessage : null;
  if (trimmed.length > AGREEMENT_CHANGE_TEXT_MAX) {
    return "Use 500 characters or fewer.";
  }
  if (UNSUPPORTED_CONTROLS.test(trimmed)) {
    return "Remove unsupported characters.";
  }
  return null;
}

export function validateChangeRequestMessage(value: string): string | null {
  return validateChangeText(value, true, "Enter a change request message.");
}

export function validateAmendmentReason(value: string): string | null {
  return validateChangeText(value, true, "Enter an amendment reason.");
}

export function validateChangeRequestDeclineReason(
  value: string,
): string | null {
  return validateChangeText(value, false, "");
}

export function changeRequestCreatePayload(
  message: string,
  idempotencyKey: string,
): { message: string; idempotencyKey: string } {
  return { message: message.trim(), idempotencyKey };
}

export function changeRequestDeclinePayload(
  reason: string,
): { reason?: string } {
  const trimmed = reason.trim();
  return trimmed ? { reason: trimmed } : {};
}

export function changeRequestWithdrawalPayload(): Record<string, never> {
  return {};
}

export type AmendmentSubmissionPayload = {
  expectedRevision: number;
  expectedFabricAssetId: string;
  expectedStyleAssetId: string;
  expectedEffectiveAgreementVersionId: string;
  reason: string;
  changeRequestId: string | null;
  idempotencyKey: string;
};

export function amendmentSubmissionPayload(input: {
  expectedRevision: number;
  expectedFabricAssetId: string;
  expectedStyleAssetId: string;
  expectedEffectiveAgreementVersionId: string;
  reason: string;
  changeRequestId: string | null;
  idempotencyKey: string;
}): AmendmentSubmissionPayload {
  return {
    expectedRevision: input.expectedRevision,
    expectedFabricAssetId: input.expectedFabricAssetId,
    expectedStyleAssetId: input.expectedStyleAssetId,
    expectedEffectiveAgreementVersionId: input.expectedEffectiveAgreementVersionId,
    reason: input.reason.trim(),
    changeRequestId: input.changeRequestId,
    idempotencyKey: input.idempotencyKey,
  };
}

export type AmendmentDraftTerms = {
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  proposedPrice: string | null;
  proposedDeliveryDate: string | null;
  measurementVersion: { id: string } | null;
};

// Advisory UI comparison of the editable draft against the effective version.
// Picture changes are supplied by the server-side exact asset-identity
// comparison; metadata alone never determines picture identity. The amendment
// service repeats the exact transactional comparison and rejects a no-op with
// 409.
export function changedAgreementTerms(
  draft: AmendmentDraftTerms,
  pictureChanges: AgreementEffectivePictureChanges,
  effective: AgreementVersionProfile,
): string[] {
  const changed: string[] = [];
  if (draft.description !== effective.description) changed.push("Description");
  if (draft.notes !== effective.notes) changed.push("Notes");
  if (draft.fabricNotes !== effective.fabricNotes) changed.push("Fabric notes");
  if (draft.styleNotes !== effective.styleNotes) changed.push("Style notes");
  if (draft.proposedPrice !== effective.price) changed.push("Price");
  if (draft.proposedDeliveryDate !== effective.deliveryDate) {
    changed.push("Delivery date");
  }
  if (draft.measurementVersion?.id !== effective.measurement.id) {
    changed.push("Measurement version");
  }
  if (pictureChanges.fabric) changed.push("Fabric picture");
  if (pictureChanges.style) changed.push("Style picture");
  return changed;
}
