import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("client-access integration refuses missing approval before opening a database", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "./scripts/load-test-env.mjs", "tests/integration/client-access.test.ts"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://dev_role:synthetic@localhost:5432/stitchtrack_mvp_dev",
        TEST_DATABASE_URL: "postgresql://test_role:synthetic@127.0.0.1:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Client access database tests refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /postgresql:|synthetic|ECONNREFUSED/);
});
