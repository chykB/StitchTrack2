import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "sharp";
import { RequestError } from "../../src/lib/request.ts";
import {
  IMAGE_INPUT_MAX_BYTES,
  IMAGE_MAX_DECODED_PIXELS,
  IMAGE_MAX_INPUT_SIDE,
  IMAGE_MULTIPART_MAX_BYTES,
  IMAGE_ORIGINAL_LONG_EDGE,
  IMAGE_ORIGINAL_MAX_BYTES,
  IMAGE_PREVIEW_LONG_EDGE,
  IMAGE_PREVIEW_MAX_BYTES,
  TERMINAL_IMAGE_UPLOAD_STATES,
} from "../../src/modules/image/constants.ts";
import { getImageStorageConfig } from "../../src/modules/image/config.ts";
import { classifyCloudinaryUploadResult } from "../../src/modules/image/cloudinary-provider.ts";
import { fetchCloudinaryDownload, validateCloudinaryDownloadUrl } from "../../src/modules/image/cloudinary-url.ts";
import { DEADLINE_EXCEEDED, withDeadline } from "../../src/modules/image/deadline.ts";
import { uploadFingerprint } from "../../src/modules/image/fingerprint.ts";
import { FakeImageProvider } from "../../src/modules/image/fake-provider.ts";
import { privateDeliveryHeaders } from "../../src/modules/image/handler.ts";
import {
  parseImageUploadForm,
  parseMultipartContentType,
  readBoundedMultipartBody,
  rejectOversizedContentLength,
} from "../../src/modules/image/multipart.ts";
import { processUploadedImage, sha256 } from "../../src/modules/image/processing.ts";
import { clearFakeImageProvidersForTests, createImageProvider } from "../../src/modules/image/provider.ts";
import { isOperationDue, reconciliationEligible } from "../../src/modules/image/recovery.ts";
import { imageOperationProfile } from "../../src/modules/image/service.ts";

const BOUNDARY = "----stitchtrackImageTestBoundary";

function multipartBody(
  fields: Array<[string, string]>,
  files: Array<{ field: string; filename: string; type: string; bytes: Uint8Array }>,
) {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, value] of fields) {
    parts.push(
      encoder.encode(
        "--" + BOUNDARY + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + "\r\n",
      ),
    );
  }
  for (const file of files) {
    parts.push(
      encoder.encode(
        "--" +
          BOUNDARY +
          '\r\nContent-Disposition: form-data; name="' +
          file.field +
          '"; filename="' +
          file.filename +
          '"\r\nContent-Type: ' +
          file.type +
          "\r\n\r\n",
      ),
    );
    parts.push(file.bytes);
    parts.push(encoder.encode("\r\n"));
  }
  parts.push(encoder.encode("--" + BOUNDARY + "--\r\n"));
  return new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part))));
}

const imageBytes = new Uint8Array([1, 2, 3, 4]);

function formBody(overrides?: {
  fields?: Array<[string, string]>;
  file?: { field: string; filename: string; type: string; bytes: Uint8Array };
  files?: Array<{ field: string; filename: string; type: string; bytes: Uint8Array }>;
}) {
  const fields = overrides?.fields ?? [
    ["kind", "FABRIC"],
    ["expectedAssetId", ""],
    ["idempotencyKey", "a".repeat(24)],
  ];
  const files = overrides?.files ?? [
    overrides?.file ?? {
      field: "file",
      filename: "fabric.png",
      type: "image/png",
      bytes: imageBytes,
    },
  ];
  return multipartBody(fields, files);
}

const contentType = "multipart/form-data; boundary=" + BOUNDARY;

test("image limits match the approved storage, processing and preview boundaries", () => {
  assert.equal(IMAGE_INPUT_MAX_BYTES, 3_000_000);
  assert.equal(IMAGE_MULTIPART_MAX_BYTES, 3_065_536);
  assert.equal(IMAGE_MAX_INPUT_SIDE, 8192);
  assert.equal(IMAGE_MAX_DECODED_PIXELS, 25_000_000);
  assert.equal(IMAGE_ORIGINAL_MAX_BYTES, 3_000_000);
  assert.equal(IMAGE_ORIGINAL_LONG_EDGE, 4096);
  assert.equal(IMAGE_PREVIEW_LONG_EDGE, 1600);
  assert.equal(IMAGE_PREVIEW_MAX_BYTES, 1_000_000);
  assert.deepEqual([...TERMINAL_IMAGE_UPLOAD_STATES].sort(), ["ATTACHED", "FAILED", "SUPERSEDED"]);
});

