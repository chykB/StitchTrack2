import { z } from "zod";
import { RequestError } from "../../lib/request.ts";
import { IMAGE_IDEMPOTENCY_KEY, IMAGE_IDENTIFIER } from "../image/constants.ts";
import { clothingItemRevisionSchema } from "../order/validation.ts";
import {
  AGREEMENT_CHANGE_TEXT_MAX,
  AGREEMENT_DECISION_REASON_MAX,
} from "./types.ts";

export { AGREEMENT_CHANGE_TEXT_MAX, AGREEMENT_DECISION_REASON_MAX };

// Submission requests carry only the optimistic-concurrency token, the two
// current committed picture references and the client idempotency key. Terms
// are snapshotted from the draft, so accepting term fields here would let a
// caller submit values that were never reviewed on the draft.
const assetIdentifier = z.string().regex(IMAGE_IDENTIFIER, "Check the selected picture.");

export const agreementSubmissionRequestSchema = z.object({
  expectedRevision: clothingItemRevisionSchema,
  expectedFabricAssetId: assetIdentifier,
  expectedStyleAssetId: assetIdentifier,
  idempotencyKey: z.string().regex(IMAGE_IDEMPOTENCY_KEY, "Use a valid submission request identifier."),
}).strict();

export type AgreementSubmissionRequest = z.output<typeof agreementSubmissionRequestSchema>;

export function parseAgreementSubmissionRequest(input: unknown): AgreementSubmissionRequest {
  const result = agreementSubmissionRequestSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the expected revision, fabric and style pictures and submission request identifier. Only these submission fields are accepted.",
    );
  }
  return result.data;
}

// Decision reasons follow the same supported-character rules as order notes.
// Leading and trailing whitespace is removed before the nonblank and length
// checks, and the database repeats the non-whitespace and length constraints.
const withoutUnsupportedControls = (value: string) =>
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

function supportedTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1, "Enter a reason.")
    .max(max, "Use 500 characters or fewer.")
    .refine(withoutUnsupportedControls, "Remove unsupported characters.");
}

const decisionReasonSchema = supportedTextSchema(AGREEMENT_DECISION_REASON_MAX);
const agreementChangeTextSchema = supportedTextSchema(AGREEMENT_CHANGE_TEXT_MAX);

// Approval records no reason and accepts no other client-controlled fields.
export const agreementApprovalRequestSchema = z.object({}).strict();

// Rejection accepts an optional reason. Omitted or null means no reason was
// supplied; a supplied reason must be nonblank after trimming.
export const agreementRejectionRequestSchema = z
  .object({
    reason: decisionReasonSchema.nullable().optional(),
  })
  .strict()
  .transform((value) => ({ reason: value.reason ?? null }));

// Withdrawal always requires a client-visible reason.
export const agreementWithdrawalRequestSchema = z
  .object({
    reason: decisionReasonSchema,
  })
  .strict();

// The HTTP client decision endpoint dispatches approval and rejection by its
// explicit decision discriminator. Each branch remains strict so a reason can
// never accompany approval and no outcome, actor, relationship or scope fields
// are accepted.
const clientDecisionRequestSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("APPROVED") }).strict(),
  z
    .object({
      decision: z.literal("REJECTED"),
      reason: decisionReasonSchema.nullable().optional(),
    })
    .strict(),
]);

export type AgreementClientDecisionRequest =
  | { decision: "APPROVED" }
  | { decision: "REJECTED"; reason: string | null };

export type AgreementRejectionRequest = z.output<typeof agreementRejectionRequestSchema>;
export type AgreementWithdrawalRequest = z.output<typeof agreementWithdrawalRequestSchema>;

export function parseAgreementApprovalRequest(input: unknown): void {
  const result = agreementApprovalRequestSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the approval request. Approval accepts no reason or additional fields.",
    );
  }
}

export function parseAgreementRejectionRequest(input: unknown): AgreementRejectionRequest {
  const result = agreementRejectionRequestSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the rejection request. Supply an optional nonblank reason of 500 characters or fewer and no additional fields.",
    );
  }
  return result.data;
}

export function parseAgreementWithdrawalRequest(input: unknown): AgreementWithdrawalRequest {
  const result = agreementWithdrawalRequestSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the withdrawal request. A nonblank reason of 500 characters or fewer is required and no additional fields are accepted.",
    );
  }
  return result.data;
}

export function parseAgreementClientDecisionRequest(
  input: unknown,
): AgreementClientDecisionRequest {
  const result = clientDecisionRequestSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the decision request. Choose decision APPROVED with no reason or decision REJECTED with an optional nonblank reason of 500 characters or fewer and no additional fields.",
    );
  }
  if (result.data.decision === "APPROVED") {
    return { decision: "APPROVED" };
  }
  return { decision: "REJECTED", reason: result.data.reason ?? null };
}

