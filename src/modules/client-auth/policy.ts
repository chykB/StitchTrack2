// Approved Task 10C.3 client-challenge constants. The database independently
// enforces the exact five-minute lifetime and the three-attempt cap.
export const CLIENT_OTP_DIGITS = 6;
export const CLIENT_OTP_MODULUS = 1_000_000;
export const CLIENT_CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
export const CLIENT_CHALLENGE_MAX_ATTEMPTS = 3;
export const CLIENT_CHALLENGE_RESEND_SECONDS = 60;

// Overall SMTP deadline for one post-commit OTP delivery attempt. Delivery is
// bounded and ignored after this point; it never writes challenge rows.
export const CLIENT_CHALLENGE_DELIVERY_DEADLINE_MS = 15_000;

export type ClientChallengePurpose = "INVITATION" | "RETURNING_LOGIN";

// Proposed material rate-limit policies, reported for developer approval.
// Email and IP subjects are hashed before persistence. Unresolved IP addresses
// share one fallback bucket instead of skipping IP accounting.
export const UNRESOLVED_CLIENT_IP = "no-trusted-ip";

export type ClientLimitSubject = "email" | "ip";
export type ClientLimitRule = {
  readonly subject: ClientLimitSubject;
  readonly scope: string;
  readonly windowSeconds: number;
  readonly max: number;
};

export const CLIENT_ISSUE_LIMIT_RULES: readonly ClientLimitRule[] = [
  {
    subject: "email",
    scope: "client-challenge-issue-email-cooldown",
    windowSeconds: CLIENT_CHALLENGE_RESEND_SECONDS,
    max: 1,
  },
  {
    subject: "email",
    scope: "client-challenge-issue-email-hour",
    windowSeconds: 60 * 60,
    max: 5,
  },
  {
    subject: "ip",
    scope: "client-challenge-issue-ip-minute",
    windowSeconds: 60,
    max: 5,
  },
  {
    subject: "ip",
    scope: "client-challenge-issue-ip-hour",
    windowSeconds: 60 * 60,
    max: 20,
  },
];

export const CLIENT_VERIFY_LIMIT_RULES: readonly ClientLimitRule[] = [
  {
    subject: "email",
    scope: "client-challenge-verify-email",
    windowSeconds: 5 * 60,
    max: 10,
  },
  {
    subject: "ip",
    scope: "client-challenge-verify-ip",
    windowSeconds: 5 * 60,
    max: 20,
  },
];

// Persistent per-tailor relationship revocation limit. It reuses the approved
// invitation cancellation window and cap with its own hashed scope.
export const RELATIONSHIP_REVOKE_LIMIT = {
  windowSeconds: 60 * 60,
  max: 20,
} as const;
