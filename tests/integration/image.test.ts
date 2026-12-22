import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { ImageUploadForm } from "../../src/modules/image/multipart.ts";
import type { ImageStorage } from "../../src/modules/image/service.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error("Image database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Image test database identity or isolation could not be verified.");
  process.exit(1);
});
const {
  itemImageState,
  readItemImage,
  reconcileItemImage,
  uploadItemImage,
} = await import("../../src/modules/image/service.ts");
const { handleItemImageDeliveryRequest, handleItemImagesRequest } = await import("../../src/modules/image/handler.ts");
const { FakeImageProvider } = await import("../../src/modules/image/fake-provider.ts");
const { bodyBuffer } = await import("../../src/modules/image/multipart.ts");
const { sha256 } = await import("../../src/modules/image/processing.ts");
const { createOrder, updateClothingItem } = await import("../../src/modules/order/service.ts");
const { RequestError } = await import("../../src/lib/request.ts");

const ids = [randomUUID(), randomUUID(), randomUUID()];
const identity = (id = ids[0], verified = true): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;

type DriverCause = { kind?: unknown; originalCode?: unknown; originalMessage?: unknown; message?: unknown };

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function driverCause(error: unknown): DriverCause | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return undefined;
  const cause = (adapterError as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (cause as DriverCause) : undefined;
}

function driverText(error: unknown): string {
  const cause = driverCause(error);
  return [cause?.message, cause?.originalMessage]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
}

const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  driverText(error).includes(name);
const uniqueFailure = (error: unknown) => prismaCode(error) === "P2002";
const foreignKeyFailure = (error: unknown) => prismaCode(error) === "P2003";

function sanitizedDiagnostic(label: string, error: unknown): string {
  const parts = [`stage="${stage}"`, `testCase="${label}"`];
  const code = prismaCode(error);
  if (code !== undefined) parts.push(`prismaCode=${code}`);
  const cause = driverCause(error);
  if (typeof cause?.originalCode === "string") parts.push(`sqlstate=${cause.originalCode}`);
  if (typeof cause?.kind === "string") parts.push(`driverKind=${cause.kind}`);
  const constraint = /check constraint "([^"]+)"/.exec(driverText(error))?.[1];
  if (constraint !== undefined) parts.push(`constraint=${constraint}`);
  return parts.join(" ");
}

class SanitizedTestFailure extends Error {}

async function expectRejection(
  label: string,
  operation: () => Promise<unknown>,
  expected: (error: unknown) => boolean,
): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure("Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined));
}

function randomKey() {
  return randomUUID().replace(/-/g, "");
}

let stage = "fixture creation";
let testCase = "fixture setup";
let failed = false;
let businessAId = "";
let businessBId = "";
let customerAId = "";
let customerBId = "";
const orderIds: string[] = [];

const provider = new FakeImageProvider("fake:test");
const storage: ImageStorage = { provider, environment: "test" };

