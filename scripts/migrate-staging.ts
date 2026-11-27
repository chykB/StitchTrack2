import "./load-env.mjs";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { getStagingDatabaseUrls } from "../src/lib/staging-database-config.ts";
import { summarizePrismaFailure } from "./prisma-failure.ts";

try {
  const { values } = parseArgs({
    options: { "allow-write": { type: "boolean" }, host: { type: "string" } },
    strict: true, allowPositionals: false,
  });
  if (!values["allow-write"] || !values.host) throw new Error();
  const target = getStagingDatabaseUrls(process.env);
  if (values.host !== target.host || process.env.NODE_ENV === "test") throw new Error();
  const result = spawnSync(process.execPath, [
    "node_modules/prisma/build/index.js", "migrate", "deploy",
  ], {
    env: { ...process.env, STAGING_DATABASE_HOST: target.host },
    stdio: "pipe", encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    console.error("Staging migration failed:", JSON.stringify(summarizePrismaFailure(result)));
    console.error("Review the approved target and migration state. Raw provider diagnostics are withheld.");
    process.exitCode = 1;
  } else {
    console.log("Prepared migrations applied to the approved staging database.");
  }
} catch {
  console.error("Staging migration refused. Validate staging configuration and explicitly authorize --allow-write --host <approved-direct-Neon-host>.");
  process.exitCode = 1;
}
