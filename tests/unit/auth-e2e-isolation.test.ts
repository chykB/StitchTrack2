import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  CLIENT_CHALLENGE_LOCAL_IP,
  SIGN_IN_RATE_LIMIT_KEY,
  SIGN_OUT_RATE_LIMIT_KEY,
  SIGNUP_RATE_LIMIT_KEY,
  assertClientChallengeRateLimitResetAllowed,
  assertSignInRateLimitResetAllowed,
  assertSignOutRateLimitResetAllowed,
  assertSignupRateLimitResetAllowed,
  clientChallengeRateLimitCleanups,
  clientChallengeRateLimitKeys,
  resetClientChallengeRateLimits,
  resetSignInRateLimit,
  resetSignOutRateLimit,
  resetSignupRateLimit,
  signInRateLimitCleanup,
  signOutRateLimitCleanup,
  signupRateLimitCleanup,
} from "../helpers/approved-auth-database.ts";

test("signup rate-limit cleanup targets only the exact synthetic signup bucket", () => {
  // Better Auth builds keys as `${ip}|${path}`. Development/test resolves the
  // client IP to 127.0.0.1 and normalizes the default /api/auth base path away,
  // so this is the only key the guarded browser signups share.
  assert.equal(SIGNUP_RATE_LIMIT_KEY, "127.0.0.1|/sign-up/email");

  const cleanup = signupRateLimitCleanup();
  assert.deepEqual(cleanup, { where: { key: "127.0.0.1|/sign-up/email" } });
  assert.equal(Object.keys(cleanup.where).length, 1);
  assert.equal(cleanup.where.key, SIGNUP_RATE_LIMIT_KEY);

  // No pattern matching, operators or table-wide delete filters.
  const serialized = JSON.stringify(cleanup);
  assert.doesNotMatch(serialized, /contains|startsWith|endsWith|mode|OR|NOT|in:/);
});

test("signup rate-limit reset refuses hosted environments", () => {
  const saved = { VERCEL: process.env.VERCEL, STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST };
  try {
    process.env.VERCEL = "1";
    assert.throws(() => assertSignupRateLimitResetAllowed(), /refused/);
    delete process.env.VERCEL;
    process.env.STAGING_DATABASE_HOST = "staging.invalid";
    assert.throws(() => assertSignupRateLimitResetAllowed(), /refused/);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
  }
});

