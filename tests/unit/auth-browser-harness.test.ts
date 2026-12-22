import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, unlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";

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
test("interactive mailbox reader decrypts synthetic messages without printing the mailbox key", () => {
  const directory = mkdtempSync(join(tmpdir(), "stitchtrack-reader-unit-"));
  const key = randomBytes(32).toString("hex");
  try {
    writeFileSync(join(directory, ".session"), JSON.stringify({ key }), { mode: 0o600 });
    const plaintext = JSON.stringify({
      to: "synthetic-client@example.invalid",
      subject: "Your StitchTrack verification code",
      text: "Your StitchTrack verification code is 001234. Invitation: http://localhost:3000/client/invite#token=synthetic",
    });
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    writeFileSync(join(directory, "synthetic-message.json"), JSON.stringify({
      iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex"),
    }));
    const result = spawnSync(process.execPath, ["scripts/read-auth-e2e-mail.ts", directory], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /To: synthetic-client@example\.invalid/);
    assert.match(result.stdout, /Your StitchTrack verification code/);
    assert.match(result.stdout, /001234/);
    assert.match(result.stdout, /\/client\/invite#token=synthetic/);
    assert.doesNotMatch(result.stdout, new RegExp(key));
    assert.equal(result.stderr, "");
  } finally { for (const file of readdirSync(directory)) unlinkSync(join(directory, file)); rmdirSync(directory); }
});
