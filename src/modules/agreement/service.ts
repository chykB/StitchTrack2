import { createHash } from "node:crypto";
import type {
  AgreementVersion,
  ClothingItem,
  Prisma,
  PrismaClient,
} from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import type { ImageKindValue } from "../image/constants.ts";
import { requireOrderItem } from "../order/authorization.ts";
import { formatCalendarDate } from "../order/format.ts";
import {
  clothingItemDeliveryDateSchema,
  clothingItemDescriptionSchema,
  clothingItemFabricNotesSchema,
  clothingItemNotesSchema,
  clothingItemPriceSchema,
  clothingItemStyleNotesSchema,
} from "../order/validation.ts";
import type {
  AgreementDraftReadiness,
  AgreementRequirementStatus,
} from "./types.ts";
import {
  parseAgreementSubmissionRequest,
  type AgreementSubmissionRequest,
} from "./validation.ts";

export {
  getClientAgreementVersion,
  getClientRelationshipAgreementVersion,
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

type ReadinessDatabase = Pick<
  PrismaClient,
  "business" | "order" | "clothingItem" | "measurementVersion" | "clothingItemImage"
>;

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

type DraftDatabase = Pick<PrismaClient, "measurementVersion" | "clothingItemImage">;

const IMAGE_SELECT = {
  businessId: true,
  orderId: true,
  clothingItemId: true,
  kind: true,
  assetId: true,
  asset: {
    select: {
      id: true,
      businessId: true,
      orderId: true,
      clothingItemId: true,
      kind: true,
    },
  },
} as const;

type CurrentImage = Prisma.ClothingItemImageGetPayload<{ select: typeof IMAGE_SELECT }>;
type MeasurementEvidence = { id: string; _count: { entries: number } };
type DraftItem = Pick<
  ClothingItem,
  | "id"
  | "orderId"
  | "customerId"
  | "description"
  | "notes"
  | "fabricNotes"
  | "styleNotes"
  | "price"
  | "deliveryDate"
  | "measurementVersionId"
  | "revision"
>;
type ImageEvidence = { status: AgreementRequirementStatus; assetId: string | null };
type DraftEvidence = {
  measurement: MeasurementEvidence | null;
  fabric: ImageEvidence;
  style: ImageEvidence;
};
type DraftScope = {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  measurementVersionId: string | null;
};

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function descriptionStatus(description: string): AgreementRequirementStatus {
  return clothingItemDescriptionSchema.safeParse(description).success ? "SATISFIED" : "INVALID";
}

function measurementStatus(
  pointer: string | null,
  found: MeasurementEvidence | null,
): AgreementRequirementStatus {
  if (pointer === null) return "MISSING";
  return found !== null && found.id === pointer && found._count.entries > 0
    ? "SATISFIED"
    : "INVALID";
}

function priceStatus(price: Prisma.Decimal | null): AgreementRequirementStatus {
  if (price === null) return "MISSING";
  return clothingItemPriceSchema.safeParse(price.toFixed(2)).success ? "SATISFIED" : "INVALID";
}

function deliveryDateStatus(deliveryDate: Date | null): AgreementRequirementStatus {
  if (deliveryDate === null) return "MISSING";
  if (Number.isNaN(deliveryDate.getTime())) return "INVALID";
  return clothingItemDeliveryDateSchema.safeParse(formatCalendarDate(deliveryDate)).success
    ? "SATISFIED"
    : "INVALID";
}

// Only a current ClothingItemImage row with an asset that matches the same
// business, order, clothing item and kind proves a committed picture. Upload
// operations in pending, failed or otherwise incomplete states never create a
// current pointer or an ImageAsset, so they cannot satisfy this check.
function imageReadiness(
  pointer: CurrentImage | null,
  scope: {
    businessId: string;
    orderId: string;
    clothingItemId: string;
    kind: ImageKindValue;
  },
): ImageEvidence {
  if (pointer === null) return { status: "MISSING", assetId: null };
  const matches =
    pointer.businessId === scope.businessId &&
    pointer.orderId === scope.orderId &&
    pointer.clothingItemId === scope.clothingItemId &&
    pointer.kind === scope.kind &&
    pointer.assetId === pointer.asset.id &&
    pointer.asset.businessId === scope.businessId &&
    pointer.asset.orderId === scope.orderId &&
    pointer.asset.clothingItemId === scope.clothingItemId &&
    pointer.asset.kind === scope.kind;
  return matches
    ? { status: "SATISFIED", assetId: pointer.assetId }
    : { status: "INVALID", assetId: null };
}

async function readDraftEvidence(
  database: DraftDatabase,
  scope: DraftScope,
): Promise<DraftEvidence> {
  const [measurement, fabricPointer, stylePointer] = await Promise.all([
    scope.measurementVersionId === null
      ? Promise.resolve(null)
      : database.measurementVersion.findFirst({
          where: {
            id: scope.measurementVersionId,
            customerId: scope.customerId,
            businessId: scope.businessId,
          },
          select: { id: true, _count: { select: { entries: true } } },
        }),
    database.clothingItemImage.findUnique({
      where: { clothingItemId_kind: { clothingItemId: scope.clothingItemId, kind: "FABRIC" } },
      select: IMAGE_SELECT,
    }),
    database.clothingItemImage.findUnique({
      where: { clothingItemId_kind: { clothingItemId: scope.clothingItemId, kind: "STYLE" } },
      select: IMAGE_SELECT,
    }),
  ]);
  return {
    measurement,
    fabric: imageReadiness(fabricPointer, {
      businessId: scope.businessId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      kind: "FABRIC",
    }),
    style: imageReadiness(stylePointer, {
      businessId: scope.businessId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      kind: "STYLE",
    }),
  };
}

function draftRequirements(item: DraftItem, evidence: DraftEvidence) {
  return {
    description: descriptionStatus(item.description),
    measurementVersion: measurementStatus(item.measurementVersionId, evidence.measurement),
    fabricImage: evidence.fabric.status,
    styleImage: evidence.style.status,
    price: priceStatus(item.price),
    deliveryDate: deliveryDateStatus(item.deliveryDate),
  };
}

function draftNotesValid(item: DraftItem) {
  return (
    clothingItemNotesSchema.safeParse(item.notes).success &&
    clothingItemFabricNotesSchema.safeParse(item.fabricNotes).success &&
    clothingItemStyleNotesSchema.safeParse(item.styleNotes).success
  );
}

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
  const evidence = await readDraftEvidence(database, {
    businessId: business.id,
    customerId: item.customerId,
    orderId: order.id,
    clothingItemId: item.id,
    measurementVersionId: item.measurementVersionId,
  });
  const requirements = draftRequirements(item, evidence);

  return {
    orderId: order.id,
    clothingItemId: item.id,
    revision: item.revision,
    ready: Object.values(requirements).every((status) => status === "SATISFIED"),
    fabricAssetId: evidence.fabric.assetId,
    styleAssetId: evidence.style.assetId,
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

type SubmissionSnapshot = {
  fabricAssetId: string;
  styleAssetId: string;
  measurementVersionId: string;
};

function validateSubmissionDraft(
  item: DraftItem,
  request: AgreementSubmissionRequest,
  evidence: DraftEvidence,
): SubmissionSnapshot {
  if (item.revision !== request.expectedRevision) {
    throw new RequestError(
      409,
      "This clothing item changed while you were preparing the agreement. Reload and try again.",
    );
  }
  const requirements = draftRequirements(item, evidence);
  if (
    evidence.fabric.status !== "SATISFIED" ||
    evidence.fabric.assetId !== request.expectedFabricAssetId ||
    evidence.style.status !== "SATISFIED" ||
    evidence.style.assetId !== request.expectedStyleAssetId
  ) {
    throw new RequestError(
      409,
      "The clothing item pictures changed or are not both ready for submission. Reload the clothing item and try again.",
    );
  }
  if (
    requirements.description !== "SATISFIED" ||
    requirements.measurementVersion !== "SATISFIED" ||
    requirements.price !== "SATISFIED" ||
    requirements.deliveryDate !== "SATISFIED"
  ) {
    throw new RequestError(
      409,
      "Complete a valid description, measurement version with at least one entry, price and delivery date before submitting the agreement.",
    );
  }
  if (!draftNotesValid(item)) {
    throw new RequestError(409, "Check the clothing item notes before submitting the agreement.");
  }
  if (
    item.measurementVersionId === null ||
    evidence.fabric.assetId === null ||
    evidence.style.assetId === null
  ) {
    throw new RequestError(
      409,
      "Complete the required agreement details before submitting the agreement.",
    );
  }
  return {
    fabricAssetId: evidence.fabric.assetId,
    styleAssetId: evidence.style.assetId,
    measurementVersionId: item.measurementVersionId,
  };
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

      const latest = await transaction.agreementVersion.findFirst({
        where: { clothingItemId: current.id },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      if (latest && latest.version >= 2147483647) {
        throw new RequestError(409, "This clothing item cannot have another agreement version.");
      }
      const version = (latest?.version ?? 0) + 1;

      const created = await transaction.agreementVersion.create({
        data: {
          businessId: business.id,
          customerId: current.customerId,
          orderId: order.id,
          clothingItemId: current.id,
          version,
          state: "SUBMITTED",
          description: current.description,
          notes: current.notes,
          fabricNotes: current.fabricNotes,
          styleNotes: current.styleNotes,
          price: current.price!,
          deliveryDate: current.deliveryDate!,
          measurementVersionId: snapshot.measurementVersionId,
          sourceRevision: current.revision,
          idempotencyKey: request.idempotencyKey,
          requestFingerprint: fingerprint,
        },
      });

      await transaction.agreementVersionImage.createMany({
        data: [
          {
            agreementVersionId: created.id,
            businessId: business.id,
            orderId: order.id,
            clothingItemId: current.id,
            kind: "FABRIC",
            assetId: snapshot.fabricAssetId,
          },
          {
            agreementVersionId: created.id,
            businessId: business.id,
            orderId: order.id,
            clothingItemId: current.id,
            kind: "STYLE",
            assetId: snapshot.styleAssetId,
          },
        ],
      });

      return created;
    });
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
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
