import { createHash } from "node:crypto";
import type { AgreementVersion, Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireTailorCapability } from "../auth/identity.ts";
import { formatCalendarDate } from "../order/format.ts";
import { requireOrderItem } from "../order/authorization.ts";
import type { AgreementScope } from "./authorization.ts";
import {
  createAgreementSnapshot,
  hasPrismaCode,
  nextAgreementVersion,
  readDraftEvidence,
  validateSubmissionDraft,
  type DraftItem,
} from "./submission.ts";
import { parseAgreementAmendmentSubmission } from "./validation.ts";

export type AgreementAmendmentDatabase = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "measurementVersion"
  | "clothingItemImage"
  | "agreementVersion"
  | "agreementVersionImage"
  | "agreementChangeRequest"
  | "agreementAmendment"
  | "$transaction"
  | "$queryRaw"
>;

const EFFECTIVE_VERSION_SELECT = {
  id: true,
  businessId: true,
  customerId: true,
  orderId: true,
  clothingItemId: true,
  version: true,
  state: true,
  description: true,
  notes: true,
  fabricNotes: true,
  styleNotes: true,
  price: true,
  deliveryDate: true,
  measurementVersionId: true,
  images: {
    select: {
      agreementVersionId: true,
      businessId: true,
      orderId: true,
      clothingItemId: true,
      kind: true,
      assetId: true,
    },
  },
} as const;

type EffectiveVersionRow = Prisma.AgreementVersionGetPayload<{
  select: typeof EFFECTIVE_VERSION_SELECT;
}>;

export type AgreementAmendmentFingerprintInput = {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  expectedRevision: number;
  expectedFabricAssetId: string;
  expectedStyleAssetId: string;
  expectedEffectiveAgreementVersionId: string;
  reason: string;
  changeRequestId: string | null;
  idempotencyKey: string;
};

