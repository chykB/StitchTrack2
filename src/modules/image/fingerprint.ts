import { createHash } from "node:crypto";
import type { ImageKindValue } from "./constants.ts";

export type UploadFingerprintInput = {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKindValue;
  expectedAssetId: string | null;
  rawSha256: string;
};

// The canonical shape and key order are part of the idempotency contract. A
// retry with the same key but a different item, expected asset or file content
// must produce a different fingerprint and be rejected as a conflict.
export function uploadFingerprint(input: UploadFingerprintInput): string {
  const canonical = JSON.stringify({
    version: 1,
    businessId: input.businessId,
    orderId: input.orderId,
    clothingItemId: input.clothingItemId,
    kind: input.kind,
    expectedAssetId: input.expectedAssetId,
    rawSha256: input.rawSha256,
  });
  return createHash("sha256").update(canonical).digest("hex");
}
