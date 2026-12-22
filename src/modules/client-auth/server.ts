import "server-only";
import { getDatabase } from "../../lib/db";
import { getAuthConfig } from "../auth/config";
import { getAuth } from "../auth/server";
import { getRequestSession } from "../auth/session";
import {
  handleClientRelationshipsRequest,
  handleClientSessionRequest,
  handleClientTermsRequest,
  handleInvitationAcceptanceRequest,
  handleInvitationChallengeRequest,
  handleReturningAuthenticationRequest,
  handleReturningLoginChallengeRequest,
  type ClientAuthHttpDependencies,
} from "./handler.ts";
import { createClientAuthOperations } from "./operations.ts";

function dependencies(): ClientAuthHttpDependencies {
  const config = getAuthConfig();
  return {
    session: getRequestSession,
    database: getDatabase,
    operations: createClientAuthOperations(getAuth()),
    origin: config.baseURL,
  };
}

function configured(): ClientAuthHttpDependencies | null {
  try {
    return dependencies();
  } catch {
    return null;
  }
}

const unavailable = () =>
  Response.json(
    {
      error:
        "Authentication is temporarily unavailable. Please try again.",
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );

export function invitationChallengeRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleInvitationChallengeRequest(request, resolved);
}

export function invitationAcceptanceRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleInvitationAcceptanceRequest(request, resolved);
}

export function returningLoginChallengeRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleReturningLoginChallengeRequest(request, resolved);
}

export function returningAuthenticationRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleReturningAuthenticationRequest(request, resolved);
}

export function clientSessionRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleClientSessionRequest(request, resolved);
}

export function clientRelationshipsRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleClientRelationshipsRequest(request, resolved);
}

export function clientTermsRequest(request: Request) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleClientTermsRequest(request, resolved);
}