test("multipart parsing accepts exactly one JPEG, PNG or WebP picture with scoped fields", async () => {
  assert.equal(parseMultipartContentType(contentType), BOUNDARY);
  const form = await parseImageUploadForm({ bytes: formBody(), contentType });
  assert.equal(form.kind, "FABRIC");
  assert.equal(form.expectedAssetId, null);
  assert.equal(form.idempotencyKey, "a".repeat(24));
  assert.equal(form.filename, "fabric.png");
  assert.equal(form.declaredContentType, "image/png");
  assert.deepEqual([...form.bytes], [...imageBytes]);

  const replacement = await parseImageUploadForm({
    bytes: formBody({
      fields: [
        ["kind", "STYLE"],
        ["expectedAssetId", "asset-1"],
        ["idempotencyKey", "b".repeat(24)],
      ],
    }),
    contentType,
  });
  assert.equal(replacement.expectedAssetId, "asset-1");
  assert.equal(replacement.kind, "STYLE");
});

test("multipart parsing rejects unknown fields, multiple files and invalid metadata", async () => {
  const rejected = (error: unknown) => error instanceof RequestError && (error.status === 400 || error.status === 413);

  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({ fields: [["kind", "FABRIC"], ["idempotencyKey", "a".repeat(24)], ["other", "x"]] }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({
        files: [
          { field: "file", filename: "a.png", type: "image/png", bytes: imageBytes },
          { field: "file", filename: "b.png", type: "image/png", bytes: imageBytes },
        ],
      }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({ fields: [["kind", "HAT"], ["idempotencyKey", "a".repeat(24)]] }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({ fields: [["kind", "FABRIC"], ["idempotencyKey", "short"]] }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({
        fields: [
          ["kind", "FABRIC"],
          ["expectedAssetId", "contains spaces"],
          ["idempotencyKey", "a".repeat(24)],
        ],
      }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({
        file: { field: "file", filename: "fabric.gif", type: "image/gif", bytes: imageBytes },
      }),
      contentType,
    }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({ bytes: formBody(), contentType: "application/json" }),
    rejected,
  );
  await assert.rejects(
    parseImageUploadForm({ bytes: formBody(), contentType: "multipart/form-data" }),
    rejected,
  );
});

test("bounded multipart reads enforce the body boundary without trusting Content-Length", async () => {
  assert.throws(
    () =>
      rejectOversizedContentLength({
        headers: new Headers({ "content-length": String(IMAGE_MULTIPART_MAX_BYTES + 1) }),
      } as Request),
    (error: unknown) => error instanceof RequestError && error.status === 413,
  );
  assert.throws(
    () =>
      rejectOversizedContentLength({
        headers: new Headers({ "content-length": "not-a-number" }),
      } as Request),
    (error: unknown) => error instanceof RequestError && error.status === 400,
  );

  const request = new Request("http://localhost:3000/api/test", {
    method: "POST",
    body: new Uint8Array(20),
  });
  await assert.rejects(
    readBoundedMultipartBody(request, 10),
    (error: unknown) => error instanceof RequestError && error.status === 413,
  );
});

test("storage configuration refuses the fake provider in deployed environments and Cloudinary under test", () => {
  const fake = getImageStorageConfig({
    IMAGE_STORAGE_DRIVER: "fake",
    IMAGE_STORAGE_ENV: "development",
    NODE_ENV: "development",
  });
  assert.equal(fake.providerEnvironment, "fake:development");

  assert.throws(() =>
    getImageStorageConfig({
      IMAGE_STORAGE_DRIVER: "fake",
      IMAGE_STORAGE_ENV: "development",
      NODE_ENV: "development",
      VERCEL: "1",
    }),
  );
  assert.throws(() =>
    getImageStorageConfig({
      IMAGE_STORAGE_DRIVER: "fake",
      IMAGE_STORAGE_ENV: "production",
      NODE_ENV: "development",
    }),
  );
  assert.throws(() =>
    getImageStorageConfig({
      IMAGE_STORAGE_DRIVER: "cloudinary",
      IMAGE_STORAGE_ENV: "test",
      NODE_ENV: "test",
      CLOUDINARY_CLOUD_NAME: "demo",
      CLOUDINARY_API_KEY: "key",
      CLOUDINARY_API_SECRET: "secret",
    }),
  );

  const cloudinary = getImageStorageConfig({
    IMAGE_STORAGE_DRIVER: "cloudinary",
    IMAGE_STORAGE_ENV: "development",
    NODE_ENV: "development",
    CLOUDINARY_CLOUD_NAME: "demo",
    CLOUDINARY_API_KEY: "key",
    CLOUDINARY_API_SECRET: "secret",
  });
  assert.equal(cloudinary.providerEnvironment, "cloudinary:development:demo");
});

test("the upload fingerprint binds business, item, kind, expected asset and exact raw bytes", () => {
  const base = {
    businessId: "business-1",
    orderId: "order-1",
    clothingItemId: "item-1",
    kind: "FABRIC" as const,
    expectedAssetId: null,
    rawSha256: "a".repeat(64),
  };
  assert.equal(uploadFingerprint(base), uploadFingerprint({ ...base }));
  assert.notEqual(uploadFingerprint(base), uploadFingerprint({ ...base, kind: "STYLE" }));
  assert.notEqual(uploadFingerprint(base), uploadFingerprint({ ...base, expectedAssetId: "asset-1" }));
  assert.notEqual(uploadFingerprint(base), uploadFingerprint({ ...base, rawSha256: "b".repeat(64) }));
});

test("image processing orients safely, strips metadata, preserves alpha and creates a bounded WebP preview", async () => {
  const rawJpeg = await sharp({
    create: { width: 40, height: 20, channels: 3, background: { r: 180, g: 40, b: 40 } },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  const oriented = await sharp(rawJpeg)
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 95 })
    .toBuffer();

  const processed = await processUploadedImage(
    new Uint8Array(oriented),
    "image/jpeg",
    "fabric.jpg",
  );
  assert.equal(processed.original.format, "jpeg");
  assert.equal(processed.original.width, 20);
  assert.equal(processed.original.height, 40);
  assert.ok(processed.original.bytes.length > 0);
  assert.ok(processed.original.bytes.length <= IMAGE_ORIGINAL_MAX_BYTES);
  assert.match(processed.original.sha256, /^[0-9a-f]{64}$/);
  assert.equal(processed.preview.format, "webp");
  assert.ok(processed.preview.width <= IMAGE_PREVIEW_LONG_EDGE);
  assert.ok(processed.preview.height <= IMAGE_PREVIEW_LONG_EDGE);
  assert.ok(processed.preview.bytes.length <= IMAGE_PREVIEW_MAX_BYTES);
  assert.match(processed.preview.sha256, /^[0-9a-f]{64}$/);
  assert.match(processed.rawSha256, /^[0-9a-f]{64}$/);

  const metadata = await sharp(processed.original.bytes).metadata();
  assert.equal(metadata.orientation, undefined);
  assert.equal(metadata.exif, undefined);

  const transparentPng = await sharp({
    create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
  const png = await processUploadedImage(
    new Uint8Array(transparentPng),
    "image/png",
    "style.png",
  );
  assert.equal(png.original.format, "png");
  const pngMetadata = await sharp(png.original.bytes).metadata();
  assert.equal(pngMetadata.hasAlpha, true);
});

test("image processing rejects malformed, mismatched and oversized inputs", async () => {
  const rejected = (status: number) => (error: unknown) =>
    error instanceof RequestError && error.status === status;

  const jpeg = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 120, b: 10 } },
  })
    .jpeg()
    .toBuffer();

  await assert.rejects(
    processUploadedImage(new Uint8Array(jpeg.subarray(0, Math.floor(jpeg.length / 2))), "image/jpeg", "broken.jpg"),
    rejected(400),
  );
  await assert.rejects(
    processUploadedImage(new Uint8Array(jpeg), "image/png", "mismatch.png"),
    rejected(400),
  );
  await assert.rejects(
    processUploadedImage(new Uint8Array(jpeg), "image/jpeg", "mismatch.png"),
    rejected(400),
  );

  const wide = await sharp({
    create: { width: IMAGE_MAX_INPUT_SIDE + 1, height: 1, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .png()
    .toBuffer();
  await assert.rejects(
    processUploadedImage(new Uint8Array(wide), "image/png", "wide.png"),
    rejected(400),
  );
});

test("the controlled provider reports exact identities and supports deterministic recovery", async () => {
  const provider = new FakeImageProvider("fake:test");
  const bytes = new Uint8Array([5, 4, 3, 2, 1]);
  const publicId = "stitchtrack/images/test/fabric/op/original";
  const input = {
    publicId,
    bytes,
    format: "png" as const,
    contentType: "image/png",
    width: 1,
    height: 1,
  };

  const first = await provider.upload(input);
  assert.equal(first.status, "uploaded");
  assert.equal((await provider.upload(input)).status, "exists");

  const inspection = await provider.inspect(publicId);
  assert.equal(inspection.status, "found");
  const downloaded = await provider.download({
    publicId,
    format: "png",
    expectedBytes: bytes.length,
    expectedSha256: sha256(bytes),
    expectedContentType: "image/png",
  });
  assert.equal(downloaded.status, "found");

  provider.failNextUpload = "rejected";
  assert.equal((await provider.upload({ ...input, publicId: publicId + "-rejected" })).status, "rejected");
  provider.failNextUpload = "uncertain";
  assert.equal((await provider.upload({ ...input, publicId: publicId + "-uncertain" })).status, "uncertain");
  provider.failNextPreviewUpload = true;
  assert.equal((await provider.upload({ ...input, publicId: publicId + "/preview" })).status, "uncertain");
  assert.equal((await provider.upload({ ...input, publicId: publicId + "/preview" })).status, "uploaded");

  provider.failNextInspect = "error";
  assert.equal((await provider.inspect(publicId)).status, "error");
  provider.failNextDownload = "error";
  assert.equal(
    (
      await provider.download({
        publicId,
        format: "png",
        expectedBytes: bytes.length,
        expectedSha256: sha256(bytes),
        expectedContentType: "image/png",
      })
    ).status,
    "error",
  );
  assert.equal(
    (
      await provider.download({
        publicId,
        format: "png",
        expectedBytes: bytes.length + 1,
        expectedSha256: sha256(bytes),
        expectedContentType: "image/png",
      })
    ).status,
    "error",
  );
});

const NOW = 1_700_000_000;

function downloadUrl(overrides?: Record<string, string>) {
  const params = new URLSearchParams({
    timestamp: String(NOW - 5),
    public_id: "stitchtrack/images/test/fabric/op/original",
    format: "jpg",
    type: "authenticated",
    attachment: "false",
    expires_at: String(NOW + 60),
    signature: "a".repeat(40),
    api_key: "key",
  });
  for (const [name, value] of Object.entries(overrides ?? {})) params.set(name, value);
  return "https://api.cloudinary.com/v1_1/demo/image/download?" + params.toString();
}

const expectation = {
  cloudName: "demo",
  apiKey: "key",
  publicId: "stitchtrack/images/test/fabric/op/original",
  format: "jpeg" as const,
  expectedBytes: 4,
  expectedSha256: sha256(new Uint8Array([1, 2, 3, 4])),
  expectedContentType: "image/jpeg",
  now: NOW,
};

test("Cloudinary delivery URLs must be short-lived, HTTPS, account-scoped and exact", () => {
  assert.ok(validateCloudinaryDownloadUrl(downloadUrl(), expectation));
  assert.ok(validateCloudinaryDownloadUrl(downloadUrl({ resource_type: "image" }), expectation));

  for (const url of [
    downloadUrl().replace("https:", "http:"),
    downloadUrl().replace("api.cloudinary.com", "evil.example"),
    downloadUrl({ public_id: "stitchtrack/images/test/style/op/original" }),
    downloadUrl({ format: "webp" }),
    downloadUrl({ expires_at: String(NOW) }),
    downloadUrl({ expires_at: String(NOW + 120) }),
    downloadUrl({ signature: "" }),
    downloadUrl({ api_key: "other" }),
    downloadUrl({ type: "upload" }),
    downloadUrl({ type: "private" }),
    downloadUrl({ type: "" }),
    downloadUrl({ resource_type: "video" }),
    downloadUrl({ resource_type: "raw" }),
    downloadUrl({ transform: "w_100" }),
  ]) {
    assert.throws(() => validateCloudinaryDownloadUrl(url, expectation));
  }
});

test("a missing authenticated delivery type is rejected", () => {
  const url = new URL(downloadUrl());
  url.searchParams.delete("type");
  assert.throws(() => validateCloudinaryDownloadUrl(url.toString(), expectation));
});

test("bounded provider downloads verify status, content type, size and SHA-256", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const found = async () =>
    new Response(bytes, { headers: { "content-type": "image/jpeg" } });

  const ok = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    expectation,
    found as typeof fetch,
  );
  assert.equal(ok.status, "found");

  const wrongType = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    expectation,
    (async () => new Response(bytes, { headers: { "content-type": "image/png" } })) as typeof fetch,
  );
  assert.equal(wrongType.status, "error");

  const tooLarge = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    { ...expectation, expectedBytes: 2 },
    found as typeof fetch,
  );
  assert.equal(tooLarge.status, "error");

  const wrongHash = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    { ...expectation, expectedSha256: "0".repeat(64) },
    found as typeof fetch,
  );
  assert.equal(wrongHash.status, "error");

  const notFound = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    expectation,
    (async () => new Response(null, { status: 404 })) as typeof fetch,
  );
  assert.equal(notFound.status, "not_found");

  const network = await fetchCloudinaryDownload(
    validateCloudinaryDownloadUrl(downloadUrl(), expectation),
    expectation,
    (async () => {
      throw new TypeError("network down");
    }) as typeof fetch,
  );
  assert.equal(network.status, "error");
});

