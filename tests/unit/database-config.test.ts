import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { getApprovedTestDatabase, getDatabaseUrl } from "../../src/lib/database-config.ts";

const environment = {
  DATABASE_URL: "postgresql://dev_role:dev_secret@localhost:5432/foundation_dev",
  TEST_DATABASE_URL: "postgresql://test_role:test_secret@127.0.0.1:5432/foundation_test",
};
const approval = ["--allow-write", "--database", "foundation_test"];

test("an explicitly approved, separately named local test database is accepted", () => {
  assert.deepEqual(getApprovedTestDatabase(environment, approval), {
    connectionString: environment.TEST_DATABASE_URL,
    database: "foundation_test",
    role: "test_role",
  });
});

for (const args of [[], ["--allow-write"], ["--database", "foundation_test"],
  ["--allow-write", "--database", "foundation_dev"], [...approval, "--unknown"]]) {
  test("writes are refused without complete, valid approval: " + args.join(" "), () => {
    assert.throws(() => getApprovedTestDatabase(environment, args), /refused/);
  });
}

const rejected = [
  { name: "missing development URL", patch: { DATABASE_URL: undefined } },
  { name: "missing test URL", patch: { TEST_DATABASE_URL: undefined } },
  { name: "malformed URL", patch: { TEST_DATABASE_URL: "not-a-url" } },
  { name: "non-PostgreSQL URL", patch: { TEST_DATABASE_URL: "mysql://test_role:secret@localhost:5432/foundation_test" } },
  { name: "remote host", patch: { TEST_DATABASE_URL: "postgresql://test_role:secret@production.example:5432/foundation_test" } },
  { name: "wrong approved name", patch: { TEST_DATABASE_URL: "postgresql://test_role:secret@localhost:5432/another_test" } },
  { name: "same database through another host and port", patch: { DATABASE_URL: "postgresql://dev_role:secret@localhost:5433/foundation_test" } },
  { name: "encoded development alias", patch: { DATABASE_URL: "postgresql://dev_role:secret@localhost:5432/%66oundation_test" } },
  { name: "same database role", patch: { TEST_DATABASE_URL: "postgresql://dev_role:secret@localhost:5432/foundation_test" } },
  { name: "encoded role alias", patch: { TEST_DATABASE_URL: "postgresql://%64ev_role:secret@localhost:5432/foundation_test" } },
  { name: "missing explicit port", patch: { TEST_DATABASE_URL: "postgresql://test_role:secret@localhost/foundation_test" } },
  { name: "query host override", patch: { TEST_DATABASE_URL: environment.TEST_DATABASE_URL + "?host=production.example" } },
  { name: "query database override", patch: { TEST_DATABASE_URL: environment.TEST_DATABASE_URL + "?dbname=foundation_dev" } },
  { name: "development query override", patch: { DATABASE_URL: environment.DATABASE_URL + "?dbname=foundation_test" } },
  { name: "other schema", patch: { TEST_DATABASE_URL: environment.TEST_DATABASE_URL + "?schema=private" } },
  { name: "production mode", patch: { NODE_ENV: "production" } },
];
for (const { name, patch } of rejected) {
  test("test configuration rejects " + name, () => {
    assert.throws(() => getApprovedTestDatabase({ ...environment, ...patch }, approval));
  });
}

test("loopback IPv6 and the explicit public schema are supported", () => {
  assert.equal(getApprovedTestDatabase({
    ...environment,
    TEST_DATABASE_URL: "postgresql://test_role:secret@[::1]:5432/foundation_test?schema=public",
  }, approval).database, "foundation_test");
});

test("the application URL is required and the application client is disabled in unit tests", () => {
  assert.equal(getDatabaseUrl(environment), environment.DATABASE_URL);
  assert.throws(() => getDatabaseUrl({}), /DATABASE_URL/);
  assert.throws(() => getDatabaseUrl({ ...environment, NODE_ENV: "test" }), /disabled in tests/);
});

test("invalid credentials and malformed URLs are never included in validation errors", () => {
  for (const value of ["postgresql://user:private-secret@localhost:5432/%zz", "private-secret"]) {
    assert.throws(() => getApprovedTestDatabase({ ...environment, TEST_DATABASE_URL: value }, approval),
      (error: unknown) => error instanceof Error && !error.message.includes("private-secret"));
  }
});

for (const command of ["scripts/migrate-test.ts", "tests/integration/database.test.ts"]) {
  test(command + " refuses missing approval before any driver or connection is created", () => {
    const result = spawnSync(process.execPath, ["--import", "./scripts/load-test-env.mjs", command], {
      env: { ...process.env, ...environment },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Database command refused/);
    assert.doesNotMatch(result.stdout + result.stderr, /dev_secret|test_secret|ECONNREFUSED/);
  });
}