try {
  for (const id of ids) {
    await db.user.create({ data: { id, name: "Synthetic image owner", email: id + "@example.invalid", emailVerified: id !== ids[2] } });
  }
  const businessA = await db.business.create({ data: { name: "Synthetic image studio A", contactEmail: ids[0] + "@example.invalid", ownerId: ids[0] } });
  const businessB = await db.business.create({ data: { name: "Synthetic image studio B", contactEmail: ids[1] + "@example.invalid", ownerId: ids[1] } });
  businessAId = businessA.id;
  businessBId = businessB.id;
  const customerA = await db.customer.create({ data: { businessId: businessA.id, fullName: "Synthetic image customer A" } });
  const customerB = await db.customer.create({ data: { businessId: businessB.id, fullName: "Synthetic image customer B" } });
  customerAId = customerA.id;
  customerBId = customerB.id;

  const orderA = await createOrder(db, identity(), {
    customerId: customerA.id,
    items: [{ description: "Synthetic image item" }, { description: "Synthetic second item" }],
  });
  const orderB = await createOrder(db, identity(ids[1]), {
    customerId: customerB.id,
    items: [{ description: "Synthetic foreign image item" }],
  });
  orderIds.push(orderA.id, orderB.id);
  const orderAId = orderA.id;
  const itemAId = orderA.items[0].id;
  const itemBId = orderB.items[0].id;

  const redJpeg = new Uint8Array(
    await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 40, b: 40 } } })
      .jpeg({ quality: 95 })
      .toBuffer(),
  );
  const blueJpeg = new Uint8Array(
    await sharp({ create: { width: 30, height: 40, channels: 3, background: { r: 30, g: 40, b: 200 } } })
      .jpeg({ quality: 95 })
      .toBuffer(),
  );
  const greenPng = new Uint8Array(
    await sharp({ create: { width: 12, height: 12, channels: 4, background: { r: 40, g: 200, b: 40, alpha: 0.5 } } })
      .png()
      .toBuffer(),
  );

  const uploadForm = (overrides: Partial<ImageUploadForm> = {}): ImageUploadForm => ({
    bytes: redJpeg,
    filename: "fabric.jpg",
    declaredContentType: "image/jpeg",
    kind: "FABRIC",
    expectedAssetId: null,
    idempotencyKey: randomKey(),
    ...overrides,
  });

  stage = "image authorization boundaries";
  await assert.rejects(uploadItemImage(db, storage, null, orderAId, itemAId, uploadForm()), status(401));
  await assert.rejects(uploadItemImage(db, storage, identity(ids[2], false), orderAId, itemAId, uploadForm()), status(403));
  await assert.rejects(uploadItemImage(db, storage, identity(ids[1]), orderAId, itemAId, uploadForm()), status(404));
  await assert.rejects(itemImageState(db, null, orderAId, itemAId), status(401));
  await assert.rejects(itemImageState(db, identity(ids[1]), orderAId, itemAId), status(404));
  await assert.rejects(readItemImage(db, storage, null, orderAId, itemAId, "FABRIC", "preview"), status(401));
  await assert.rejects(readItemImage(db, storage, identity(ids[1]), orderAId, itemAId, "FABRIC", "preview"), status(404));

  stage = "confirmed upload, current pointer and exact private bytes";
  const firstKey = randomKey();
  const first = await uploadItemImage(db, storage, identity(), orderAId, itemAId, uploadForm({ idempotencyKey: firstKey }));
  assert.equal(first.state, "ATTACHED");
  assert.ok(first.resultAssetId);
  const firstAssetId = first.resultAssetId!;
  const firstAsset = await db.imageAsset.findUniqueOrThrow({ where: { id: firstAssetId } });
  assert.equal(firstAsset.businessId, businessAId);
  assert.equal(firstAsset.clothingItemId, itemAId);
  assert.equal(firstAsset.kind, "FABRIC");
  assert.equal(firstAsset.originalFormat, "jpeg");
  assert.equal(firstAsset.previewFormat, "webp");

  const firstState = await itemImageState(db, identity(), orderAId, itemAId);
  assert.equal(firstState.images.length, 1);
  assert.equal(firstState.images[0].assetId, firstAssetId);
  assert.equal(firstState.images[0].kind, "FABRIC");
  assert.equal(firstState.images[0].original.format, "jpeg");
  assert.doesNotMatch(JSON.stringify(firstState), /publicId|provider|cloudinary/i);

  const preview = await readItemImage(db, storage, identity(), orderAId, itemAId, "FABRIC", "preview");
  assert.equal(preview.contentType, "image/webp");
  assert.equal(preview.bytes.length, firstAsset.previewBytes);
  assert.equal(sha256(preview.bytes), firstAsset.previewSha256);
  const original = await readItemImage(db, storage, identity(), orderAId, itemAId, "FABRIC", "original");
  assert.equal(original.contentType, "image/jpeg");
  assert.equal(original.bytes.length, firstAsset.originalBytes);
  assert.equal(sha256(original.bytes), firstAsset.originalSha256);

  const storedOriginal = provider.assets.get(firstAsset.originalProviderPublicId);
  const storedPreview = provider.assets.get(firstAsset.previewProviderPublicId);
  assert.equal(storedOriginal?.asset.deliveryType, "authenticated");
  assert.equal(storedPreview?.asset.deliveryType, "authenticated");

  stage = "authenticated delivery proxy";
  const dependencies = {
    session: async (headers: Headers): Promise<VerifiedSessionInput> => {
      const value = headers.get("x-test-session");
      if (value === "owner") return identity();
      if (value === "other") return identity(ids[1]);
      if (value === "unverified") return identity(ids[2], false);
      return null;
    },
    database: () => db,
    storage: () => storage,
    origin: "http://localhost:3000",
  };
  const deliveryRequest = (session: string, variant: string, kind = "fabric") =>
    new Request(
      "http://localhost:3000/api/orders/" + orderAId + "/items/" + itemAId + "/images/" + kind + "/" + variant,
      { headers: { "x-test-session": session } },
    );
  const delivered = await handleItemImageDeliveryRequest(deliveryRequest("owner", "preview"), dependencies, orderAId, itemAId, "fabric", "preview");
  assert.equal(delivered.status, 200);
  assert.equal(delivered.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(delivered.headers.get("cdn-cache-control"), "no-store");
  assert.equal(delivered.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(delivered.headers.get("content-type"), "image/webp");
  assert.equal(delivered.headers.get("content-length"), String(firstAsset.previewBytes));
  assert.equal(delivered.headers.get("content-disposition"), 'inline; filename="fabric-preview.webp"');
  assert.equal(delivered.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(delivered.headers.get("referrer-policy"), "no-referrer");
  assert.equal(delivered.headers.get("x-content-type-options"), "nosniff");
  assert.equal(sha256(new Uint8Array(await delivered.arrayBuffer())), firstAsset.previewSha256);
  assert.equal((await handleItemImageDeliveryRequest(deliveryRequest("none", "preview"), dependencies, orderAId, itemAId, "fabric", "preview")).status, 401);
  assert.equal((await handleItemImageDeliveryRequest(deliveryRequest("unverified", "preview"), dependencies, orderAId, itemAId, "fabric", "preview")).status, 403);
  assert.equal((await handleItemImageDeliveryRequest(deliveryRequest("other", "preview"), dependencies, orderAId, itemAId, "fabric", "preview")).status, 404);
  assert.equal((await handleItemImageDeliveryRequest(deliveryRequest("owner", "unknown"), dependencies, orderAId, itemAId, "fabric", "unknown")).status, 404);
  assert.equal((await handleItemImageDeliveryRequest(deliveryRequest("owner", "preview", "hat"), dependencies, orderAId, itemAId, "hat", "preview")).status, 404);

  stage = "idempotent replay and conflicting reuse";
  const replay = await uploadItemImage(db, storage, identity(), orderAId, itemAId, uploadForm({ idempotencyKey: firstKey }));
  assert.equal(replay.state, "ATTACHED");
  assert.equal(replay.resultAssetId, firstAssetId);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: itemAId, kind: "FABRIC" } }), 1);
  await assert.rejects(
    uploadItemImage(db, storage, identity(), orderAId, itemAId, uploadForm({ idempotencyKey: firstKey, bytes: blueJpeg })),
    status(409),
  );
  await assert.rejects(
    uploadItemImage(db, storage, identity(), orderAId, itemAId, uploadForm({ idempotencyKey: firstKey, kind: "STYLE" })),
    status(409),
  );

  stage = "replacement retains the previous immutable asset";
  const second = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    itemAId,
    uploadForm({ idempotencyKey: randomKey(), bytes: blueJpeg, filename: "fabric-replacement.jpg", expectedAssetId: firstAssetId }),
  );
  assert.equal(second.state, "ATTACHED");
  assert.notEqual(second.resultAssetId, firstAssetId);
  const secondAssetId = second.resultAssetId!;
  const unchanged = await db.imageAsset.findUniqueOrThrow({ where: { id: firstAssetId } });
  assert.equal(unchanged.originalProviderPublicId, firstAsset.originalProviderPublicId);
  assert.equal(unchanged.originalSha256, firstAsset.originalSha256);
  assert.equal(unchanged.previewSha256, firstAsset.previewSha256);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: itemAId, kind: "FABRIC" } }), 2);
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: itemAId, kind: "FABRIC" } }), 1);
  const currentAfterReplacement = await db.clothingItemImage.findUniqueOrThrow({
    where: { clothingItemId_kind: { clothingItemId: itemAId, kind: "FABRIC" } },
  });
  assert.equal(currentAfterReplacement.assetId, secondAssetId);

  await assert.rejects(
    uploadItemImage(db, storage, identity(), orderAId, itemAId, uploadForm({ expectedAssetId: firstAssetId, bytes: greenPng, filename: "stale.png", declaredContentType: "image/png" })),
    status(409),
  );

  stage = "a reconciliation that loses the replacement race is retained as superseded";
  provider.failNextPreviewUpload = true;
  const interrupted = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    itemAId,
    uploadForm({ idempotencyKey: randomKey(), bytes: redJpeg, filename: "interrupted.jpg", expectedAssetId: secondAssetId }),
  );
  assert.equal(interrupted.state, "UNCERTAIN");
  const interruptedOriginalPublicId = await db.imageUploadOperation
    .findUniqueOrThrow({ where: { id: interrupted.id } })
    .then((operation) => operation.originalProviderPublicId);

  const winner = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    itemAId,
    uploadForm({ idempotencyKey: randomKey(), bytes: greenPng, filename: "winner.png", declaredContentType: "image/png", expectedAssetId: secondAssetId }),
  );
  assert.equal(winner.state, "ATTACHED");
  const winnerAssetId = winner.resultAssetId!;

  await db.imageUploadOperation.update({
    where: { id: interrupted.id },
    data: {
      nextCheckAt: new Date(Date.now() - 1000),
    },
  });

  const superseded = await reconcileItemImage(db, storage, identity(), orderAId, itemAId, interrupted.id);
  assert.equal(superseded.state, "SUPERSEDED");
  assert.ok(superseded.resultAssetId);
  assert.notEqual(superseded.resultAssetId, winnerAssetId);
  assert.ok(await db.imageAsset.findUnique({ where: { id: superseded.resultAssetId! } }));
  assert.ok(provider.assets.get(interruptedOriginalPublicId));
  const pointerAfterLoser = await db.clothingItemImage.findUniqueOrThrow({
    where: { clothingItemId_kind: { clothingItemId: itemAId, kind: "FABRIC" } },
  });
  assert.equal(pointerAfterLoser.assetId, winnerAssetId);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: itemAId, kind: "FABRIC" } }), 4);

  stage = "reconciliation keeps an unverified missing original uncertain";
  provider.failNextPreviewUpload = true;
  const orphaned = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    itemAId,
    uploadForm({ idempotencyKey: randomKey(), bytes: redJpeg, filename: "orphaned.jpg", expectedAssetId: winnerAssetId }),
  );
  assert.equal(orphaned.state, "UNCERTAIN");
  const orphanOperation = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: orphaned.id } });
  provider.assets.delete(orphanOperation.originalProviderPublicId);
  const stillUncertain = await reconcileItemImage(db, storage, identity(), orderAId, itemAId, orphaned.id);
  assert.equal(stillUncertain.state, "UNCERTAIN");
  assert.ok(stillUncertain.nextCheckAt);
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: itemAId, kind: "FABRIC" } }), 1);

  stage = "failed provider upload leaves no confirmed asset or pointer";
  provider.failNextUpload = "rejected";
  const styleBefore = await db.clothingItemImage.count({ where: { clothingItemId: itemAId, kind: "STYLE" } });
  const failedUpload = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    itemAId,
    uploadForm({ idempotencyKey: randomKey(), kind: "STYLE", filename: "style.jpg" }),
  );
  assert.equal(failedUpload.state, "FAILED");
  assert.equal(failedUpload.failureCode, "PROVIDER_REJECTED");
  assert.equal(failedUpload.resultAssetId, null);
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: itemAId, kind: "STYLE" } }), styleBefore);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: itemAId, kind: "STYLE" } }), 0);
  const visibleFailure = await itemImageState(db, identity(), orderAId, itemAId);
  assert.ok(
    visibleFailure.operations.some(
      (operation) => operation.id === failedUpload.id && operation.state === "FAILED",
    ),
    "a recent terminal failure must remain visible after a refresh",
  );

  stage = "handler multipart upload commits a private style picture";
  const styleForm = new FormData();
  styleForm.append("kind", "STYLE");
  styleForm.append("expectedAssetId", "");
  styleForm.append("idempotencyKey", randomKey());
  styleForm.append("file", new File([bodyBuffer(greenPng)], "style.png", { type: "image/png" }));
  const uploadResponse = await handleItemImagesRequest(
    new Request("http://localhost:3000/api/orders/" + orderAId + "/items/" + itemAId + "/images", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "x-test-session": "owner" },
      body: styleForm,
    }),
    dependencies,
    orderAId,
    itemAId,
  );
  assert.equal(
    uploadResponse.status,
    200,
    await uploadResponse.clone().text(),
  );
  const uploadedBody = (await uploadResponse.json()) as { operation: { state: string; kind: string } };
  assert.equal(uploadedBody.operation.state, "ATTACHED");
  assert.equal(uploadedBody.operation.kind, "STYLE");

  stage = "delivery verifies the exact provider bytes";
  const winnerAsset = await db.imageAsset.findUniqueOrThrow({ where: { id: winnerAssetId } });
  const tampered = provider.assets.get(winnerAsset.previewProviderPublicId);
  assert.ok(tampered);
  const intactBytes = new Uint8Array(tampered!.bytes);
  tampered!.bytes = new Uint8Array(tampered!.bytes.length);
  await assert.rejects(
    readItemImage(db, storage, identity(), orderAId, itemAId, "FABRIC", "preview"),
    status(502),
  );
  tampered!.bytes = intactBytes;
  assert.equal(sha256((await readItemImage(db, storage, identity(), orderAId, itemAId, "FABRIC", "preview")).bytes), winnerAsset.previewSha256);

  stage = "composite ownership, unique pointers and restrictive deletion";
  await expectRejection("pointer from another business", () =>
  db.clothingItemImage.create({
    data: {
      businessId: businessBId,
      orderId: orderB.id,
      clothingItemId: itemBId,
      kind: "FABRIC",
      assetId: winnerAssetId,
    },
  }), foreignKeyFailure);

