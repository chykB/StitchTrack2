import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { authFixture, cookies, TEST_PASSWORD, TEST_ORIGIN } from "../helpers/auth-fixture.ts";
import { TERMS_VERSION, SESSION_SECONDS } from "../../src/modules/auth/policy.ts";
import { hashPassword, verifyPassword } from "../../src/modules/auth/password.ts";
import { getAuthConfig } from "../../src/modules/auth/config.ts";
import { smtpOptions, recoveryEmail, verificationEmail } from "../../src/modules/auth/email.ts";
import { handleAuthRequest } from "../../src/modules/auth/handler.ts";
import { consumeEmailLimit } from "../../src/modules/auth/email-limits.ts";
import {
  isConflictingSession,
  SESSION_SWITCH_MESSAGE,
} from "../../src/modules/auth/session-switch.ts";

test("registration requires explicit Terms acceptance and stores server-owned evidence", async () => {
  const f = authFixture();
  assert.equal((await f.post("sign-up/email", { name: "Tailor", email: "tailor@example.invalid", password: TEST_PASSWORD })).status, 400);
  assert.equal(f.records.user.length, 0);
  assert.equal((await f.register()).status, 200);
  assert.equal(f.records.user[0].termsVersion, TERMS_VERSION);
  assert.ok(f.records.user[0].termsAcceptedAt instanceof Date);
  assert.equal(f.records.user[0].emailVerified, false);
  assert.equal(f.enrollments.has(String(f.records.user[0].id)), true);
  assert.equal(f.records.session.length, 0);
  assert.match(String(f.records.account[0].password), /^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
  assert.equal(f.messages.length, 1);
  assert.ok(!JSON.stringify(f.records.verification).includes(f.code()));
});
test("Argon2id uses the approved parameters and independent salts", async () => {
  const a = await hashPassword(TEST_PASSWORD); const b = await hashPassword(TEST_PASSWORD);
  assert.notEqual(a, b); assert.match(a, /m=65536,t=3,p=1/);
  assert.equal(await verifyPassword({ hash: a, password: TEST_PASSWORD }), true);
  assert.equal(await verifyPassword({ hash: a, password: "wrong" }), false);
  assert.equal(await verifyPassword({ hash: "invalid", password: TEST_PASSWORD }), false);
});
test("verification preserves leading zeroes and consumes the code only once", async () => {
  assert.match(verificationEmail("tailor@example.invalid", "001234").text, /001234/);
  const f = authFixture(); await f.register(); const otp = f.code();
  const result = await Promise.all([f.post("email-otp/verify-email", { email: "tailor@example.invalid", otp }), f.post("email-otp/verify-email", { email: "tailor@example.invalid", otp })]);
  assert.deepEqual(result.map(r => r.status).sort(), [200, 400]);
  assert.equal(f.records.user[0].emailVerified, true);
});
test("expired codes and codes after three incorrect attempts are rejected", async () => {
  const f = authFixture(); await f.register(); const otp = f.code();
  const expiry = f.records.verification[0].expiresAt as Date;
  assert.ok(expiry.getTime() - Date.now() > 290_000 && expiry.getTime() - Date.now() <= 300_000);
  const wrong = otp === "000000" ? "111111" : "000000";
  for (let i = 0; i < 3; i++) assert.equal((await f.post("email-otp/verify-email", { email: "tailor@example.invalid", otp: wrong })).status, 400);
  assert.equal((await f.verify()).status, 400);
  const expired = authFixture(); await expired.register(); expired.records.verification[0].expiresAt = new Date(Date.now() - 1);
  assert.equal((await expired.verify()).status, 400);
});
test("resend cooldown is shared with signup and concurrent resends cannot bypass it", async () => {
  const f = authFixture(); await f.register();
  const send = () => f.post("email-otp/send-verification-otp", { email: "tailor@example.invalid", type: "email-verification" });
  assert.equal((await send()).status, 429); assert.equal(f.messages.length, 1);
  for (const row of f.records.rateLimit) row.lastRequest = Date.now() - 61_000;
  const results = await Promise.all([send(), send()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 429]); assert.equal(f.messages.length, 2);
});
test("email limits are case-insensitive, atomic, and reset at the boundary", async () => {
  const f = authFixture(); const ctx = await f.auth.$context;
  const consume = (email: string, now: number) => consumeEmailLimit(ctx.adapter, "synthetic-key", email, "cooldown", 60, 1, now);
  assert.equal(await consume("A@example.invalid", 1000), true);
  assert.equal(await consume("a@example.invalid", 1000), false);
  assert.equal(await consume("a@example.invalid", 60_999), false);
  assert.equal(await consume("a@example.invalid", 61_000), true);
});
test("account and IP login limits are enforced independently", async () => {
  const f = authFixture();
  for (let i = 0; i < 5; i++) assert.equal((await f.login()).status, 400);
  assert.equal((await f.login()).status, 429);
  const ip = authFixture();
  for (let i = 0; i < 10; i++) assert.equal((await ip.login("missing" + i + "@example.invalid")).status, 400);
  assert.equal((await ip.login("another@example.invalid")).status, 429);
});
test("unverified users cannot log in or change settings; verified sessions expire absolutely", async () => {
  const f = authFixture(); await f.register(); assert.equal((await f.login()).status, 400);
  assert.equal((await f.post("update-user", { name: "Other name" })).status, 400);
  await f.verify(); const login = await f.login(); assert.equal(login.status, 200);
  assert.deepEqual(await login.clone().json(), { success: true });
  const cookie = cookies(login); assert.match(login.headers.get("set-cookie")!, /HttpOnly/i); assert.match(login.headers.get("set-cookie")!, /SameSite=Lax/i);
  const session = await f.session(cookie); assert.ok(session);
  assert.equal(session.session.capability, "TAILOR");
  assert.equal(session.session.expiresAt.getTime() - session.session.createdAt.getTime(), SESSION_SECONDS * 1000);
  const before = f.records.session[0].expiresAt;
  f.records.session[0].updatedAt = new Date(Date.now() - 172_800_000);
  assert.ok(await f.session(cookie)); assert.equal(f.records.session[0].expiresAt, before);
  assert.equal((await f.post("update-user", { name: "Updated name" }, cookie)).status, 200);
  assert.equal(f.records.user[0].name, "Updated name");
  f.records.session[0].expiresAt = new Date(Date.now() - 1);
  assert.equal(await f.session(cookie), null);
});
test("logout revokes only the current session", async () => {
  const f = authFixture(); await f.register(); await f.verify();
  const first = cookies(await f.login()); const second = cookies(await f.login());
  assert.equal((await f.post("sign-out", {}, first)).status, 200);
  assert.equal(await f.session(first), null); assert.ok(await f.session(second));
});
test("verified-email recovery resets the password, consumes its token and revokes sessions", async () => {
  const f = authFixture(); await f.register();
  await f.post("request-password-reset", { email: "tailor@example.invalid" }); assert.equal(f.messages.length, 1);
  await f.verify();
  const first = cookies(await f.login()); const second = cookies(await f.login());
  for (const row of f.records.rateLimit) row.lastRequest = Date.now() - 61_000;
  assert.equal((await f.post("request-password-reset", { email: "tailor@example.invalid" })).status, 200);
  const link = f.messages.at(-1)!.text.match(/http[^\s]+/)![0];
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token")!;
  assert.ok(token); assert.ok(!JSON.stringify(f.records.verification).includes(token));
  const nextPassword = "Updated-synthetic-password-456";
  assert.equal((await f.post("reset-password", { token, newPassword: nextPassword })).status, 200);
  assert.equal(await f.session(first), null); assert.equal(await f.session(second), null);
  assert.equal((await f.post("reset-password", { token, newPassword: nextPassword })).status, 400);
  assert.equal((await f.login()).status, 400); assert.equal((await f.login("tailor@example.invalid", nextPassword)).status, 200);
});
test("unknown recovery and duplicate signup have generic success bodies", async () => {
  const f = authFixture(); const first = await f.register();
  for (const row of f.records.rateLimit) row.lastRequest = Date.now() - 61_000;
  assert.deepEqual(await (await f.register()).json(), await first.json()); assert.equal(f.records.user.length, 1);
  assert.deepEqual(await (await f.post("request-password-reset", { email: "unknown@example.invalid" })).json(), { success: true });
});
test("route boundary rejects forged origins, unsafe redirects, unsupported OTP purposes and oversized input", async () => {
  const f = authFixture();
  assert.equal((await f.post("sign-up/email", {}, "", { origin: "https://evil.invalid" })).status, 403);
  assert.equal((await f.post("sign-up/email", { name: "x".repeat(9000) })).status, 400);
  assert.equal((await f.post("sign-in/email", { email: "x@example.invalid", password: TEST_PASSWORD, callbackURL: "https://evil.invalid" })).status, 400);
  assert.equal((await f.post("email-otp/send-verification-otp", { email: "x@example.invalid", type: "sign-in" })).status, 400);
  assert.equal((await f.post("sign-in/email-otp", {})).status, 404);
  assert.equal((await f.post("update-user", { name: "x", termsVersion: "forged" })).status, 400);
  assert.equal(f.records.user.length, 0);
  const failure = await handleAuthRequest(new Request(TEST_ORIGIN + "/api/auth/sign-out", { method: "POST", headers: { origin: TEST_ORIGIN, "content-type": "application/json" }, body: "{}" }), () => ({ handler: async () => new Response('{"token":"sensitive","error":"raw credential"}', { status: 500 }) }) as never, TEST_ORIGIN);
  assert.equal(failure.status, 503); assert.ok(!(await failure.text()).includes("credential"));
});
test("authentication cookies are forwarded only for successful Better Auth results", async () => {
  const fake = (status: number) => ({ handler: async () => new Response(null, { status, headers: { "set-cookie": "session=synthetic-token; Path=/; HttpOnly" } }) }) as never;
  const request = () => new Request(TEST_ORIGIN + "/api/auth/sign-out", { method: "POST", headers: { origin: TEST_ORIGIN, "content-type": "application/json" }, body: "{}" });
  const success = await handleAuthRequest(request(), () => fake(200), TEST_ORIGIN);
  assert.equal(success.status, 200);
  assert.equal(success.headers.getSetCookie().length, 1);
  for (const status of [400, 429, 503]) {
    const failure = await handleAuthRequest(request(), () => fake(status), TEST_ORIGIN);
    assert.equal(failure.status, status);
    assert.equal(failure.headers.getSetCookie().length, 0);
  }
});

test("session-switching policy compares normalized identity and capability for active sessions", () => {
  const now = 1_800_000_000_000;
  const targetTailor = {
    email: "tailor@example.invalid",
    capability: "TAILOR" as const,
  };
  const targetClient = {
    email: "tailor@example.invalid",
    capability: "CLIENT" as const,
  };
  const active = (
    capability: string,
    email: string | undefined = "Tailor@Example.Invalid",
    expiresAt = new Date(now + 60_000),
  ) => ({
    user: email === undefined ? {} : { email },
    session: { capability, expiresAt },
  });
  assert.equal(isConflictingSession(null, targetTailor, now), false);
  assert.equal(isConflictingSession(undefined, targetTailor, now), false);
  assert.equal(
    isConflictingSession(
      { user: { email: "tailor@example.invalid" }, session: null },
      targetTailor,
      now,
    ),
    false,
  );
  assert.equal(isConflictingSession(active("TAILOR"), targetTailor, now), false);
  assert.equal(isConflictingSession(active("CLIENT"), targetClient, now), false);
  assert.equal(
    isConflictingSession(
      active("TAILOR", " tailor@EXAMPLE.invalid "),
      targetTailor,
      now,
    ),
    false,
  );
  assert.equal(isConflictingSession(active("TAILOR"), targetClient, now), true);
  assert.equal(isConflictingSession(active("CLIENT"), targetTailor, now), true);
  assert.equal(
    isConflictingSession(
      active("TAILOR", "other@example.invalid"),
      targetTailor,
      now,
    ),
    true,
  );
  assert.equal(
    isConflictingSession(
      active("CLIENT", "other@example.invalid"),
      targetClient,
      now,
    ),
    true,
  );
  assert.equal(
    isConflictingSession(
      {
        user: {},
        session: { capability: "TAILOR", expiresAt: new Date(now + 60_000) },
      },
      targetTailor,
      now,
    ),
    true,
  );
  assert.equal(isConflictingSession(active("NONE"), targetTailor, now), true);
  assert.equal(isConflictingSession(active("UNKNOWN"), targetClient, now), true);
  assert.equal(
    isConflictingSession(
      active("TAILOR"),
      { email: "", capability: "TAILOR" },
      now,
    ),
    true,
  );
  assert.equal(
    isConflictingSession(
      active("TAILOR"),
      { email: targetTailor.email, capability: "OTHER" as "TAILOR" },
      now,
    ),
    true,
  );
  for (const expiresAt of [
    new Date(now),
    new Date(now - 1),
    new Date(Number.NaN),
  ]) {
    assert.equal(
      isConflictingSession(
        active("CLIENT", "other@example.invalid", expiresAt),
        targetTailor,
        now,
      ),
      false,
    );
  }
  assert.equal(
    isConflictingSession(
      {
        user: { email: "tailor@example.invalid" },
        session: { capability: "CLIENT", expiresAt: "invalid" },
      },
      targetTailor,
      now,
    ),
    false,
  );
  assert.equal(
    SESSION_SWITCH_MESSAGE,
    "Sign out before signing in with a different account or capability.",
  );
});

test("active sessions require explicit logout before identity or capability switching", async () => {
  const f = authFixture();
  await f.register("first-switch@example.invalid");
  await f.verify("first-switch@example.invalid");
  const firstLogin = await f.login("first-switch@example.invalid");
  assert.equal(firstLogin.status, 200);
  const firstCookie = cookies(firstLogin);

  const sameIdentity = await f.post(
    "sign-in/email",
    { email: "first-switch@example.invalid", password: TEST_PASSWORD },
    firstCookie,
  );
  assert.equal(sameIdentity.status, 200);
  const sessionsAfterSameIdentity = f.records.session.length;

  await f.register("second-switch@example.invalid");
  await f.verify("second-switch@example.invalid");
  const secondId = String(
    f.records.user.find((row) => row.email === "second-switch@example.invalid")!
      .id,
  );
  assert.equal(
    f.records.session.some((row) => row.userId === secondId),
    false,
  );

  const differentIdentity = await f.post(
    "sign-in/email",
    { email: "second-switch@example.invalid", password: TEST_PASSWORD },
    firstCookie,
  );
  assert.equal(differentIdentity.status, 403);
  assert.equal(differentIdentity.headers.get("set-cookie"), null);
  assert.deepEqual(await differentIdentity.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  assert.equal(f.records.session.length, sessionsAfterSameIdentity);
  assert.equal(
    f.records.session.some((row) => row.userId === secondId),
    false,
  );
  assert.ok(await f.session(firstCookie));

  f.records.session[0].capability = "CLIENT";
  const capabilitySwitch = await f.post(
    "sign-in/email",
    { email: "first-switch@example.invalid", password: TEST_PASSWORD },
    firstCookie,
  );
  assert.equal(capabilitySwitch.status, 403);
  assert.equal(capabilitySwitch.headers.get("set-cookie"), null);
  assert.deepEqual(await capabilitySwitch.json(), {
    error: "Sign out before signing in with a different account or capability.",
  });
  assert.equal(f.records.session.length, sessionsAfterSameIdentity);

  assert.equal((await f.post("sign-out", {}, firstCookie)).status, 200);
  assert.equal(await f.session(firstCookie), null);
  assert.equal((await f.login("second-switch@example.invalid")).status, 200);
});

test("expired sessions do not block sign-in and conflicting attempts preserve login limits", async () => {
  const f = authFixture();
  await f.register("expired-switch@example.invalid");
  await f.verify("expired-switch@example.invalid");
  const initial = await f.login("expired-switch@example.invalid");
  assert.equal(initial.status, 200);
  const initialCookie = cookies(initial);
  f.records.session[0].capability = "CLIENT";
  f.records.session[0].expiresAt = new Date(Date.now() - 1);
  const afterExpiry = await f.post(
    "sign-in/email",
    { email: "expired-switch@example.invalid", password: TEST_PASSWORD },
    initialCookie,
  );
  assert.equal(afterExpiry.status, 200);
  const session = await f.session(cookies(afterExpiry));
  assert.equal(session?.session.capability, "TAILOR");

  const invalidCookie = await f.post(
    "sign-in/email",
    { email: "expired-switch@example.invalid", password: TEST_PASSWORD },
    "better-auth.session_token=forged.invalid",
  );
  assert.equal(invalidCookie.status, 200);

  const g = authFixture();
  await g.register("limit-a@example.invalid");
  await g.verify("limit-a@example.invalid");
  const aLogin = await g.login("limit-a@example.invalid");
  assert.equal(aLogin.status, 200);
  const aCookie = cookies(aLogin);
  await g.register("limit-b@example.invalid");
  await g.verify("limit-b@example.invalid");
  const statuses: number[] = [];
  for (let index = 0; index < 6; index++) {
    const response = await g.post(
      "sign-in/email",
      { email: "limit-b@example.invalid", password: TEST_PASSWORD },
      aCookie,
    );
    statuses.push(response.status);
  }
  assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429]);
});

