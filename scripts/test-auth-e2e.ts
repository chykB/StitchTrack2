import { mkdtempSync, readdirSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../tests/helpers/approved-auth-database.ts";
import { authE2ePlaywrightArgs, parseAuthE2eArgs } from "./test-auth-e2e-options.ts";
const options = (() => {
  try {
    const parsed = parseAuthE2eArgs(process.argv.slice(2));
    return { ...parsed, target: approvedAuthTarget(parsed.databaseArgs) };
  } catch {
    console.error("Database browser tests refused. Supply --allow-write --database APPROVED_NAME_test.");
    process.exit(1);
  }
})();
const target = options.target;
const db = await openApprovedAuthDatabase(target);
await db.$disconnect();
const directory = mkdtempSync(join(tmpdir(), "stitchtrack-auth-mail-"));
const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", STITCHTRACK_AUTH_E2E_DATABASE: target.database,
  STITCHTRACK_E2E_DEVELOPMENT_URL: process.env.DATABASE_URL!, DATABASE_URL: target.connectionString,
  STITCHTRACK_E2E_MAIL_DIR: directory, STITCHTRACK_E2E_MAIL_KEY: randomBytes(32).toString("hex"),
  BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: randomBytes(48).toString("hex"),
  // Task 09 browser coverage uses the controlled in-process provider. The fake
  // driver is refused outside local development and automated test execution.
  IMAGE_STORAGE_DRIVER: "fake", IMAGE_STORAGE_ENV: "test",
  SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "465", SMTP_SECURE: "true", SMTP_USER: "synthetic@example.invalid",
  SMTP_APP_PASSWORD: "synthetic-mocked-only", SMTP_FROM: "StitchTrack <synthetic@example.invalid>" };
try {
  const child = spawn(
    process.execPath,
    ["node_modules/@playwright/test/cli.js", ...authE2ePlaywrightArgs(options.agreementsOnly)],
    { env, stdio: "inherit" },
  );
  process.exitCode = await new Promise<number>((resolve) => { child.once("error", () => resolve(1)); child.once("exit", code => resolve(code ?? 1)); });
} finally {
  // Only files in the fresh directory created by this invocation are removed.
  for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
  rmdirSync(directory);
}