await expectRejection("pointer with the wrong kind", () =>
  db.clothingItemImage.update({
    where: {
      clothingItemId_kind: {
        clothingItemId: itemAId,
        kind: "STYLE",
      },
    },
    data: { assetId: winnerAssetId },
  }), foreignKeyFailure);
  await expectRejection("duplicate current pointer", () => db.clothingItemImage.create({
    data: { businessId: businessAId, orderId: orderAId, clothingItemId: itemAId, kind: "FABRIC", assetId: winnerAssetId },
  }), uniqueFailure);
  await expectRejection("asset referenced by a current pointer", () => db.imageAsset.delete({ where: { id: winnerAssetId } }), foreignKeyFailure);
  await expectRejection("clothing item referenced by an image", () => db.clothingItem.delete({ where: { id: itemAId } }), foreignKeyFailure);
  await expectRejection("file name and detected format mismatch", () => db.imageAsset.create({
    data: {
      businessId: businessAId,
      orderId: orderAId,
      clothingItemId: itemAId,
      kind: "FABRIC",
      providerEnvironment: "fake:test",
      originalProviderPublicId: "invalid-original-" + randomUUID(),
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 10,
      originalHeight: 10,
      originalBytes: 100,
      originalSha256: "a".repeat(64),
      previewProviderPublicId: "invalid-preview-" + randomUUID(),
      previewProviderVersion: 1,
      previewFormat: "jpeg",
      previewWidth: 10,
      previewHeight: 10,
      previewBytes: 100,
      previewSha256: "b".repeat(64),
    },
  }), checkFailure("ImageAsset_preview_format_check"));
  await expectRejection("asset with an invalid digest", () => db.imageAsset.create({
    data: {
      businessId: businessAId,
      orderId: orderAId,
      clothingItemId: itemAId,
      kind: "FABRIC",
      providerEnvironment: "fake:test",
      originalProviderPublicId: "invalid-digest-original-" + randomUUID(),
      originalProviderVersion: 1,
      originalFormat: "jpeg",
      originalWidth: 10,
      originalHeight: 10,
      originalBytes: 100,
      originalSha256: "not-a-digest",
      previewProviderPublicId: "invalid-digest-preview-" + randomUUID(),
      previewProviderVersion: 1,
      previewFormat: "webp",
      previewWidth: 10,
      previewHeight: 10,
      previewBytes: 100,
      previewSha256: "b".repeat(64),
    },
  }), checkFailure("ImageAsset_original_metadata_check"));
  await expectRejection("fabric notes over the limit", () => db.clothingItem.update({
    where: { id: itemAId },
    data: { fabricNotes: "f".repeat(1001) },
  }), checkFailure("ClothingItem_fabric_notes_length_check"));

  // Bounds, digests, leases and terminal state consistency are enforced by the
  // database even when a caller bypasses the service layer.
  const validAssetData = {
    businessId: businessAId,
    orderId: orderAId,
    clothingItemId: itemAId,
    kind: "FABRIC" as const,
    providerEnvironment: "fake:test",
    originalProviderPublicId: "constraint-original-" + randomUUID(),
    originalProviderVersion: 1,
    originalFormat: "jpeg",
    originalWidth: 10,
    originalHeight: 10,
    originalBytes: 100,
    originalSha256: "a".repeat(64),
    previewProviderPublicId: "constraint-preview-" + randomUUID(),
    previewProviderVersion: 1,
    previewFormat: "webp",
    previewWidth: 10,
    previewHeight: 10,
    previewBytes: 50,
    previewSha256: "b".repeat(64),
  };
  await expectRejection("original bytes above the asset limit", () => db.imageAsset.create({
    data: { ...validAssetData, originalBytes: 3_000_001 },
  }), checkFailure("ImageAsset_original_metadata_check"));
  await expectRejection("original dimension above the asset limit", () => db.imageAsset.create({
    data: { ...validAssetData, originalWidth: 4097 },
  }), checkFailure("ImageAsset_original_metadata_check"));
  await expectRejection("preview bytes above the asset limit", () => db.imageAsset.create({
    data: { ...validAssetData, previewBytes: 1_000_001 },
  }), checkFailure("ImageAsset_preview_metadata_check"));
  await expectRejection("preview dimension above the asset limit", () => db.imageAsset.create({
    data: { ...validAssetData, previewHeight: 1601 },
  }), checkFailure("ImageAsset_preview_metadata_check"));
  await expectRejection("operation fingerprint is not a lowercase digest", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { fingerprint: "A".repeat(64) },
  }), checkFailure("ImageUploadOperation_fingerprint_check"));
  await expectRejection("operation original bytes above the limit", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { originalBytes: 3_000_001 },
  }), checkFailure("ImageUploadOperation_original_metadata_check"));
  await expectRejection("operation preview dimension above the limit", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { previewWidth: 1601 },
  }), checkFailure("ImageUploadOperation_preview_metadata_check"));
  await expectRejection("provider version is not positive", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { originalProviderVersion: 0 },
  }), checkFailure("ImageUploadOperation_provider_versions_check"));
  await expectRejection("lease owner without an expiry", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { leaseOwner: "constraint-claimant" },
  }), checkFailure("ImageUploadOperation_lease_consistency_check"));
  await expectRejection("lease expiry without an owner", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { leaseExpiresAt: new Date(Date.now() + 60_000) },
  }), checkFailure("ImageUploadOperation_lease_consistency_check"));
  await expectRejection("attached state without a result asset", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { state: "ATTACHED", resultAssetId: null, supersededAt: null },
  }), checkFailure("ImageUploadOperation_state_integrity_check"));
  await expectRejection("superseded state without a result asset", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { resultAssetId: null },
  }), checkFailure("ImageUploadOperation_state_integrity_check"));
  await expectRejection("attached timestamp outside the attached state", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { attachedAt: new Date() },
  }), checkFailure("ImageUploadOperation_state_integrity_check"));
  await expectRejection("two operations claiming one result asset", () => db.imageUploadOperation.update({
    where: { id: superseded.id },
    data: { resultAssetId: winnerAssetId },
  }), uniqueFailure);

  stage = "reconciliation backoff and missing-preview recovery";
  const backoffItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic backoff item" },
  });
  provider.failNextPreviewUpload = true;
  const backoffOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    backoffItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "backoff.jpg" }),
  );
  assert.equal(backoffOperation.state, "UNCERTAIN");
  const backoffRow = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: backoffOperation.id } });
  assert.ok(backoffRow.nextCheckAt);
  const early = await reconcileItemImage(db, storage, identity(), orderAId, backoffItem.id, backoffRow.id);
  assert.equal(early.state, "UNCERTAIN");
  const afterEarly = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: backoffRow.id } });
  assert.equal(afterEarly.attemptCount, backoffRow.attemptCount);
  await db.imageUploadOperation.update({
    where: { id: backoffRow.id },
    data: { nextCheckAt: new Date(Date.now() - 1_000) },
  });
  const recovered = await reconcileItemImage(db, storage, identity(), orderAId, backoffItem.id, backoffRow.id);
  assert.equal(recovered.state, "ATTACHED");
  const recoveredAsset = await db.imageAsset.findUniqueOrThrow({ where: { id: recovered.resultAssetId! } });
  const recoveredPreview = await readItemImage(db, storage, identity(), orderAId, backoffItem.id, "FABRIC", "preview");
  assert.equal(sha256(recoveredPreview.bytes), recoveredAsset.previewSha256);
  assert.equal(recoveredPreview.bytes.length, recoveredAsset.previewBytes);

  stage = "provider asset ID and version mismatches remain unresolved";
  const identityItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic identity item" },
  });
  provider.failNextPreviewUpload = true;
  const identityOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    identityItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "identity.jpg" }),
  );
  assert.equal(identityOperation.state, "UNCERTAIN");
  const identityRow = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: identityOperation.id } });
  assert.ok(identityRow.originalProviderAssetId);
  const identityStored = provider.assets.get(identityRow.originalProviderPublicId);
  assert.ok(identityStored);
  identityStored!.asset.assetId = "different-provider-asset";
  await db.imageUploadOperation.update({
    where: { id: identityRow.id },
    data: { nextCheckAt: new Date(Date.now() - 1_000) },
  });
  const identityConflict = await reconcileItemImage(db, storage, identity(), orderAId, identityItem.id, identityRow.id);
  assert.equal(identityConflict.state, "UNCERTAIN");
  assert.equal(identityConflict.failureCode, "PROVIDER_CONFLICT");
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: identityItem.id } }), 0);

  const versionItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic version item" },
  });
  provider.failNextPreviewUpload = true;
  const versionOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    versionItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "version.jpg" }),
  );
  assert.equal(versionOperation.state, "UNCERTAIN");
  const versionRow = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: versionOperation.id } });
  assert.ok(versionRow.originalProviderVersion);
  const versionStored = provider.assets.get(versionRow.originalProviderPublicId);
  assert.ok(versionStored);
  versionStored!.asset.version = versionRow.originalProviderVersion! + 1;
  await db.imageUploadOperation.update({
    where: { id: versionRow.id },
    data: { nextCheckAt: new Date(Date.now() - 1_000) },
  });
  const versionConflict = await reconcileItemImage(db, storage, identity(), orderAId, versionItem.id, versionRow.id);
  assert.equal(versionConflict.state, "UNCERTAIN");
  assert.equal(versionConflict.failureCode, "PROVIDER_CONFLICT");
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: versionItem.id } }), 0);

  stage = "stored byte integrity mismatches remain unresolved";
  const integrityItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic integrity item" },
  });
  provider.failNextPreviewUpload = true;
  const integrityOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    integrityItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "integrity.jpg" }),
  );
  assert.equal(integrityOperation.state, "UNCERTAIN");
  const integrityRow = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: integrityOperation.id } });
  const integrityStored = provider.assets.get(integrityRow.originalProviderPublicId);
  assert.ok(integrityStored);
  integrityStored!.bytes = new Uint8Array(integrityStored!.bytes.length).fill(7);
  await db.imageUploadOperation.update({
    where: { id: integrityRow.id },
    data: { nextCheckAt: new Date(Date.now() - 1_000) },
  });
  const integrityConflict = await reconcileItemImage(
    db,
    storage,
    identity(),
    orderAId,
    integrityItem.id,
    integrityRow.id,
  );
  assert.equal(integrityConflict.state, "UNCERTAIN");
  assert.equal(integrityConflict.failureCode, "PROVIDER_CONFLICT");
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: integrityItem.id } }), 0);

  stage = "expired leases are reclaimed and active claimants are respected";
  const expiredItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic expired lease item" },
  });
  provider.failNextPreviewUpload = true;
  const expiredOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    expiredItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "expired.jpg" }),
  );
  assert.equal(expiredOperation.state, "UNCERTAIN");
  await db.imageUploadOperation.update({
    where: { id: expiredOperation.id },
    data: {
      state: "RECONCILING",
      leaseOwner: "expired-claimant",
      leaseExpiresAt: new Date(Date.now() - 1_000),
      nextCheckAt: null,
    },
  });
  const reclaimed = await reconcileItemImage(db, storage, identity(), orderAId, expiredItem.id, expiredOperation.id);
  assert.equal(reclaimed.state, "ATTACHED");

  const activeItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic active lease item" },
  });
  provider.failNextPreviewUpload = true;
  const activeOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    activeItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "active.jpg" }),
  );
  assert.equal(activeOperation.state, "UNCERTAIN");
  const activeRow = await db.imageUploadOperation.update({
    where: { id: activeOperation.id },
    data: {
      state: "RECONCILING",
      leaseOwner: "active-claimant",
      leaseExpiresAt: new Date(Date.now() + 60_000),
      nextCheckAt: null,
    },
  });
  const notStolen = await reconcileItemImage(db, storage, identity(), orderAId, activeItem.id, activeRow.id);
  assert.equal(notStolen.state, "RECONCILING");
  const stillActive = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: activeRow.id } });
  assert.equal(stillActive.attemptCount, activeRow.attemptCount);
  assert.equal(stillActive.leaseOwner, "active-claimant");

  stage = "interrupted PENDING operations are recovered";
  const pendingItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic pending recovery item" },
  });
  provider.failNextPreviewUpload = true;
  const pendingOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    pendingItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "pending.jpg" }),
  );
  assert.equal(pendingOperation.state, "UNCERTAIN");
  await db.imageUploadOperation.update({
    where: { id: pendingOperation.id },
    data: { state: "PENDING", leaseOwner: null, leaseExpiresAt: null, nextCheckAt: null },
  });
  const pendingRecovered = await reconcileItemImage(
    db,
    storage,
    identity(),
    orderAId,
    pendingItem.id,
    pendingOperation.id,
  );
  assert.equal(pendingRecovered.state, "ATTACHED");
  assert.ok(await db.clothingItemImage.findUnique({
    where: { clothingItemId_kind: { clothingItemId: pendingItem.id, kind: "FABRIC" } },
  }));

  stage = "concurrent first uploads and replacements stay consistent";
  const concurrentItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic concurrent item" },
  });
  const concurrentKey = randomKey();
  const concurrentInitial = await Promise.all([
    uploadItemImage(db, storage, identity(), orderAId, concurrentItem.id, uploadForm({ idempotencyKey: concurrentKey })),
    uploadItemImage(db, storage, identity(), orderAId, concurrentItem.id, uploadForm({ idempotencyKey: concurrentKey })),
  ]);
  const concurrentResults: Awaited<ReturnType<typeof uploadItemImage>>[] = [];
  for (const result of concurrentInitial) {
    if (result.state === "ATTACHED") {
      concurrentResults.push(result);
      continue;
    }
    // A concurrent replay may observe the winner's active lease. Expire only
    // the synthetic lease and reconcile so the consistency assertions are
    // deterministic rather than timing-dependent.
    await db.imageUploadOperation.updateMany({
      where: { id: result.id, state: { in: ["PENDING", "UPLOADING", "RECONCILING", "UNCERTAIN"] } },
      data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
    });
    concurrentResults.push(
      await reconcileItemImage(db, storage, identity(), orderAId, concurrentItem.id, result.id),
    );
  }
  assert.equal(concurrentResults[0].state, "ATTACHED");
  assert.equal(concurrentResults[1].state, "ATTACHED");
  assert.equal(concurrentResults[0].resultAssetId, concurrentResults[1].resultAssetId);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: concurrentItem.id, kind: "FABRIC" } }), 1);
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: concurrentItem.id } }), 1);

  const baseAssetId = concurrentResults[0].resultAssetId!;
  const [replacementA, replacementB] = await Promise.all([
    uploadItemImage(
      db,
      storage,
      identity(),
      orderAId,
      concurrentItem.id,
      uploadForm({
        idempotencyKey: randomKey(),
        bytes: blueJpeg,
        filename: "concurrent-a.jpg",
        expectedAssetId: baseAssetId,
      }),
    ),
    uploadItemImage(
      db,
      storage,
      identity(),
      orderAId,
      concurrentItem.id,
      uploadForm({
        idempotencyKey: randomKey(),
        bytes: greenPng,
        filename: "concurrent-b.png",
        declaredContentType: "image/png",
        expectedAssetId: baseAssetId,
      }),
    ),
  ]);
  assert.deepEqual([replacementA.state, replacementB.state].sort(), ["ATTACHED", "SUPERSEDED"]);
  const concurrentPointer = await db.clothingItemImage.findUniqueOrThrow({
    where: { clothingItemId_kind: { clothingItemId: concurrentItem.id, kind: "FABRIC" } },
  });
  const concurrentWinner = replacementA.state === "ATTACHED" ? replacementA : replacementB;
  assert.equal(concurrentPointer.assetId, concurrentWinner.resultAssetId);
  assert.equal(await db.imageAsset.count({ where: { clothingItemId: concurrentItem.id, kind: "FABRIC" } }), 3);

  stage = "finalization failure rolls back the pointer and duplicate provider identities are rejected";
  const rollbackItem = await db.clothingItem.create({
    data: { orderId: orderAId, customerId: customerA.id, description: "Synthetic rollback item" },
  });
  provider.failNextPreviewUpload = true;
  const rollbackOperation = await uploadItemImage(
    db,
    storage,
    identity(),
    orderAId,
    rollbackItem.id,
    uploadForm({ idempotencyKey: randomKey(), filename: "rollback.jpg" }),
  );
  assert.equal(rollbackOperation.state, "UNCERTAIN");
  const rollbackRow = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: rollbackOperation.id } });
  await db.imageAsset.create({
    data: {
      businessId: rollbackRow.businessId,
      orderId: rollbackRow.orderId,
      clothingItemId: rollbackRow.clothingItemId,
      kind: rollbackRow.kind,
      providerEnvironment: rollbackRow.providerEnvironment,
      originalProviderPublicId: rollbackRow.originalProviderPublicId,
      originalProviderAssetId: rollbackRow.originalProviderAssetId,
      originalProviderVersion: rollbackRow.originalProviderVersion ?? 1,
      originalFormat: rollbackRow.originalFormat,
      originalWidth: rollbackRow.originalWidth,
      originalHeight: rollbackRow.originalHeight,
      originalBytes: rollbackRow.originalBytes,
      originalSha256: rollbackRow.originalSha256,
      previewProviderPublicId: "conflicting-preview-" + randomUUID(),
      previewProviderVersion: rollbackRow.previewProviderVersion ?? 1,
      previewFormat: rollbackRow.previewFormat,
      previewWidth: rollbackRow.previewWidth,
      previewHeight: rollbackRow.previewHeight,
      previewBytes: rollbackRow.previewBytes,
      previewSha256: rollbackRow.previewSha256,
    },
  });
  await db.imageUploadOperation.update({
    where: { id: rollbackRow.id },
    data: { nextCheckAt: new Date(Date.now() - 1_000) },
  });
  await assert.rejects(
    reconcileItemImage(db, storage, identity(), orderAId, rollbackItem.id, rollbackRow.id),
    status(409),
  );
  assert.equal(await db.clothingItemImage.count({ where: { clothingItemId: rollbackItem.id } }), 0);
  const afterRollback = await db.imageUploadOperation.findUniqueOrThrow({ where: { id: rollbackRow.id } });
  assert.equal(afterRollback.state, "UPLOADED");
  assert.equal(afterRollback.resultAssetId, null);

  await expectRejection("duplicate operation provider identity", () => db.imageUploadOperation.create({
    data: {
      id: randomUUID(),
      businessId: rollbackRow.businessId,
      orderId: rollbackRow.orderId,
      clothingItemId: rollbackRow.clothingItemId,
      kind: rollbackRow.kind,
      providerEnvironment: rollbackRow.providerEnvironment,
      idempotencyKey: randomKey(),
      fingerprint: rollbackRow.fingerprint,
      expectedAssetId: null,
      state: "PENDING",
      rawSha256: rollbackRow.rawSha256,
      originalProviderPublicId: rollbackRow.originalProviderPublicId,
      previewProviderPublicId: "duplicate-preview-" + randomUUID(),
      originalFormat: rollbackRow.originalFormat,
      originalWidth: rollbackRow.originalWidth,
      originalHeight: rollbackRow.originalHeight,
      originalBytes: rollbackRow.originalBytes,
      originalSha256: rollbackRow.originalSha256,
      previewFormat: rollbackRow.previewFormat,
      previewWidth: rollbackRow.previewWidth,
      previewHeight: rollbackRow.previewHeight,
      previewBytes: rollbackRow.previewBytes,
      previewSha256: rollbackRow.previewSha256,
    },
  }), uniqueFailure);

  stage = "cross-environment assets are refused by delivery and reconciliation";
  const otherEnvironmentStorage: ImageStorage = {
    provider: new FakeImageProvider("fake:development"),
    environment: "development",
  };
  await assert.rejects(
    readItemImage(db, otherEnvironmentStorage, identity(), orderAId, backoffItem.id, "FABRIC", "preview"),
    status(503),
  );
  await assert.rejects(
    reconcileItemImage(db, otherEnvironmentStorage, identity(), orderAId, identityItem.id, identityRow.id),
    status(503),
  );

  stage = "persisted fabric and style notes";
  await assert.rejects(
    readItemImage(db, storage, identity(ids[1]), orderB.id, itemBId, "FABRIC", "preview"),
    status(404),
  );
  const notesItem = orderA.items[1].id;
  const notesRevision = orderA.items[1].revision;
  const withNotes = await updateClothingItem(db, identity(), orderAId, notesItem, {
    revision: notesRevision,
    fabricNotes: "Synthetic fabric note.",
    styleNotes: "Synthetic style note.",
  });
  assert.equal(withNotes.fabricNotes, "Synthetic fabric note.");
  assert.equal(withNotes.styleNotes, "Synthetic style note.");
  const cleared = await updateClothingItem(db, identity(), orderAId, notesItem, {
    revision: withNotes.revision,
    fabricNotes: "",
    styleNotes: "",
  });
  assert.equal(cleared.fabricNotes, null);
  assert.equal(cleared.styleNotes, null);
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Image integration check failed: " + detail);
} finally {
  provider.clear();
  try {
    await db.imageUploadOperation.deleteMany({ where: { orderId: { in: orderIds } } });
    await db.clothingItemImage.deleteMany({ where: { orderId: { in: orderIds } } });
    await db.imageAsset.deleteMany({ where: { orderId: { in: orderIds } } });
    await db.clothingItem.deleteMany({ where: { orderId: { in: orderIds } } });
    await db.order.deleteMany({ where: { id: { in: orderIds } } });
    await db.customer.deleteMany({ where: { id: { in: [customerAId, customerBId] } } });
    await db.business.deleteMany({ where: { id: { in: [businessAId, businessBId] } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  } catch (error) {
    failed = true;
    console.error("Image fixture cleanup failed; review this test's synthetic fixtures. " + sanitizedDiagnostic("fixture cleanup", error));
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log("Guarded image integration passed: ownership, exact private bytes, idempotency, immutable replacement, superseded retention, reconciliation, failure isolation, multipart upload and schema constraints. Only synthetic fixtures were used.");
