import { createHmac } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import {
  clientChallengesPlugin,
  isClientChallengeOperationId,
  type ClientChallengesPluginOptions,
} from "../client-auth/plugin.ts";
import { getAuthConfig } from "./config.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { recoveryEmail, verificationEmail, type SendEmail } from "./email.ts";
import { consumeEmailLimit } from "./email-limits.ts";
import { isConflictingSession, SESSION_SWITCH_MESSAGE } from "./session-switch.ts";
import { emailSchema, nameSchema, otpSchema, passwordSchema, registrationSchema } from "./validation.ts";
import { OTP_ATTEMPTS, OTP_SECONDS, PASSWORD_MAX, PASSWORD_MIN, RESEND_SECONDS, SESSION_SECONDS, TERMS_VERSION } from "./policy.ts";

export type TailorEnrollmentStore = {
  has(userId: string): Promise<boolean>;
  ensure(userId: string): Promise<void>;
};

export type ClientChallengeAuthConfig = Omit<
  ClientChallengesPluginOptions,
  "secret" | "sendEmail"
>;

// These endpoints could create a session without tailor password
// authentication, change credentials without existing credential evidence, or
// set a password on an unproven identity. They must stay unreachable through
// both the HTTP router and direct auth.api calls.
const BLOCKED_PATHS = new Set([
  "/sign-in/email-otp",
  "/email-otp/check-verification-otp",
  "/email-otp/request-password-reset",
  "/email-otp/reset-password",
  "/forget-password/email-otp",
]);
const RESET_RESPONSE = {
  status: true,
  message: "If this email exists in our system, check your email for the reset link",
};

