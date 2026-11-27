import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { summarizePrismaFailure } from "../../scripts/prisma-failure.ts";

const sensitive = "postgresql://private_user:private_password@private-host.example/private_database";
const cases = [
  ["Error: P1001 " + sensitive, "P1001", "connection"],
  ["Error: P1011 " + sensitive, "P1011", "tls"],
  ["Error: P3009 " + sensitive, "P3009", "failed_migrations"],
  ["Error: P3018 " + sensitive, "P3018", "migration_application"],
  ["Failed to load config " + sensitive, undefined, "configuration"],
  ["ECONNREFUSED " + sensitive, undefined, "connection"],
  ["channel binding failed " + sensitive, undefined, "channel_binding"],
  ["Unknown error P9999 " + sensitive, undefined, "unclassified_failure"],
] as const;
for (const [stderr, code, category] of cases) {
  test("migration failures report only safe fields: " + category, () => {
    const result = summarizePrismaFailure({ stderr, stdout: "private_password" });
    assert.deepEqual(result.codes, code ? [code] : []);
    assert.ok(result.categories.includes(category));
    assert.doesNotMatch(JSON.stringify(result), /private_|private-host|postgresql|P9999/);
  });
}

test("process failures, ANSI output, duplicate codes and null output are classified without raw errors", () => {
  assert.deepEqual(summarizePrismaFailure({ stderr: "\u001b[31mP1001\u001b[0m P1001" }), {
    codes: ["P1001"], categories: ["connection"],
  });
  assert.deepEqual(summarizePrismaFailure({ stdout: null, stderr: null, error: { code: "ETIMEDOUT" } }), {
    codes: [], categories: ["process_timeout"],
  });
  assert.deepEqual(summarizePrismaFailure({ error: { code: sensitive }, signal: sensitive }), {
    codes: [], categories: ["process_execution", "process_terminated"],
  });
});

test("the staging wrapper prints the sanitized summary instead of provider diagnostics", () => {
  // Replace subprocess creation before the migration wrapper imports it. No Prisma process can start.
  const preload = `import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    child.spawnSync = () => ({ status: 1, stdout: 'private_password', stderr: 'Error: P1001 postgresql://private_user:private_password@private-host.example/private_database' });
    syncBuiltinESMExports();`;
  const host = "ep-synthetic.eu-central-1.aws.neon.tech";
  const result = spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(preload),
    "scripts/migrate-staging.ts", "--allow-write", "--host", host,
  ], { encoding: "utf8", env: {
    ...process.env, NODE_ENV: "development", STAGING_DATABASE_HOST: host,
    DATABASE_URL: "postgresql://synthetic:secret@" + host.replace(".", "-pooler.") + "/stitchtrack_staging?sslmode=verify-full",
    DATABASE_URL_UNPOOLED: "postgresql://synthetic:secret@" + host + "/stitchtrack_staging?sslmode=verify-full",
  } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /"codes":\["P1001"\]/);
  assert.match(result.stderr, /"categories":\["connection"\]/);
  assert.doesNotMatch(result.stdout + result.stderr, /private_|private-host|postgresql:/);
});
