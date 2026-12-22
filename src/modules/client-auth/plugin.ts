import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, getIP } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { RequestError } from "../../lib/request.ts";
import type { SendEmail } from "../auth/email.ts";
import {
  isConflictingSession,
  SESSION_SWITCH_MESSAGE,
} from "../auth/session-switch.ts";
import { deliverClientChallengeOtp } from "./delivery.ts";
import { createClientChallengeId, type ClientOtpNumberSource } from "./otp.ts";
import {
  acceptClientInvitation,
  authenticateReturningClient,
  issueInvitationChallenge,
  issueReturningLoginChallenge,
  type AcceptedClientSession,
  type AcceptedClientUser,
  type ClientAuthDatabase,
  type ClientChallengeIssuanceResult,
  type ClientInvitationAcceptanceResult,
  type ReturningClientAuthenticationResult,
} from "./service.ts";
import {
  clientInvitationAcceptanceSchema,
  invitationChallengeIssueSchema,
  returningClientAuthenticationSchema,
  returningLoginChallengeIssueSchema,
} from "./validation.ts";

export const CLIENT_CHALLENGE_OPERATION_IDS = [
  "issueInvitationChallenge",
  "issueReturningLoginChallenge",
  "acceptClientInvitation",
  "authenticateReturningClient",
] as const;

export type ClientChallengeOperationId = (typeof CLIENT_CHALLENGE_OPERATION_IDS)[number];

export function isClientChallengeOperationId(
  value: unknown,
): value is ClientChallengeOperationId {
  return (
    typeof value === "string" &&
    (CLIENT_CHALLENGE_OPERATION_IDS as readonly string[]).includes(value)
  );
}

export type ClientSessionCookieWriter = (
  ctx: Parameters<typeof setSessionCookie>[0],
  session: AcceptedClientSession,
  user: AcceptedClientUser,
) => Promise<void>;

export type ClientChallengesPluginOptions = {
  secret: string;
  database: () => ClientAuthDatabase;
  sendEmail: SendEmail;
  clock?: () => number;
  otpSource?: ClientOtpNumberSource;
  deliveryDeadlineMs?: number;
  // Optional test seam for deterministic failure after the acceptance
  // transaction has already committed. Production uses Better Auth's cookie
  // helper with the pinned session configuration.
  writeSessionCookie?: ClientSessionCookieWriter;
};

function mapOperationError(error: unknown): never {
  if (error instanceof RequestError) {
    if (error.status === 429) {
      throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
    }
    if (error.status === 400) {
      throw new APIError("BAD_REQUEST", { message: "Invalid request." });
    }
  }
  console.error("client_challenge_operation_failed");
  throw new APIError("INTERNAL_SERVER_ERROR", { message: "Unable to complete this request." });
}

function resolveIp(headers: Headers | undefined, options: BetterAuthOptions) {
  return getIP(headers ?? new Headers(), options);
}

// Defense in depth for direct server-only plugin calls. The HTTP layer also
// refuses conflicting sessions, but the policy must hold before a session or
// invitation transaction starts even when the plugin endpoint is called alone.
async function rejectConflictingSession(
  ctx: Parameters<typeof setSessionCookie>[0],
  targetEmail: string,
) {
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  const existing = token
    ? await ctx.context.internalAdapter.findSession(token)
    : null;
  if (
    isConflictingSession(existing, {
      email: targetEmail,
      capability: "CLIENT",
    })
  ) {
    throw new APIError("FORBIDDEN", {
      message: SESSION_SWITCH_MESSAGE,
      code: "SESSION_SWITCH_REQUIRED",
    });
  }
}

function deliveryDependencies(input: ClientChallengesPluginOptions) {
  return {
    sendEmail: input.sendEmail,
    ...(input.deliveryDeadlineMs === undefined ? {} : { deadlineMs: input.deliveryDeadlineMs }),
  };
}

async function finishIssuance(
  input: ClientChallengesPluginOptions,
  result: ClientChallengeIssuanceResult,
) {
  if (!result.issued) return;
  try {
    // Delivery runs only after the issue service has committed its challenge
    // transaction. It never writes challenge rows and is bounded by deadline.
    await deliverClientChallengeOtp(deliveryDependencies(input), {
      email: result.challenge.email,
      otp: result.otp,
    });
  } catch {
    console.error("client_challenge_delivery_failed");
  }
}

// Every issuance response carries one opaque challenge identifier regardless of
// eligibility, conflict or delivery outcome. Ineligible identities receive a
// fresh decoy that matches no stored challenge, so response shape, status and
// fields never reveal whether an identity, invitation or relationship exists.
function issuanceResponse(result: ClientChallengeIssuanceResult) {
  return {
    success: true,
    challengeId: result.issued ? result.challenge.id : createClientChallengeId(),
  };
}

function mapAcceptanceError(error: unknown): never {
  if (error instanceof RequestError) {
    if (error.status === 429) {
      throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
    }
    if (error.status === 400) {
      throw new APIError("BAD_REQUEST", { message: "Invalid request." });
    }
  }
  console.error("client_invitation_acceptance_failed");
  throw new APIError("INTERNAL_SERVER_ERROR", { message: "Unable to complete this request." });
}

function rejectAcceptance(
  reason: Extract<ClientInvitationAcceptanceResult, { accepted: false }>["reason"],
): never {
  if (reason === "rate_limited") {
    throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
  }
  throw new APIError("BAD_REQUEST", { message: "Unable to accept this invitation." });
}

