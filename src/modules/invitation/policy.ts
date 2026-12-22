// Approved Task 10C.2 invitation constants. The database enforces the exact
// 72-hour lifetime and the delivery-state timestamp rules independently.
export const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
export const INVITATION_TOKEN_BYTES = 32;

// Overall SMTP deadline for one post-commit invitation delivery attempt. No
// repository-configured hosting limit is smaller; deployed functions must allow
// at least this long when they await the invitation response.
export const INVITATION_DELIVERY_DEADLINE_MS = 15_000;

// Persistent per-tailor limits. Issue and reissue share one send budget so
// alternating endpoints cannot bypass it.
export const INVITATION_SEND_LIMIT = { windowSeconds: 60 * 60, max: 10 } as const;
export const INVITATION_CANCEL_LIMIT = { windowSeconds: 60 * 60, max: 20 } as const;

// Status responses are bounded; the current pending invitation is always newest.
export const INVITATION_HISTORY_LIMIT = 20;
