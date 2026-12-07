import { RequestError } from "../../lib/request.ts";
// Only pass sessions returned by Better Auth on the server, never request-body identity.
export type VerifiedSessionInput = {
  user: { id: string; emailVerified: boolean };
  session: { expiresAt: Date };
} | null;
export function requireVerifiedIdentity(session: VerifiedSessionInput): string {
  if (!session || !session.user.id || !(new Date(session.session.expiresAt).getTime() > Date.now())) {
    throw new RequestError(401, "Sign in to continue.");
  }
  if (!session.user.emailVerified) throw new RequestError(403, "Verify your email to continue.");
  return session.user.id;
}
