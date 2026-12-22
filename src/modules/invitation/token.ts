import { createHash, randomBytes } from "node:crypto";
import { INVITATION_TOKEN_BYTES } from "./policy.ts";

// 32 random bytes, base64url-encoded. The plaintext token exists only in memory
// until the invitation email is composed; only its SHA-256 hash is stored.
export function createInvitationToken(): string {
  return randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");
}

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