test("signup rate-limit reset refuses before any database access", async () => {
  const saved = process.env.VERCEL;
  process.env.VERCEL = "1";
  let touched = false;
  const database = new Proxy({}, {
    get() { touched = true; throw new Error("database accessed"); },
  });
  try {
    // The guard runs before the client is used, so a hosted run never opens a connection.
    await assert.rejects(resetSignupRateLimit(database as never), /refused/);
    assert.equal(touched, false);
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
});

test("signup rate-limit reset rejects an unapproved client before any database operation", async () => {
  const saved = { VERCEL: process.env.VERCEL, STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST };
  delete process.env.VERCEL;
  delete process.env.STAGING_DATABASE_HOST;
  let touched = false;
  const database = new Proxy({}, {
    get() { touched = true; throw new Error("database accessed"); },
  });
  try {
    // The client was never registered by openApprovedAuthDatabase, so the runtime
    // WeakSet check rejects it even though the environment is not hosted.
    await assert.rejects(resetSignupRateLimit(database as never), /approved test database client/);
    assert.equal(touched, false);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
  }
});

test("sign-in rate-limit cleanup targets only the exact synthetic sign-in bucket", () => {
  // Better Auth's built-in sign-in rule shares one IP+path bucket across all
  // fixture logins from localhost, unlike the per-email login counter.
  assert.equal(SIGN_IN_RATE_LIMIT_KEY, "127.0.0.1|/sign-in/email");
  assert.notEqual(SIGN_IN_RATE_LIMIT_KEY, SIGNUP_RATE_LIMIT_KEY);

  const cleanup = signInRateLimitCleanup();
  assert.deepEqual(cleanup, { where: { key: "127.0.0.1|/sign-in/email" } });
  assert.equal(Object.keys(cleanup.where).length, 1);
  assert.equal(cleanup.where.key, SIGN_IN_RATE_LIMIT_KEY);

  // No pattern matching, operators or table-wide delete filters.
  const serialized = JSON.stringify(cleanup);
  assert.doesNotMatch(serialized, /contains|startsWith|endsWith|mode|OR|NOT|in:/);
});

test("sign-in rate-limit reset refuses hosted environments", () => {
  const saved = { VERCEL: process.env.VERCEL, STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST };
  try {
    process.env.VERCEL = "1";
    assert.throws(() => assertSignInRateLimitResetAllowed(), /refused/);
    delete process.env.VERCEL;
    process.env.STAGING_DATABASE_HOST = "staging.invalid";
    assert.throws(() => assertSignInRateLimitResetAllowed(), /refused/);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
  }
});

test("sign-in rate-limit reset refuses before any database access", async () => {
  const saved = process.env.VERCEL;
  process.env.VERCEL = "1";
  let touched = false;
  const database = new Proxy({}, {
    get() { touched = true; throw new Error("database accessed"); },
  });
  try {
    // The guard runs before the client is used, so a hosted run never opens a connection.
    await assert.rejects(resetSignInRateLimit(database as never), /refused/);
    assert.equal(touched, false);
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
});

test("sign-in rate-limit reset rejects an unapproved client before any database operation", async () => {
  const saved = { VERCEL: process.env.VERCEL, STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST };
  delete process.env.VERCEL;
  delete process.env.STAGING_DATABASE_HOST;
  let touched = false;
  const database = new Proxy({}, {
    get() { touched = true; throw new Error("database accessed"); },
  });
  try {
    // The client was never registered by openApprovedAuthDatabase, so the runtime
    // WeakSet check rejects it even though the environment is not hosted.
    await assert.rejects(resetSignInRateLimit(database as never), /approved test database client/);
    assert.equal(touched, false);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
  }
});

test("sign-out rate-limit cleanup targets only the exact synthetic sign-out bucket", () => {
  // Better Auth's built-in sign-out rule shares one IP+path bucket across all
  // guarded browser sign-outs from localhost.
  assert.equal(SIGN_OUT_RATE_LIMIT_KEY, "127.0.0.1|/sign-out");
  assert.notEqual(SIGN_OUT_RATE_LIMIT_KEY, SIGN_IN_RATE_LIMIT_KEY);
  assert.notEqual(SIGN_OUT_RATE_LIMIT_KEY, SIGNUP_RATE_LIMIT_KEY);

  const cleanup = signOutRateLimitCleanup();
  assert.deepEqual(cleanup, { where: { key: "127.0.0.1|/sign-out" } });
  assert.equal(Object.keys(cleanup.where).length, 1);
  assert.equal(cleanup.where.key, SIGN_OUT_RATE_LIMIT_KEY);

  const serialized = JSON.stringify(cleanup);
  assert.doesNotMatch(serialized, /contains|startsWith|endsWith|mode|OR|NOT|in:/);
});

test("sign-out rate-limit reset refuses hosted environments and unapproved clients", async () => {
  const saved = { VERCEL: process.env.VERCEL, STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST };
  try {
    process.env.VERCEL = "1";
    assert.throws(() => assertSignOutRateLimitResetAllowed(), /refused/);
    let touched = false;
    const database = new Proxy({}, {
      get() { touched = true; throw new Error("database accessed"); },
    });
    await assert.rejects(resetSignOutRateLimit(database as never), /refused/);
    assert.equal(touched, false);

    delete process.env.VERCEL;
    process.env.STAGING_DATABASE_HOST = "staging.invalid";
    assert.throws(() => assertSignOutRateLimitResetAllowed(), /refused/);
    delete process.env.STAGING_DATABASE_HOST;

    // The client was never registered by openApprovedAuthDatabase, so the
    // runtime WeakSet check rejects it before any database operation.
    await assert.rejects(resetSignOutRateLimit(database as never), /approved test database client/);
    assert.equal(touched, false);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
  }
});

test("client challenge cleanup derives only exact email and localhost IP buckets for all six rules", () => {
  const secret = "synthetic-client-challenge-isolation-secret";
  const email = "Synthetic.Client@Example.Invalid";
  const normalized = email.toLowerCase();
  const expectedSubjects = [
    ["client-challenge-issue-email-cooldown", "email:" + normalized],
    ["client-challenge-issue-email-hour", "email:" + normalized],
    ["client-challenge-issue-ip-minute", "ip:" + CLIENT_CHALLENGE_LOCAL_IP],
    ["client-challenge-issue-ip-hour", "ip:" + CLIENT_CHALLENGE_LOCAL_IP],
    ["client-challenge-verify-email", "email:" + normalized],
    ["client-challenge-verify-ip", "ip:" + CLIENT_CHALLENGE_LOCAL_IP],
  ] as const;
  const expectedKeys = expectedSubjects.map(([scope, subject]) =>
    "email:" + createHmac("sha256", secret).update(scope + ":" + subject).digest("hex"),
  );

  assert.equal(CLIENT_CHALLENGE_LOCAL_IP, "127.0.0.1");
  const keys = clientChallengeRateLimitKeys(secret, email);
  assert.equal(keys.length, expectedSubjects.length);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual([...keys].sort(), [...expectedKeys].sort());

  // Another email's three private email-subject buckets are never included;
  // only the shared localhost IP buckets intentionally overlap.
  const otherKeys = clientChallengeRateLimitKeys(secret, "other@example.invalid");
  const otherEmailKeys = otherKeys.filter((key) => !expectedKeys.includes(key));
  assert.equal(otherEmailKeys.length, 3);
  assert.equal(keys.some((key) => otherEmailKeys.includes(key)), false);

  const cleanups = clientChallengeRateLimitCleanups(secret, email);
  assert.equal(cleanups.length, expectedSubjects.length);
  for (const cleanup of cleanups) {
    assert.deepEqual(Object.keys(cleanup), ["where"]);
    assert.deepEqual(Object.keys(cleanup.where), ["key"]);
  }
  assert.deepEqual(
    cleanups.map((cleanup) => cleanup.where.key).sort(),
    [...expectedKeys].sort(),
  );
  // No pattern matching, operators or table-wide delete filters.
  const serialized = JSON.stringify(cleanups);
  assert.doesNotMatch(serialized, /contains|startsWith|endsWith|mode|OR|NOT|in:/);
});

test("client challenge key derivation requires a secret and one email address", () => {
  assert.throws(() => clientChallengeRateLimitKeys("", "client@example.invalid"), /BETTER_AUTH_SECRET/);
  assert.throws(() => clientChallengeRateLimitKeys("secret", "   "), /one email address/);
});

test("client challenge rate-limit reset refuses hosted environments and unapproved clients before database access", async () => {
  const saved = {
    VERCEL: process.env.VERCEL,
    STAGING_DATABASE_HOST: process.env.STAGING_DATABASE_HOST,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  };
  const email = "client-reset-guard@example.invalid";
  try {
    process.env.BETTER_AUTH_SECRET = "synthetic-reset-guard-secret";
    process.env.VERCEL = "1";
    assert.throws(() => assertClientChallengeRateLimitResetAllowed(), /refused/);

    let touched = false;
    const database = new Proxy({}, {
      get() { touched = true; throw new Error("database accessed"); },
    });
    await assert.rejects(resetClientChallengeRateLimits(database as never, email), /refused/);
    assert.equal(touched, false);

    delete process.env.VERCEL;
    process.env.STAGING_DATABASE_HOST = "staging.invalid";
    assert.throws(() => assertClientChallengeRateLimitResetAllowed(), /refused/);
    await assert.rejects(resetClientChallengeRateLimits(database as never, email), /refused/);
    assert.equal(touched, false);

    delete process.env.STAGING_DATABASE_HOST;
    // The client was never registered by openApprovedAuthDatabase, so the
    // runtime WeakSet check rejects it before any database operation.
    await assert.rejects(
      resetClientChallengeRateLimits(database as never, email),
      /approved test database client/,
    );
    assert.equal(touched, false);
  } finally {
    if (saved.VERCEL === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved.VERCEL;
    if (saved.STAGING_DATABASE_HOST === undefined) delete process.env.STAGING_DATABASE_HOST;
    else process.env.STAGING_DATABASE_HOST = saved.STAGING_DATABASE_HOST;
    if (saved.BETTER_AUTH_SECRET === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = saved.BETTER_AUTH_SECRET;
  }
});
