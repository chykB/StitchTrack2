export const IMAGE_INPUT_MAX_BYTES = 3_000_000;
export const IMAGE_MULTIPART_MAX_BYTES = 3_065_536;
export const IMAGE_MAX_INPUT_SIDE = 8192;
export const IMAGE_MAX_DECODED_PIXELS = 25_000_000;
export const IMAGE_ORIGINAL_MAX_BYTES = 3_000_000;
export const IMAGE_ORIGINAL_LONG_EDGE = 4096;
export const IMAGE_PREVIEW_MAX_BYTES = 1_000_000;
export const IMAGE_PREVIEW_LONG_EDGE = 1600;

export const IMAGE_PROCESSING_TIMEOUT_MS = 10_000;
export const IMAGE_PROVIDER_UPLOAD_TIMEOUT_MS = 30_000;
export const IMAGE_PROVIDER_INSPECT_TIMEOUT_MS = 15_000;
// The claimed execution budget, including settlement, stays well inside the
// 120-second lease so a timed-out attempt can still release its claim.
export const IMAGE_UPLOAD_TOTAL_TIMEOUT_MS = 55_000;
export const IMAGE_DELIVERY_TIMEOUT_MS = 15_000;
export const IMAGE_SIGNED_URL_EXPIRY_SECONDS = 60;
export const IMAGE_UPLOAD_LEASE_MS = 120_000;
export const IMAGE_UNCERTAIN_RECHECK_MS = 60_000;

export const IMAGE_IDEMPOTENCY_KEY_MIN = 16;
export const IMAGE_IDEMPOTENCY_KEY_MAX = 128;
export const IMAGE_IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;
export const IMAGE_IDEMPOTENCY_KEY = /^[a-zA-Z0-9_-]{16,128}$/;

export const IMAGE_KINDS = ["FABRIC", "STYLE"] as const;
export type ImageKindValue = (typeof IMAGE_KINDS)[number];

export type ImageFormatValue = "jpeg" | "png" | "webp";

export const IMAGE_CONTENT_TYPES: Record<ImageFormatValue, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

export const IMAGE_FORMAT_BY_CONTENT_TYPE: Record<string, ImageFormatValue> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

export const IMAGE_EXTENSIONS_BY_FORMAT: Record<ImageFormatValue, readonly string[]> = {
  jpeg: ["jpg", "jpeg", "jpe"],
  png: ["png"],
  webp: ["webp"],
};

export const RECOGNISED_IMAGE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "jpe",
  "png",
  "webp",
  "gif",
  "heic",
  "heif",
  "avif",
  "bmp",
  "tif",
  "tiff",
]);

export const IMAGE_UPLOAD_STATES = [
  "PENDING",
  "UPLOADING",
  "RECONCILING",
  "UPLOADED",
  "ATTACHED",
  "SUPERSEDED",
  "UNCERTAIN",
  "FAILED",
] as const;
export type ImageUploadStateValue = (typeof IMAGE_UPLOAD_STATES)[number];

export const TERMINAL_IMAGE_UPLOAD_STATES: ReadonlySet<ImageUploadStateValue> = new Set([
  "ATTACHED",
  "SUPERSEDED",
  "FAILED",
]);

export const ACTIVE_IMAGE_UPLOAD_STATES: ReadonlySet<ImageUploadStateValue> = new Set([
  "UPLOADING",
  "RECONCILING",
]);

export const IMAGE_FAILURE_CODES = {
  interrupted: "INTERRUPTED",
  providerRejected: "PROVIDER_REJECTED",
  providerUncertain: "PROVIDER_UNCERTAIN",
  providerConflict: "PROVIDER_CONFLICT",
  invalidProviderAsset: "INVALID_PROVIDER_ASSET",
} as const;
