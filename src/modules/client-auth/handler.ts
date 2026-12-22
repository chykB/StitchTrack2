import type { z } from "zod";
import {
  RequestError,
  isSameOriginMutation,
  readJsonBody,
} from "../../lib/request.ts";
import {
  requireClientCapability,
  type VerifiedSessionInput,
} from "../auth/identity.ts";
import {
  isConflictingSession,
  SESSION_SWITCH_MESSAGE,
} from "../auth/session-switch.ts";
import { requireEligibleClientIdentity } from "./authorization.ts";
import type { ClientAuthOperations } from "./operations.ts";
import { listClientRelationships } from "./relationships.ts";
import {
  acceptClientTerms,
  getClientTerms,
  type ClientTermsDatabase,
  type ClientTermsReview,
} from "./terms-service.ts";
import {
  clientInvitationAcceptanceSchema,
  clientTermsAcceptanceSchema,
  invitationChallengeIssueSchema,
  returningClientAuthenticationSchema,
  returningLoginChallengeIssueSchema,
} from "./validation.ts";

export type ClientAuthHttpDependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => ClientTermsDatabase;
  operations: ClientAuthOperations;
  origin: string;
};

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders,
  });
  if (status === 429) headers.set("Retry-After", "60");
  return Response.json(body, { status, headers });
}

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) {
      return json({ error: error.message }, error.status);
    }
    console.error("client_auth_request_failed");
    return json(
      { error: "Authentication is temporarily unavailable. Please try again." },
      503,
    );
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

function requireSameOrigin(request: Request, origin: string) {
  if (!isSameOriginMutation(request, origin)) {
    throw new RequestError(403, "Request origin is not permitted.");
  }
}

async function readValidated<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await readJsonBody(request);
  } catch {
    throw new RequestError(400, "Invalid request.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new RequestError(400, "Invalid request.");
  return parsed.data;
}

function requireMethod(request: Request, allowed: readonly string[]) {
  if (!allowed.includes(request.method)) {
    throw new RequestError(405, "Method not allowed.");
  }
}

// An active browser session cannot be silently replaced by authenticating as a
// different identity or capability. The shared policy is also enforced inside
// the server-only plugin operations before any OTP or invitation work begins.
async function assertNoConflictingSession(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
  targetEmail: string,
) {
  const existing = await dependencies.session(request.headers);
  if (
    isConflictingSession(existing, {
      email: targetEmail,
      capability: "CLIENT",
    })
  ) {
    throw new RequestError(403, SESSION_SWITCH_MESSAGE);
  }
}

function termsView(review: ClientTermsReview) {
  return {
    version: review.version,
    title: review.title,
    notice: review.notice,
    sections: review.sections.map((section) => ({
      heading: section.heading,
      paragraphs: [...section.paragraphs],
    })),
    accepted: review.accepted,
    acceptedAt: review.acceptedAt?.toISOString() ?? null,
  };
}

export function handleInvitationChallengeRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["POST"]);
    rejectQuery(new URL(request.url));
    requireSameOrigin(request, dependencies.origin);
    const input = await readValidated(request, invitationChallengeIssueSchema);
    const result = await dependencies.operations.issueInvitationChallenge(
      input,
      request.headers,
    );
    return json({ challengeId: result.challengeId });
  });
}

export function handleInvitationAcceptanceRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["POST"]);
    rejectQuery(new URL(request.url));
    requireSameOrigin(request, dependencies.origin);
    const input = await readValidated(request, clientInvitationAcceptanceSchema);
    await assertNoConflictingSession(request, dependencies, input.email);
    const result = await dependencies.operations.acceptClientInvitation(
      input,
      request.headers,
    );
    const response = json({ success: true });
    for (const cookie of result.cookies) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  });
}

export function handleReturningLoginChallengeRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["POST"]);
    rejectQuery(new URL(request.url));
    requireSameOrigin(request, dependencies.origin);
    const input = await readValidated(request, returningLoginChallengeIssueSchema);
    const result = await dependencies.operations.issueReturningLoginChallenge(
      input,
      request.headers,
    );
    return json({ challengeId: result.challengeId });
  });
}

export function handleReturningAuthenticationRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["POST"]);
    rejectQuery(new URL(request.url));
    requireSameOrigin(request, dependencies.origin);
    const input = await readValidated(
      request,
      returningClientAuthenticationSchema,
    );
    await assertNoConflictingSession(request, dependencies, input.email);
    const result = await dependencies.operations.authenticateReturningClient(
      input,
      request.headers,
    );
    const response = json({ success: true });
    for (const cookie of result.cookies) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  });
}

export function handleClientSessionRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["GET"]);
    rejectQuery(new URL(request.url));
    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const context = await requireEligibleClientIdentity(
      dependencies.database(),
      session,
    );
    return json({
      user: {
        id: context.userId,
        email: context.email,
      },
      session: {
        capability: "CLIENT",
        expiresAt: new Date(session!.session.expiresAt).toISOString(),
      },
    });
  });
}

export function handleClientRelationshipsRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    requireMethod(request, ["GET"]);
    rejectQuery(new URL(request.url));
    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const relationships = await listClientRelationships(
      dependencies.database(),
      session,
    );
    return json({
      relationships: relationships.map((relationship) => ({
        relationshipId: relationship.relationshipId,
        businessId: relationship.businessId,
        businessName: relationship.businessName,
        customerId: relationship.customerId,
        customerName: relationship.customerName,
        authorizedAt: relationship.authorizedAt.toISOString(),
      })),
    });
  });
}

export function handleClientTermsRequest(
  request: Request,
  dependencies: ClientAuthHttpDependencies,
) {
  return guarded(async () => {
    if (request.method !== "GET" && request.method !== "POST") {
      return json({ error: "Method not allowed." }, 405);
    }
    rejectQuery(new URL(request.url));
    if (request.method === "GET") {
      const session = await dependencies.session(request.headers);
      requireClientCapability(session);
      const review = await getClientTerms(dependencies.database(), session);
      return json(termsView(review));
    }

    requireSameOrigin(request, dependencies.origin);
    const session = await dependencies.session(request.headers);
    requireClientCapability(session);
    const input = await readValidated(request, clientTermsAcceptanceSchema);
    const accepted = await acceptClientTerms(
      dependencies.database(),
      session,
      input,
    );
    return json({
      termsVersion: accepted.termsVersion,
      acceptedAt: accepted.acceptedAt.toISOString(),
    });
  });
}
