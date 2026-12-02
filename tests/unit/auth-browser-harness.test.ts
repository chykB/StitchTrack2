import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createDecipheriv } from "node:crypto";

test("browser-test SMTP preload refuses production or missing test authorization", () => {
  for (const mode of ["production", "development"] as const) {
    const result = spawnSync(process.execPath, ["--import", "./tests/helpers/mock-smtp.mjs", "--eval", "process.exit(0)"], { env: { ...process.env, NODE_ENV: mode, STITCHTRACK_E2E_MAIL_KEY: "", STITCHTRACK_E2E_MAIL_DIR: "" }, encoding: "utf8" });
    assert.equal(result.status, 1); assert.match(result.stderr, /guarded local browser-test launcher/);
  }
});
test("guarded SMTP mock captures an encrypted synthetic message without SMTP or database access", () => {
  const directory = mkdtempSync(join(tmpdir(), "stitchtrack-mock-unit-"));
  const key = randomBytes(32).toString("hex");
  try {
    const result = spawnSync(process.execPath, ["--import", "./tests/helpers/mock-smtp.mjs", "--input-type=module", "--eval",
      'import nodemailer from "nodemailer"; await nodemailer.createTransport({}).sendMail({ to: "synthetic@example.invalid", text: "001234" });'], {
      env: { ...process.env, NODE_ENV: "development", VERCEL: "", STAGING_DATABASE_HOST: "",
        DATABASE_URL: "postgresql://test:synthetic@localhost:5432/foundation_test", TEST_DATABASE_URL: "postgresql://test:synthetic@localhost:5432/foundation_test",
        STITCHTRACK_E2E_DEVELOPMENT_URL: "postgresql://dev:synthetic@localhost:5432/foundation_dev", STITCHTRACK_AUTH_E2E_DATABASE: "foundation_test",
        STITCHTRACK_E2E_MAIL_DIR: directory, STITCHTRACK_E2E_MAIL_KEY: key }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 0); assert.equal(result.stdout, ""); assert.doesNotMatch(result.stderr, /001234/);
    const files = readdirSync(directory); assert.equal(files.length, 1);
    const raw = readFileSync(join(directory, files[0]), "utf8"); assert.ok(!raw.includes("001234"));
    const stored = JSON.parse(raw); const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), Buffer.from(stored.iv, "hex"));
    decipher.setAuthTag(Buffer.from(stored.tag, "hex"));
    const message = JSON.parse(Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, "hex")), decipher.final()]).toString());
    assert.equal(message.to, "synthetic@example.invalid"); assert.equal(message.text, "001234");
  } finally { for (const file of readdirSync(directory)) unlinkSync(join(directory, file)); rmdirSync(directory); }
});
