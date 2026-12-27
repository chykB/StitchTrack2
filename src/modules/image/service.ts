import { randomUUID } from "node:crypto";
import {
  type ImageAsset,
  type ImageUploadOperation,
  type PrismaClient,
} from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireOrderItem } from "../order/authorization.ts";
import {
  IMAGE_CONTENT_TYPES,
  IMAGE_FAILURE_CODES,
  IMAGE_KINDS,
  IMAGE_UPLOAD_LEASE_MS,
  IMAGE_UPLOAD_TOTAL_TIMEOUT_MS,
  IMAGE_UNCERTAIN_RECHECK_MS,
  TERMINAL_IMAGE_UPLOAD_STATES,
  type ImageFormatValue,
  type ImageKindValue,
  type ImageUploadStateValue,
} from "./constants.ts";
import { DEADLINE_EXCEEDED, withDeadline } from "./deadline.ts";
import {
  imageProviderPublicId,
  type ImageStorageEnvironment,
} from "./config.ts";
import { uploadFingerprint } from "./fingerprint.ts";
import type { ImageUploadForm } from "./multipart.ts";
import {
  processUploadedImage,
  regeneratePreview,
  sha256,
  type ProcessedFile,
  type ProcessedUpload,
} from "./processing.ts";
import type { ImageProvider, ProviderAsset, ProviderUploadInput } from "./provider-types.ts";
import type {
  ImageAssetProfile,
  ImageFileProfile,
  ImageOperationProfile,
  ItemImageState,
} from "./types.ts";

type Database = Pick<
  PrismaClient,
  | "business"
  | "order"
  | "clothingItem"
  | "imageAsset"
  | "clothingItemImage"
  | "imageUploadOperation"
  | "$transaction"
>;

export type ImageStorage = {
  provider: ImageProvider;
  environment: ImageStorageEnvironment;
};

export type ImageVariant = "original" | "preview";

export type ItemImageBytes = {
  bytes: Uint8Array;
  contentType: string;
  filename: string;
};

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function formatValue(value: string): ImageFormatValue {
  if (value === "jpeg" || value === "png" || value === "webp") return value;
  throw new RequestError(503, "A stored picture has an unsupported format.");
}

export function imageFileProfile(
  format: string,
  width: number,
  height: number,
  bytes: number,
): ImageFileProfile {
  return { format: formatValue(format), width, height, bytes };
}

// Provider identities, versions, signatures and URLs never leave the server.
export function imageAssetProfile(asset: ImageAsset): ImageAssetProfile {
  return {
    assetId: asset.id,
    kind: asset.kind,
    createdAt: asset.createdAt.toISOString(),
    original: imageFileProfile(
      asset.originalFormat,
      asset.originalWidth,
      asset.originalHeight,
      asset.originalBytes,
    ),
    preview: imageFileProfile(
      asset.previewFormat,
      asset.previewWidth,
      asset.previewHeight,
      asset.previewBytes,
    ),
  };
}

export function imageOperationProfile(operation: ImageUploadOperation): ImageOperationProfile {
  return {
    id: operation.id,
    kind: operation.kind,
    state: operation.state,
    attemptCount: operation.attemptCount,
    nextCheckAt: operation.nextCheckAt ? operation.nextCheckAt.toISOString() : null,
    resultAssetId: operation.resultAssetId,
    failureCode: operation.failureCode,
    createdAt: operation.createdAt.toISOString(),
    updatedAt: operation.updatedAt.toISOString(),
  };
}

function operationProfiles(operations: ImageUploadOperation[]) {
  return operations.map(imageOperationProfile);
}

function isTerminal(state: ImageUploadStateValue) {
  return TERMINAL_IMAGE_UPLOAD_STATES.has(state);
}

async function requireUploadScope(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
) {
  const { business, order, item } = await requireOrderItem(database, session, orderId, itemId);
  return { business, order, item };
}

async function scopedOperation(
  database: Database,
  businessId: string,
  orderId: string,
  itemId: string,
  operationId: string,
) {
  const operation = await database.imageUploadOperation.findFirst({
    where: {
      id: operationId,
      businessId,
      orderId,
      clothingItemId: itemId,
    },
  });
  if (!operation) throw new RequestError(404, "Picture upload not found.");
  return operation;
}

