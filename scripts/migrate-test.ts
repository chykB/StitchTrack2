import { spawnSync } from "node:child_process";
import { getApprovedTestDatabase } from "../src/lib/database-config.ts";

try {
  const target = getApprovedTestDatabase(process.env, process.argv.slice(2));
  const result = spawnSync(process.execPath, [
    "node_modules/prisma/build/index.js", "migrate", "deploy",
  ], {
    env: { ...process.env, DATABASE_URL: target.connectionString },
    stdio: "pipe",
    encoding: "utf8",
  });
  // Do not forward provider diagnostics that might include connection details.
  if (result.error || result.status !== 0) {
    console.error("Test migration failed. Review credentials, server availability, and the prepared migration.");
    process.exitCode = 1;
  } else {
    console.log("Prepared migrations applied to the approved test database.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Test migration refused.");
  process.exitCode = 1;
}
