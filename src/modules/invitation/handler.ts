import type { PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError, isSameOriginMutation, readJsonBody } from "../../lib/request.ts";
import type { SendEmail } from "../auth/email.ts";
import { requireTailorCapability, type VerifiedSessionInput } from "../auth/identity.ts";
import { deliverInvitation } from "./delivery.ts";
import { INVITATION_CANCEL_LIMIT, INVITATION_SEND_LIMIT } from "./policy.ts";
import { consumeInvitationLimit } from "./rate-limit.ts";
import {
  cancelInvitation,
  invitationSummary,
  issueInvitation,
  listInvitations,
  reissueInvitation,
  type InvitationRecord,
} from "./service.ts";
import { emptyRequestSchema } from "./validation.ts";

type Database = Pick<
  PrismaClient,
  "business" | "customer" | "clientInvitation" | "clientChallenge" | "clientRelationship" | "rateLimit" | "$transaction"
>;

export type InvitationDependencies = {
  session: (headers: Headers) => Promise<VerifiedSessionInput>;
  database: () => Database;
  origin: string;
  baseUrl: string;
  secret: string;
  sendEmail: SendEmail;
  deliveryDeadlineMs?: number;
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function guarded(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("invitation_request_failed");
    return json({ error: "Invitations are temporarily unavailable. Please try again." }, 503);
  }
}

function rejectQuery(url: URL) {
  if (url.search) throw new RequestError(400, "Unexpected query parameters.");
}

async function authorizeMutation(request: Request, dependencies: InvitationDependencies) {
  if (!isSameOriginMutation(request, dependencies.origin)) {
    throw new RequestError(403, "Request origin is not permitted.");
  }
  const session = await dependencies.session(request.headers);
  const userId = requireTailorCapability(session);
  let input: unknown;
  try {
    input = await readJsonBody(request);
  } catch {
    throw new RequestError(400, "Send a valid JSON invitation request.");
  }
  if (!emptyRequestSchema.safeParse(input).success) {
    throw new RequestError(400, "This request does not accept additional fields.");
  }
  return { session, userId };
}

async function enforceSendLimit(database: Database, dependencies: InvitationDependencies, userId: string) {
  if (!await consumeInvitationLimit(
    database,
    dependencies.secret,
    userId,
    "invitation-send",
    INVITATION_SEND_LIMIT.windowSeconds,
    INVITATION_SEND_LIMIT.max,
  )) {
    throw new RequestError(429, "Too many invitation requests. Please wait and try again.");
  }
}

async function enforceCancelLimit(database: Database, dependencies: InvitationDependencies, userId: string) {
  if (!await consumeInvitationLimit(
    database,
    dependencies.secret,
    userId,
    "invitation-cancel",
    INVITATION_CANCEL_LIMIT.windowSeconds,
    INVITATION_CANCEL_LIMIT.max,
  )) {
    throw new RequestError(429, "Too many invitation cancellation requests. Please wait and try again.");
  }
}

function withDelivery(
  invitation: InvitationRecord,
  delivery: { deliveryState: InvitationRecord["deliveryState"]; deliveryAttemptedAt: Date | null },
) {
  return invitationSummary({
    ...invitation,
    deliveryState: delivery.deliveryState,
    deliveryAttemptedAt: delivery.deliveryAttemptedAt,
  });
}

async function issueAndDeliver(
  dependencies: InvitationDependencies,
  session: VerifiedSessionInput,
  userId: string,
  customerId: string,
  reissue: boolean,
) {
  const database = dependencies.database();
  await enforceSendLimit(database, dependencies, userId);
  const { invitation, token, businessName } = reissue
    ? await reissueInvitation(database, session, customerId)
    : await issueInvitation(database, session, customerId);

  // The invitation transaction has committed. SMTP runs outside that
  // transaction and outside any database lock.
  const delivery = await deliverInvitation(
    {
      database,
      sendEmail: dependencies.sendEmail,
      baseUrl: dependencies.baseUrl,
      ...(dependencies.deliveryDeadlineMs === undefined ? {} : { deadlineMs: dependencies.deliveryDeadlineMs }),
    },
    { invitation, token, businessName },
  );
  return json({ invitation: withDelivery(invitation, delivery) }, 201);
}

export function handleInvitationRequest(
  request: Request,
  dependencies: InvitationDependencies,
  customerId: string,
) {
  return guarded(async () => {
    const method = request.method;
    if (method !== "GET" && method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));

    if (method === "GET") {
      const session = await dependencies.session(request.headers);
      requireTailorCapability(session);
      const invitations = await listInvitations(dependencies.database(), session, customerId);
      return json({ invitations: invitations.map(invitationSummary) });
    }

    const { session, userId } = await authorizeMutation(request, dependencies);
    return issueAndDeliver(dependencies, session, userId, customerId, false);
  });
}

export function handleInvitationReissueRequest(
  request: Request,
  dependencies: InvitationDependencies,
  customerId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    const { session, userId } = await authorizeMutation(request, dependencies);
    return issueAndDeliver(dependencies, session, userId, customerId, true);
  });
}

export function handleInvitationCancelRequest(
  request: Request,
  dependencies: InvitationDependencies,
  customerId: string,
  invitationId: string,
) {
  return guarded(async () => {
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
    rejectQuery(new URL(request.url));
    const { session, userId } = await authorizeMutation(request, dependencies);
    const database = dependencies.database();
    await enforceCancelLimit(database, dependencies, userId);
    const invitation = await cancelInvitation(database, session, customerId, invitationId);
    return json({ invitation: invitationSummary(invitation) });
  });
}