test("operation profiles never expose provider identities, versions or URLs", () => {
  const operation = {
    id: "operation-1",
    kind: "FABRIC",
    state: "ATTACHED",
    attemptCount: 2,
    nextCheckAt: null,
    resultAssetId: "asset-1",
    failureCode: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:01:00.000Z"),
    originalProviderPublicId: "private-public-id",
    originalProviderAssetId: "private-provider-asset",
    previewProviderPublicId: "private-preview-id",
  } as unknown as Parameters<typeof imageOperationProfile>[0];

  const profile = imageOperationProfile(operation);
  assert.deepEqual(Object.keys(profile).sort(), [
    "attemptCount",
    "createdAt",
    "failureCode",
    "id",
    "kind",
    "nextCheckAt",
    "resultAssetId",
    "state",
    "updatedAt",
  ]);
  assert.doesNotMatch(JSON.stringify(profile), /public-id|provider-asset|preview-id/);
});

test("image configuration never exposes provider values through public settings", () => {
  // Guards against a future NEXT_PUBLIC_ image setting leaking provider values.
  const environment = {
    NEXT_PUBLIC_IMAGE_STORAGE_DRIVER: "cloudinary",
    NEXT_PUBLIC_CLOUDINARY_API_SECRET: "leaked",
    IMAGE_STORAGE_DRIVER: "fake",
    IMAGE_STORAGE_ENV: "development",
    NODE_ENV: "development",
  } as Record<string, string | undefined>;
  const config = getImageStorageConfig(environment);
  assert.equal(config.apiSecret, null);
  assert.equal(config.cloudName, null);
  assert.deepEqual(Object.keys(config).sort(), [
    "apiKey",
    "apiSecret",
    "cloudName",
    "driver",
    "environment",
    "providerEnvironment",
  ]);
});

