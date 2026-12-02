import { createHmac } from "node:crypto";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { getAuthConfig } from "./config.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { recoveryEmail, verificationEmail, type SendEmail } from "./email.ts";
import { consumeEmailLimit } from "./email-limits.ts";
import { emailSchema, nameSchema, otpSchema, passwordSchema, registrationSchema } from "./validation.ts";
import { OTP_ATTEMPTS, OTP_SECONDS, PASSWORD_MAX, PASSWORD_MIN, RESEND_SECONDS, SESSION_SECONDS, TERMS_VERSION } from "./policy.ts";

export function createAuth(input: {
  database: BetterAuthOptions["database"];
  sendEmail: SendEmail;
  schedule: (task: () => Promise<void>) => void;
  env?: Record<string, string | undefined>;
}) {
  const config = getAuthConfig(input.env);
  const deliver = (message: Parameters<SendEmail>[0]) => input.schedule(async () => {
    try { await input.sendEmail(message); }
    catch { console.error("auth_email_delivery_failed"); }
  });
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
    session: { expiresIn: SESSION_SECONDS, disableSessionRefresh: true, cookieCache: { enabled: false } },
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
    plugins: [emailOTP({
      otpLength: 6, expiresIn: OTP_SECONDS, allowedAttempts: OTP_ATTEMPTS,
      disableSignUp: true, overrideDefaultEmailVerification: true, resendStrategy: "rotate",
      storeOTP: { hash: async (otp) => createHmac("sha256", config.secret).update("email-otp:" + otp).digest("hex") },
      sendVerificationOTP: async ({ email, otp, type }) => {
        if (type !== "email-verification") throw new Error("Unsupported verification purpose.");
        deliver(verificationEmail(email, otp));
      },
    })],
    hooks: { before: createAuthMiddleware(async (ctx) => {
      const invalid = () => { throw new APIError("BAD_REQUEST", { message: "Invalid request." }); };
      const path = ctx.path;
      if (path === "/sign-up/email" && !registrationSchema.safeParse(ctx.body).success) invalid();
      if (path === "/email-otp/verify-email" && !otpSchema.safeParse(ctx.body?.otp).success) invalid();
      if (path === "/email-otp/send-verification-otp" && ctx.body?.type !== "email-verification") invalid();
      if (path === "/reset-password" && !passwordSchema.safeParse(ctx.body?.newPassword).success) invalid();
      if (path === "/update-user") {
        if (!nameSchema.safeParse(ctx.body?.name).success) invalid();
        const session = await ctx.context.internalAdapter.findSession(await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret) || "");
        if (!session?.user.emailVerified) throw new APIError("UNAUTHORIZED", { message: "Sign in required." });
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
        if (path === "/sign-in/email") await limit("login", 900, 5);
        if (path === "/email-otp/verify-email") await limit("verify", 300, 10);
        if (path === "/sign-up/email" || path === "/email-otp/send-verification-otp") {
          await limit("verification-hour", 3600, 5);
          await limit("verification-cooldown", RESEND_SECONDS, 1);
        }
        if (path === "/request-password-reset") {
          await limit("recovery-hour", 3600, 5);
          await limit("recovery-cooldown", RESEND_SECONDS, 1);
        }
      }
    }) },
    databaseHooks: {
      user: { create: { before: async (user, ctx) => {
        const parsed = registrationSchema.safeParse(ctx?.body);
        if (ctx?.path !== "/sign-up/email" || !parsed.success) throw new APIError("BAD_REQUEST", { message: "Terms acceptance is required." });
        return { data: { ...user, name: parsed.data.name, termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() } };
      } } },
      session: { create: { before: async (session, ctx) => {
        const user = await ctx?.context.internalAdapter.findUserById(session.userId);
        if (!user?.emailVerified || !("termsVersion" in user && user.termsVersion) || !("termsAcceptedAt" in user && user.termsAcceptedAt)) return false;
        return { data: { ...session, expiresAt: new Date(new Date(session.createdAt).getTime() + SESSION_SECONDS * 1000) } };
      } } },
    },
  });
}
export type StitchTrackAuth = ReturnType<typeof createAuth>;