// Version 2 fingerprint distinguishes amendments from Task 11 initial
// submissions sharing the same per-item agreement-version key namespace. It
// covers the exact expected draft/effective state, required reason, optional
// request link and key. It intentionally excludes current mutable draft values.
export function agreementAmendmentFingerprint(
  input: AgreementAmendmentFingerprintInput,
): string {
  const canonical = JSON.stringify({
    version: 2,
    businessId: input.businessId,
    customerId: input.customerId,
    orderId: input.orderId,
    clothingItemId: input.clothingItemId,
    expectedRevision: input.expectedRevision,
    expectedFabricAssetId: input.expectedFabricAssetId,
    expectedStyleAssetId: input.expectedStyleAssetId,
    expectedEffectiveAgreementVersionId: input.expectedEffectiveAgreementVersionId,
    reason: input.reason.trim(),
    changeRequestId: input.changeRequestId,
    idempotencyKey: input.idempotencyKey,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function scopedWhere(scope: AgreementScope) {
  return {
    businessId: scope.businessId,
    customerId: scope.customerId,
    orderId: scope.orderId,
    clothingItemId: scope.clothingItemId,
  };
}

function effectiveAgreementUnavailable() {
  return new RequestError(
    409,
    "The effective agreement changed or is unavailable. Reload and try again.",
  );
}

function effectiveImages(
  version: EffectiveVersionRow,
  scope: AgreementScope,
): { fabricAssetId: string; styleAssetId: string } {
  if (
    version.businessId !== scope.businessId ||
    version.customerId !== scope.customerId ||
    version.orderId !== scope.orderId ||
    version.clothingItemId !== scope.clothingItemId ||
    version.state !== "APPROVED"
  ) {
    throw effectiveAgreementUnavailable();
  }
  const fabric = version.images.filter(
    (image) =>
      image.kind === "FABRIC" &&
      image.agreementVersionId === version.id &&
      image.businessId === scope.businessId &&
      image.orderId === scope.orderId &&
      image.clothingItemId === scope.clothingItemId,
  );
  const style = version.images.filter(
    (image) =>
      image.kind === "STYLE" &&
      image.agreementVersionId === version.id &&
      image.businessId === scope.businessId &&
      image.orderId === scope.orderId &&
      image.clothingItemId === scope.clothingItemId,
  );
  if (version.images.length !== 2 || fabric.length !== 1 || style.length !== 1) {
    throw effectiveAgreementUnavailable();
  }
  return {
    fabricAssetId: fabric[0].assetId,
    styleAssetId: style[0].assetId,
  };
}

function sameAgreementTerms(
  current: DraftItem,
  snapshot: { fabricAssetId: string; styleAssetId: string; measurementVersionId: string },
  effective: EffectiveVersionRow,
  effectivePictures: { fabricAssetId: string; styleAssetId: string },
): boolean {
  return (
    current.description === effective.description &&
    current.notes === effective.notes &&
    current.fabricNotes === effective.fabricNotes &&
    current.styleNotes === effective.styleNotes &&
    current.price !== null &&
    current.price.toFixed(2) === effective.price.toFixed(2) &&
    current.deliveryDate !== null &&
    formatCalendarDate(current.deliveryDate) === formatCalendarDate(effective.deliveryDate) &&
    effective.measurementVersionId === snapshot.measurementVersionId &&
    effective.measurementVersionId === current.measurementVersionId &&
    effectivePictures.fabricAssetId === snapshot.fabricAssetId &&
    effectivePictures.styleAssetId === snapshot.styleAssetId
  );
}

// Submits the current draft as an immutable replacement agreement version and
// records its append-only amendment link in the same transaction. The stored
// base is the item's effective pointer at submission, and approval later
// verifies that this base is still current under the item lock.
type AuthorizedAmendmentScope = {
  scope: AgreementScope;
  fingerprint: string;
};

export async function submitAgreementAmendment(
  database: AgreementAmendmentDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  input: unknown,
): Promise<AgreementVersion> {
  const request = parseAgreementAmendmentSubmission(input);
  const recordedByUserId = requireTailorCapability(session);
  let authorizedScope: AuthorizedAmendmentScope | null = null;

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

      const scope: AgreementScope = {
        businessId: business.id,
        customerId: order.customerId,
        orderId: order.id,
        clothingItemId: item.id,
      };
      const fingerprint = agreementAmendmentFingerprint({
        businessId: scope.businessId,
        customerId: scope.customerId,
        orderId: scope.orderId,
        clothingItemId: scope.clothingItemId,
        expectedRevision: request.expectedRevision,
        expectedFabricAssetId: request.expectedFabricAssetId,
        expectedStyleAssetId: request.expectedStyleAssetId,
        expectedEffectiveAgreementVersionId: request.expectedEffectiveAgreementVersionId,
        reason: request.reason,
        changeRequestId: request.changeRequestId,
        idempotencyKey: request.idempotencyKey,
      });
      authorizedScope = { scope, fingerprint };

      // Idempotency uses the existing per-item agreement-version key namespace
      // and is checked before current draft/effective/request eligibility.
      const existing = await transaction.agreementVersion.findUnique({
        where: {
          clothingItemId_idempotencyKey: {
            clothingItemId: scope.clothingItemId,
            idempotencyKey: request.idempotencyKey,
          },
        },
      });
      if (existing) {
        if (
          existing.businessId !== scope.businessId ||
          existing.orderId !== scope.orderId ||
          existing.customerId !== scope.customerId ||
          existing.clothingItemId !== scope.clothingItemId
        ) {
          throw new RequestError(
            409,
            "This submission request identifier was already used for a different clothing item.",
          );
        }
        if (existing.requestFingerprint !== fingerprint) {
          throw new RequestError(
            409,
            "This submission request identifier was already used for a different agreement amendment.",
          );
        }
        return existing;
      }

      const unresolved = await transaction.agreementVersion.findFirst({
        where: { clothingItemId: scope.clothingItemId, state: "SUBMITTED" },
        select: { id: true },
      });
      if (unresolved) {
        throw new RequestError(
          409,
          "This clothing item already has a submitted agreement awaiting a decision.",
        );
      }

      const current = await transaction.clothingItem.findFirst({
        where: { id: item.id, orderId: order.id },
      });
      if (!current || current.customerId !== order.customerId) {
        throw new RequestError(404, "Clothing item not found.");
      }
      if (!current.effectiveAgreementVersionId) {
        throw new RequestError(
          409,
          "An approved effective agreement is required before submitting an amendment.",
        );
      }
      if (
        current.effectiveAgreementVersionId !== request.expectedEffectiveAgreementVersionId
      ) {
        throw effectiveAgreementUnavailable();
      }

      const effective = await transaction.agreementVersion.findFirst({
        where: {
          id: current.effectiveAgreementVersionId,
          ...scopedWhere(scope),
          state: "APPROVED",
        },
        select: EFFECTIVE_VERSION_SELECT,
      });
      if (!effective || effective.id !== current.effectiveAgreementVersionId) {
        throw effectiveAgreementUnavailable();
      }
      const effectivePictures = effectiveImages(effective, scope);

      if (request.changeRequestId !== null) {
        const changeRequest = await transaction.agreementChangeRequest.findFirst({
          where: {
            id: request.changeRequestId,
            ...scopedWhere(scope),
          },
          select: { id: true, state: true },
        });
        if (!changeRequest) throw new RequestError(404, "Change request not found.");
        if (changeRequest.state !== "OPEN") {
          throw new RequestError(409, "This change request is no longer open.");
        }
        const linkedActive = await transaction.agreementAmendment.findFirst({
          where: {
            changeRequestId: request.changeRequestId,
            ...scopedWhere(scope),
            agreementVersion: { state: { in: ["SUBMITTED", "APPROVED"] } },
          },
          select: { id: true },
        });
        if (linkedActive) {
          throw new RequestError(
            409,
            "This change request already has a pending or approved amendment.",
          );
        }
      }

      // Lock current picture pointers before reading draft evidence, matching
      // the Task 11 item -> images lock order.
      await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItemImage"
        WHERE "clothingItemId" = ${current.id} AND "orderId" = ${order.id}
        ORDER BY "kind"
        FOR UPDATE
      `;
      const evidence = await readDraftEvidence(transaction, {
        businessId: scope.businessId,
        customerId: current.customerId,
        orderId: scope.orderId,
        clothingItemId: scope.clothingItemId,
        measurementVersionId: current.measurementVersionId,
      });
      const snapshot = validateSubmissionDraft(current, request, evidence);
      if (sameAgreementTerms(current, snapshot, effective, effectivePictures)) {
        throw new RequestError(
          409,
          "The proposed amendment does not change any agreement terms.",
        );
      }

      const version = await nextAgreementVersion(transaction, current.id);
      const created = await createAgreementSnapshot(transaction, {
        scope,
        version,
        current,
        snapshot,
        idempotencyKey: request.idempotencyKey,
        requestFingerprint: fingerprint,
      });

      await transaction.agreementAmendment.create({
        data: {
          businessId: scope.businessId,
          customerId: scope.customerId,
          orderId: scope.orderId,
          clothingItemId: scope.clothingItemId,
          agreementVersionId: created.id,
          baseAgreementVersionId: current.effectiveAgreementVersionId,
          changeRequestId: request.changeRequestId,
          reason: request.reason,
          recordedByUserId,
        },
      });

      return created;
    });
  } catch (error) {
    if (!hasPrismaCode(error, "P2002")) throw error;
    const scope = authorizedScope as AuthorizedAmendmentScope | null;
    if (scope === null) throw error;

    const existing = await database.agreementVersion.findUnique({
      where: {
        clothingItemId_idempotencyKey: {
          clothingItemId: scope.scope.clothingItemId,
          idempotencyKey: request.idempotencyKey,
        },
      },
    });
    if (
      existing &&
      existing.businessId === scope.scope.businessId &&
      existing.orderId === scope.scope.orderId &&
      existing.customerId === scope.scope.customerId &&
      existing.clothingItemId === scope.scope.clothingItemId
    ) {
      if (existing.requestFingerprint !== scope.fingerprint) {
        throw new RequestError(
          409,
          "This submission request identifier was already used for a different agreement amendment.",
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