test("the fake provider is reused per validated environment across requests", async () => {
  clearFakeImageProvidersForTests();
  const development = getImageStorageConfig({
    IMAGE_STORAGE_DRIVER: "fake",
    IMAGE_STORAGE_ENV: "development",
    NODE_ENV: "development",
  });
  const stagingLike = getImageStorageConfig({
    IMAGE_STORAGE_DRIVER: "fake",
    IMAGE_STORAGE_ENV: "test",
    NODE_ENV: "development",
  });

  const first = createImageProvider(development);
  const second = createImageProvider(development);
  assert.equal(first, second, "the same fake provider must serve later requests");
  assert.notEqual(createImageProvider(stagingLike), first);

  const publicId = "stitchtrack/images/development/fabric/cross-request/original";
  const bytes = new Uint8Array([9, 8, 7, 6, 5]);
  const uploaded = await first.upload({
    publicId,
    bytes,
    format: "png",
    contentType: "image/png",
    width: 1,
    height: 1,
  });
  assert.equal(uploaded.status, "uploaded");

  // Delivery and reconciliation use a separately constructed factory result,
  // proving the bytes survive beyond the first HTTP request.
  const later = createImageProvider(development);
  const inspection = await later.inspect(publicId);
  assert.equal(inspection.status, "found");
  const downloaded = await later.download({
    publicId,
    format: "png",
    expectedBytes: bytes.length,
    expectedSha256: sha256(bytes),
    expectedContentType: "image/png",
  });
  assert.equal(downloaded.status, "found");

  clearFakeImageProvidersForTests();
  const isolated = createImageProvider(development);
  assert.notEqual(isolated, first);
  assert.equal((await isolated.inspect(publicId)).status, "not_found");
  clearFakeImageProvidersForTests();
});

