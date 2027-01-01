import { createHash } from "node:crypto";
import type { AgreementVersion, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireOrderItem } from "../order/authorization.ts";
import type {
  AgreementDraftReadiness,
  AgreementEffectivePictureChanges,
} from "./types.ts";
import {
  createAgreementSnapshot,
  draftRequirements,
  hasPrismaCode,
  nextAgreementVersion,
  readDraftEvidence,
  validateSubmissionDraft,
  type DraftEvidence,
} from "./submission.ts";
import type { ImageKindValue } from "../image/constants.ts";
import {
  parseAgreementSubmissionRequest,
} from "./validation.ts";

export {
  getClientAgreementVersion,
  getClientRelationshipAgreementVersion,
  getClientAgreementHistory,
  getClientRelationshipAgreementHistory,
  getItemAgreementHistory,
  getItemAgreementVersion,
  listClientAgreementVersions,
  listClientRelationshipAgreementVersions,
  listItemAgreementVersions,
} from "./retrieval.ts";
export {
  readClientAgreementImage,
  readClientRelationshipAgreementImage,
  readItemAgreementImage,
} from "./image-delivery.ts";
export {
  approveAgreementVersion,
  rejectAgreementVersion,
  withdrawAgreementVersion,
} from "./decision.ts";
export {
  agreementChangeRequestFingerprint,
  createClientAgreementChangeRequest,
  declineAgreementChangeRequest,
  withdrawClientAgreementChangeRequest,
} from "./change-request.ts";
export {
  agreementAmendmentFingerprint,
  submitAgreementAmendment,
} from "./amendment.ts";

type ReadinessDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "measurementVersion"
  | "clothingItemImage"
  | "agreementVersionImage"
>;

type EffectiveImageReference = {
  kind: ImageKindValue;
  assetId: string;
};

// Matches the service-side no-op comparison in amendment submission: pictures
// are identical only when both current draft pointers resolve to the exact same
// immutable asset references recorded on the effective agreement version.
// Metadata is never used to infer identity.
function effectivePictureChanges(
  evidence: DraftEvidence,
  effectiveImages: readonly EffectiveImageReference[] | null,
): AgreementEffectivePictureChanges | null {
  if (effectiveImages === null) return null;
  const fabric = effectiveImages.filter((image) => image.kind === "FABRIC");
  const style = effectiveImages.filter((image) => image.kind === "STYLE");
  return {
    fabric: !(
      effectiveImages.length === 2 &&
      fabric.length === 1 &&
      evidence.fabric.status === "SATISFIED" &&
      evidence.fabric.assetId === fabric[0].assetId
    ),
    style: !(
      effectiveImages.length === 2 &&
      style.length === 1 &&
      evidence.style.status === "SATISFIED" &&
      evidence.style.assetId === style[0].assetId
    ),
  };
}

type SubmissionDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "measurementVersion"
  | "clothingItemImage"
  | "agreementVersion"
  | "agreementVersionImage"
  | "$transaction"
>;

// Advisory readiness for one existing draft. Authorization is the same as
// editing the draft: a verified TAILOR session that owns the order's business
// and an item that belongs to that order. Clients and other businesses are
// rejected before any submission state is returned. A future submission
// transaction must re-read and revalidate every requirement under the
// clothing-item lock rather than trusting this result.
export async function getAgreementDraftReadiness(
  database: ReadinessDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
): Promise<AgreementDraftReadiness> {
  const { business, order, item } = await requireOrderItem(database, session, orderId, itemId);
  const effectiveAgreementVersionId = item.effectiveAgreementVersionId;
  const [evidence, effectiveImages] = await Promise.all([
    readDraftEvidence(database, {
      businessId: business.id,
      customerId: item.customerId,
      orderId: order.id,
      clothingItemId: item.id,
      measurementVersionId: item.measurementVersionId,
    }),
    effectiveAgreementVersionId === null
      ? Promise.resolve(null)
      : database.agreementVersionImage.findMany({
          where: {
            agreementVersionId: effectiveAgreementVersionId,
            businessId: business.id,
            orderId: order.id,
            clothingItemId: item.id,
          },
          select: { kind: true, assetId: true },
        }),
  ]);
  const requirements = draftRequirements(item, evidence);

  return {
    orderId: order.id,
    clothingItemId: item.id,
    revision: item.revision,
    ready: Object.values(requirements).every((status) => status === "SATISFIED"),
    fabricAssetId: evidence.fabric.assetId,
    styleAssetId: evidence.style.assetId,
    effectivePictureChanges: effectivePictureChanges(evidence, effectiveImages),
    requirements,
  };
}

export type AgreementSubmissionFingerprintInput = {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  expectedRevision: number;
  expectedFabricAssetId: string;
  expectedStyleAssetId: string;
  idempotencyKey: string;
};

