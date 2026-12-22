import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, unlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../tests/helpers/approved-auth-database.ts";

let target: ReturnType<typeof approvedAuthTarget>;
try {
  target = approvedAuthTarget(process.argv.slice(2));
} catch {
  console.error("Interactive browser testing refused. Supply --allow-write --database APPROVED_NAME_test.");
  process.exit(1);
}

try {
  const db = await openApprovedAuthDatabase(target);
  await db.$disconnect();
} catch {
  console.error("Approved isolated test database identity or isolation could not be verified.");
  process.exit(1);
}

const directory = mkdtempSync(join(tmpdir(), "stitchtrack-auth-mail-"));
const key = randomBytes(32).toString("hex");
writeFileSync(join(directory, ".session"), JSON.stringify({ key }), { mode: 0o600 });

function cleanupMailbox() {
  try {
    for (const name of readdirSync(directory)) unlinkSync(join(directory, name));
    rmdirSync(directory);
  } catch {
    /* The temporary mailbox may already have been removed. */
  }
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: "development",
  NODE_OPTIONS: (process.env.NODE_OPTIONS || "") + " --import=./tests/helpers/mock-smtp.mjs",
  STITCHTRACK_AUTH_E2E_DATABASE: target.database,
  STITCHTRACK_E2E_DEVELOPMENT_URL: process.env.DATABASE_URL!,
  DATABASE_URL: target.connectionString,
  STITCHTRACK_E2E_MAIL_DIR: directory,
  STITCHTRACK_E2E_MAIL_KEY: key,
  BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: randomBytes(48).toString("hex"),
  IMAGE_STORAGE_DRIVER: "fake",
  IMAGE_STORAGE_ENV: "development",
  SMTP_HOST: "smtp.gmail.com",
  SMTP_PORT: "465",
  SMTP_SECURE: "true",
  SMTP_USER: "synthetic@example.invalid",
  SMTP_APP_PASSWORD: "synthetic-mocked-only",
  SMTP_FROM: "StitchTrack <synthetic@example.invalid>",
};

console.log("Starting StitchTrack interactive test session at http://localhost:3000");
console.log(`Encrypted synthetic mailbox: ${directory}`);
console.log("Read captured synthetic messages in another WSL terminal:");
console.log(`  cd ${process.cwd()} && node scripts/read-auth-e2e-mail.ts ${directory}`);
console.log("Stop the server with Ctrl+C; the temporary mailbox is removed on clean exit.");

const child = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--hostname", "localhost", "--port", "3000"],
  { env, stdio: "inherit" },
);
const stop = (signal: NodeJS.Signals) => child.kill(signal);
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  process.exitCode = await new Promise<number>((resolve) => {
    child.once("error", () => resolve(1));
    child.once("exit", (code) => resolve(code ?? 1));
  });
} finally {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  cleanupMailbox();
}