test("malformed provider success responses are uncertain rather than rejected", () => {
  const input = { publicId: "stitchtrack/images/test/fabric/op/original", format: "jpeg" as const };
  assert.deepEqual(classifyCloudinaryUploadResult(null, input), { status: "uncertain" });
  assert.deepEqual(classifyCloudinaryUploadResult("ok", input), { status: "uncertain" });
  assert.deepEqual(
    classifyCloudinaryUploadResult(
      { public_id: input.publicId, format: "jpg", resource_type: "image", type: "authenticated" },
      input,
    ),
    { status: "uncertain" },
  );
  assert.deepEqual(
    classifyCloudinaryUploadResult(
      {
        public_id: input.publicId,
        asset_id: "asset-1",
        version: 2,
        format: "jpg",
        width: 10,
        height: 10,
        bytes: 100,
        resource_type: "image",
        type: "authenticated",
      },
      input,
    ),
    {
      status: "uploaded",
      asset: {
        publicId: input.publicId,
        assetId: "asset-1",
        version: 2,
        format: "jpeg",
        width: 10,
        height: 10,
        bytes: 100,
        resourceType: "image",
        deliveryType: "authenticated",
      },
    },
  );
  assert.deepEqual(
    classifyCloudinaryUploadResult(
      {
        public_id: "stitchtrack/images/test/fabric/other/original",
        asset_id: "asset-1",
        version: 2,
        format: "jpg",
        width: 10,
        height: 10,
        bytes: 100,
        resource_type: "image",
        type: "authenticated",
      },
      input,
    ),
    { status: "uncertain" },
  );
});

