import { clientChallengeEmail, type SendEmail } from "../auth/email.ts";
import { CLIENT_CHALLENGE_DELIVERY_DEADLINE_MS } from "./policy.ts";

export type ClientChallengeDeliveryResult = "accepted" | "failed" | "uncertain";

export type ClientChallengeDeliveryDependencies = {
  sendEmail: SendEmail;
  deadlineMs?: number;
};

// Sends one OTP only after the caller's challenge transaction has committed.
// Delivery is bounded and never writes challenge rows: a late SMTP completion
// cannot mutate a replacement or superseded challenge. SMTP acceptance is not
// proof of inbox delivery, so the result reports only accepted/failed/uncertain.
export async function deliverClientChallengeOtp(
  dependencies: ClientChallengeDeliveryDependencies,
  input: { email: string; otp: string },
): Promise<ClientChallengeDeliveryResult> {
  const deadlineMs = dependencies.deadlineMs ?? CLIENT_CHALLENGE_DELIVERY_DEADLINE_MS;
  let sending: Promise<void>;
  try {
    sending = Promise.resolve(
      dependencies.sendEmail(clientChallengeEmail(input.email, input.otp)),
    );
  } catch {
    console.error("client_challenge_delivery_failed");
    return "failed";
  }
  // The timeout path must not leave an unhandled rejection behind.
  sending.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: ClientChallengeDeliveryResult;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), deadlineMs);
    });
    const outcome = await Promise.race([
      sending.then(() => "accepted" as const, () => "failed" as const),
      timeout,
    ]);
    result = outcome === "accepted" ? "accepted" : outcome === "failed" ? "failed" : "uncertain";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (result === "failed") console.error("client_challenge_delivery_failed");
  if (result === "uncertain") console.error("client_challenge_delivery_uncertain");
  return result;
}
