import { readJsonBody } from "../../lib/request.ts";
import { z } from "zod";
import type { StitchTrackAuth } from "./auth.ts";
import { SESSION_SWITCH_MESSAGE } from "./session-switch.ts";
import { emailSchema, nameSchema, otpSchema, passwordSchema, registrationSchema } from "./validation.ts";
const schemas = {
  "sign-up/email": registrationSchema,
  "sign-in/email": z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict(),
  "email-otp/verify-email": z.object({ email: emailSchema, otp: otpSchema }).strict(),
  "email-otp/send-verification-otp": z.object({ email: emailSchema, type: z.literal("email-verification") }).strict(),
  "request-password-reset": z.object({ email: emailSchema }).strict(),
  "reset-password": z.object({ token: z.string().min(1).max(256), newPassword: passwordSchema }).strict(),
  "update-user": z.object({ name: nameSchema }).strict(),
  "sign-out": z.object({}).strict(),
} as const;
function response(status: number, error?: string) {
  return Response.json(status < 400 ? { success: true } : { error: error ?? (status === 429 ? "Please wait before trying again." : "Unable to complete this request.") },
    { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

async function isSessionSwitchConflict(result: Response) {
  if (result.status !== 403) return false;
  try {
    const body = (await result.clone().json()) as { code?: unknown };
    return body.code === "SESSION_SWITCH_REQUIRED";
  } catch {
    return false;
  }
}

export async function handleAuthRequest(request: Request, getAuth: () => StitchTrackAuth, origin: string) {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/auth/".length);
  if (request.method !== "POST" || !Object.hasOwn(schemas, path)) return response(404);
  if (url.search || request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") return response(403);
  let body: unknown;
  try { body = schemas[path as keyof typeof schemas].parse(await readJsonBody(request)); } catch { return response(400); }
  try {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const result = await getAuth().handler(new Request(origin + "/api/auth/" + path, { method: "POST", headers, body: JSON.stringify(body) }));
    // Better Auth owns cookies. Never return its session tokens, user records, or raw errors.
    const conflict = await isSessionSwitchConflict(result);
    const safe = response(
      result.ok ? 200 : conflict ? 403 : result.status >= 500 ? 503 : result.status === 429 ? 429 : 400,
      conflict ? SESSION_SWITCH_MESSAGE : undefined,
    );
    // Never forward authentication cookies for an unsuccessful result. Capability
    // establishment and session creation must both have succeeded first.
    if (result.ok) for (const cookie of result.headers.getSetCookie()) safe.headers.append("Set-Cookie", cookie);
    if (result.status === 429) safe.headers.set("Retry-After", "60");
    return safe;
  } catch { console.error("auth_request_failed"); return response(503); }
}
