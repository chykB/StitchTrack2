import "server-only";
import { getDatabase } from "../../lib/db";
import { getAuthConfig } from "../auth/config";
import { createEmailSender, type SendEmail } from "../auth/email";
import { getRequestSession } from "../auth/session";
import {
  handleInvitationCancelRequest,
  handleInvitationReissueRequest,
  handleInvitationRequest,
  type InvitationDependencies,
} from "./handler";

let sender: SendEmail | undefined;

function dependencies(): InvitationDependencies {
  const config = getAuthConfig();
  return {
    session: getRequestSession,
    database: getDatabase,
    origin: config.baseURL,
    baseUrl: config.baseURL,
    secret: config.secret,
    sendEmail: sender ??= createEmailSender(),
  };
}

function configured(): InvitationDependencies | null {
  try {
    return dependencies();
  } catch {
    return null;
  }
}

const unavailable = () =>
  Response.json({ error: "Invitation configuration is unavailable." }, { status: 503 });

export function invitationRequest(request: Request, customerId: string) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleInvitationRequest(request, resolved, customerId);
}

export function invitationReissueRequest(request: Request, customerId: string) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleInvitationReissueRequest(request, resolved, customerId);
}

export function invitationCancelRequest(request: Request, customerId: string, invitationId: string) {
  const resolved = configured();
  if (!resolved) return unavailable();
  return handleInvitationCancelRequest(request, resolved, customerId, invitationId);
}
