// Loaded ONLY by the guarded browser-test process. No mock mode exists in application routes.
import nodemailer from "nodemailer";
import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
const env = process.env;
if (env.NODE_ENV !== "development" || env.VERCEL || env.STAGING_DATABASE_HOST || !env.STITCHTRACK_E2E_MAIL_DIR || !/^[a-f0-9]{64}$/.test(env.STITCHTRACK_E2E_MAIL_KEY || "")) throw new Error("Mock SMTP requires the guarded local browser-test launcher.");
const target = getApprovedTestDatabase({ ...env, DATABASE_URL: env.STITCHTRACK_E2E_DEVELOPMENT_URL }, ["--allow-write", "--database", env.STITCHTRACK_AUTH_E2E_DATABASE || ""]);
if (env.DATABASE_URL !== target.connectionString) throw new Error("Mock SMTP database target mismatch.");
nodemailer.createTransport = () => ({
  async sendMail(message) {
    if (typeof message.to !== "string" || !message.to.endsWith("@example.invalid")) throw new Error("Only synthetic test recipients are permitted.");
    const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", Buffer.from(env.STITCHTRACK_E2E_MAIL_KEY, "hex"), iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(message)), cipher.final()]);
    writeFileSync(join(env.STITCHTRACK_E2E_MAIL_DIR, randomUUID() + ".json"), JSON.stringify({ iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ciphertext: ciphertext.toString("hex") }), { mode: 0o600 });
    return { accepted: [message.to], rejected: [], messageId: "synthetic-mocked-only" };
  },
});
