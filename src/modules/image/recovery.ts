import type { ImageUploadStateValue } from "./constants.ts";

// Only an UNCERTAIN operation carries a reconciliation backoff. Other durable
// states may be checked at any time, and the server remains authoritative.
export function reconciliationEligible(
  state: ImageUploadStateValue,
  nextCheckAt: string | Date | null,
  now = Date.now(),
): boolean {
  if (state !== "UNCERTAIN") return true;
  if (!nextCheckAt) return true;
  const due = nextCheckAt instanceof Date ? nextCheckAt.getTime() : Date.parse(nextCheckAt);
  if (!Number.isFinite(due)) return true;
  return due <= now;
}

export function isOperationDue(
  operation: { state: ImageUploadStateValue; nextCheckAt: string | null },
  now = Date.now(),
) {
  return reconciliationEligible(operation.state, operation.nextCheckAt, now);
}