// Change-request creation accepts only the required message and a per-item
// idempotency key. Scope and the effective agreement version are derived from
// the authorized item and persisted state, never from caller fields.
export const agreementChangeRequestCreateSchema = z
  .object({
    message: agreementChangeTextSchema,
    idempotencyKey: z
      .string()
      .regex(IMAGE_IDEMPOTENCY_KEY, "Use a valid change request identifier."),
  })
  .strict();

export type AgreementChangeRequestCreate = z.output<
  typeof agreementChangeRequestCreateSchema
>;

export function parseAgreementChangeRequestCreate(
  input: unknown,
): AgreementChangeRequestCreate {
  const result = agreementChangeRequestCreateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the change request message and request identifier. Only these fields are accepted.",
    );
  }
  return result.data;
}

const scopeIdentifier = z
  .string()
  .regex(IMAGE_IDENTIFIER, "Check the selected order and clothing item.");

// The client HTTP creation endpoint identifies the authorized item alongside
// the message and idempotency key. Only these fields are accepted; the service
// receives just the message and key after exact-scope authorization.
export const agreementChangeRequestHttpCreateSchema = z
  .object({
    orderId: scopeIdentifier,
    itemId: scopeIdentifier,
    message: agreementChangeTextSchema,
    idempotencyKey: z
      .string()
      .regex(IMAGE_IDEMPOTENCY_KEY, "Use a valid change request identifier."),
  })
  .strict();

export type AgreementChangeRequestHttpCreate = z.output<
  typeof agreementChangeRequestHttpCreateSchema
>;

export function parseAgreementChangeRequestHttpCreate(
  input: unknown,
): AgreementChangeRequestHttpCreate {
  const result = agreementChangeRequestHttpCreateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the order, clothing item, change request message and request identifier. Only these fields are accepted.",
    );
  }
  return result.data;
}

// Withdrawal records no client-supplied reason and accepts no other fields.
export const agreementChangeRequestWithdrawalSchema = z.object({}).strict();

export function parseAgreementChangeRequestWithdrawal(input: unknown): void {
  const result = agreementChangeRequestWithdrawalSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the withdrawal request. Withdrawal accepts no reason or additional fields.",
    );
  }
}

// Tailor decline accepts an optional reason. Omitted or null means no reason
// was supplied; a supplied reason must be nonblank after trimming.
export const agreementChangeRequestDeclineSchema = z
  .object({
    reason: decisionReasonSchema.nullable().optional(),
  })
  .strict()
  .transform((value) => ({ reason: value.reason ?? null }));

export type AgreementChangeRequestDecline = z.output<
  typeof agreementChangeRequestDeclineSchema
>;

export function parseAgreementChangeRequestDecline(
  input: unknown,
): AgreementChangeRequestDecline {
  const result = agreementChangeRequestDeclineSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the decline request. Supply an optional nonblank reason of 500 characters or fewer and no additional fields.",
    );
  }
  return result.data;
}

const agreementEntityIdentifier = z
  .string()
  .regex(IMAGE_IDENTIFIER, "Check the selected agreement record.");

// Amendment submission reuses the strict Task 11 draft/picture tokens and adds
// the required tailor reason, the expected current effective version and an
// optional change request link. All scope and base references are derived from
// the authorized item and persisted state.
export const agreementAmendmentSubmissionSchema = z
  .object({
    expectedRevision: clothingItemRevisionSchema,
    expectedFabricAssetId: assetIdentifier,
    expectedStyleAssetId: assetIdentifier,
    expectedEffectiveAgreementVersionId: agreementEntityIdentifier,
    reason: agreementChangeTextSchema,
    changeRequestId: agreementEntityIdentifier.nullable().optional(),
    idempotencyKey: z
      .string()
      .regex(IMAGE_IDEMPOTENCY_KEY, "Use a valid amendment request identifier."),
  })
  .strict()
  .transform((value) => ({
    ...value,
    changeRequestId: value.changeRequestId ?? null,
  }));

export type AgreementAmendmentSubmissionRequest = z.output<
  typeof agreementAmendmentSubmissionSchema
>;

export function parseAgreementAmendmentSubmission(
  input: unknown,
): AgreementAmendmentSubmissionRequest {
  const result = agreementAmendmentSubmissionSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(
      400,
      "Check the expected revision, pictures, effective agreement version, amendment reason, optional change request and request identifier. Only these fields are accepted.",
    );
  }
  return result.data;
}
