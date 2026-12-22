import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID, createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import { openApprovedAuthDatabase, resetSignInRateLimit, resetSignupRateLimit, resetVerifyEmailRateLimit, type ApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";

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

const formUnit = (form: Locator) => form.getByRole("combobox", { name: /^Unit\b/ });
const formEntryName = (form: Locator, position: number) =>
  form.getByRole("combobox", { name: new RegExp("^Measurement " + position + " name\\b") });
const formEntryValue = (form: Locator, position: number) =>
  form.getByRole("textbox", { name: new RegExp("^Measurement " + position + " value\\b") });
const formNote = (form: Locator) => form.getByRole("textbox", { name: /^Note \(optional\)/ });

async function registerAndCreateBusiness(page: Page, db: ApprovedAuthDatabase, email: string, password: string, businessName: string) {
  await resetSignupRateLimit(db);
  await page.goto("/auth/signup");
  await page.getByLabel("Your name").fill("Synthetic measurement browser tailor");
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
  await resetVerifyEmailRateLimit(db);
  await verificationForm.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(verificationForm.getByRole("status")).toContainText("Email verified");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/auth\/login$/);
  await resetSignInRateLimit(db);
  const loginForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
  await loginForm.getByLabel("Email address").fill(email);
  await loginForm.getByLabel("Password", { exact: true }).fill(password);
  await loginForm.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace\/setup$/);
  await page.getByLabel("Business name", { exact: true }).fill(businessName);
  await page.getByLabel("Business contact email", { exact: true }).fill(email);
  await page.getByRole("button", { name: "Create business", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
}

async function nativeSubmit(page: Page, form: Locator) {
  const [request] = await Promise.all([
    page.waitForRequest((candidate) => candidate.isNavigationRequest() && candidate.method() === "POST"),
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    form.evaluate((element) => (element as HTMLFormElement).submit()).catch(() => undefined),
  ]);
  await page.waitForLoadState("load");
  return request;
}

test("measurement history records immutable versions and protects pre-hydration forms", async ({ page }) => {
  test.setTimeout(180_000);
  const email = "measurement-browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-measurement-password-123";
  const businessName = "Synthetic measurement studio";
  const foreignUserId = randomUUID();
  const foreignBusinessId = randomUUID();
  const foreignCustomerId = randomUUID();
  const foreignCustomerName = "Foreign private measurement customer";
  const foreignEntryName = "Foreign private chest";
  const foreignValue = "11.11";
  let ownerId = "";
  let businessId = "";
  let customerId = "";
  let midnightCustomerId = "";

  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  const blockExternalScript = (route: import("@playwright/test").Route) =>
    route.request().resourceType() === "script"
      ? route.abort()
      : route.continue();
  const setHydrationBlocked = async (blocked: boolean) => {
    if (blocked) await page.route("**/*", blockExternalScript);
    else await page.unroute("**/*", blockExternalScript);
  };
  const markDocument = async () => {
    await page.evaluate(() => {
      (window as unknown as { __measurementFormMarker?: string }).__measurementFormMarker = "present";
    });
  };
  const expectSameDocument = async () => {
    expect(await page.evaluate(() => (window as unknown as { __measurementFormMarker?: string }).__measurementFormMarker)).toBe("present");
  };

  try {
    await registerAndCreateBusiness(page, db, email, password, businessName);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    ownerId = owner.id;
    businessId = business.id;
    const customer = await db.customer.create({
      data: { businessId: business.id, fullName: "Synthetic measurement customer", email: "measurement-customer@example.invalid" },
    });
    customerId = customer.id;

    // A record at 23:30 UTC is already 1 January in the default Africa/Lagos
    // timezone. Storage and the API keep the UTC instant; only the page changes.
    const midnightCustomer = await db.customer.create({
      data: { businessId: business.id, fullName: "Synthetic UTC midnight customer" },
    });
    midnightCustomerId = midnightCustomer.id;
    await db.measurementVersion.create({
      data: {
        businessId: business.id,
        customerId: midnightCustomer.id,
        version: 1,
        unit: "CENTIMETRES",
        recordedAt: new Date("2025-12-31T23:30:00.000Z"),
        entries: { create: [{ name: "Chest", value: "100.00", position: 0 }] },
      },
    });

    // A separate business supplies private measurements that must remain inaccessible.
    await db.user.create({ data: { id: foreignUserId, name: "Foreign synthetic owner", email: foreignUserId + "@example.invalid", emailVerified: true } });
    await db.business.create({ data: { id: foreignBusinessId, name: "Foreign synthetic studio", contactEmail: foreignUserId + "@example.invalid", ownerId: foreignUserId } });
    await db.customer.create({ data: { id: foreignCustomerId, businessId: foreignBusinessId, fullName: foreignCustomerName } });
    await db.measurementVersion.create({
      data: {
        businessId: foreignBusinessId,
        customerId: foreignCustomerId,
        version: 1,
        unit: "CENTIMETRES",
        entries: { create: [{ name: foreignEntryName, value: foreignValue, position: 0 }] },
      },
    });

    const measurementRequests: Array<{ url: string; method: string; body: unknown }> = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/customers/") && request.url().includes("/measurements") && request.method() === "POST") {
        measurementRequests.push({ url: request.url(), method: request.method(), body: request.postDataJSON() });
      }
    });

    await page.goto("/workspace/customers/" + customerId);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Synthetic measurement customer");
    await page.getByRole("link", { name: "Measurement history", exact: true }).click();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "/measurements$"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Measurement history");
    await expect(page.getByText("No measurement versions have been recorded for this customer yet.")).toBeVisible();

    const form = page.getByRole("form", { name: "Record measurements", exact: true });
    await expect(form).toHaveAttribute("method", "post");
    await expect(form.getByRole("button", { name: "Save measurement version", exact: true })).toBeEnabled();
    await formUnit(form).selectOption("CENTIMETRES");
    await formEntryName(form, 1).fill("Chest");
    await formEntryValue(form, 1).fill("98.50");
    await form.getByRole("button", { name: "Add measurement", exact: true }).click();
    await formEntryName(form, 2).fill("Waist");
    await formEntryValue(form, 2).fill("82");
    await formNote(form).fill("First synthetic fitting.");
    await form.getByRole("button", { name: "Save measurement version", exact: true }).click();
    await expect(form.getByRole("status")).toContainText("Measurement version saved");
    await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
    await expect(page.getByText("98.50 cm", { exact: true })).toBeVisible();
    await expect(page.getByText("82.00 cm", { exact: true })).toBeVisible();
    await expect(page.getByText("First synthetic fitting.", { exact: false })).toBeVisible();

    const first = await db.measurementVersion.findFirstOrThrow({ where: { customerId, version: 1 }, include: { entries: { orderBy: { position: "asc" } } } });
    expect(first.businessId).toBe(businessId);
    expect(first.unit).toBe("CENTIMETRES");
    expect(first.entries.map((entry) => [entry.name, entry.value.toFixed(2)])).toEqual([["Chest", "98.50"], ["Waist", "82.00"]]);
    const firstValues = first.entries.map((entry) => entry.value.toFixed(2));

    await page.reload();
    await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
    await expect(page.getByText("98.50 cm", { exact: true })).toBeVisible();

    const correction = page.getByRole("form", { name: "Record measurements", exact: true });
    await expect(correction.getByRole("button", { name: "Save measurement version", exact: true })).toBeEnabled();
    await expect(correction).toHaveAttribute("aria-busy", "false");
    await formUnit(correction).selectOption("INCHES");
    await formEntryName(correction, 1).fill("Waist");
    await formEntryValue(correction, 1).fill("32.25");
    await formNote(correction).fill("Synthetic correction.");
    await expect(formUnit(correction)).toHaveValue("INCHES");
    await formEntryValue(correction, 1).press("Enter");
    await expect(correction.getByRole("status")).toContainText("Measurement version saved");
    await expect(page.getByRole("heading", { name: "Version 2", exact: true })).toBeVisible();
    await expect(page.getByText("32.25 in", { exact: true })).toBeVisible();
    await expect(page.getByText("98.50 cm", { exact: true })).toBeVisible();

    const versions = await db.measurementVersion.findMany({
      where: { customerId },
      orderBy: { version: "asc" },
      include: { entries: { orderBy: { position: "asc" } } },
    });
    expect(versions.map((version) => version.version)).toEqual([1, 2]);
    expect(versions[0].entries.map((entry) => entry.value.toFixed(2))).toEqual(firstValues);
    expect(versions[0].note).toBe("First synthetic fitting.");
    expect(versions[1].unit).toBe("INCHES");
    expect(versions[1].entries[0].value.toFixed(2)).toBe("32.25");

    expect(measurementRequests.length).toBeGreaterThanOrEqual(2);
    for (const request of measurementRequests) {
      expect(request.method).toBe("POST");
      const url = new URL(request.url);
      expect(url.pathname).toBe("/api/customers/" + customerId + "/measurements");
      expect(url.search).toBe("");
      for (const secret of ["Chest", "Waist", "98.50", "82.00", "32.25", "First synthetic fitting", "Synthetic correction"]) {
        expect(request.url.includes(secret), "measurement data appeared in a request URL").toBe(false);
      }
      expect(request.body).toHaveProperty("entries");
    }

    const timezoneResponse = await page.request.get("/api/customers/" + midnightCustomerId + "/measurements");
    expect(timezoneResponse.status()).toBe(200);
    const timezoneBody = await timezoneResponse.json() as { measurements: Array<{ recordedAt: string }> };
    expect(timezoneBody.measurements[0].recordedAt).toBe("2025-12-31T23:30:00.000Z");
    await page.goto("/workspace/customers/" + midnightCustomerId + "/measurements");
    await expect(page.getByText("Recorded 2026-01-01", { exact: false })).toBeVisible();
    await expect(page.getByText("2025-12-31", { exact: false })).toHaveCount(0);

    const foreignResponse = await page.request.get("/api/customers/" + foreignCustomerId + "/measurements");
    expect(foreignResponse.status()).toBe(404);
    const foreignBody = await foreignResponse.text();
    expect(foreignBody).not.toContain(foreignCustomerName);
    expect(foreignBody).not.toContain(foreignEntryName);
    const missingResponse = await page.request.get("/api/customers/" + randomUUID() + "/measurements");
    expect(missingResponse.status()).toBe(404);
    expect(await missingResponse.text()).toBe(foreignBody);

    for (const method of ["patch", "delete"] as const) {
      const unsupported = await page.request[method]("/api/customers/" + customerId + "/measurements", { data: {} });
      expect(unsupported.status()).toBe(405);
    }

    const foreignDocument = await page.goto("/workspace/customers/" + foreignCustomerId + "/measurements");
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
    await expect(page.getByRole("form", { name: "Record measurements", exact: true })).toHaveCount(0);
    const foreignHtml = await foreignDocument!.text();
    const foreignContent = await page.content();
    for (const secret of [foreignCustomerName, foreignEntryName, foreignValue]) {
      expect(foreignHtml).not.toContain(secret);
      expect(foreignContent).not.toContain(secret);
    }

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    // Blocked external hydration bundles: streamed history stays visible and
    // the form is inert. This is distinct from the fully disabled JavaScript
    // coverage in tests/e2e/sensitive-forms.spec.ts.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/workspace/customers/" + customerId + "/measurements");
    await setHydrationBlocked(true);
    await page.reload();
    const inertForm = page.getByRole("form", { name: "Record measurements", exact: true });
    await expect(page.getByRole("status").filter({ hasText: "Loading your workspace..." })).toHaveCount(0);
    await expect(inertForm).toBeVisible();
    await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
    await expect(page.getByText("98.50 cm", { exact: true })).toBeVisible();
    await expect(inertForm).toHaveAttribute("method", "post");
    await expect(inertForm).toHaveAttribute("aria-busy", "true");
    await expect(inertForm.getByRole("button", { name: "Save measurement version", exact: true })).toBeDisabled();
    await expect(inertForm.getByRole("button", { name: "Add measurement", exact: true })).toBeDisabled();
    await expect(inertForm.getByRole("button", { name: "Remove measurement 1", exact: true })).toBeDisabled();

    const markerName = "Synthetic pre-hydration chest";
    const markerValue = "77.77";
    const markerNote = "Synthetic pre-hydration note";
    await formUnit(inertForm).selectOption("CENTIMETRES");
    await formEntryName(inertForm, 1).fill(markerName);
    await formEntryValue(inertForm, 1).fill(markerValue);
    await formNote(inertForm).fill(markerNote);
    const countBefore = await db.measurementVersion.count({ where: { customerId } });
    const apiRequestsBefore = measurementRequests.length;
    await markDocument();
    await formEntryValue(inertForm, 1).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "/measurements$"));
    expect(new URL(page.url()).search.length).toBe(0);
    expect(measurementRequests.length).toBe(apiRequestsBefore);

    const nativePost = await nativeSubmit(page, inertForm);
    expect(nativePost.method()).toBe("POST");
    expect(new URL(nativePost.url()).pathname).toBe("/workspace/customers/" + customerId + "/measurements");
    expect(new URL(nativePost.url()).search.length).toBe(0);
    for (const secret of [markerName, markerValue, markerNote]) {
      expect(nativePost.url().includes(secret)).toBe(false);
      expect(page.url().includes(secret)).toBe(false);
      expect((await page.content()).includes(secret)).toBe(false);
    }
    expect(measurementRequests.length).toBe(apiRequestsBefore);
    expect(await db.measurementVersion.count({ where: { customerId } })).toBe(countBefore);

    await setHydrationBlocked(false);
    await page.reload();
    await expect(page.getByRole("form", { name: "Record measurements", exact: true })
      .getByRole("button", { name: "Save measurement version", exact: true })).toBeEnabled({ timeout: 30_000 });
  } finally {
    try {
      const customers = [customerId, midnightCustomerId].filter(Boolean);
      await db.measurementEntry.deleteMany({ where: { version: { customerId: { in: customers } } } });
      await db.measurementVersion.deleteMany({ where: { customerId: { in: customers } } });
      await db.customer.deleteMany({ where: { id: { in: customers } } });
      if (businessId) await db.business.deleteMany({ where: { id: businessId } });
      if (ownerId) await db.tailorEnrollment.deleteMany({ where: { userId: ownerId } });
      if (ownerId) await db.user.deleteMany({ where: { id: ownerId } });
      await db.measurementEntry.deleteMany({ where: { version: { customerId: foreignCustomerId } } });
      await db.measurementVersion.deleteMany({ where: { customerId: foreignCustomerId } });
      await db.customer.deleteMany({ where: { id: foreignCustomerId } });
      await db.business.deleteMany({ where: { id: foreignBusinessId } });
      await db.tailorEnrollment.deleteMany({ where: { userId: foreignUserId } });
      await db.user.deleteMany({ where: { id: foreignUserId } });
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});
