import { test, expect, type Locator } from "@playwright/test";
import { randomUUID, createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import { openApprovedAuthDatabase, resetSignInRateLimit, resetSignupRateLimit } from "../helpers/approved-auth-database.ts";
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
test("registration, business setup, ownership, settings, reset and logout through the real Next application", async ({ page }) => {
  // This full lifecycle includes cold route compilation, business setup and recovery.
  // Keep assertion timeouts unchanged; no sleeps or test retries.
  test.setTimeout(120_000);
  const email = "browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-browser-password-123";
  // Verify the actual role against the original development target before any fixture cleanup.
  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  try {
    // Isolate the shared synthetic signup bucket inside the approved test database.
    await resetSignupRateLimit(db);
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
    await verificationForm.getByRole("button", { name: "Verify email", exact: true }).click();
    await expect(verificationForm.getByRole("status")).toContainText("Email verified");
    await page.getByRole("link", { name: "Back to sign in" }).click();
    // A client-side route transition can leave the verification forms visible briefly.
    await expect(page).toHaveURL(/\/auth\/login$/);
    const loginForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
    await expect(loginForm).toBeVisible();
    await resetSignInRateLimit(db);
    await loginForm.getByLabel("Email address").fill(email);
    await loginForm.getByLabel("Password", { exact: true }).fill(password);
    await loginForm.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/setup$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up your business");
    await expect(page.getByLabel("Business timezone", { exact: false })).toHaveValue("Africa/Lagos");
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
    // Account and subscription entry remain accessible before business setup/payment.
    await navigation.getByRole("link", { name: "Subscription setup", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/subscription$/);
    await expect(page.getByText("Checkout and subscription status are not available", { exact: false })).toBeVisible();
    await navigation.getByRole("link", { name: "Account settings", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/account$/);
    await expect(page.getByLabel("Account name")).toBeVisible();
    await navigation.getByRole("link", { name: "Business setup", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/setup$/);
    await page.getByLabel("Business name", { exact: true }).fill("Synthetic browser studio");
    await page.getByLabel("Business contact email", { exact: true }).fill(email);
    await page.getByRole("button", { name: "Create business", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic browser studio");
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    expect(business.timezone).toBe("Africa/Lagos"); expect(business.logoUrl).toBeNull();
    expect(await db.business.count({ where: { ownerId: owner.id } })).toBe(1);
    await page.goto("/workspace/setup"); await expect(page).toHaveURL(/\/workspace$/);
    await navigation.getByRole("link", { name: "Business settings", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/business$/);
    const businessSettings = page.getByRole("form", { name: "Business settings", exact: true });
    await expect(businessSettings).toBeVisible();
    await businessSettings.getByLabel("Business name", { exact: true }).fill("Updated synthetic studio");
    await businessSettings.getByLabel("Business timezone", { exact: false }).fill("Not/AZone");
    await businessSettings.getByRole("button", { name: "Save business details", exact: true }).click();
    await expect(businessSettings.getByRole("alert")).toHaveText("Check the highlighted fields.");
    await businessSettings.getByLabel("Business timezone", { exact: false }).fill("Europe/London");
    await businessSettings.getByLabel("Phone number (optional)", { exact: true }).fill("+234 000 000");
    await businessSettings.getByRole("button", { name: "Save business details", exact: true }).click();
    await expect(businessSettings.getByRole("status")).toContainText("Business details saved");
    await page.reload();
    await expect(businessSettings.getByLabel("Business name", { exact: true })).toHaveValue("Updated synthetic studio");
    await expect(businessSettings.getByLabel("Business timezone", { exact: false })).toHaveValue("Europe/London");
    expect((await db.business.findUniqueOrThrow({ where: { id: business.id } })).ownerId).toBe(owner.id);
    // Reflow and direct URLs across the complete protected shell, on both projects.
    for (const path of ["/workspace", "/workspace/business", "/workspace/subscription", "/workspace/account"]) {
      await page.goto(path); await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }
    await expect(page).toHaveURL(/\/workspace\/account$/);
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
    await expect(page.getByRole("main").getByRole("status")).toHaveText("Password updated. Sign in with your new password.");
    await page.goto("/workspace"); await expect(page).toHaveURL(/\/auth\/login$/);
    await resetSignInRateLimit(db);
    await page.getByLabel("Email address").fill(email); await page.getByLabel("Password", { exact: true }).fill(password + "next");
    await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL(/\/workspace$/);
    await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Account settings", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/account$/);
    await page.getByRole("button", { name: "Sign out", exact: true }).click(); await expect(page).toHaveURL(/\/auth\/login$/);
  } finally {
    const user = await db.user.findUnique({ where: { email } });
    if (user) { await db.business.deleteMany({ where: { ownerId: user.id } }); await db.verification.deleteMany({ where: { value: user.id } }); await db.tailorEnrollment.deleteMany({ where: { userId: user.id } }); await db.user.delete({ where: { id: user.id } }); }
    await db.$disconnect();
  }
});

// Guarded database browser regression: protected forms must stay inert and non-mutating
// until hydration. Run only through npm run test:auth:e2e with explicit database approval.
test("protected business and account forms cannot submit or mutate before hydration", async ({ page, context }) => {
  test.setTimeout(120_000);
  const email = "sensitive-forms-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-browser-password-123";
  const accountName = "Synthetic pre-hydration name";
  const businessName = "Synthetic pre-hydration studio";
  const contactEmail = "synthetic-contact@example.invalid";
  const phone = "+234 000 000 0000";
  const changedBusinessName = "Synthetic changed studio";
  const changedContactEmail = "synthetic-changed-contact@example.invalid";
  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  const cdp = await context.newCDPSession(page);
  const setScripts = async (disabled: boolean) => { await cdp.send("Emulation.setScriptExecutionDisabled", { value: disabled }); };
  const markDocument = async () => { await page.evaluate(() => { (window as unknown as { __protectedFormMarker?: string }).__protectedFormMarker = "present"; }); };
  const expectSameDocument = async () => {
    expect(await page.evaluate(() => (window as unknown as { __protectedFormMarker?: string }).__protectedFormMarker)).toBe("present");
  };
  const submitNatively = async (form: Locator) => {
    const [request] = await Promise.all([
      page.waitForRequest((candidate) => candidate.isNavigationRequest() && candidate.method() === "POST"),
      page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
      form.evaluate((element) => (element as HTMLFormElement).submit()).catch(() => undefined),
    ]);
    await page.waitForLoadState("load");
    return request;
  };
  try {
    // Isolate the shared synthetic signup bucket inside the approved test database.
    await resetSignupRateLimit(db);
    await page.goto("/auth/signup");
    await page.getByLabel("Your name").fill("Synthetic pre-hydration tailor");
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
    await verificationForm.getByRole("button", { name: "Verify email", exact: true }).click();
    await expect(verificationForm.getByRole("status")).toContainText("Email verified");
    await page.getByRole("link", { name: "Back to sign in" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
    const loginForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
    await resetSignInRateLimit(db);
    await loginForm.getByLabel("Email address").fill(email);
    await loginForm.getByLabel("Password", { exact: true }).fill(password);
    await loginForm.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/setup$/);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });

    // Business onboarding: reload without scripts to exercise only server-rendered behavior.
    await setScripts(true);
    await page.reload();
    const setup = page.getByRole("form", { name: "Business setup", exact: true });
    await expect(setup).toBeVisible();
    const createButton = setup.getByRole("button", { name: "Create business", exact: true });
    await expect(createButton).toBeDisabled();
    await setup.getByLabel("Business name", { exact: true }).fill(businessName);
    await setup.getByLabel("Business contact email", { exact: true }).fill(contactEmail);
    await setup.getByLabel("Phone number (optional)", { exact: true }).fill(phone);
    await markDocument();
    await setup.getByLabel("Business contact email", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(/\/workspace\/setup$/);
    expect(new URL(page.url()).search.length).toBe(0);
    expect(await db.business.count({ where: { ownerId: owner.id } })).toBe(0);

    const setupPost = await submitNatively(setup);
    expect(setupPost.method()).toBe("POST");
    expect(new URL(setupPost.url()).pathname).toBe("/workspace/setup");
    expect(new URL(setupPost.url()).search.length).toBe(0);
    expect(page.url().includes(contactEmail)).toBe(false);
    expect(page.url().includes(phone)).toBe(false);
    const setupContent = await page.content();
    expect(setupContent.includes(contactEmail)).toBe(false);
    expect(setupContent.includes(phone)).toBe(false);
    expect(await db.business.count({ where: { ownerId: owner.id } })).toBe(0);

    // Hydrated onboarding still uses the JSON API and persists the validated profile.
    await setScripts(false);
    await page.reload();
    await expect(createButton).toBeEnabled({ timeout: 30_000 });
    await setup.getByLabel("Business name", { exact: true }).fill(businessName);
    await setup.getByLabel("Business contact email", { exact: true }).fill(contactEmail);
    await setup.getByLabel("Phone number (optional)", { exact: true }).fill(phone);
    await createButton.click();
    await expect(page).toHaveURL(/\/workspace$/);
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    expect(business.name === businessName).toBe(true);
    expect(business.contactEmail === contactEmail).toBe(true);
    expect(business.phone === phone).toBe(true);

    // Business settings: the same protected form must not mutate through a native POST.
    await page.goto("/workspace/business");
    await setScripts(true);
    await page.reload();
    const settings = page.getByRole("form", { name: "Business settings", exact: true });
    const saveButton = settings.getByRole("button", { name: "Save business details", exact: true });
    await expect(saveButton).toBeDisabled();
    await settings.getByLabel("Business name", { exact: true }).fill(changedBusinessName);
    await settings.getByLabel("Business contact email", { exact: true }).fill(changedContactEmail);
    await markDocument();
    await settings.getByLabel("Business contact email", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(/\/workspace\/business$/);
    expect(new URL(page.url()).search.length).toBe(0);
    expect(await db.business.findUniqueOrThrow({ where: { id: business.id } }).then((current) => current.name === businessName)).toBe(true);

    const settingsPost = await submitNatively(settings);
    expect(settingsPost.method()).toBe("POST");
    expect(new URL(settingsPost.url()).pathname).toBe("/workspace/business");
    expect(new URL(settingsPost.url()).search.length).toBe(0);
    expect(page.url().includes(changedContactEmail)).toBe(false);
    const settingsContent = await page.content();
    expect(settingsContent.includes(changedContactEmail)).toBe(false);
    const unchanged = await db.business.findUniqueOrThrow({ where: { id: business.id } });
    expect(unchanged.name === businessName).toBe(true);
    expect(unchanged.contactEmail === contactEmail).toBe(true);

    // Account name: no mutation or URL exposure before hydration.
    await page.goto("/workspace/account");
    await setScripts(true);
    await page.reload();
    const accountForm = page.locator("form").filter({ has: page.getByLabel("Account name") });
    const saveName = accountForm.getByRole("button", { name: "Save name", exact: true });
    await expect(saveName).toBeDisabled();
    await accountForm.getByLabel("Account name").fill(accountName);
    await markDocument();
    await accountForm.getByLabel("Account name").press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(/\/workspace\/account$/);
    expect(new URL(page.url()).search.length).toBe(0);
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).name === "Synthetic pre-hydration tailor").toBe(true);
    const accountPost = await submitNatively(accountForm);
    expect(accountPost.method()).toBe("POST");
    expect(new URL(accountPost.url()).pathname).toBe("/workspace/account");
    expect(new URL(accountPost.url()).search.length).toBe(0);
    expect(page.url().includes(accountName)).toBe(false);
    expect((await page.content()).includes(accountName)).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: owner.id } })).name === "Synthetic pre-hydration tailor").toBe(true);
  } finally {
    const user = await db.user.findUnique({ where: { email } });
    if (user) { await db.business.deleteMany({ where: { ownerId: user.id } }); await db.verification.deleteMany({ where: { value: user.id } }); await db.tailorEnrollment.deleteMany({ where: { userId: user.id } }); await db.user.delete({ where: { id: user.id } }); }
    await db.$disconnect();
  }
});
