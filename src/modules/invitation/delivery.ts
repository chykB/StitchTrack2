import type { ClientInvitation, PrismaClient } from "../../generated/prisma/client.ts";
import { invitationEmail, type SendEmail } from "../auth/email.ts";
import { INVITATION_DELIVERY_DEADLINE_MS } from "./policy.ts";

export type DeliveryState = "PENDING" | "SENT" | "FAILED" | "UNCERTAIN";

export type DeliveryResult = {
  deliveryState: DeliveryState;
  deliveryAttemptedAt: Date | null;
};

type Database = Pick<PrismaClient, "clientInvitation">;

export type DeliveryDependencies = {
  database: Database;
  sendEmail: SendEmail;
  baseUrl: string;
  deadlineMs?: number;
};

type DeliveryInput = {
  invitation: ClientInvitation;
  token: string;
  businessName: string;
};

function invitationUrl(baseUrl: string, token: string) {
  return baseUrl.replace(/\/+$/, "") + "/client/invite#token=" + encodeURIComponent(token);
}

// Sends once, after the invitation transaction commits, bounded by an overall
// deadline. Only SMTP acceptance is recorded; inbox delivery is never claimed.
// A late SMTP completion is ignored: the invitation row may gain a truthful
// delivery outcome only while this call is waiting, and `state` is never
// written here, so cancellation or a replacement invitation is never undone.
export async function deliverInvitation(
  dependencies: DeliveryDependencies,
  input: DeliveryInput,
): Promise<DeliveryResult> {
  const deadlineMs = dependencies.deadlineMs ?? INVITATION_DELIVERY_DEADLINE_MS;
  const attemptedAt = new Date();
  const sending = dependencies.sendEmail(invitationEmail(input.invitation.email, {
    businessName: input.businessName,
    url: invitationUrl(dependencies.baseUrl, input.token),
    expiresAt: input.invitation.expiresAt,
  }));
  // The timeout path must not leave an unhandled rejection behind.
  sending.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: DeliveryState;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), deadlineMs);
    });
    const outcome = await Promise.race([
      sending.then(() => "sent" as const, () => "failed" as const),
      timeout,
    ]);
    state = outcome === "sent" ? "SENT" : outcome === "failed" ? "FAILED" : "UNCERTAIN";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  const smtpAcceptedAt = state === "SENT" ? new Date() : null;
  try {
    const updated = await dependencies.database.clientInvitation.updateMany({
      where: { id: input.invitation.id },
      data: {
        deliveryState: state,
        deliveryAttemptedAt: attemptedAt,
        smtpAcceptedAt,
      },
    });
    if (updated.count !== 1) throw new Error("invitation delivery state row missing");
  } catch {
    // The committed invitation remains PENDING, which truthfully means the
    // outcome was not recorded. A controlled reissue remains available.
    console.error("invitation_delivery_state_failed");
    return { deliveryState: "PENDING", deliveryAttemptedAt: null };
  }

  return { deliveryState: state, deliveryAttemptedAt: attemptedAt };
}
