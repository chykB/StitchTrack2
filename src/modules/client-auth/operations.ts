import type { StitchTrackAuth } from "../auth/auth.ts";
import { SESSION_SWITCH_MESSAGE } from "../auth/session-switch.ts";
import { RequestError } from "../../lib/request.ts";
import type {
  ClientInvitationAcceptanceInput,
  InvitationChallengeIssueInput,
  ReturningClientAuthenticationInput,
  ReturningLoginChallengeIssueInput,
} from "./validation.ts";

export type ClientAuthOperations = {
  issueInvitationChallenge(
    input: InvitationChallengeIssueInput,
    headers: Headers,
  ): Promise<{ challengeId: string }>;
  issueReturningLoginChallenge(
    input: ReturningLoginChallengeIssueInput,
    headers: Headers,
  ): Promise<{ challengeId: string }>;
  acceptClientInvitation(
    input: ClientInvitationAcceptanceInput,
    headers: Headers,
  ): Promise<{ cookies: readonly string[] }>;
  authenticateReturningClient(
    input: ReturningClientAuthenticationInput,
    headers: Headers,
  ): Promise<{ cookies: readonly string[] }>;
};

type AuthApiResult = {
  headers: Headers;
  response: unknown;
};

type ClientAuthApi = {
  issueInvitationChallenge(input: {
    body: InvitationChallengeIssueInput;
    headers: Headers;
    returnHeaders: true;
  }): Promise<AuthApiResult>;
  issueReturningLoginChallenge(input: {
    body: ReturningLoginChallengeIssueInput;
    headers: Headers;
    returnHeaders: true;
  }): Promise<AuthApiResult>;
  acceptClientInvitation(input: {
    body: ClientInvitationAcceptanceInput;
    headers: Headers;
    returnHeaders: true;
  }): Promise<AuthApiResult>;
  authenticateReturningClient(input: {
    body: ReturningClientAuthenticationInput;
    headers: Headers;
    returnHeaders: true;
  }): Promise<AuthApiResult>;
};

// Opaque challenge identifiers are random UUIDs. The public wrapper only
// accepts that shape and never forwards arbitrary plugin response fields.
const CHALLENGE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function apiErrorStatus(error: unknown): number | null {
  if (error === null || typeof error !== "object") return null;
  const shaped = error as { statusCode?: unknown; status?: unknown };
  if (
    typeof shaped.statusCode === "number" &&
    Number.isInteger(shaped.statusCode)
  ) {
    return shaped.statusCode;
  }
  if (typeof shaped.status === "number" && Number.isInteger(shaped.status)) {
    return shaped.status;
  }
  return null;
}

function apiErrorCode(error: unknown): string | null {
  if (error === null || typeof error !== "object") return null;
  const shaped = error as { body?: { code?: unknown }; code?: unknown };
  if (
    shaped.body !== null &&
    typeof shaped.body === "object" &&
    typeof shaped.body.code === "string"
  ) {
    return shaped.body.code;
  }
  return typeof shaped.code === "string" ? shaped.code : null;
}

function mapOperationError(error: unknown, invalidMessage: string): never {
  const status = apiErrorStatus(error);
  if (status === 429) {
    throw new RequestError(429, "Please wait before trying again.");
  }
  if (status === 400 || status === 409) {
    throw new RequestError(400, invalidMessage);
  }
  if (status === 401) {
    throw new RequestError(401, "Sign in to continue.");
  }
  if (status === 403) {
    if (apiErrorCode(error) === "SESSION_SWITCH_REQUIRED") {
      throw new RequestError(403, SESSION_SWITCH_MESSAGE);
    }
    throw new RequestError(403, "Client access required.");
  }
  console.error("client_auth_operation_failed");
  throw new RequestError(503, "Unable to complete this request.");
}

function malformedResponse(): never {
  console.error("client_auth_operation_failed");
  throw new RequestError(503, "Unable to complete this request.");
}

function challengeIdFrom(result: AuthApiResult): { challengeId: string } {
  if (
    !result ||
    !(result.headers instanceof Headers) ||
    result.response === null ||
    typeof result.response !== "object"
  ) {
    malformedResponse();
  }
  const response = result.response as Record<string, unknown>;
  if (
    response.success !== true ||
    typeof response.challengeId !== "string" ||
    !CHALLENGE_ID.test(response.challengeId)
  ) {
    malformedResponse();
  }
  return { challengeId: response.challengeId as string };
}

function sessionCookiesFrom(result: AuthApiResult): {
  cookies: readonly string[];
} {
  if (
    !result ||
    !(result.headers instanceof Headers) ||
    result.response === null ||
    typeof result.response !== "object"
  ) {
    malformedResponse();
  }
  const response = result.response as Record<string, unknown>;
  if (response.success !== true) malformedResponse();
  return {
    cookies: result.headers
      .getSetCookie()
      .filter((cookie): cookie is string => typeof cookie === "string" && cookie.length > 0),
  };
}

// Explicit server-side wrappers around the pathless Better Auth client
// operations. Internal plugin operations remain unreachable through the Better
// Auth HTTP router; only these narrow, allowlisted contracts are exposed.
export function createClientAuthOperations(
  auth: StitchTrackAuth,
): ClientAuthOperations {
  const api = auth.api as unknown as ClientAuthApi;
  return {
    async issueInvitationChallenge(input, headers) {
      let result: AuthApiResult;
      try {
        result = await api.issueInvitationChallenge({
          body: input,
          headers,
          returnHeaders: true,
        });
      } catch (error) {
        mapOperationError(error, "Invalid request.");
      }
      return challengeIdFrom(result);
    },
    async issueReturningLoginChallenge(input, headers) {
      let result: AuthApiResult;
      try {
        result = await api.issueReturningLoginChallenge({
          body: input,
          headers,
          returnHeaders: true,
        });
      } catch (error) {
        mapOperationError(error, "Invalid request.");
      }
      return challengeIdFrom(result);
    },
    async acceptClientInvitation(input, headers) {
      let result: AuthApiResult;
      try {
        result = await api.acceptClientInvitation({
          body: input,
          headers,
          returnHeaders: true,
        });
      } catch (error) {
        mapOperationError(error, "Unable to accept this invitation.");
      }
      return sessionCookiesFrom(result);
    },
    async authenticateReturningClient(input, headers) {
      let result: AuthApiResult;
      try {
        result = await api.authenticateReturningClient({
          body: input,
          headers,
          returnHeaders: true,
        });
      } catch (error) {
        mapOperationError(error, "Unable to sign in.");
      }
      return sessionCookiesFrom(result);
    },
  };
}