// Current pointers and in-flight operations for one clothing item. Terminal
// failures are included so the interface can explain what happened, but no
// provider identity or signed URL is exposed.
export async function itemImageState(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
): Promise<ItemImageState> {
  const { business, order, item } = await requireUploadScope(database, session, orderId, itemId);
  const [pointers, operations] = await Promise.all([
    database.clothingItemImage.findMany({
      where: { businessId: business.id, orderId: order.id, clothingItemId: item.id },
      include: { asset: true },
      orderBy: { kind: "asc" },
    }),
    database.imageUploadOperation.findMany({
      where: { businessId: business.id, orderId: order.id, clothingItemId: item.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20,
    }),
  ]);
  return {
    images: pointers.map((pointer) => imageAssetProfile(pointer.asset)),
    operations: operationProfiles(operations),
  };
}

export async function getItemImageOperation(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  operationId: string,
): Promise<ImageOperationProfile> {
  const { business, order, item } = await requireUploadScope(database, session, orderId, itemId);
  const operation = await scopedOperation(database, business.id, order.id, item.id, operationId);
  return imageOperationProfile(operation);
}

async function requireCurrentAsset(
  database: Database,
  itemId: string,
  kind: ImageKindValue,
  expectedAssetId: string | null,
) {
  const pointer = await database.clothingItemImage.findUnique({
    where: { clothingItemId_kind: { clothingItemId: itemId, kind } },
    select: { assetId: true },
  });
  if ((pointer?.assetId ?? null) !== expectedAssetId) {
    throw new RequestError(
      409,
      "This picture changed since the page was loaded. Reload the clothing item and try again.",
    );
  }
}

async function claimOperation(
  database: Database,
  operationId: string,
  owner: string,
  state: "UPLOADING" | "RECONCILING",
): Promise<ImageUploadOperation | null> {
  const now = new Date();
  const claimed = await database.imageUploadOperation.updateMany({
    where: {
      id: operationId,
      state: { in: ["PENDING", "UPLOADING", "RECONCILING", "UNCERTAIN"] },
      AND: [
        { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] },
        {
          OR: [
            { state: { not: "UNCERTAIN" } },
            { nextCheckAt: null },
            { nextCheckAt: { lte: now } },
          ],
        },
      ],
    },
    data: {
      state,
      leaseOwner: owner,
      leaseExpiresAt: new Date(now.getTime() + IMAGE_UPLOAD_LEASE_MS),
      nextCheckAt: null,
      attemptCount: { increment: 1 },
    },
  });
  if (claimed.count === 0) return null;
  return database.imageUploadOperation.findUnique({ where: { id: operationId } });
}

async function settleOperation(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
  data: {
    state: "UNCERTAIN" | "FAILED";
    failureCode: string | null;
    nextCheckAt: Date | null;
  },
) {
  await database.imageUploadOperation.updateMany({
    where: {
      id: operationId,
      leaseOwner: owner,
      attemptCount,
      state: { in: ["UPLOADING", "RECONCILING"] },
    },
    data: {
      state: data.state,
      failureCode: data.failureCode,
      nextCheckAt: data.nextCheckAt,
      leaseOwner: null,
      leaseExpiresAt: null,
    },
  });
}

async function recordProviderIdentities(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
  state: "UPLOADING" | "RECONCILING",
  data: {
    originalProviderAssetId?: string | null;
    originalProviderVersion?: number;
    previewProviderAssetId?: string | null;
    previewProviderVersion?: number;
  },
) {
  const updated = await database.imageUploadOperation.updateMany({
    where: { id: operationId, leaseOwner: owner, attemptCount, state },
    data,
  });
  return updated.count === 1;
}

type VerifiedUpload =
  | { status: "confirmed"; asset: ProviderAsset }
  | { status: "rejected" }
  | { status: "conflict" }
  | { status: "uncertain" };

function matchesMetadata(asset: ProviderAsset, file: ProcessedFile, publicId: string) {
  return (
    asset.publicId === publicId &&
    asset.format === file.format &&
    asset.width === file.width &&
    asset.height === file.height &&
    asset.bytes === file.bytes.length &&
    asset.resourceType === "image" &&
    asset.deliveryType === "authenticated" &&
    Number.isInteger(asset.version) &&
    asset.version > 0
  );
}

