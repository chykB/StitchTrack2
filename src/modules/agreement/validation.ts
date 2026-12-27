import { z } from "zod";
import { RequestError } from "../../lib/request.ts";
import { IMAGE_IDEMPOTENCY_KEY, IMAGE_IDENTIFIER } from "../image/constants.ts";
import { clothingItemRevisionSchema } from "../order/validation.ts";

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
