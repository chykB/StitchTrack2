// Presentation-only helpers for the tailor invitation interface. They never
// receive or return tokens, token hashes, acceptor identifiers or SMTP
// evidence, so they cannot leak internal invitation state.
export type InvitationState = "PENDING" | "ACCEPTED" | "CANCELLED";
export type InvitationDeliveryState = "PENDING" | "SENT" | "FAILED" | "UNCERTAIN";

export type InvitationDisplayStatus = "Pending" | "Expired" | "Accepted" | "Cancelled";

function expiryTime(value: string | Date): number | null {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

// An accepted or cancelled invitation keeps that historical outcome even after
// its original expiry. Only an unexpired PENDING invitation is "Pending"; a
// PENDING invitation past its expiry is shown as "Expired" and cannot be used.
export function invitationDisplayStatus(
  invitation: { state: InvitationState; expiresAt: string | Date },
  now: number = Date.now(),
): InvitationDisplayStatus {
  if (invitation.state === "ACCEPTED") return "Accepted";
  if (invitation.state === "CANCELLED") return "Cancelled";
  const expiry = expiryTime(invitation.expiresAt);
  return expiry !== null && expiry <= now ? "Expired" : "Pending";
}

export type DeliveryDescription = {
  label: string;
  detail: string;
};

// SENT means only that the mail server accepted the message. Inbox delivery is
// never claimed because SMTP acceptance cannot prove it.
export function deliveryDescription(state: InvitationDeliveryState): DeliveryDescription {
  switch (state) {
    case "SENT":
      return {
        label: "Sent",
        detail:
          "The email service accepted the message. This does not confirm it reached the inbox; ask the client to check their spam folder.",
      };
    case "FAILED":
      return {
        label: "Not sent",
        detail:
          "The email service did not accept the message. Reissue the invitation to try again.",
      };
    case "UNCERTAIN":
      return {
        label: "Delivery uncertain",
        detail:
          "The email result was unclear, so the message may or may not have been sent. Reissue the invitation if the client did not receive it.",
      };
    case "PENDING":
    default:
      return {
        label: "Not yet sent",
        detail: "The invitation has not been handed to the email service.",
      };
  }
}
