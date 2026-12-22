import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import {
  requireClientCapability,
  type VerifiedSessionInput,
} from "../auth/identity.ts";
import { CLIENT_TERMS_VERSION } from "./terms.ts";

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;

export type ClientAuthorizationDatabase = Pick<
  PrismaClient,
  | "session"
  | "user"
  | "verifiedEmail"
  | "clientTermsAcceptance"
  | "clientRelationship"
>;

export type AuthorizedClientContext = {
  userId: string;
  email: string;
  verifiedEmailId: string;
};

export type AuthorizedClientRelationship = {
  userId: string;
  email: string;
  verifiedEmailId: string;
  relationship: {
    id: string;
    businessId: string;
    customerId: string;
    authorizedAt: Date;
  };
};

function normalizedEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized ? normalized : null;
}

// Revalidates the persisted session, current verified identity. The
// server-owned CLIENT capability from Better Auth is necessary but never
// sufficient. Current Terms acceptance is checked separately so pre-acceptance
// operations can require identity without requiring prior acceptance.
export async function requireClientIdentity(
  database: ClientAuthorizationDatabase,
  session: VerifiedSessionInput,
): Promise<AuthorizedClientContext> {
  const userId = requireClientCapability(session);
  const rawSessionId = (session?.session as { id?: unknown } | undefined)?.id;
  if (typeof rawSessionId !== "string" || !IDENTIFIER.test(rawSessionId)) {
    throw new RequestError(401, "Sign in to continue.");
  }

  const storedSession = await database.session.findUnique({
    where: { id: rawSessionId },
    select: { id: true, userId: true, capability: true, expiresAt: true },
  });
  if (
    !storedSession ||
    storedSession.id !== rawSessionId ||
    storedSession.userId !== userId ||
    storedSession.capability !== "CLIENT" ||
    !(new Date(storedSession.expiresAt).getTime() > Date.now())
  ) {
    throw new RequestError(401, "Sign in to continue.");
  }

  const user = await database.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, emailVerified: true },
  });
  if (!user || user.id !== userId || user.emailVerified !== true) {
    throw new RequestError(403, "Verify your email to continue.");
  }
  const email = normalizedEmail(user.email);
  if (!email) throw new RequestError(403, "Verify your email to continue.");

  const verifiedEmail = await database.verifiedEmail.findFirst({
    where: { userId, email },
    select: { id: true, userId: true, email: true },
  });
  if (
    !verifiedEmail ||
    verifiedEmail.userId !== userId ||
    verifiedEmail.email !== email
  ) {
    throw new RequestError(403, "Verify your email to continue.");
  }

  return { userId, email, verifiedEmailId: verifiedEmail.id };
}

// Revalidates the persisted session, current verified identity and current
// client Terms acceptance on every protected client request. The server-owned
// CLIENT capability from Better Auth is necessary but never sufficient.
export async function requireClientContext(
  database: ClientAuthorizationDatabase,
  session: VerifiedSessionInput,
): Promise<AuthorizedClientContext> {
  const context = await requireClientIdentity(database, session);

  const currentTerms = await database.clientTermsAcceptance.findFirst({
    where: { userId: context.userId, termsVersion: CLIENT_TERMS_VERSION },
    select: { id: true },
  });
  if (!currentTerms) {
    throw new RequestError(403, "Accept the current client terms to continue.");
  }

  return context;
}

// Boundary for the limited pre-acceptance Terms review and acceptance
// operations. It requires the same persisted CLIENT session, current verified
// identity and an independently authorized ACTIVE relationship, but does not
// require existing current Terms acceptance. It never authorizes protected
// relationship access: those operations still require current Terms through
// requireClientContext/requireClientRelationship and ACTIVE-only discovery.
export async function requireEligibleClientIdentity(
  database: ClientAuthorizationDatabase,
  session: VerifiedSessionInput,
): Promise<AuthorizedClientContext> {
  const context = await requireClientIdentity(database, session);
  const active = await database.clientRelationship.findFirst({
    where: {
      userId: context.userId,
      email: context.email,
      verifiedEmailId: context.verifiedEmailId,
      state: "ACTIVE",
    },
    select: { id: true },
  });
  if (!active) {
    throw new RequestError(403, "Client access requires an active client relationship.");
  }
  return context;
}

// Reusable relationship authorization for protected client resources. The
// relationship identifier never grants access by itself: an active relationship
// must belong to the persisted, currently verified client identity and current
// email evidence, with current client Terms acceptance. Missing, unrelated,
// revoked and malformed identifiers are deliberately indistinguishable.
export async function requireClientRelationship(
  database: ClientAuthorizationDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
): Promise<AuthorizedClientRelationship> {
  const context = await requireClientContext(database, session);
  if (typeof relationshipId !== "string" || !IDENTIFIER.test(relationshipId)) {
    throw new RequestError(404, "Relationship not found.");
  }

  const relationship = await database.clientRelationship.findFirst({
    where: {
      id: relationshipId,
      userId: context.userId,
      email: context.email,
      verifiedEmailId: context.verifiedEmailId,
      state: "ACTIVE",
    },
    select: {
      id: true,
      businessId: true,
      customerId: true,
      userId: true,
      email: true,
      verifiedEmailId: true,
      state: true,
      authorizedAt: true,
    },
  });
  if (
    !relationship ||
    relationship.id !== relationshipId ||
    relationship.userId !== context.userId ||
    relationship.email !== context.email ||
    relationship.verifiedEmailId !== context.verifiedEmailId ||
    relationship.state !== "ACTIVE"
  ) {
    throw new RequestError(404, "Relationship not found.");
  }

  return {
    ...context,
    relationship: {
      id: relationship.id,
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      authorizedAt: new Date(relationship.authorizedAt),
    },
  };
}