test("configuration requires HTTPS when hosted and strict Gmail TLS; templates escape links", () => {
  assert.throws(() => getAuthConfig({}));
  assert.throws(() => getAuthConfig({ BETTER_AUTH_SECRET: "s".repeat(32), BETTER_AUTH_URL: TEST_ORIGIN, VERCEL: "1" }));
  const smtp = smtpOptions({ SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "465", SMTP_SECURE: "true", SMTP_USER: "synthetic@example.invalid", SMTP_APP_PASSWORD: "synthetic", SMTP_FROM: "StitchTrack <synthetic@example.invalid>" });
  assert.equal(smtp.secure, true); assert.equal(smtp.tls.rejectUnauthorized, true);
  assert.throws(() => smtpOptions({ SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587" }));
  assert.match(recoveryEmail("x@example.invalid", 'https://example.invalid/#token=a"b').html, /&quot;/);
});

for (const command of [
  "tests/integration/auth.test.ts",
  "scripts/test-auth-e2e.ts",
  "scripts/dev-auth-e2e.ts",
]) {
  test(command + " refuses to start without explicit database approval", () => {
    const result = spawnSync(process.execPath, ["--import", "./scripts/load-test-env.mjs", command], { encoding: "utf8", env: { ...process.env, DATABASE_URL: "postgresql://dev:synthetic@localhost:5432/foundation_dev", TEST_DATABASE_URL: "postgresql://test:synthetic@localhost:5432/foundation_test" } });
    assert.equal(result.status, 1); assert.match(result.stderr, /refused/); assert.doesNotMatch(result.stderr, /synthetic|postgresql|ECONNREFUSED/);
  });
}
test("unexpected authentication failures produce only a fixed safe log category", async (t) => {
  const logs: unknown[][] = []; t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const result = await handleAuthRequest(new Request(TEST_ORIGIN + "/api/auth/sign-out", { method: "POST", headers: { origin: TEST_ORIGIN, "content-type": "application/json" }, body: "{}" }), () => { throw new Error("sensitive synthetic provider diagnostic"); }, TEST_ORIGIN);
  assert.equal(result.status, 503); assert.deepEqual(logs, [["auth_request_failed"]]); assert.doesNotMatch(await result.text(), /sensitive|provider/);
});

test("the verification endpoint preserves a leading-zero OTP end to end", async () => {
  const f = authFixture(); await f.register();
  f.records.verification[0].value = createHmac("sha256", "synthetic-test-secret-at-least-32-characters").update("email-otp:001234").digest("hex") + ":0";
  assert.equal((await f.post("email-otp/verify-email", { email: "tailor@example.invalid", otp: "001234" })).status, 200);
  assert.equal(f.records.user[0].emailVerified, true);
});
test("local IP limits ignore spoofed forwarding headers", async () => {
  const f = authFixture();
  for (let i = 0; i < 10; i++) assert.equal((await f.post("sign-in/email", { email: "ip" + i + "@example.invalid", password: TEST_PASSWORD }, "", { "x-forwarded-for": "192.0.2." + (i + 1), "x-vercel-forwarded-for": "192.0.2." + (i + 1) })).status, 400);
  assert.equal((await f.post("sign-in/email", { email: "last@example.invalid", password: TEST_PASSWORD }, "", { "x-forwarded-for": "192.0.2.200" })).status, 429);
});

test("Better Auth adapter failures cannot emit raw provider diagnostics", async (t) => {
  const f = authFixture(); const ctx = await f.auth.$context;
  const logs: unknown[][] = []; t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  t.mock.method(ctx.adapter, "findMany", async () => { throw new Error("postgresql://synthetic:private@provider.invalid/database"); });
  const response = await f.post("sign-out", {});
  assert.equal(response.status, 503); assert.deepEqual(logs, [["auth_request_failed"]]);
  assert.doesNotMatch(await response.text(), /private|provider|postgresql/);
});

test("session capability is server-owned, defaults to NONE and cannot be client-set", async () => {
  const f = authFixture(); await f.register(); await f.verify();
  const field = f.auth.options.session?.additionalFields?.capability;
  assert.equal(field?.input, false);
  assert.equal(field?.defaultValue, "NONE");
  // A capability supplied in a sign-in body is never accepted by the route schema.
  assert.equal((await f.post("sign-in/email", { email: "tailor@example.invalid", password: TEST_PASSWORD, capability: "CLIENT" })).status, 400);
  const login = await f.login(); const cookie = cookies(login);
  // Even an authenticated request cannot promote or change the server-owned field.
  await assert.rejects(f.auth.api.updateSession({ body: { capability: "CLIENT" }, headers: new Headers({ cookie }) }));
  const session = await f.session(cookie);
  assert.equal(session!.session.capability, "TAILOR");
  assert.equal(f.records.session[0].capability, "TAILOR");
});

test("registration survives enrollment persistence failure and withholds TAILOR until repair", async (t) => {
  const persisted = new Set<string>();
  let failing = true;
  const enrollment = {
    has: async (userId: string) => persisted.has(userId),
    ensure: async (userId: string) => {
      if (failing) throw new Error("synthetic enrollment outage with private detail");
      persisted.add(userId);
    },
  };
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const f = authFixture({ enrollment });
  assert.equal((await f.register()).status, 200);
  const id = String(f.records.user[0].id);
  assert.equal(persisted.has(id), false);
  await f.verify();
  // Without durable enrollment evidence, the password is not enough to receive TAILOR.
  const denied = await f.login();
  assert.equal(denied.status, 400);
  assert.equal(denied.headers.getSetCookie().length, 0);
  assert.equal(f.records.session.length, 0);
  assert.ok(logs.length >= 2);
  for (const entry of logs) assert.deepEqual(entry, ["tailor_enrollment_failed"]);
  failing = false;
  const repaired = await f.login(); assert.equal(repaired.status, 200);
  assert.equal(persisted.has(id), true);
  const session = await f.session(cookies(repaired));
  assert.equal(session!.session.capability, "TAILOR");
});

test("enrollment stores that silently discard evidence never grant TAILOR", async (t) => {
  t.mock.method(console, "error", () => {});
  const f = authFixture({ enrollment: { has: async () => false, ensure: async () => {} } });
  assert.equal((await f.register()).status, 200);
  await f.verify();
  const denied = await f.login();
  assert.equal(denied.status, 400);
  assert.equal(denied.headers.getSetCookie().length, 0);
  assert.equal(f.records.session.length, 0);
});

test("account settings and credential changes require TAILOR capability", async () => {
  const f = authFixture(); await f.register(); await f.verify();
  const cookie = cookies(await f.login()); const headers = new Headers({ cookie });
  for (const capability of ["NONE", "CLIENT"]) {
    f.records.session[0].capability = capability;
    await assert.rejects(f.auth.api.updateUser({ body: { name: "Synthetic denied update" }, headers }));
    await assert.rejects(f.auth.api.changePassword({ body: { currentPassword: TEST_PASSWORD, newPassword: "Denied-synthetic-password-789", revokeOtherSessions: true }, headers }));
    assert.equal(f.records.user[0].name, "Synthetic Tailor");
  }
  f.records.session[0].capability = "TAILOR";
  await f.auth.api.updateUser({ body: { name: "Synthetic allowed update" }, headers });
  assert.equal(f.records.user[0].name, "Synthetic allowed update");
});

test("passwordless and directly called credential endpoints stay unreachable", async () => {
  const f = authFixture(); await f.register(); await f.verify();
  const cookie = cookies(await f.login()); const headers = new Headers({ cookie });
  const api = f.auth.api as unknown as Record<string, (input: { body: unknown; headers: Headers }) => Promise<unknown>>;
  const before = f.records.account[0].password;
  const blocked = [
    ["setPassword", { newPassword: "Another-synthetic-password-456" }],
    ["signInEmailOTP", { email: "tailor@example.invalid", otp: "123456" }],
    ["checkVerificationOTP", { email: "tailor@example.invalid", otp: "123456", type: "email-verification" }],
    ["requestPasswordResetEmailOTP", { email: "tailor@example.invalid" }],
    ["resetPasswordEmailOTP", { email: "tailor@example.invalid", otp: "123456", password: "Another-synthetic-password-456" }],
    ["forgetPasswordEmailOTP", { email: "tailor@example.invalid" }],
  ] as const;
  for (const [name, body] of blocked) await assert.rejects(() => api[name]({ body, headers }));
  assert.equal(f.records.account[0].password, before);
  assert.equal(f.records.session.length, 1);
  assert.equal((await f.session(cookie))!.session.capability, "TAILOR");
});

test("password recovery requires verified enrollment plus an existing credential", async () => {
  const f = authFixture(); const ctx = await f.auth.$context; const now = new Date();
  const seed = async (id: string, email: string, credential: boolean, enrolled: boolean) => {
    f.records.user.push({ id, name: "Synthetic identity", email, emailVerified: true, createdAt: now, updatedAt: now });
    if (credential) f.records.account.push({ id: "account-" + id, userId: id, accountId: id, providerId: "credential", password: await hashPassword(TEST_PASSWORD), createdAt: now, updatedAt: now });
    if (enrolled) f.enrollments.add(id);
  };
  await seed("passwordless", "passwordless@example.invalid", false, false);
  await seed("credential-only", "credential-only@example.invalid", true, false);
  await seed("enrolled-passwordless", "enrolled-passwordless@example.invalid", false, true);
  assert.ok(await ctx.internalAdapter.findUserByEmail("passwordless@example.invalid"));
  assert.ok((await ctx.internalAdapter.findCredentialAccount("credential-only"))?.password);
  assert.equal(await ctx.internalAdapter.findCredentialAccount("passwordless"), null);
  const storedCredential = { ...f.records.account[0] };
  for (const email of ["passwordless@example.invalid", "credential-only@example.invalid", "enrolled-passwordless@example.invalid"]) {
    const response = await f.post("request-password-reset", { email });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true });
  }
  assert.equal(f.messages.length, 0);
  await ctx.internalAdapter.createVerificationValue({ identifier: "reset-password:synthetic-token", value: "credential-only", expiresAt: new Date(Date.now() + 60_000) });
  const reset = await f.post("reset-password", { token: "synthetic-token", newPassword: "Updated-synthetic-password-456" });
  assert.equal(reset.status, 400);
  assert.deepEqual(f.records.account[0], storedCredential);
  assert.equal(f.records.session.length, 0);
});
