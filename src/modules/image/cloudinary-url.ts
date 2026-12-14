import { createHash } from "node:crypto";
import {
  IMAGE_DELIVERY_TIMEOUT_MS,
  IMAGE_SIGNED_URL_EXPIRY_SECONDS,
  type ImageFormatValue,
} from "./constants.ts";
import type { ProviderDownload } from "./provider-types.ts";

const CLOUDINARY_API_HOST = "api.cloudinary.com";
const ALLOWED_QUERY = new Set([
  "timestamp",
  "public_id",
  "format",
  "expires_at",
  "signature",
  "api_key",
  "type",
  "resource_type",
  "attachment",
]);

export type CloudinaryUrlExpectation = {
  cloudName: string;
  apiKey: string;
  publicId: string;
  format: ImageFormatValue;
  expectedBytes: number;
  expectedSha256: string;
  expectedContentType: string;
  now?: number;
};

export function cloudinaryDownloadFormat(format: ImageFormatValue) {
  return format === "jpeg" ? "jpg" : format;
}

export function validateCloudinaryDownloadUrl(value: string, expectation: CloudinaryUrlExpectation): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Untrusted image delivery URL.");
  }
  if (url.protocol !== "https:" || url.hostname !== CLOUDINARY_API_HOST || (url.port && url.port !== "443")) {
    throw new Error("Untrusted image delivery destination.");
  }
  if (url.username || url.password || url.hash) throw new Error("Untrusted image delivery URL.");

  const expectedPath = "/v1_1/" + expectation.cloudName + "/image/download";
  if (url.pathname !== expectedPath) throw new Error("Untrusted image delivery path.");

  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_QUERY.has(key)) throw new Error("Unexpected image delivery parameter.");
  }
  if (url.searchParams.get("public_id") !== expectation.publicId) {
    throw new Error("Image delivery identity does not match.");
  }
  if (url.searchParams.get("format") !== cloudinaryDownloadFormat(expectation.format)) {
    throw new Error("Image delivery format does not match.");
  }
  if (url.searchParams.get("api_key") !== expectation.apiKey) {
    throw new Error("Image delivery account does not match.");
  }
  // The SDK emits the delivery type as a query parameter and the resource type
  // in the exact `/image/download` path above. Both must be authenticated and
  // image-scoped if a resource type is represented.
  if (url.searchParams.get("type") !== "authenticated") {
    throw new Error("Image delivery type does not match.");
  }
  if (url.searchParams.has("resource_type") && url.searchParams.get("resource_type") !== "image") {
    throw new Error("Image delivery resource type does not match.");
  }

  const now = expectation.now ?? Math.floor(Date.now() / 1000);
  const expires = Number(url.searchParams.get("expires_at"));
  const timestamp = Number(url.searchParams.get("timestamp"));
  const signature = url.searchParams.get("signature") ?? "";
  if (!Number.isInteger(expires) || expires <= now || expires > now + IMAGE_SIGNED_URL_EXPIRY_SECONDS + 5) {
    throw new Error("Image delivery URL is not short-lived.");
  }
  if (!Number.isInteger(timestamp) || timestamp <= 0) throw new Error("Image delivery URL has no valid timestamp.");
  if (!/^[a-f0-9]{40,64}$/i.test(signature)) throw new Error("Image delivery URL has no valid signature.");

  return url;
}

function hasExceeded(bytes: number, limit: number) {
  return bytes > limit;
}

export async function fetchCloudinaryDownload(
  url: URL,
  expectation: CloudinaryUrlExpectation,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderDownload> {
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      redirect: "error",
      headers: { accept: expectation.expectedContentType },
      signal: AbortSignal.timeout(IMAGE_DELIVERY_TIMEOUT_MS),
    });
  } catch {
    return { status: "error" };
  }

  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { status: "not_found" };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { status: "error" };
  }

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== expectation.expectedContentType) {
    await response.body?.cancel().catch(() => undefined);
    return { status: "error" };
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || hasExceeded(Number(contentLength), expectation.expectedBytes)) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "error" };
    }
  }
  if (!response.body) return { status: "error" };

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (hasExceeded(length, expectation.expectedBytes)) {
        await reader.cancel().catch(() => undefined);
        return { status: "error" };
      }
      chunks.push(part.value);
    }
  } catch {
    return { status: "error" };
  } finally {
    reader.releaseLock();
  }

  if (length !== expectation.expectedBytes) return { status: "error" };
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (createHash("sha256").update(bytes).digest("hex") !== expectation.expectedSha256) {
    return { status: "error" };
  }
  return { status: "found", bytes, contentType };
}
