import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import {
  listClientRelationships,
  type ClientRelationshipSummary,
} from "./relationships.ts";
import {
  getClientTerms,
  type ClientTermsDatabase,
  type ClientTermsReview,
} from "./terms-service.ts";

// Server-side classification for the protected client area. It reuses the
// existing client authorization and Terms services instead of trusting any
// browser-supplied state. No invitation, challenge or session token is read or
// returned here.
export type ClientPortalState =
  | { state: "unauthenticated" }
  | { state: "conflict"; email: string | null; capability: string | null }
  | { state: "no-access" }
  | { state: "terms-required"; terms: ClientTermsReview }
  | {
      state: "ready";
      email: string | null;
      expiresAt: string;
      terms: ClientTermsReview;
      relationships: ClientRelationshipSummary[];
    }
  | { state: "unavailable" };

export type ActiveSessionSummary = {
  email: string | null;
  capability: string | null;
};

export type ClientInviteSession =
  | { state: "anonymous" }
  | { state: "client"; email: string }
  | { state: "conflict"; email: string | null; capability: string | null };

// Only a currently valid session counts. Expired or missing sessions never
// block normal authentication and never appear as a conflict.
export function activeSessionSummary(
  session: VerifiedSessionInput,
  now: number = Date.now(),
): ActiveSessionSummary | null {
  if (!session) return null;
  const rawExpiry = session.session.expiresAt;
  const expiry = rawExpiry instanceof Date ? rawExpiry.getTime() : Date.parse(String(rawExpiry));
  if (!Number.isFinite(expiry) || expiry <= now) return null;

  const rawEmail = typeof session.user.email === "string" ? session.user.email : null;
  const email = rawEmail ? rawEmail.trim().toLowerCase() || null : null;
  const capability =
    typeof session.session.capability === "string" ? session.session.capability : null;
  return { email, capability };
}

// An already authenticated CLIENT may accept another invitation for the same
// verified identity without signing out. Every new relationship still requires
// its own invitation token, OTP verification and current Terms acceptance, and
// the invitation view/server refuse a different email or capability.
export function classifyClientInviteSession(
  session: VerifiedSessionInput,
  now: number = Date.now(),
): ClientInviteSession {
  const active = activeSessionSummary(session, now);
  if (!active) return { state: "anonymous" };
  if (active.capability === "CLIENT" && active.email) {
    return { state: "client", email: active.email };
  }
  return {
    state: "conflict",
    email: active.email,
    capability: active.capability,
  };
}

function statusOf(error: unknown): number | null {
  return error instanceof RequestError ? error.status : null;
}

function classifyFailure(error: unknown): ClientPortalState {
  const status = statusOf(error);
  if (status === 401) return { state: "unauthenticated" };
  if (status === 403) return { state: "no-access" };
  return { state: "unavailable" };
}

export async function loadClientPortal(
  database: ClientTermsDatabase,
  session: VerifiedSessionInput,
): Promise<ClientPortalState> {
  const active = activeSessionSummary(session);
  if (!active) return { state: "unauthenticated" };
  if (active.capability !== "CLIENT") {
    return { state: "conflict", email: active.email, capability: active.capability };
  }

  let terms: ClientTermsReview;
  try {
    terms = await getClientTerms(database, session);
  } catch (error) {
    return classifyFailure(error);
  }
  if (!terms.accepted) return { state: "terms-required", terms };

  try {
    const relationships = await listClientRelationships(database, session);
    return {
      state: "ready",
      email: active.email,
      expiresAt: new Date(session!.session.expiresAt).toISOString(),
      terms,
      relationships,
    };
  } catch (error) {
    return classifyFailure(error);
  }
}