// The canonical shape and key order are part of the idempotency contract. The
// fingerprint covers only the submission request and its authorized scope, never
// current draft values, so an identical retry still matches after later edits.
export function agreementSubmissionFingerprint(
  input: AgreementSubmissionFingerprintInput,
): string {
  const canonical = JSON.stringify({
    version: 1,
    businessId: input.businessId,
    orderId: input.orderId,
    clothingItemId: input.clothingItemId,
    expectedRevision: input.expectedRevision,
    expectedFabricAssetId: input.expectedFabricAssetId,
    expectedStyleAssetId: input.expectedStyleAssetId,
    idempotencyKey: input.idempotencyKey,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

type AuthorizedSubmissionScope = {
  businessId: string;
  orderId: string;
  customerId: string;
  clothingItemId: string;
  fingerprint: string;
};

// Submits the current draft as one immutable AgreementVersion. Authorization,
// idempotency, draft validation, version allocation and both image references
// all run in one transaction under the same clothing-item row lock used by image
// finalization, so draft edits, picture replacement and concurrent submissions
// serialize against the snapshot.
export async function submitAgreementVersion(
  database: SubmissionDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  input: unknown,
): Promise<AgreementVersion> {
  // Strict request validation runs before any database access or transaction.
  const request = parseAgreementSubmissionRequest(input);
  let authorizedScope: AuthorizedSubmissionScope | null = null;

  try {
    return await database.$transaction(async (transaction) => {
      const { business, order, item } = await requireOrderItem(
        transaction,
        session,
        orderId,
        itemId,
      );
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItem"
        WHERE "id" = ${item.id} AND "orderId" = ${order.id}
        FOR UPDATE
      `;
      if (locked.length === 0) throw new RequestError(404, "Clothing item not found.");

      const fingerprint = agreementSubmissionFingerprint({
        businessId: business.id,
        orderId: order.id,
        clothingItemId: item.id,
        expectedRevision: request.expectedRevision,
        expectedFabricAssetId: request.expectedFabricAssetId,
        expectedStyleAssetId: request.expectedStyleAssetId,
        idempotencyKey: request.idempotencyKey,
      });
      authorizedScope = {
        businessId: business.id,
        orderId: order.id,
        customerId: order.customerId,
        clothingItemId: item.id,
        fingerprint,
      };

      // Idempotency is checked in the authorized item scope before evaluating
      // the current draft, so identical retries survive later draft edits.
      const existing = await transaction.agreementVersion.findUnique({
        where: {
          clothingItemId_idempotencyKey: {
            clothingItemId: item.id,
            idempotencyKey: request.idempotencyKey,
          },
        },
      });
      if (existing) {
        if (
          existing.businessId !== business.id ||
          existing.orderId !== order.id ||
          existing.customerId !== order.customerId ||
          existing.clothingItemId !== item.id
        ) {
          throw new RequestError(
            409,
            "This submission request identifier was already used for a different clothing item.",
          );
        }
        if (existing.requestFingerprint !== fingerprint) {
          throw new RequestError(
            409,
            "This submission request identifier was already used for a different agreement submission.",
          );
        }
        return existing;
      }

      const unresolved = await transaction.agreementVersion.findFirst({
        where: { clothingItemId: item.id, state: "SUBMITTED" },
        select: { id: true },
      });
      if (unresolved) {
        throw new RequestError(
          409,
          "This clothing item already has a submitted agreement awaiting a decision.",
        );
      }

      // Rejected and withdrawn versions may be revised and resubmitted, but an
      // approved version blocks further submissions until Task 13 amendments.
      const approved = await transaction.agreementVersion.findFirst({
        where: { clothingItemId: item.id, state: "APPROVED" },
        select: { id: true },
      });
      if (approved) {
        throw new RequestError(
          409,
          "This clothing item already has an approved agreement. Revisions require an amendment.",
        );
      }

      const current = await transaction.clothingItem.findFirst({
        where: { id: item.id, orderId: order.id },
      });
      if (!current || current.customerId !== order.customerId) {
        throw new RequestError(404, "Clothing item not found.");
      }

      // The clothing-item lock serializes with image finalization, and locking
      // the current pointer rows additionally freezes the exact pictures that
      // this transaction is about to snapshot.
      await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItemImage"
        WHERE "clothingItemId" = ${current.id} AND "orderId" = ${order.id}
        ORDER BY "kind"
        FOR UPDATE
      `;

      const evidence = await readDraftEvidence(transaction, {
        businessId: business.id,
        customerId: current.customerId,
        orderId: order.id,
        clothingItemId: current.id,
        measurementVersionId: current.measurementVersionId,
      });
      const snapshot = validateSubmissionDraft(current, request, evidence);
      const version = await nextAgreementVersion(transaction, current.id);

      return createAgreementSnapshot(transaction, {
        scope: {
          businessId: business.id,
          customerId: current.customerId,
          orderId: order.id,
          clothingItemId: current.id,
        },
        version,
        current,
        snapshot,
        idempotencyKey: request.idempotencyKey,
        requestFingerprint: fingerprint,
      });
    });
  } catch (error) {
    if (!hasPrismaCode(error, "P2002")) throw error;
    // TypeScript does not track assignments made inside the transaction
    // callback, so assert the declared scope type before checking it.
    const scope = authorizedScope as AuthorizedSubmissionScope | null;
    if (scope === null) throw error;

    // The unique idempotency key is the final guard if two identical retries
    // race past the lock/lookup. The rolled-back transaction leaves no partial
    // version or image rows; re-read the committed original and compare.
    const existing = await database.agreementVersion.findUnique({
      where: {
        clothingItemId_idempotencyKey: {
          clothingItemId: scope.clothingItemId,
          idempotencyKey: request.idempotencyKey,
        },
      },
    });
    if (
      existing &&
      existing.businessId === scope.businessId &&
      existing.orderId === scope.orderId &&
      existing.customerId === scope.customerId &&
      existing.clothingItemId === scope.clothingItemId
    ) {
      if (existing.requestFingerprint !== scope.fingerprint) {
        throw new RequestError(
          409,
          "This submission request identifier was already used for a different agreement submission.",
        );
      }
      return existing;
    }
    throw new RequestError(
      409,
      "This clothing item's agreement state changed while submitting. Reload and try again.",
    );
  }
}
