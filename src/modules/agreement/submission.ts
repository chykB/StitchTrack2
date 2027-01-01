import type {
  AgreementVersion,
  ClothingItem,
  Prisma,
  PrismaClient,
} from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { ImageKindValue } from "../image/constants.ts";
import { formatCalendarDate } from "../order/format.ts";
import {
  clothingItemDeliveryDateSchema,
  clothingItemDescriptionSchema,
  clothingItemFabricNotesSchema,
  clothingItemNotesSchema,
  clothingItemPriceSchema,
  clothingItemStyleNotesSchema,
} from "../order/validation.ts";
import type { AgreementRequirementStatus } from "./types.ts";

export type DraftDatabase = Pick<
  PrismaClient,
  "measurementVersion" | "clothingItemImage"
>;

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

export type CurrentImage = Prisma.ClothingItemImageGetPayload<{
  select: typeof IMAGE_SELECT;
}>;
type MeasurementEvidence = { id: string; _count: { entries: number } };
export type DraftItem = Pick<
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
export type DraftEvidence = {
  measurement: MeasurementEvidence | null;
  fabric: ImageEvidence;
  style: ImageEvidence;
};
export type DraftScope = {
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  measurementVersionId: string | null;
};
export type DraftExpectation = {
  expectedRevision: number;
  expectedFabricAssetId: string;
  expectedStyleAssetId: string;
};
export type SubmissionSnapshot = {
  fabricAssetId: string;
  styleAssetId: string;
  measurementVersionId: string;
};

export function hasPrismaCode(error: unknown, code: string) {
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

export async function readDraftEvidence(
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

export function draftRequirements(item: DraftItem, evidence: DraftEvidence) {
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

export function validateSubmissionDraft(
  item: DraftItem,
  expected: DraftExpectation,
  evidence: DraftEvidence,
): SubmissionSnapshot {
  if (item.revision !== expected.expectedRevision) {
    throw new RequestError(
      409,
      "This clothing item changed while you were preparing the agreement. Reload and try again.",
    );
  }
  const requirements = draftRequirements(item, evidence);
  if (
    evidence.fabric.status !== "SATISFIED" ||
    evidence.fabric.assetId !== expected.expectedFabricAssetId ||
    evidence.style.status !== "SATISFIED" ||
    evidence.style.assetId !== expected.expectedStyleAssetId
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

export async function nextAgreementVersion(
  transaction: Pick<Prisma.TransactionClient, "agreementVersion">,
  clothingItemId: string,
): Promise<number> {
  const latest = await transaction.agreementVersion.findFirst({
    where: { clothingItemId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  if (latest && latest.version >= 2147483647) {
    throw new RequestError(409, "This clothing item cannot have another agreement version.");
  }
  return (latest?.version ?? 0) + 1;
}

export type AgreementSnapshotInput = {
  scope: {
    businessId: string;
    customerId: string;
    orderId: string;
    clothingItemId: string;
  };
  version: number;
  current: DraftItem;
  snapshot: SubmissionSnapshot;
  idempotencyKey: string;
  requestFingerprint: string;
};

export async function createAgreementSnapshot(
  transaction: Pick<Prisma.TransactionClient, "agreementVersion" | "agreementVersionImage">,
  input: AgreementSnapshotInput,
): Promise<AgreementVersion> {
  const { scope, version, current, snapshot } = input;
  const created = await transaction.agreementVersion.create({
    data: {
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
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
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: input.requestFingerprint,
    },
  });

  await transaction.agreementVersionImage.createMany({
    data: [
      {
        agreementVersionId: created.id,
        businessId: scope.businessId,
        orderId: scope.orderId,
        clothingItemId: scope.clothingItemId,
        kind: "FABRIC",
        assetId: snapshot.fabricAssetId,
      },
      {
        agreementVersionId: created.id,
        businessId: scope.businessId,
        orderId: scope.orderId,
        clothingItemId: scope.clothingItemId,
        kind: "STYLE",
        assetId: snapshot.styleAssetId,
      },
    ],
  });

  return created;
}