async function uploadAndVerify(
  provider: ImageProvider,
  publicId: string,
  file: ProcessedFile,
): Promise<VerifiedUpload> {
  const input: ProviderUploadInput = {
    publicId,
    bytes: file.bytes,
    format: file.format,
    contentType: file.contentType,
    width: file.width,
    height: file.height,
  };

  const result = await provider.upload(input);
  if (result.status === "uploaded") {
    return matchesMetadata(result.asset, file, publicId)
      ? { status: "confirmed", asset: result.asset }
      : { status: "conflict" };
  }
  if (result.status === "rejected") return { status: "rejected" };

  // "exists" and "uncertain" both require an exact provider read-back. A single
  // not-found is never treated as proof that nothing was stored.
  const inspection = await provider.inspect(publicId);
  if (inspection.status === "found") {
    return matchesMetadata(inspection.asset, file, publicId)
      ? { status: "confirmed", asset: inspection.asset }
      : { status: "conflict" };
  }
  return { status: "uncertain" };
}

// The immutable asset row, the current pointer and the terminal operation state
// are committed together under the item row lock. Provider calls never run in
// this transaction.
async function finalizeOperation(
  database: Database,
  operationId: string,
): Promise<ImageUploadOperation> {
  const operation = await database.imageUploadOperation.findUnique({ where: { id: operationId } });
  if (!operation) throw new RequestError(404, "Picture upload not found.");
  if (isTerminal(operation.state)) return operation;
  if (operation.state !== "UPLOADED") {
    throw new RequestError(409, "This picture upload is not ready to confirm.");
  }
  if (
    operation.originalProviderVersion === null ||
    operation.previewProviderVersion === null
  ) {
    throw new RequestError(409, "This picture upload is missing provider confirmation.");
  }

  try {
    return await database.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "ClothingItem"
        WHERE "id" = ${operation.clothingItemId} AND "orderId" = ${operation.orderId}
        FOR UPDATE
      `;
      if (locked.length === 0) throw new RequestError(404, "Clothing item not found.");

      const current = await transaction.imageUploadOperation.findUnique({
        where: { id: operation.id },
      });
      if (!current || current.state !== "UPLOADED") {
        // Another attempt or reconciliation already finalized this operation.
        return current ?? operation;
      }

      const pointer = await transaction.clothingItemImage.findUnique({
        where: {
          clothingItemId_kind: {
            clothingItemId: current.clothingItemId,
            kind: current.kind,
          },
        },
      });
      const expectedAssetId = current.expectedAssetId ?? null;
      const currentAssetId = pointer?.assetId ?? null;

      const asset = await transaction.imageAsset.create({
        data: {
          businessId: current.businessId,
          orderId: current.orderId,
          clothingItemId: current.clothingItemId,
          kind: current.kind,
          providerEnvironment: current.providerEnvironment,
          originalProviderPublicId: current.originalProviderPublicId,
          originalProviderAssetId: current.originalProviderAssetId,
          originalProviderVersion: current.originalProviderVersion!,
          originalFormat: current.originalFormat,
          originalWidth: current.originalWidth,
          originalHeight: current.originalHeight,
          originalBytes: current.originalBytes,
          originalSha256: current.originalSha256,
          previewProviderPublicId: current.previewProviderPublicId,
          previewProviderAssetId: current.previewProviderAssetId,
          previewProviderVersion: current.previewProviderVersion!,
          previewFormat: current.previewFormat,
          previewWidth: current.previewWidth,
          previewHeight: current.previewHeight,
          previewBytes: current.previewBytes,
          previewSha256: current.previewSha256,
        },
      });

      if (expectedAssetId === currentAssetId) {
        if (pointer) {
          await transaction.clothingItemImage.update({
            where: { id: pointer.id },
            data: { assetId: asset.id },
          });
        } else {
          await transaction.clothingItemImage.create({
            data: {
              businessId: current.businessId,
              orderId: current.orderId,
              clothingItemId: current.clothingItemId,
              kind: current.kind,
              assetId: asset.id,
            },
          });
        }
        return transaction.imageUploadOperation.update({
          where: { id: current.id },
          data: {
            state: "ATTACHED",
            resultAssetId: asset.id,
            attachedAt: new Date(),
            failureCode: null,
            nextCheckAt: null,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
      }

      // A concurrent replacement already changed the pointer. The losing
      // replacement keeps its immutable asset but never overwrites the winner.
      return transaction.imageUploadOperation.update({
        where: { id: current.id },
        data: {
          state: "SUPERSEDED",
          resultAssetId: asset.id,
          supersededAt: new Date(),
          failureCode: null,
          nextCheckAt: null,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
    });
  } catch (error) {
    if (hasCode(error, "P2002")) {
      throw new RequestError(
        409,
        "A picture with the same provider identity already exists. The upload was not confirmed.",
      );
    }
    throw error;
  }
}

async function settleForUploadFailure(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
  outcome: Exclude<VerifiedUpload, { status: "confirmed" }>,
) {
  if (outcome.status === "rejected") {
    // A provider rejection is the only definitive failure that establishes the
    // asset was not stored.
    await settleOperation(database, operationId, owner, attemptCount, {
      state: "FAILED",
      failureCode: IMAGE_FAILURE_CODES.providerRejected,
      nextCheckAt: null,
    });
  } else if (outcome.status === "conflict") {
    // A malformed or inconsistent success may still have stored provider
    // assets, so it remains an unresolved conflict rather than a failure.
    await settleOperation(database, operationId, owner, attemptCount, {
      state: "UNCERTAIN",
      failureCode: IMAGE_FAILURE_CODES.providerConflict,
      nextCheckAt: new Date(Date.now() + IMAGE_UNCERTAIN_RECHECK_MS),
    });
  } else {
    await settleOperation(database, operationId, owner, attemptCount, {
      state: "UNCERTAIN",
      failureCode: IMAGE_FAILURE_CODES.providerUncertain,
      nextCheckAt: new Date(Date.now() + IMAGE_UNCERTAIN_RECHECK_MS),
    });
  }
}

async function executeUpload(
  database: Database,
  provider: ImageProvider,
  operation: ImageUploadOperation,
  processed: ProcessedUpload,
  owner: string,
): Promise<ImageUploadOperation> {
  const attemptCount = operation.attemptCount;
  const originalPublicId = operation.originalProviderPublicId;
  const previewPublicId = operation.previewProviderPublicId;

  const original = await uploadAndVerify(provider, originalPublicId, processed.original);
  if (original.status !== "confirmed") {
    await settleForUploadFailure(database, operation.id, owner, attemptCount, original);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  const originalRecorded = await recordProviderIdentities(
    database,
    operation.id,
    owner,
    attemptCount,
    "UPLOADING",
    {
      originalProviderAssetId: original.asset.assetId,
      originalProviderVersion: original.asset.version,
    },
  );
  if (!originalRecorded) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const preview = await uploadAndVerify(provider, previewPublicId, processed.preview);
  if (preview.status !== "confirmed") {
    await settleForUploadFailure(database, operation.id, owner, attemptCount, preview);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  const previewRecorded = await recordProviderIdentities(
    database,
    operation.id,
    owner,
    attemptCount,
    "UPLOADING",
    {
      previewProviderAssetId: preview.asset.assetId,
      previewProviderVersion: preview.asset.version,
    },
  );
  if (!previewRecorded) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const confirmed = await database.imageUploadOperation.updateMany({
    where: {
      id: operation.id,
      leaseOwner: owner,
      attemptCount,
      state: "UPLOADING",
    },
    data: { state: "UPLOADED", failureCode: null, nextCheckAt: null },
  });
  if (confirmed.count === 0) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  return finalizeOperation(database, operation.id);
}

function storedIdentityMatches(
  asset: ProviderAsset,
  storedAssetId: string | null,
  storedVersion: number | null,
) {
  // A previously confirmed asset ID must never be replaced, cleared or
  // reinterpreted by a later provider response.
  if (storedAssetId !== null) {
    if (asset.assetId === null || asset.assetId !== storedAssetId) return false;
  }
  if (storedVersion !== null && asset.version !== storedVersion) return false;
  return true;
}

function storedOriginalMatches(operation: ImageUploadOperation, asset: ProviderAsset) {
  return (
    asset.publicId === operation.originalProviderPublicId &&
    asset.format === operation.originalFormat &&
    asset.width === operation.originalWidth &&
    asset.height === operation.originalHeight &&
    asset.bytes === operation.originalBytes &&
    asset.resourceType === "image" &&
    asset.deliveryType === "authenticated" &&
    storedIdentityMatches(
      asset,
      operation.originalProviderAssetId,
      operation.originalProviderVersion,
    )
  );
}

function storedPreviewMatches(operation: ImageUploadOperation, asset: ProviderAsset) {
  return (
    asset.publicId === operation.previewProviderPublicId &&
    asset.format === operation.previewFormat &&
    asset.width === operation.previewWidth &&
    asset.height === operation.previewHeight &&
    asset.bytes === operation.previewBytes &&
    asset.resourceType === "image" &&
    asset.deliveryType === "authenticated" &&
    storedIdentityMatches(
      asset,
      operation.previewProviderAssetId,
      operation.previewProviderVersion,
    )
  );
}

async function settleUncertain(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
) {
  await settleOperation(database, operationId, owner, attemptCount, {
    state: "UNCERTAIN",
    failureCode: IMAGE_FAILURE_CODES.providerUncertain,
    nextCheckAt: new Date(Date.now() + IMAGE_UNCERTAIN_RECHECK_MS),
  });
}

// The total provider budget stays within the claim lease. Local cancellation
// cannot prove that a provider operation failed, so a timeout settles the
// operation as uncertain and leaves reconciliation to a later eligible attempt.
async function executeWithinBudget(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
  work: Promise<ImageUploadOperation>,
): Promise<ImageUploadOperation> {
  const result = await withDeadline(work, IMAGE_UPLOAD_TOTAL_TIMEOUT_MS);
  if (result === DEADLINE_EXCEEDED) {
    await settleUncertain(database, operationId, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operationId } });
  }
  return result;
}

async function settleConflict(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
) {
  // An identity or integrity conflict means the provider holds something that
  // cannot be accepted, not that nothing was stored. Keep it unresolved.
  await settleOperation(database, operationId, owner, attemptCount, {
    state: "UNCERTAIN",
    failureCode: IMAGE_FAILURE_CODES.providerConflict,
    nextCheckAt: new Date(Date.now() + IMAGE_UNCERTAIN_RECHECK_MS),
  });
}

async function verifyStoredBytes(
  provider: ImageProvider,
  publicId: string,
  format: ImageFormatValue,
  expectedBytes: number,
  expectedSha256: string,
): Promise<"verified" | "missing" | "mismatch"> {
  const contentType = IMAGE_CONTENT_TYPES[format];
  const downloaded = await provider.download({
    publicId,
    format,
    expectedBytes,
    expectedSha256,
    expectedContentType: contentType,
  });
  if (downloaded.status === "not_found") return "missing";
  if (downloaded.status !== "found") return "mismatch";
  if (
    downloaded.bytes.length !== expectedBytes ||
    downloaded.contentType !== contentType ||
    sha256(downloaded.bytes) !== expectedSha256
  ) {
    return "mismatch";
  }
  return "verified";
}

// Reconciliation only trusts exact stored provider identities and verifies the
// actual stored bytes before confirming. A missing preview is rebuilt from the
// verified normalized original; the browser's bytes are never reused.
async function reconcileClaimed(
  database: Database,
  provider: ImageProvider,
  operation: ImageUploadOperation,
  owner: string,
): Promise<ImageUploadOperation> {
  const attemptCount = operation.attemptCount;
  const originalFormat = formatValue(operation.originalFormat);

  const originalInspection = await provider.inspect(operation.originalProviderPublicId);
  if (originalInspection.status === "error" || originalInspection.status === "not_found") {
    await settleUncertain(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  if (!storedOriginalMatches(operation, originalInspection.asset)) {
    await settleConflict(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const originalIntegrity = await verifyStoredBytes(
    provider,
    operation.originalProviderPublicId,
    originalFormat,
    operation.originalBytes,
    operation.originalSha256,
  );
  if (originalIntegrity === "missing") {
    await settleUncertain(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  if (originalIntegrity === "mismatch") {
    await settleConflict(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const originalRecorded = await recordProviderIdentities(
    database,
    operation.id,
    owner,
    attemptCount,
    "RECONCILING",
    {
      originalProviderAssetId: originalInspection.asset.assetId,
      originalProviderVersion: originalInspection.asset.version,
    },
  );
  if (!originalRecorded) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const previewInspection = await provider.inspect(operation.previewProviderPublicId);
  if (previewInspection.status === "error") {
    await settleUncertain(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  if (previewInspection.status === "found") {
    if (!storedPreviewMatches(operation, previewInspection.asset)) {
      await settleConflict(database, operation.id, owner, attemptCount);
      return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
    }
    const previewIntegrity = await verifyStoredBytes(
      provider,
      operation.previewProviderPublicId,
      formatValue(operation.previewFormat),
      operation.previewBytes,
      operation.previewSha256,
    );
    if (previewIntegrity === "missing") {
      await settleUncertain(database, operation.id, owner, attemptCount);
      return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
    }
    if (previewIntegrity === "mismatch") {
      await settleConflict(database, operation.id, owner, attemptCount);
      return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
    }
    const previewRecorded = await recordProviderIdentities(
      database,
      operation.id,
      owner,
      attemptCount,
      "RECONCILING",
      {
        previewProviderAssetId: previewInspection.asset.assetId,
        previewProviderVersion: previewInspection.asset.version,
      },
    );
    if (!previewRecorded) {
      return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
    }
    return confirmReconciled(database, operation.id, owner, attemptCount);
  }

  // The original is verified but the preview is missing. Regenerate from the
  // exact stored original bytes and upload the deterministic preview identity.
  const downloaded = await provider.download({
    publicId: operation.originalProviderPublicId,
    format: originalFormat,
    expectedBytes: operation.originalBytes,
    expectedSha256: operation.originalSha256,
    expectedContentType: IMAGE_CONTENT_TYPES[originalFormat],
  });
  if (downloaded.status !== "found") {
    await settleUncertain(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  let regenerated: ProcessedFile;
  try {
    regenerated = await regeneratePreview(downloaded.bytes);
  } catch {
    await settleUncertain(database, operation.id, owner, attemptCount);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  // Record the exact preview bytes that will be uploaded so a later retry can
  // verify the provider identity rather than assuming the original preview.
  const regeneratedRecorded = await database.imageUploadOperation.updateMany({
    where: {
      id: operation.id,
      leaseOwner: owner,
      attemptCount,
      state: "RECONCILING",
    },
    data: {
      previewFormat: regenerated.format,
      previewWidth: regenerated.width,
      previewHeight: regenerated.height,
      previewBytes: regenerated.bytes.length,
      previewSha256: regenerated.sha256,
    },
  });
  if (regeneratedRecorded.count === 0) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }

  const uploaded = await uploadAndVerify(provider, operation.previewProviderPublicId, regenerated);
  if (uploaded.status !== "confirmed") {
    await settleForUploadFailure(database, operation.id, owner, attemptCount, uploaded);
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  const previewRecorded = await recordProviderIdentities(
    database,
    operation.id,
    owner,
    attemptCount,
    "RECONCILING",
    {
      previewProviderAssetId: uploaded.asset.assetId,
      previewProviderVersion: uploaded.asset.version,
    },
  );
  if (!previewRecorded) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } });
  }
  return confirmReconciled(database, operation.id, owner, attemptCount);
}

async function confirmReconciled(
  database: Database,
  operationId: string,
  owner: string,
  attemptCount: number,
) {
  const confirmed = await database.imageUploadOperation.updateMany({
    where: { id: operationId, leaseOwner: owner, attemptCount, state: "RECONCILING" },
    data: { state: "UPLOADED", failureCode: null, nextCheckAt: null },
  });
  if (confirmed.count === 0) {
    return database.imageUploadOperation.findUniqueOrThrow({ where: { id: operationId } });
  }
  return finalizeOperation(database, operationId);
}

async function resumeOperation(
  database: Database,
  storage: ImageStorage,
  existing: ImageUploadOperation,
  fingerprint: string,
): Promise<ImageOperationProfile> {
  if (existing.fingerprint !== fingerprint) {
    throw new RequestError(
      409,
      "This upload request identifier was already used for a different picture or clothing item.",
    );
  }
  if (existing.providerEnvironment !== storage.provider.environment) {
    throw new RequestError(503, "Picture storage is not available for this upload.");
  }
  if (isTerminal(existing.state)) return imageOperationProfile(existing);
  if (existing.state === "UPLOADED") {
    return imageOperationProfile(await finalizeOperation(database, existing.id));
  }

  const owner = randomUUID();
  const claimed = await claimOperation(database, existing.id, owner, "RECONCILING");
  if (!claimed) {
    return imageOperationProfile(
      await database.imageUploadOperation.findUniqueOrThrow({ where: { id: existing.id } }),
    );
  }
  try {
    return imageOperationProfile(
      await executeWithinBudget(
        database,
        existing.id,
        owner,
        claimed.attemptCount,
        reconcileClaimed(database, storage.provider, claimed, owner),
      ),
    );
  } catch (error) {
    await settleUncertain(database, existing.id, owner, claimed.attemptCount);
    throw error;
  }
}

export async function uploadItemImage(
  database: Database,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  form: ImageUploadForm,
): Promise<ImageOperationProfile> {
  const { business, order, item } = await requireUploadScope(database, session, orderId, itemId);
  const rawSha256 = sha256(form.bytes);
  const fingerprint = uploadFingerprint({
    businessId: business.id,
    orderId: order.id,
    clothingItemId: item.id,
    kind: form.kind,
    expectedAssetId: form.expectedAssetId,
    rawSha256,
  });

  const existing = await database.imageUploadOperation.findUnique({
    where: {
      businessId_providerEnvironment_idempotencyKey: {
        businessId: business.id,
        providerEnvironment: storage.provider.environment,
        idempotencyKey: form.idempotencyKey,
      },
    },
  });
  if (existing) return resumeOperation(database, storage, existing, fingerprint);

  // The expected pointer is checked before expensive processing. Finalization
  // checks it again under the item row lock.
  await requireCurrentAsset(database, item.id, form.kind, form.expectedAssetId);

  const processed = await processUploadedImage(form.bytes, form.declaredContentType, form.filename);
  if (processed.rawSha256 !== rawSha256) {
    throw new RequestError(400, "The uploaded picture could not be verified.");
  }

  const operationId = randomUUID();
  const originalProviderPublicId = imageProviderPublicId(
    storage.environment,
    operationId,
    form.kind,
    "original",
  );
  const previewProviderPublicId = imageProviderPublicId(
    storage.environment,
    operationId,
    form.kind,
    "preview",
  );

  try {
    await database.imageUploadOperation.create({
      data: {
        id: operationId,
        businessId: business.id,
        orderId: order.id,
        clothingItemId: item.id,
        kind: form.kind,
        providerEnvironment: storage.provider.environment,
        idempotencyKey: form.idempotencyKey,
        fingerprint,
        expectedAssetId: form.expectedAssetId,
        state: "PENDING",
        rawSha256,
        originalProviderPublicId,
        previewProviderPublicId,
        originalFormat: processed.original.format,
        originalWidth: processed.original.width,
        originalHeight: processed.original.height,
        originalBytes: processed.original.bytes.length,
        originalSha256: processed.original.sha256,
        previewFormat: processed.preview.format,
        previewWidth: processed.preview.width,
        previewHeight: processed.preview.height,
        previewBytes: processed.preview.bytes.length,
        previewSha256: processed.preview.sha256,
      },
    });
  } catch (error) {
    if (!hasCode(error, "P2002")) throw error;
    const raced = await database.imageUploadOperation.findUnique({
      where: {
        businessId_providerEnvironment_idempotencyKey: {
          businessId: business.id,
          providerEnvironment: storage.provider.environment,
          idempotencyKey: form.idempotencyKey,
        },
      },
    });
    if (!raced) throw error;
    return resumeOperation(database, storage, raced, fingerprint);
  }

  const owner = randomUUID();
  const claimed = await claimOperation(database, operationId, owner, "UPLOADING");
  if (!claimed) {
    return imageOperationProfile(
      await database.imageUploadOperation.findUniqueOrThrow({ where: { id: operationId } }),
    );
  }

  try {
    return imageOperationProfile(
      await executeWithinBudget(
        database,
        operationId,
        owner,
        claimed.attemptCount,
        executeUpload(database, storage.provider, claimed, processed, owner),
      ),
    );
  } catch (error) {
    await settleUncertain(database, operationId, owner, claimed.attemptCount);
    throw error;
  }
}

export async function reconcileItemImage(
  database: Database,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  operationId: string,
): Promise<ImageOperationProfile> {
  const { business, order, item } = await requireUploadScope(database, session, orderId, itemId);
  const operation = await scopedOperation(database, business.id, order.id, item.id, operationId);
  if (operation.providerEnvironment !== storage.provider.environment) {
    throw new RequestError(503, "Picture storage is not available for this upload.");
  }
  if (isTerminal(operation.state)) return imageOperationProfile(operation);
  if (operation.state === "UPLOADED") {
    return imageOperationProfile(await finalizeOperation(database, operation.id));
  }

  const owner = randomUUID();
  const claimed = await claimOperation(database, operation.id, owner, "RECONCILING");
  if (!claimed) {
    return imageOperationProfile(
      await database.imageUploadOperation.findUniqueOrThrow({ where: { id: operation.id } }),
    );
  }
  try {
    return imageOperationProfile(
      await executeWithinBudget(
        database,
        operation.id,
        owner,
        claimed.attemptCount,
        reconcileClaimed(database, storage.provider, claimed, owner),
      ),
    );
  } catch (error) {
    await settleUncertain(database, operation.id, owner, claimed.attemptCount);
    throw error;
  }
}

export function requireImageKind(value: unknown): ImageKindValue {
  if (typeof value !== "string") throw new RequestError(404, "Picture not found.");
  const kind = value.toUpperCase();
  if (!(IMAGE_KINDS as readonly string[]).includes(kind)) {
    throw new RequestError(404, "Picture not found.");
  }
  return kind as ImageKindValue;
}

export function requireImageVariant(value: unknown): ImageVariant {
  if (value === "original" || value === "preview") return value;
  throw new RequestError(404, "Picture not found.");
}

// Reusable retrieval for one immutable asset variant. Provider calls happen
// outside any database transaction, and bytes are released only after the
// provider environment, format, content type, exact size and SHA-256 match the
// stored asset metadata.
export async function readVerifiedAssetImage(
  storage: ImageStorage,
  asset: ImageAsset,
  kind: ImageKindValue,
  variant: ImageVariant,
): Promise<ItemImageBytes> {
  if (asset.providerEnvironment !== storage.provider.environment) {
    throw new RequestError(503, "A stored picture is not available with the current image storage configuration.");
  }

  const original = variant === "original";
  const format = formatValue(original ? asset.originalFormat : asset.previewFormat);
  const expectedBytes = original ? asset.originalBytes : asset.previewBytes;
  const expectedSha256 = original ? asset.originalSha256 : asset.previewSha256;
  const publicId = original ? asset.originalProviderPublicId : asset.previewProviderPublicId;
  const contentType = IMAGE_CONTENT_TYPES[format];

  const downloaded = await storage.provider.download({
    publicId,
    format,
    expectedBytes,
    expectedSha256,
    expectedContentType: contentType,
  });
  if (downloaded.status !== "found") {
    throw new RequestError(502, "The picture is temporarily unavailable. Please try again.");
  }
  if (
    downloaded.bytes.length !== expectedBytes ||
    downloaded.contentType !== contentType ||
    sha256(downloaded.bytes) !== expectedSha256
  ) {
    throw new RequestError(502, "The picture could not be verified. Please try again.");
  }

  const extension = format === "jpeg" ? "jpg" : format;
  return {
    bytes: downloaded.bytes,
    contentType,
    filename: kind.toLowerCase() + "-" + variant + "." + extension,
  };
}

// Delivery is authorized for the current pointer only. The proxy resolves the
// asset server-side, validates a short-lived provider URL, bounds the download,
// and verifies content type, exact size and SHA-256 before returning bytes.
export async function readItemImage(
  database: Database,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  kind: ImageKindValue,
  variant: ImageVariant,
): Promise<ItemImageBytes> {
  const { item } = await requireUploadScope(database, session, orderId, itemId);
  const pointer = await database.clothingItemImage.findUnique({
    where: { clothingItemId_kind: { clothingItemId: item.id, kind } },
    include: { asset: true },
  });
  if (!pointer) throw new RequestError(404, "Picture not found.");
  return readVerifiedAssetImage(storage, pointer.asset, kind, variant);
}
