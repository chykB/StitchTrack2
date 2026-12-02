export const TERMS_VERSION = "demo-2026-11-27";
export const AUTH_VIEWS = ["login", "signup", "verify-email", "forgot-password", "reset-password", "terms", "privacy"] as const;
export type AuthView = typeof AUTH_VIEWS[number];
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
export const OTP_SECONDS = 5 * 60;
export const OTP_ATTEMPTS = 3;
export const RESEND_SECONDS = 60;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;
export function isAuthView(value: string): value is AuthView {
  return AUTH_VIEWS.some((view) => view === value);
}