test("deadline helpers return a sentinel and never throw on late rejection", async () => {
  assert.equal(await withDeadline(Promise.resolve("done"), 1_000), "done");
  assert.equal(await withDeadline(new Promise(() => undefined), 5), DEADLINE_EXCEEDED);
  assert.equal(
    await withDeadline(
      new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 5)),
      1,
    ),
    DEADLINE_EXCEEDED,
  );
});

test("reconciliation eligibility follows the stored backoff", () => {
  const now = Date.parse("2026-01-01T00:01:00.000Z");
  assert.equal(reconciliationEligible("UNCERTAIN", "2026-01-01T00:00:59.000Z", now), true);
  assert.equal(reconciliationEligible("UNCERTAIN", "2026-01-01T00:01:01.000Z", now), false);
  assert.equal(reconciliationEligible("UNCERTAIN", null, now), true);
  assert.equal(reconciliationEligible("UPLOADED", "2030-01-01T00:00:00.000Z", now), true);
  assert.equal(reconciliationEligible("PENDING", null, now), true);
  assert.equal(
    isOperationDue({ state: "UNCERTAIN", nextCheckAt: "2026-01-01T00:01:01.000Z" }, now),
    false,
  );
});

test("private delivery headers are mandatory and preserve sandbox and referrer policy", () => {
  const headers = privateDeliveryHeaders("image/webp", 123, "fabric-preview.webp");
  assert.equal(headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(headers["CDN-Cache-Control"], "no-store");
  assert.equal(headers["Cross-Origin-Resource-Policy"], "same-origin");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Content-Type"], "image/webp");
  assert.equal(headers["Content-Length"], "123");
  assert.equal(headers["Content-Disposition"], 'inline; filename="fabric-preview.webp"');
  assert.equal(headers["Content-Security-Policy"], "default-src 'none'; sandbox");
  assert.equal(headers["Referrer-Policy"], "no-referrer");
  assert.equal(
    privateDeliveryHeaders("image/png", 1, 'bad"name\r\n.png')["Content-Disposition"],
    'inline; filename="bad_name__.png"',
  );
});

test("an actual oversized multipart file is rejected and WebP uploads are processed", async () => {
  const oversized = new Uint8Array(IMAGE_INPUT_MAX_BYTES + 1);
  await assert.rejects(
    parseImageUploadForm({
      bytes: formBody({
        file: { field: "file", filename: "huge.png", type: "image/png", bytes: oversized },
      }),
      contentType,
    }),
    (error: unknown) => error instanceof RequestError && error.status === 413,
  );

  const webp = await sharp({
    create: { width: 16, height: 12, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
  })
    .webp()
    .toBuffer();
  const processed = await processUploadedImage(new Uint8Array(webp), "image/webp", "style.webp");
  assert.equal(processed.original.format, "webp");
  assert.equal(processed.preview.format, "webp");
  assert.equal(processed.original.width, 16);
  assert.equal(processed.original.height, 12);
  assert.ok(processed.preview.bytes.length > 0);
});
