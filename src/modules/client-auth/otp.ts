import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import {
  CLIENT_OTP_DIGITS,
  CLIENT_OTP_MODULUS,
  type ClientChallengePurpose,
} from "./policy.ts";

export type ClientOtpNumberSource = () => number;
export type ClientChallengeOtpBinding = {
  challengeId: string;
  purpose: ClientChallengePurpose;
  email: string;
  invitationId: string | null;
  userId: string | null;
  verifiedEmailId: string | null;
};

const HASH_PATTERN = /^[0-9a-f]{64}$/;
const OTP_PATTERN = /^\d{6}$/;
const HASH_DOMAIN = "stitchtrack:client-challenge:v1";

// CSPRNG source. Keeping the numeric range explicit preserves all six digits,
// including leading zeros, when formatted and persisted only as an HMAC.
export function clientOtpNumber(): number {
  return randomInt(0, CLIENT_OTP_MODULUS);
}

export function createClientOtp(source: ClientOtpNumberSource = clientOtpNumber): string {
  const value = source();
  if (
    !Number.isInteger(value) ||
    value < 0 ||
    value >= CLIENT_OTP_MODULUS
  ) {
    throw new Error("Invalid client OTP value.");
  }
  return String(value).padStart(CLIENT_OTP_DIGITS, "0");
}

export function createClientChallengeId(): string {
  return randomUUID();
}

function encodeField(value: string | null): string {
  if (value === null) return "null:";
  return `s:${Buffer.byteLength(value, "utf8")}:${value}`;
}

function assertBinding(binding: ClientChallengeOtpBinding) {
  const valid =
    binding.challengeId.length > 0 &&
    binding.email === binding.email.toLowerCase() &&
    ((binding.purpose === "INVITATION" &&
      binding.invitationId !== null &&
      binding.userId === null &&
      binding.verifiedEmailId === null) ||
      (binding.purpose === "RETURNING_LOGIN" &&
        binding.invitationId === null &&
        binding.userId !== null &&
        binding.verifiedEmailId !== null));
  if (!valid) throw new Error("Invalid client challenge binding.");
}

// Domain-separated, length-prefixed HMAC-SHA256. The length prefix makes every
// field boundary unambiguous, so changing any purpose, identity, invitation,
// email or challenge component changes the stored digest.
export function createClientChallengeHash(
  binding: ClientChallengeOtpBinding,
  otp: string,
  secret: string,
): string {
  if (!OTP_PATTERN.test(otp)) throw new Error("Invalid client challenge OTP.");
  if (!secret) throw new Error("Client challenge secret is required.");
  assertBinding(binding);
  const canonical = [
    HASH_DOMAIN,
    encodeField(binding.challengeId),
    encodeField(binding.purpose),
    encodeField(binding.email),
    encodeField(binding.invitationId),
    encodeField(binding.userId),
    encodeField(binding.verifiedEmailId),
    encodeField(otp),
  ].join("|");
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

export function matchesClientChallengeHash(
  binding: ClientChallengeOtpBinding,
  otp: string,
  secret: string,
  storedHash: string,
): boolean {
  if (!OTP_PATTERN.test(otp) || !HASH_PATTERN.test(storedHash)) return false;
  let expected: string;
  try {
    expected = createClientChallengeHash(binding, otp, secret);
  } catch {
    return false;
  }
  const expectedBytes = Buffer.from(expected, "hex");
  const storedBytes = Buffer.from(storedHash, "hex");
  if (expectedBytes.length !== storedBytes.length) return false;
  return timingSafeEqual(expectedBytes, storedBytes);
}
