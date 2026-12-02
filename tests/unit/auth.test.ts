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

test("registration requires explicit Terms acceptance and stores server-owned evidence", async () => {
  const f = authFixture();
  assert.equal((await f.post("sign-up/email", { name: "Tailor", email: "tailor@example.invalid", password: TEST_PASSWORD })).status, 400);
  assert.equal(f.records.user.length, 0);
  assert.equal((await f.register()).status, 200);
  assert.equal(f.records.user[0].termsVersion, TERMS_VERSION);
  assert.ok(f.records.user[0].termsAcceptedAt instanceof Date);
  assert.equal(f.records.user[0].emailVerified, false);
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
test("configuration requires HTTPS when hosted and strict Gmail TLS; templates escape links", () => {
  assert.throws(() => getAuthConfig({}));
  assert.throws(() => getAuthConfig({ BETTER_AUTH_SECRET: "s".repeat(32), BETTER_AUTH_URL: TEST_ORIGIN, VERCEL: "1" }));
  const smtp = smtpOptions({ SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "465", SMTP_SECURE: "true", SMTP_USER: "synthetic@example.invalid", SMTP_APP_PASSWORD: "synthetic", SMTP_FROM: "StitchTrack <synthetic@example.invalid>" });
  assert.equal(smtp.secure, true); assert.equal(smtp.tls.rejectUnauthorized, true);
  assert.throws(() => smtpOptions({ SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587" }));
  assert.match(recoveryEmail("x@example.invalid", 'https://example.invalid/#token=a"b').html, /&quot;/);
});

for (const command of ["tests/integration/auth.test.ts", "scripts/test-auth-e2e.ts"]) {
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
