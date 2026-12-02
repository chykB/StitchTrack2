import { test, expect } from "@playwright/test";
import { randomUUID, createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import { openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
const env = process.env;
const originalEnv = { ...env, DATABASE_URL: env.STITCHTRACK_E2E_DEVELOPMENT_URL };
const target = getApprovedTestDatabase(originalEnv, ["--allow-write", "--database", env.STITCHTRACK_AUTH_E2E_DATABASE || ""]);
function messageFor(email: string, subject: string): string | undefined {
  for (const file of readdirSync(env.STITCHTRACK_E2E_MAIL_DIR!)) {
    const stored = JSON.parse(readFileSync(join(env.STITCHTRACK_E2E_MAIL_DIR!, file), "utf8"));
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(env.STITCHTRACK_E2E_MAIL_KEY!, "hex"), Buffer.from(stored.iv, "hex"));
    decipher.setAuthTag(Buffer.from(stored.tag, "hex"));
    const message = JSON.parse(Buffer.concat([decipher.update(Buffer.from(stored.ciphertext, "hex")), decipher.final()]).toString());
    if (message.to === email && message.subject === subject) return message.text;
  }
}
test("registration, verification, login, settings, reset and logout through the real Next application", async ({ page }) => {
  const email = "browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-browser-password-123";
  // Verify the actual role against the original development target before any fixture cleanup.
  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  try {
    await page.goto("/auth/signup");
    await page.getByLabel("Your name").fill("Synthetic browser tailor");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/auth\/verify-email$/);
    await expect.poll(() => Boolean(messageFor(email, "Verify your StitchTrack email"))).toBe(true);
    const otp = messageFor(email, "Verify your StitchTrack email")!.match(/\b(\d{6})\b/)![1];
    const verificationForm = page.locator("form").filter({ has: page.getByLabel("Six-digit code") });
    await verificationForm.getByLabel("Email address").fill(email);
    await verificationForm.getByLabel("Six-digit code").fill(otp);
    await page.getByRole("button", { name: "Verify email", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Email verified");
    await page.getByRole("link", { name: "Back to sign in" }).click();
    // A client-side route transition can leave the verification forms visible briefly.
    await expect(page).toHaveURL(/\/auth\/login$/);
    const loginForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
    await expect(loginForm).toBeVisible();
    await loginForm.getByLabel("Email address").fill(email);
    await loginForm.getByLabel("Password", { exact: true }).fill(password);
    await loginForm.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace$/); await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your account is ready.");
    await page.getByLabel("Account name").fill("Updated synthetic tailor"); await page.getByRole("button", { name: "Save name" }).click();
    await expect.poll(async () => (await db.user.findUnique({ where: { email } }))?.name).toBe("Updated synthetic tailor");
    await page.getByRole("link", { name: "Reset your password" }).click();
    await page.getByLabel("Email address").fill(email); await page.getByRole("button", { name: "Send reset link" }).click();
    await expect.poll(() => Boolean(messageFor(email, "Reset your StitchTrack password"))).toBe(true);
    const link = messageFor(email, "Reset your StitchTrack password")!.match(/http[^\s]+/)![0];
    await page.goto(link);
    await page.getByLabel("New password", { exact: true }).fill(password + "next");
    await page.getByLabel("Confirm new password").fill(password + "next");
    await page.getByRole("button", { name: "Reset password" }).click();
    await expect(page.getByRole("status")).toContainText("Password updated");
    await page.goto("/workspace"); await expect(page).toHaveURL(/\/auth\/login$/);
    await page.getByLabel("Email address").fill(email); await page.getByLabel("Password", { exact: true }).fill(password + "next");
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL(/\/workspace$/);
    await page.getByRole("button", { name: "Sign out", exact: true }).click(); await expect(page).toHaveURL(/\/auth\/login$/);
  } finally {
    const user = await db.user.findUnique({ where: { email } });
    if (user) { await db.verification.deleteMany({ where: { value: user.id } }); await db.user.delete({ where: { id: user.id } }); }
    await db.$disconnect();
  }
});
