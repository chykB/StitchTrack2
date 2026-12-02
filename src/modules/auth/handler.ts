import { z } from "zod";
import type { StitchTrackAuth } from "./auth.ts";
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
function response(status: number) {
  return Response.json(status < 400 ? { success: true } : { error: status === 429 ? "Please wait before trying again." : "Unable to complete this request." },
    { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
async function readBody(request: Request) {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("JSON required");
  const reader = request.body?.getReader(); if (!reader) throw new Error("Body required");
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length;
      if (length > 8192) { await reader.cancel(); throw new Error("Body too large"); } chunks.push(part.value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function handleAuthRequest(request: Request, getAuth: () => StitchTrackAuth, origin: string) {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/auth/".length);
  if (request.method !== "POST" || !Object.hasOwn(schemas, path)) return response(404);
  if (url.search || request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") return response(403);
  let body: unknown;
  try { body = schemas[path as keyof typeof schemas].parse(await readBody(request)); } catch { return response(400); }
  try {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    const result = await getAuth().handler(new Request(origin + "/api/auth/" + path, { method: "POST", headers, body: JSON.stringify(body) }));
    // Better Auth owns cookies. Never return its session tokens, user records, or raw errors.
    const safe = response(result.ok ? 200 : result.status >= 500 ? 503 : result.status === 429 ? 429 : 400);
    for (const cookie of result.headers.getSetCookie()) safe.headers.append("Set-Cookie", cookie);
    if (result.status === 429) safe.headers.set("Retry-After", "60");
    return safe;
  } catch { console.error("auth_request_failed"); return response(503); }
}
