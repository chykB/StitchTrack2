// An active browser session must never silently change identity or capability.
// Every authentication path that establishes a session checks this policy
// server-side before creating a session or consuming client-auth evidence.
export const SESSION_SWITCH_MESSAGE =
  "Sign out before signing in with a different account or capability.";

export type ExistingAuthSession =
  | {
      user?: { email?: unknown } | null;
      session?: {
        expiresAt?: Date | string | number | null;
        capability?: unknown;
      } | null;
    }
  | null
  | undefined;

export type AuthSessionTarget = {
  email: string;
  capability: "TAILOR" | "CLIENT";
};

function normalizedEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return normalized || null;
}

function expiryTime(value: unknown): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? time : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  return null;
}

// Returns true only when an active, valid existing session would be replaced
// by authenticating as a different identity or capability. Missing, expired,
// invalid, or revoked sessions do not block normal authentication.
export function isConflictingSession(
  existing: ExistingAuthSession,
  target: AuthSessionTarget,
  now: number = Date.now(),
): boolean {
  if (!existing || !existing.session) return false;
  const expiresAt = expiryTime(existing.session.expiresAt);
  if (expiresAt === null || expiresAt <= now) return false;
  const existingEmail = normalizedEmail(existing.user?.email);
  const targetEmail = normalizedEmail(target.email);
  if (!existingEmail || !targetEmail || existingEmail !== targetEmail) {
    return true;
  }
  const existingCapability = existing.session.capability;
  if (existingCapability !== "TAILOR" && existingCapability !== "CLIENT") {
    return true;
  }
  if (target.capability !== "TAILOR" && target.capability !== "CLIENT") {
    return true;
  }
  return existingCapability !== target.capability;
}
