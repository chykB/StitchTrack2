import { test, expect, type Locator, type Page } from "@playwright/test";
import { randomUUID, createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import { openApprovedAuthDatabase, resetSignInRateLimit, resetSignupRateLimit, type ApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";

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

async function registerAndCreateBusiness(page: Page, db: ApprovedAuthDatabase, email: string, password: string, businessName: string) {
  // Isolate the shared synthetic signup bucket inside the approved test database.
  await resetSignupRateLimit(db);
  await page.goto("/auth/signup");
  await page.getByLabel("Your name").fill("Synthetic customer browser tailor");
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

test("customer creation, search, details, editing and protected forms through the real Next application", async ({ page }) => {
  test.setTimeout(180_000);
  const email = "customer-browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-customer-password-123";
  const businessName = "Synthetic customer studio";
  const customerName = "Synthetic Customer " + randomUUID();
  const customerEmail = "customer-record@example.invalid";
  const customerPhone = "+234 801 222 3333";
  const customerNotes = "Synthetic note line one.\nLine two.";
  const foreignUserId = randomUUID();
  const foreignBusinessId = randomUUID();
  const foreignCustomerId = randomUUID();
  // These are the exact synthetic values inserted for the foreign business below.
  const foreignCustomer = {
    fullName: "Foreign private customer",
    email: "foreign@example.invalid",
    phone: "+234 000 000 0001",
    notes: "Must not be visible",
  };
  let ownerId = "";
  let businessId = "";

  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  // Block external script resources only. Inline React/Next streaming scripts
  // remain part of the document and still reveal server-rendered content, so
  // the form becomes visible without hydrating. This is intentionally not the
  // same as disabling all JavaScript; that separate mode remains covered by
  // the authentication and generic sensitive-form suites.
  const blockExternalScript = (route: import("@playwright/test").Route) =>
    route.request().resourceType() === "script"
      ? route.abort()
      : route.continue();

  const setHydrationBlocked = async (blocked: boolean) => {
    if (blocked) {
      await page.route("**/*", blockExternalScript);
    } else {
      await page.unroute("**/*", blockExternalScript);
    }
  };
  const markDocument = async () => { await page.evaluate(() => { (window as unknown as { __customerFormMarker?: string }).__customerFormMarker = "present"; }); };
  const expectSameDocument = async () => {
    expect(await page.evaluate(() => (window as unknown as { __customerFormMarker?: string }).__customerFormMarker)).toBe("present");
  };
  try {
    await registerAndCreateBusiness(page, db, email, password, businessName);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    ownerId = owner.id;
    businessId = business.id;

    // A separate business supplies a private customer that must remain inaccessible.
    await db.user.create({ data: { id: foreignUserId, name: "Foreign synthetic owner", email: foreignUserId + "@example.invalid", emailVerified: true } });
    await db.business.create({ data: { id: foreignBusinessId, name: "Foreign synthetic studio", contactEmail: foreignUserId + "@example.invalid", ownerId: foreignUserId } });
    await db.customer.create({ data: { id: foreignCustomerId, businessId: foreignBusinessId, ...foreignCustomer } });

    const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
    await navigation.getByRole("link", { name: "Customers", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/customers$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Customers");
    await expect(page.getByText("No customers yet", { exact: false })).toBeVisible();
    await expect(page.getByText(foreignCustomer.fullName)).toHaveCount(0);

    await page.getByRole("link", { name: "Add customer", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/customers\/new$/);
    const addForm = page.getByRole("form", { name: "Add customer", exact: true });
    await addForm.getByLabel("Full name", { exact: true }).fill(customerName);
    await addForm.getByLabel("Email address (optional)", { exact: true }).fill(customerEmail.toUpperCase());
    await addForm.getByLabel("Phone number (optional)", { exact: true }).fill(customerPhone);
    await addForm.getByLabel("Notes (optional)", { exact: false }).fill(customerNotes);
    await addForm.getByRole("button", { name: "Add customer", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/customers\/[^/]+$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customerName);
    await expect(page.getByText(customerEmail, { exact: false })).toBeVisible();
    await expect(page.getByText(customerPhone, { exact: false })).toBeVisible();

    const saved = await db.customer.findFirstOrThrow({ where: { businessId: business.id, fullName: customerName } });
    expect(saved.email).toBe(customerEmail);
    expect(saved.phone).toBe(customerPhone);
    expect(saved.notes).toBe(customerNotes);
    expect(saved.businessId).toBe(business.id);
    const customerId = saved.id;

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customerName);
    await expect(page.getByLabel("Email address (optional)", { exact: true })).toHaveValue(customerEmail);

    const detailsForm = page.getByRole("form", { name: "Edit customer", exact: true });
    await detailsForm.getByLabel("Full name", { exact: true }).fill(customerName + " Updated");
    await detailsForm.getByLabel("Email address (optional)", { exact: true }).fill("updated@example.invalid");
    await detailsForm.getByLabel("Phone number (optional)", { exact: true }).fill("+234 809 888 7777");
    await detailsForm.getByLabel("Notes (optional)", { exact: false }).fill("Updated synthetic note.");
    await detailsForm.getByRole("button", { name: "Save customer", exact: true }).click();
    await expect(detailsForm.getByRole("status")).toHaveText("Customer details saved.");
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customerName + " Updated");
    const updated = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(updated.id).toBe(customerId);
    expect(updated.businessId).toBe(business.id);
    expect(updated.createdAt.getTime()).toBe(saved.createdAt.getTime());
    expect(updated.email).toBe("updated@example.invalid");

    // Missing optional contact information is supported.
    await page.goto("/workspace/customers/new");
    const minimalForm = page.getByRole("form", { name: "Add customer", exact: true });
    await minimalForm.getByLabel("Full name", { exact: true }).fill("Minimal Synthetic Customer");
    await minimalForm.getByRole("button", { name: "Add customer", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Minimal Synthetic Customer");
    await expect(page.getByText("Not provided")).toHaveCount(2);
    await expect(page.getByText("No notes", { exact: false })).toBeVisible();

    // Matching contact details remain separate customer records.
    await page.goto("/workspace/customers/new");
    const matchingForm = page.getByRole("form", { name: "Add customer", exact: true });
    await matchingForm.getByLabel("Full name", { exact: true }).fill("Matching Synthetic Customer");
    await matchingForm.getByLabel("Email address (optional)", { exact: true }).fill("updated@example.invalid");
    await matchingForm.getByLabel("Phone number (optional)", { exact: true }).fill("+234 809 888 7777");
    await matchingForm.getByRole("button", { name: "Add customer", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Matching Synthetic Customer");

    const searchRequests: Array<{ url: string; method: string; body: unknown }> = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/customers/search")) {
        searchRequests.push({ url: request.url(), method: request.method(), body: request.postDataJSON() });
      }
    });
    await page.goto("/workspace/customers");
    const searchForm = page.getByRole("form", { name: "Search customers", exact: true });
    await searchForm.getByLabel("Search customers", { exact: false }).fill("Matching");
    await searchForm.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("link", { name: "Matching Synthetic Customer", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: customerName + " Updated", exact: true })).toHaveCount(0);
    await searchForm.getByLabel("Search customers", { exact: false }).fill("updated@example.invalid");
    await searchForm.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("link", { name: "Matching Synthetic Customer", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: customerName + " Updated", exact: true })).toBeVisible();
    await searchForm.getByLabel("Search customers", { exact: false }).fill("+234 809 888 7777");
    await searchForm.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByRole("link", { name: "Matching Synthetic Customer", exact: true })).toBeVisible();
    await searchForm.getByLabel("Search customers", { exact: false }).fill("no such customer");
    await searchForm.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByText("No customers match your search.", { exact: false })).toBeVisible();
    await searchForm.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByRole("link", { name: customerName + " Updated", exact: true })).toBeVisible();

    // Search terms travel in JSON bodies, never in request URLs.
    expect(searchRequests.length).toBeGreaterThanOrEqual(4);
    for (const entry of searchRequests) {
      expect(entry.method).toBe("POST");
      expect(new URL(entry.url).pathname).toBe("/api/customers/search");
      expect(new URL(entry.url).search).toBe("");
      expect(entry.url).not.toContain("Matching");
      expect(entry.url).not.toContain("example.invalid");
      expect(entry.url).not.toContain("809");
      expect(entry.body).toHaveProperty("query");
    }

    // Cross-business and guessed identifiers are rejected without disclosure.
    const foreignResponse = await page.request.get("/api/customers/" + foreignCustomerId);
    expect(foreignResponse.status()).toBe(404);
    expect(await foreignResponse.text()).not.toContain(foreignCustomer.fullName);
    const guessed = await page.request.get("/api/customers/guessed-customer");
    expect(guessed.status()).toBe(404);

    // The workspace loading boundary starts streaming before this page's scoped
    // lookup resolves. Next.js therefore fixes the document status at 200 and
    // streams the not-found UI afterwards, so the browser document status cannot
    // prove authorization here; the strict API 404s above do. Assert the
    // streamed not-found semantics and non-disclosure instead.
    const foreignDocument = await page.goto("/workspace/customers/" + foreignCustomerId);
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
    await expect(page.getByRole("form", { name: "Edit customer", exact: true })).toHaveCount(0);
    const foreignSecrets = Object.values(foreignCustomer);
    const foreignDocumentHtml = await foreignDocument!.text();
    const foreignDocumentContent = await page.content();
    expect(foreignDocumentHtml).toContain("This page could not be found.");
    for (const secret of foreignSecrets) {
      expect(foreignDocumentContent).not.toContain(secret);
      expect(foreignDocumentHtml).not.toContain(secret);
    }

    // Request the actual RSC payload (not the HTML document) and prove its type.
    const foreignRsc = await page.request.get("/workspace/customers/" + foreignCustomerId, { headers: { rsc: "1" } });
    expect(foreignRsc.headers()["content-type"]).toContain("text/x-component");
    expect(foreignRsc.headers()["content-type"]).not.toContain("text/html");
    expect(new URL(foreignRsc.url()).pathname).toBe("/workspace/customers/" + foreignCustomerId);
    const foreignRscBody = await foreignRsc.text();
    expect(foreignRscBody).toContain("This page could not be found.");
    for (const secret of foreignSecrets) expect(foreignRscBody).not.toContain(secret);

    // A nonexistent identifier receives equivalent handling and leaks nothing.
    const missingCustomerId = randomUUID();
    const missingDocument = await page.goto("/workspace/customers/" + missingCustomerId);
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
    await expect(page.getByRole("form", { name: "Edit customer", exact: true })).toHaveCount(0);
    expect(missingDocument?.status()).toBe(foreignDocument?.status());
    expect(await missingDocument!.text()).toContain("This page could not be found.");
    const missingRsc = await page.request.get("/workspace/customers/" + missingCustomerId, { headers: { rsc: "1" } });
    expect(missingRsc.headers()["content-type"]).toContain("text/x-component");
    const missingRscBody = await missingRsc.text();
    expect(missingRscBody).toContain("This page could not be found.");
    for (const secret of foreignSecrets) expect(missingRscBody).not.toContain(secret);

    for (const path of ["/workspace/customers", "/workspace/customers/new", "/workspace/customers/" + customerId]) {
      await page.goto(path);
      for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
    }

    await page.goto("/workspace/business");
    await expect(page.getByRole("form", { name: "Business settings", exact: true })).toBeVisible();
    await page.goto("/workspace/account");
    await expect(page.getByLabel("Account name")).toBeVisible();

    // Forced native submission before hydration must not mutate or expose values.
    await page.goto("/workspace/customers/" + customerId);
    await setHydrationBlocked(true);
    await page.reload();
    const inertForm = page.getByRole("form", { name: "Edit customer", exact: true });
    const save = inertForm.getByRole("button", { name: "Save customer", exact: true });
    await expect(page.getByRole("status").filter({ hasText: "Loading your workspace..." })).toHaveCount(0);
    await expect(inertForm).toBeVisible();
    await expect(save).toBeDisabled();
    await inertForm.getByLabel("Full name", { exact: true }).fill("Synthetic pre-hydration change");
    await markDocument();
    await inertForm.getByLabel("Full name", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "$"));
    expect(new URL(page.url()).search.length).toBe(0);
    expect((await db.customer.findUniqueOrThrow({ where: { id: customerId } })).fullName).not.toBe("Synthetic pre-hydration change");

    const nativePost = await nativeSubmit(page, inertForm);
    expect(nativePost.method()).toBe("POST");
    expect(new URL(nativePost.url()).pathname).toBe("/workspace/customers/" + customerId);
    expect(new URL(nativePost.url()).search.length).toBe(0);
    expect(page.url().includes("Synthetic pre-hydration change")).toBe(false);
    expect((await page.content()).includes("Synthetic pre-hydration change")).toBe(false);
    expect((await db.customer.findUniqueOrThrow({ where: { id: customerId } })).fullName).not.toBe("Synthetic pre-hydration change");

    await page.goto("/workspace/customers/new");
    await setHydrationBlocked(true);
    await page.reload();
    const inertAdd = page.getByRole("form", { name: "Add customer", exact: true });
    await expect(page.getByRole("status").filter({ hasText: "Loading your workspace..." })).toHaveCount(0);
    await expect(inertAdd).toBeVisible();
    await expect(inertAdd).toHaveAttribute("method", "post");
    await expect(inertAdd.getByRole("button", { name: "Add customer", exact: true })).toBeDisabled();
    await setHydrationBlocked(false);
    await page.reload();
    await expect(inertAdd.getByRole("button", { name: "Add customer", exact: true })).toBeEnabled({ timeout: 30_000 });

    // A native search submission without JavaScript cannot place customer terms in the URL.
    await page.goto("/workspace/customers");
    await setHydrationBlocked(true);
    await page.reload();
    const inertSearch = page.getByRole("form", { name: "Search customers", exact: true });
    await expect(page.getByRole("status").filter({ hasText: "Loading your workspace..." })).toHaveCount(0);
    await expect(inertSearch).toBeVisible();
    await expect(inertSearch).toHaveAttribute("method", "post");
    await expect(inertSearch.getByRole("button", { name: "Search", exact: true })).toBeDisabled();
    const searchMarker = "Synthetic native search marker";
    await inertSearch.getByLabel("Search customers", { exact: false }).fill(searchMarker);
    const nativeSearch = await nativeSubmit(page, inertSearch);
    expect(nativeSearch.method()).toBe("POST");
    expect(new URL(nativeSearch.url()).pathname).toBe("/workspace/customers");
    expect(new URL(nativeSearch.url()).search.length).toBe(0);
    expect(page.url().includes("Synthetic")).toBe(false);
    expect((await page.content()).includes(searchMarker)).toBe(false);
    await setHydrationBlocked(false);
  } finally {
    try {
      await db.customer.deleteMany({ where: { businessId: { in: [businessId, foreignBusinessId] } } });
      await db.business.deleteMany({ where: { id: { in: [businessId, foreignBusinessId] } } });
      await db.verification.deleteMany({ where: { value: ownerId } });
      await db.tailorEnrollment.deleteMany({ where: { userId: { in: [ownerId, foreignUserId] } } });
      await db.user.deleteMany({ where: { id: { in: [ownerId, foreignUserId] } } });
    } catch { /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */ }
    await db.$disconnect();
  }
});
