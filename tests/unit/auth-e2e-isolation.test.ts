import test from "node:test";
import assert from "node:assert/strict";
import {
  SIGN_IN_RATE_LIMIT_KEY,
  SIGNUP_RATE_LIMIT_KEY,
  assertSignInRateLimitResetAllowed,
  assertSignupRateLimitResetAllowed,
  resetSignInRateLimit,
  resetSignupRateLimit,
  signInRateLimitCleanup,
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