function mapReturningAuthenticationError(error: unknown): never {
  if (error instanceof RequestError) {
    if (error.status === 429) {
      throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
    }
    if (error.status === 400) {
      throw new APIError("BAD_REQUEST", { message: "Invalid request." });
    }
  }
  console.error("client_returning_authentication_failed");
  throw new APIError("INTERNAL_SERVER_ERROR", { message: "Unable to complete this request." });
}

function rejectReturningAuthentication(
  reason: Extract<ReturningClientAuthenticationResult, { authenticated: false }>["reason"],
): never {
  if (reason === "rate_limited") {
    throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
  }
  throw new APIError("BAD_REQUEST", { message: "Unable to sign in." });
}

async function writeClientSessionCookie(
  ctx: Parameters<typeof setSessionCookie>[0],
  session: AcceptedClientSession,
  user: AcceptedClientUser,
) {
  await setSessionCookie(ctx, { session, user }, false);
}

// Server-only, pathless Better Auth endpoints. No public route is registered
// and there is intentionally no successful-verification endpoint here.
export function clientChallengesPlugin(input: ClientChallengesPluginOptions): BetterAuthPlugin {
  return {
    id: "stitchtrack-client-challenges",
    endpoints: {
      issueInvitationChallenge: createAuthEndpoint.serverOnly({
        method: "POST",
        body: invitationChallengeIssueSchema,
        metadata: {
          noStore: true,
          openapi: { operationId: "issueInvitationChallenge" },
        },
      }, async (ctx) => {
        let result: ClientChallengeIssuanceResult;
        try {
          result = await issueInvitationChallenge(input.database(), ctx.body, {
            secret: input.secret,
            ip: resolveIp(ctx.headers, ctx.context.options),
            ...(input.clock ? { now: input.clock() } : {}),
            ...(input.otpSource ? { otpSource: input.otpSource } : {}),
          });
        } catch (error) {
          mapOperationError(error);
        }
        await finishIssuance(input, result);
        return ctx.json(issuanceResponse(result));
      }),
      issueReturningLoginChallenge: createAuthEndpoint.serverOnly({
        method: "POST",
        body: returningLoginChallengeIssueSchema,
        metadata: {
          noStore: true,
          openapi: { operationId: "issueReturningLoginChallenge" },
        },
      }, async (ctx) => {
        let result: ClientChallengeIssuanceResult;
        try {
          result = await issueReturningLoginChallenge(input.database(), ctx.body, {
            secret: input.secret,
            ip: resolveIp(ctx.headers, ctx.context.options),
            ...(input.clock ? { now: input.clock() } : {}),
            ...(input.otpSource ? { otpSource: input.otpSource } : {}),
          });
        } catch (error) {
          mapOperationError(error);
        }
        await finishIssuance(input, result);
        return ctx.json(issuanceResponse(result));
      }),
      acceptClientInvitation: createAuthEndpoint.serverOnly({
        method: "POST",
        body: clientInvitationAcceptanceSchema,
        metadata: {
          noStore: true,
          openapi: { operationId: "acceptClientInvitation" },
        },
      }, async (ctx) => {
        await rejectConflictingSession(ctx, ctx.body.email);
        let result: ClientInvitationAcceptanceResult;
        try {
          result = await acceptClientInvitation(input.database(), ctx.body, {
            secret: input.secret,
            ip: resolveIp(ctx.headers, ctx.context.options),
            userAgent: ctx.headers?.get("user-agent") ?? null,
            ...(input.clock ? { now: input.clock() } : {}),
          });
        } catch (error) {
          mapAcceptanceError(error);
        }
        if (!result.accepted) rejectAcceptance(result.reason);
        try {
          // The acceptance transaction has already committed. Cookie failure
          // must not roll it back or leak the session token; recovery uses the
          // verified identity/active relationship with a fresh authentication.
          await (input.writeSessionCookie ?? writeClientSessionCookie)(
            ctx,
            result.session,
            result.user,
          );
        } catch {
          console.error("client_invitation_cookie_failed");
          throw new APIError("INTERNAL_SERVER_ERROR", {
            message: "Unable to complete this request.",
          });
        }
        return ctx.json({ success: true });
      }),
      authenticateReturningClient: createAuthEndpoint.serverOnly({
        method: "POST",
        body: returningClientAuthenticationSchema,
        metadata: {
          noStore: true,
          openapi: { operationId: "authenticateReturningClient" },
        },
      }, async (ctx) => {
        await rejectConflictingSession(ctx, ctx.body.email);
        let result: ReturningClientAuthenticationResult;
        try {
          result = await authenticateReturningClient(input.database(), ctx.body, {
            secret: input.secret,
            ip: resolveIp(ctx.headers, ctx.context.options),
            userAgent: ctx.headers?.get("user-agent") ?? null,
            ...(input.clock ? { now: input.clock() } : {}),
          });
        } catch (error) {
          mapReturningAuthenticationError(error);
        }
        if (!result.authenticated) rejectReturningAuthentication(result.reason);
        try {
          // The authentication transaction has already committed. Cookie
          // failure must not roll it back or leak the session token; recovery
          // uses a fresh returning-login challenge under the same rate limits.
          await (input.writeSessionCookie ?? writeClientSessionCookie)(
            ctx,
            result.session,
            result.user,
          );
        } catch {
          console.error("client_returning_cookie_failed");
          throw new APIError("INTERNAL_SERVER_ERROR", {
            message: "Unable to complete this request.",
          });
        }
        return ctx.json({ success: true });
      }),
    },
  };
}
