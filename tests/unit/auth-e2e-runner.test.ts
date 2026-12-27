import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  authE2ePlaywrightArgs,
  parseAuthE2eArgs,
} from "../../scripts/test-auth-e2e-options.ts";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";

const approvedDatabaseArgs = [
  "--allow-write",
  "--database",
  "stitchtrack_mvp_test",
];

test("auth e2e runner keeps the full suite by default", () => {
  const parsed = parseAuthE2eArgs(approvedDatabaseArgs);
  assert.deepEqual(parsed, {
    agreementsOnly: false,
    databaseArgs: approvedDatabaseArgs,
  });
  assert.deepEqual(authE2ePlaywrightArgs(parsed.agreementsOnly), [
    "test",
    "--config",
    "playwright.auth.config.ts",
  ]);
});

test("auth e2e runner selects only the agreements spec for both configured projects", () => {
  for (const args of [
    ["--agreements-only", ...approvedDatabaseArgs],
    [...approvedDatabaseArgs, "--agreements-only"],
  ]) {
    const parsed = parseAuthE2eArgs(args);
    assert.deepEqual(parsed, {
      agreementsOnly: true,
      databaseArgs: approvedDatabaseArgs,
    });
    const playwrightArgs = authE2ePlaywrightArgs(parsed.agreementsOnly);
    assert.deepEqual(playwrightArgs, [
      "test",
      "--config",
      "playwright.auth.config.ts",
      "tests/auth-e2e/agreements.spec.ts",
    ]);
    assert.equal(playwrightArgs.includes("--project"), false);
  }
});

test("auth e2e runner does not forward arbitrary Playwright arguments", () => {
  const environment = {
    NODE_ENV: "test",
    DATABASE_URL:
      "postgresql://development:synthetic@localhost:5432/stitchtrack_dev",
    TEST_DATABASE_URL:
      "postgresql://test:synthetic@localhost:5432/stitchtrack_mvp_test",
  };
  for (const extra of [
    ["--headed"],
    ["--reporter=line"],
    ["--project=auth-desktop"],
    ["tests/auth-e2e/images.spec.ts"],
  ]) {
    const parsed = parseAuthE2eArgs([
      "--agreements-only",
      ...approvedDatabaseArgs,
      ...extra,
    ]);
    assert.throws(
      () => getApprovedTestDatabase(environment, parsed.databaseArgs),
      /Database command refused/,
    );
  }
});

test("guarded browser launcher still refuses --agreements-only without database approval", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "./scripts/load-test-env.mjs",
      "scripts/test-auth-e2e.ts",
      "--agreements-only",
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL:
          "postgresql://development:synthetic@localhost:5432/stitchtrack_dev",
        TEST_DATABASE_URL:
          "postgresql://test:synthetic@localhost:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Database browser tests refused/);
  assert.equal(result.stdout, "");
});
