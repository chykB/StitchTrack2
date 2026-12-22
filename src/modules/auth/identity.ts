import { RequestError } from "../../lib/request.ts";

export type SessionCapability = "NONE" | "TAILOR" | "CLIENT";

// Only pass sessions returned by Better Auth on the server, never request-body identity.
export type VerifiedSessionInput = {
  user: { id: string; emailVerified: boolean; email?: string };
  session: { expiresAt: Date; capability?: SessionCapability | string | null };
} | null;

export function requireVerifiedIdentity(session: VerifiedSessionInput): string {
  if (!session || !session.user.id || !(new Date(session.session.expiresAt).getTime() > Date.now())) {
    throw new RequestError(401, "Sign in to continue.");
  }
  if (!session.user.emailVerified) throw new RequestError(403, "Verify your email to continue.");
  return session.user.id;
}

// Verified identity alone never authorizes tailor operations. The capability
// is server-owned session evidence, and ownership of a business is not a
// substitute for tailor enrollment.
export function requireTailorCapability(session: VerifiedSessionInput): string {
  const userId = requireVerifiedIdentity(session);
  if (session!.session.capability !== "TAILOR") throw new RequestError(403, "Tailor access required.");
  return userId;
}

// Reusable client authorization boundary for client-scoped operations. A
// verified tailor session, a NONE session, or matching contact details are not
// substitutes for a CLIENT-capability session established by invitation
// acceptance or returning-client verification.
export function requireClientCapability(session: VerifiedSessionInput): string {
  const userId = requireVerifiedIdentity(session);
  if (session!.session.capability !== "CLIENT") throw new RequestError(403, "Client access required.");
  return userId;
}
