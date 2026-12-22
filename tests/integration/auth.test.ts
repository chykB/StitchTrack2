import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
const target = (() => { try { return approvedAuthTarget(process.argv.slice(2)); } catch { console.error("Authentication database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database."); process.exit(1); } })();
const db = await openApprovedAuthDatabase(target);
const { prismaAdapter } = await import("better-auth/adapters/prisma");
const { createAuth } = await import("../../src/modules/auth/auth.ts");
const { handleAuthRequest } = await import("../../src/modules/auth/handler.ts");
const { consumeEmailLimit } = await import("../../src/modules/auth/email-limits.ts");
const email = "auth-" + randomUUID() + "@example.invalid";
const messages: import("../../src/modules/auth/email.ts").AuthEmail[] = [];
const tasks: (() => Promise<void>)[] = [];
const origin = "http://localhost:3000";
const auth = createAuth({ database: prismaAdapter(db, { provider: "postgresql", transaction: true }),
  enrollment: {
    has: async (userId) => Boolean(await db.tailorEnrollment.findUnique({ where: { userId }, select: { id: true } })),
    ensure: async (userId) => { await db.tailorEnrollment.upsert({ where: { userId }, create: { userId }, update: {} }); },
  },
  env: { BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomUUID() + randomUUID() },
  sendEmail: async message => { messages.push(message); }, schedule: task => { tasks.push(task); } });
const post = async (path: string, body: unknown, cookie = "") => {
  const response = await handleAuthRequest(new Request(origin + "/api/auth/" + path, { method: "POST", headers: { origin, "content-type": "application/json", cookie }, body: JSON.stringify(body) }), () => auth, origin);
  for (const task of tasks.splice(0)) await task(); return response;
};
const cookie = (response: Response) => response.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
let stage = "registration"; let failed = false;
try {
  const password = "Synthetic-integration-password-123";
  assert.equal((await post("sign-up/email", { name: "Synthetic integration tailor", email, password, termsAccepted: true })).status, 200);
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  assert.ok(user.termsVersion && user.termsAcceptedAt); assert.equal(user.emailVerified, false);
  assert.ok(await db.tailorEnrollment.findUnique({ where: { userId: user.id } }), "Registration must persist enrollment evidence before verification.");
  assert.equal((await post("sign-in/email", { email, password })).status, 400);
  stage = "atomic email limiter initial insert";
  const ctx = await auth.$context;
  const decisions = await Promise.all(Array.from({ length: 8 }, () => consumeEmailLimit(ctx.adapter, "synthetic-key", email, "concurrency-fixture", 60, 1)));
  assert.equal(decisions.filter(Boolean).length, 1);
  stage = "OTP replay under concurrency";
  const otp = messages[0].text.match(/\b(\d{6})\b/)![1];
  const verified = await Promise.all([post("email-otp/verify-email", { email, otp }), post("email-otp/verify-email", { email, otp })]);
  assert.deepEqual(verified.map(r => r.status).sort(), [200, 400]);
  stage = "login and committed session";
  const login = await post("sign-in/email", { email, password }); assert.equal(login.status, 200);
  const sessionCookie = cookie(login);
  const sessionHeaders = new Headers({ cookie: sessionCookie });
  const session = await auth.api.getSession({ headers: sessionHeaders }); assert.ok(session);
  assert.equal(session.session.capability, "TAILOR");
  assert.equal(session.session.expiresAt.getTime() - session.session.createdAt.getTime(), 604800000);
  stage = "server-owned capability and blocked credential endpoints";
  await assert.rejects(auth.api.updateSession({ body: { capability: "CLIENT" }, headers: sessionHeaders }));
  await assert.rejects(auth.api.setPassword({ body: { newPassword: password + "set" }, headers: sessionHeaders }));
  const direct = auth.api as unknown as Record<string, (input: { body: unknown; headers: Headers }) => Promise<unknown>>;
  await assert.rejects(direct.signInEmailOTP({ body: { email, otp: "123456" }, headers: sessionHeaders }));
  await assert.rejects(direct.requestPasswordResetEmailOTP({ body: { email }, headers: sessionHeaders }));
  assert.equal((await auth.api.getSession({ headers: sessionHeaders }))!.session.capability, "TAILOR");
  stage = "password reset and session revocation";
  assert.equal((await post("request-password-reset", { email })).status, 200);
  const resetUrl = messages.at(-1)!.text.match(/http[^\s]+/)![0];
  const token = new URLSearchParams(new URL(resetUrl).hash.slice(1)).get("token")!;
  const resetResults = await Promise.all([post("reset-password", { token, newPassword: password + "next" }), post("reset-password", { token, newPassword: password + "other" })]);
  assert.deepEqual(resetResults.map(r => r.status).sort(), [200, 400]);
  assert.equal(await db.session.count({ where: { userId: user.id } }), 0);
  assert.equal(await auth.api.getSession({ headers: new Headers({ cookie: sessionCookie }) }), null);
  stage = "independent client persistence";
  const reader = await openApprovedAuthDatabase(target);
  try { assert.equal((await reader.user.findUniqueOrThrow({ where: { email } })).emailVerified, true); } finally { await reader.$disconnect(); }
} catch { failed = true; console.error("Authentication integration check failed at: " + stage); }
finally {
  try {
    const user = await db.user.findUnique({ where: { email } });
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteVerificationByIdentifier("email-verification-otp-" + email);
    if (user) {
      await db.tailorEnrollment.deleteMany({ where: { userId: user.id } });
      await db.verification.deleteMany({ where: { value: user.id } });
      await db.user.delete({ where: { id: user.id } });
    }
  } catch { failed = true; console.error("Authentication fixture cleanup failed."); }
  await db.$disconnect();
}
if (failed) process.exitCode = 1; else console.log("Guarded authentication integration passed with mocked email. Only synthetic fixtures were used.");