export function createAuth(input: {
  database: BetterAuthOptions["database"];
  enrollment: TailorEnrollmentStore;
  sendEmail: SendEmail;
  schedule: (task: () => Promise<void>) => void;
  env?: Record<string, string | undefined>;
  clientChallenges?: ClientChallengeAuthConfig;
}) {
  const config = getAuthConfig(input.env);
  const deliver = (message: Parameters<SendEmail>[0]) => input.schedule(async () => {
    try { await input.sendEmail(message); }
    catch { console.error("auth_email_delivery_failed"); }
  });
  // Enrollment is evidence, never inferred from business ownership. Reads fail
  // closed; the sign-in repair path may create missing evidence only after the
  // identity proves its password.
  const enrollment = {
    has: async (userId: string) => {
      try { return await input.enrollment.has(userId); }
      catch { return false; }
    },
    establish: async (userId: string) => {
      try {
        if (await input.enrollment.has(userId)) return true;
        await input.enrollment.ensure(userId);
        return await input.enrollment.has(userId);
      } catch {
        console.error("tailor_enrollment_failed");
        return false;
      }
    },
  };
  type CredentialContext = {
    context: { internalAdapter: { findCredentialAccount(userId: string): Promise<{ password?: string | null } | null> } };
  };
  const credentialPassword = async (ctx: CredentialContext, userId: string) => {
    try { return Boolean((await ctx.context.internalAdapter.findCredentialAccount(userId))?.password); }
    catch { return false; }
  };
  const recoveryEligible = async (ctx: CredentialContext, userId: string) =>
    await enrollment.has(userId) && await credentialPassword(ctx, userId);
  return betterAuth({
    appName: "StitchTrack", baseURL: config.baseURL, secret: config.secret,
    database: input.database, trustedOrigins: [config.baseURL], telemetry: { enabled: false },
    logger: { disabled: true }, onAPIError: { throw: true },
    emailAndPassword: {
      enabled: true, requireEmailVerification: true, autoSignIn: false,
      minPasswordLength: PASSWORD_MIN, maxPasswordLength: PASSWORD_MAX,
      password: { hash: hashPassword, verify: verifyPassword },
      resetPasswordTokenExpiresIn: 15 * 60, revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        if (user.emailVerified) deliver(recoveryEmail(user.email, config.baseURL + "/auth/reset-password#token=" + encodeURIComponent(token)));
      },
    },
    emailVerification: { sendOnSignUp: true, sendOnSignIn: false, autoSignInAfterVerification: false },
    session: {
      expiresIn: SESSION_SECONDS, disableSessionRefresh: true, cookieCache: { enabled: false },
      additionalFields: {
        // Server-owned. Never accepted from request bodies or /update-session.
        capability: { type: "string", required: false, input: false, defaultValue: "NONE", returned: true },
      },
    },
    verification: { storeIdentifier: "hashed" },
    user: { additionalFields: {
      termsVersion: { type: "string", required: false, input: false, returned: false },
      termsAcceptedAt: { type: "date", required: false, input: false, returned: false },
    } },
    advanced: {
      useSecureCookies: config.baseURL.startsWith("https:"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
      ipAddress: { ipAddressHeaders: config.hosted ? ["x-vercel-forwarded-for"] : [] },
    },
    rateLimit: {
      enabled: true, storage: "database",
      // Retain email counters for the longest email window when Better Auth prunes.
      window: 3600, max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/email-otp/send-verification-otp": { window: 60, max: 5 },
        "/email-otp/verify-email": { window: 60, max: 10 },
        "/request-password-reset": { window: 60, max: 5 },
        "/reset-password": { window: 60, max: 5 },
        "/update-user": { window: 60, max: 10 },
        "/sign-out": { window: 60, max: 10 },
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6, expiresIn: OTP_SECONDS, allowedAttempts: OTP_ATTEMPTS,
        disableSignUp: true, overrideDefaultEmailVerification: true, resendStrategy: "rotate",
        storeOTP: { hash: async (otp) => createHmac("sha256", config.secret).update("email-otp:" + otp).digest("hex") },
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "email-verification") throw new Error("Unsupported verification purpose.");
          deliver(verificationEmail(email, otp));
        },
      }),
      ...(input.clientChallenges ? [clientChallengesPlugin({
        ...input.clientChallenges,
        secret: config.secret,
        sendEmail: input.sendEmail,
      })] : []),
    ],
    hooks: { before: createAuthMiddleware(async (ctx) => {
      const invalid = () => { throw new APIError("BAD_REQUEST", { message: "Invalid request." }); };
      const path = ctx.path;
      const operationId = (ctx as { operationId?: unknown }).operationId;
      // Only the exact server-only client-challenge operations may pass the
      // pathless surface. setPassword and every other pathless endpoint remain
      // unreachable through both the router and direct auth.api calls.
      if (
        input.clientChallenges &&
        (!path || path === "/") &&
        isClientChallengeOperationId(operationId)
      ) {
        return;
      }
      // Server-only endpoints are dispatched without a route path and surface
      // here as "/". Keeping that surface closed also disables setPassword.
      if (!path || path === "/" || BLOCKED_PATHS.has(path)) throw new APIError("NOT_FOUND", { message: "Not found." });
      if (path === "/sign-up/email" && !registrationSchema.safeParse(ctx.body).success) invalid();
      if (path === "/email-otp/verify-email" && !otpSchema.safeParse(ctx.body?.otp).success) invalid();
      if (path === "/email-otp/send-verification-otp" && ctx.body?.type !== "email-verification") invalid();
      if (path === "/reset-password" && !passwordSchema.safeParse(ctx.body?.newPassword).success) invalid();
      if (path === "/update-user" || path === "/change-password") {
        if (path === "/update-user" && !nameSchema.safeParse(ctx.body?.name).success) invalid();
        const session = await ctx.context.internalAdapter.findSession(await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret) || "");
        if (!session?.user.emailVerified) throw new APIError("UNAUTHORIZED", { message: "Sign in required." });
        // Account settings and credential changes are tailor operations. A
        // verified identity without TAILOR capability is still denied.
        if (session.session.capability !== "TAILOR") throw new APIError("FORBIDDEN", { message: "Tailor access required." });
      }
      if (ctx.body?.email !== undefined) {
        const parsed = emailSchema.safeParse(ctx.body.email);
        if (!parsed.success) invalid();
        const email = parsed.data!;
        ctx.body.email = email;
        const limit = async (scope: string, window: number, max: number) => {
          if (!await consumeEmailLimit(ctx.context.adapter, config.secret, email, scope, window, max))
            throw new APIError("TOO_MANY_REQUESTS", { message: "Please wait before trying again." });
        };
        if (path === "/sign-in/email") {
          await limit("login", 900, 5);
          const token = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
          const existing = token ? await ctx.context.internalAdapter.findSession(token) : null;
          if (isConflictingSession(existing, { email, capability: "TAILOR" })) {
            throw new APIError("FORBIDDEN", {
              message: SESSION_SWITCH_MESSAGE,
              code: "SESSION_SWITCH_REQUIRED",
            });
          }
        }
        if (path === "/email-otp/verify-email") await limit("verify", 300, 10);
        if (path === "/sign-up/email" || path === "/email-otp/send-verification-otp") {
          await limit("verification-hour", 3600, 5);
          await limit("verification-cooldown", RESEND_SECONDS, 1);
        }
        if (path === "/request-password-reset") {
          await limit("recovery-hour", 3600, 5);
          await limit("recovery-cooldown", RESEND_SECONDS, 1);
          const user = await ctx.context.internalAdapter.findUserByEmail(email);
          if (!user?.user.emailVerified || !await recoveryEligible(ctx, user.user.id)) return ctx.json(RESET_RESPONSE);
        }
      }
      if (path === "/reset-password") {
        const token = ctx.body?.token;
        if (typeof token !== "string" || !token) invalid();
        const verification = await ctx.context.internalAdapter.findVerificationValue("reset-password:" + token);
        if (!verification || verification.expiresAt < new Date()) throw new APIError("BAD_REQUEST", { message: "Invalid token." });
        const user = await ctx.context.internalAdapter.findUserById(verification.value);
        // Passwordless identities can never acquire a credential through recovery.
        if (!user?.emailVerified || !await recoveryEligible(ctx, user.id)) throw new APIError("BAD_REQUEST", { message: "Invalid token." });
      }
    }) },
    databaseHooks: {
      user: { create: { before: async (user, ctx) => {
        const parsed = registrationSchema.safeParse(ctx?.body);
        if (ctx?.path !== "/sign-up/email" || !parsed.success) throw new APIError("BAD_REQUEST", { message: "Terms acceptance is required." });
        return { data: { ...user, name: parsed.data.name, termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() } };
      } } },
      account: { create: { after: async (account, ctx) => {
        // Registration already proves Terms evidence and writes a credential
        // account. User and account creation run inside Better Auth's database
        // transaction, so enrollment is deferred until after the response and
        // commit. Failure must not fail the committed registration; sign-in
        // repairs missing evidence before granting TAILOR.
        if (ctx?.path !== "/sign-up/email" || account.providerId !== "credential" || !account.password) return;
        const userId = account.userId;
        input.schedule(async () => { await enrollment.establish(userId); });
      } } },
      session: { create: { before: async (session, ctx) => {
        const user = await ctx?.context.internalAdapter.findUserById(session.userId);
        if (!user?.emailVerified || !("termsVersion" in user && user.termsVersion) || !("termsAcceptedAt" in user && user.termsAcceptedAt)) return false;
        // Every new session starts without capability. Only a successful
        // password sign-in for an enrolled tailor may establish TAILOR.
        let capability = "NONE";
        if (ctx?.path === "/sign-in/email") {
          if (!await credentialPassword(ctx, session.userId)) return false;
          if (!await enrollment.establish(session.userId)) return false;
          capability = "TAILOR";
        }
        return { data: { ...session, capability, expiresAt: new Date(new Date(session.createdAt).getTime() + SESSION_SECONDS * 1000) } };
      } } },
    },
  });
}
export type StitchTrackAuth = ReturnType<typeof createAuth>;
