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

async function registerAndCreateBusiness(page: Page, db: ApprovedAuthDatabase, email: string, password: string, businessName: string) {
  await resetSignupRateLimit(db);
  await page.goto("/auth/signup");
  await page.getByLabel("Your name").fill("Synthetic order browser tailor");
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

test("draft orders manage clothing items and protect pre-hydration forms", async ({ page }) => {
  test.setTimeout(180_000);
  const email = "order-browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-order-browser-password-123";
  const businessName = "Synthetic order studio";
  const foreignUserId = randomUUID();
  const foreignBusinessId = randomUUID();
  const foreignCustomerId = randomUUID();
  const foreignOrderId = randomUUID();
  const foreignDescription = "Foreign private order item";
  let ownerId = "";
  let businessId = "";
  let customerId = "";
  let orderId = "";
  const foreignCustomerName = "Foreign private order customer";

  const previous = process.env.DATABASE_URL; process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target); process.env.DATABASE_URL = previous;
  const blockExternalScript = (route: import("@playwright/test").Route) =>
    route.request().resourceType() === "script" ? route.abort() : route.continue();
  const setHydrationBlocked = async (blocked: boolean) => {
    if (blocked) await page.route("**/*", blockExternalScript);
    else await page.unroute("**/*", blockExternalScript);
  };
  const markDocument = async () => {
    await page.evaluate(() => {
      (window as unknown as { __orderFormMarker?: string }).__orderFormMarker = "present";
    });
  };
  const expectSameDocument = async () => {
    expect(await page.evaluate(() => (window as unknown as { __orderFormMarker?: string }).__orderFormMarker)).toBe("present");
  };

  try {
    await registerAndCreateBusiness(page, db, email, password, businessName);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    ownerId = owner.id;
    businessId = business.id;

    const customer = await db.customer.create({
      data: { businessId: business.id, fullName: "Synthetic order customer", email: "order-customer@example.invalid" },
    });
    customerId = customer.id;
    const measurement = await db.measurementVersion.create({
      data: {
        businessId: business.id,
        customerId: customer.id,
        version: 1,
        unit: "CENTIMETRES",
        entries: { create: [{ name: "Chest", value: "98.50", position: 0 }] },
      },
    });

    await db.user.create({ data: { id: foreignUserId, name: "Foreign order owner", email: foreignUserId + "@example.invalid", emailVerified: true } });
    await db.business.create({ data: { id: foreignBusinessId, name: "Foreign order studio", contactEmail: foreignUserId + "@example.invalid", ownerId: foreignUserId } });
    await db.customer.create({ data: { id: foreignCustomerId, businessId: foreignBusinessId, fullName: foreignCustomerName } });
    await db.order.create({
      data: { id: foreignOrderId, businessId: foreignBusinessId, customerId: foreignCustomerId },
    });
    await db.clothingItem.create({
      data: { orderId: foreignOrderId, customerId: foreignCustomerId, description: foreignDescription, price: "9999.00" },
    });

    const orderRequests: Array<{ url: string; method: string; body: unknown }> = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/orders") && request.method() !== "GET") {
        orderRequests.push({ url: request.url(), method: request.method(), body: request.postDataJSON() });
      }
    });

    // Customer entry point and empty state.
    await page.goto("/workspace/customers/" + customerId);
    await page.getByRole("link", { name: "Customer orders", exact: true }).click();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "/orders$"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Orders for Synthetic order customer");
    await expect(page.getByText("No orders have been created for this customer yet.")).toBeVisible();

    await page.getByRole("link", { name: "Create draft order", exact: true }).click();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "/orders/new$"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("New draft order for Synthetic order customer");

    const createForm = page.getByRole("form", { name: "Create draft order", exact: true });
    await expect(createForm).toHaveAttribute("method", "post");
    await expect(createForm.getByRole("button", { name: "Create draft order", exact: true })).toBeEnabled();

    await createForm.getByLabel("Clothing item 1 description", { exact: false }).fill("Synthetic two-piece suit");
    await createForm.getByLabel("Clothing item 1 notes (optional)", { exact: false }).fill("Synthetic order note.");
    await createForm.getByLabel("Clothing item 1 proposed price in naira (optional)", { exact: false }).fill("100.00");
    await createForm.getByLabel("Clothing item 1 proposed delivery date (optional)", { exact: false }).fill("2024-02-29");
    await createForm.getByLabel("Clothing item 1 measurement version (optional)", { exact: false }).selectOption(measurement.id);

    await createForm.getByRole("button", { name: "Add clothing item", exact: true }).click();
    await createForm.getByLabel("Clothing item 2 description", { exact: false }).fill("Synthetic draft shirt");
    await createForm.getByLabel("Clothing item 2 proposed price in naira (optional)", { exact: false }).fill("50.00");
    await createForm.getByRole("button", { name: "Create draft order", exact: true }).click();

    await expect(page).toHaveURL(/\/workspace\/orders\/[^/]+$/);
    orderId = new URL(page.url()).pathname.split("/").pop()!;
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Draft order for Synthetic order customer");
    await expect(page.getByText("Complete draft total", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("₦150.00", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /Synthetic two-piece suit/, exact: false })).toBeVisible();
    await expect(page.getByText("Proposed delivery 2024-02-29", { exact: true })).toBeVisible();
    await expect(page.getByText("Measurement version 1", { exact: false }).first()).toBeVisible();

    const stored = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
    expect(stored.businessId).toBe(businessId);
    expect(stored.customerId).toBe(customerId);
    expect(stored.items).toHaveLength(2);
    const suit = stored.items.find((item) => item.description === "Synthetic two-piece suit")!;
    expect(suit.price?.toFixed(2)).toBe("100.00");
    expect(suit.deliveryDate?.toISOString().slice(0, 10)).toBe("2024-02-29");
    expect(suit.measurementVersionId).toBe(measurement.id);
    const [storedDate] = await db.$queryRaw<Array<{ value: string; type: string }>>`
      SELECT "deliveryDate"::text AS value, pg_typeof("deliveryDate")::text AS type FROM "ClothingItem" WHERE "id" = ${suit.id}`;
    expect(storedDate.type).toBe("date");
    expect(storedDate.value).toBe("2024-02-29");

    // Item detail preserves the saved measurement and displays the calendar date unchanged.
    await page.getByRole("link", { name: "Open clothing item 1", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Clothing item details");
    const draftValues = page.getByRole("region", { name: "Draft values", exact: true });
    await expect(draftValues.getByText("2024-02-29", { exact: true })).toBeVisible();
    await expect(draftValues.getByText("98.50", { exact: false })).toBeVisible();
    await expect(draftValues.getByText("Chest", { exact: true })).toBeVisible();

    const editForm = page.getByRole("form", { name: "Edit draft clothing item", exact: true });
    await expect(editForm.getByLabel("Description", { exact: false })).toHaveValue("Synthetic two-piece suit");
    await editForm.getByLabel("Proposed price in naira (optional)", { exact: false }).fill("120.00");
    await editForm.getByLabel("Notes (optional)", { exact: true }).fill("");
    await editForm.getByRole("button", { name: "Save draft clothing item", exact: true }).click();
    await expect(editForm.getByRole("status")).toContainText("Draft clothing item saved");
    await expect(editForm.getByText("Draft clothing item saved", { exact: false })).toBeVisible();

    const edited = await db.clothingItem.findUniqueOrThrow({ where: { id: suit.id } });
    expect(edited.revision).toBe(1);
    expect(edited.price?.toFixed(2)).toBe("120.00");
    expect(edited.notes).toBeNull();
    const history = await db.measurementVersion.findUniqueOrThrow({ where: { id: measurement.id }, include: { entries: true } });
    expect(history.entries.map((entry) => [entry.name, entry.value.toFixed(2)])).toEqual([["Chest", "98.50"]]);

    // A stale revision from the browser is rejected; a later add creates an incomplete subtotal.
    const stale = await page.request.patch("/api/orders/" + orderId + "/items/" + suit.id, {
      headers: { origin: "http://localhost:3000" },
      data: { revision: 0, description: "Synthetic stale update" },
    });
    expect(stale.status()).toBe(409);

    await page.goto("/workspace/orders/" + orderId);
    const addForm = page.getByRole("form", { name: "Add clothing item", exact: true });
    await addForm.getByLabel("Description", { exact: false }).fill("Synthetic unpriced jacket");
    await addForm.getByRole("button", { name: "Add clothing item", exact: true }).click();
    await expect(addForm.getByRole("status")).toContainText("Clothing item added");
    await expect(page.getByRole("heading", { name: /Synthetic unpriced jacket/, exact: false })).toBeVisible();
    await expect(page.getByText("Incomplete draft subtotal", { exact: false }).first()).toBeVisible();
    await expect(page.getByText("Based on 2 of 3 clothing items", { exact: false })).toBeVisible();
    await expect(page.getByText("₦170.00", { exact: true })).toBeVisible();

    // Foreign resources are indistinguishable from missing ones.
    const foreignResponse = await page.request.get("/api/orders/" + foreignOrderId);
    const missingResponse = await page.request.get("/api/orders/" + randomUUID());
    expect(foreignResponse.status()).toBe(404);
    expect(missingResponse.status()).toBe(404);
    expect(await foreignResponse.text()).toBe(await missingResponse.text());
    await page.goto("/workspace/orders/" + foreignOrderId);
    await expect(page.getByRole("heading", { name: "This page could not be found." })).toBeVisible();
    expect((await page.content()).includes(foreignDescription)).toBe(false);

    // Request URLs never carry order or clothing values; bodies do.
    expect(orderRequests.length).toBeGreaterThanOrEqual(3);
    for (const request of orderRequests) {
      const url = new URL(request.url);
      expect(url.search).toBe("");
      for (const secret of ["Synthetic two-piece suit", "Synthetic order note", "100.00", "120.00", "Synthetic unpriced jacket", "2024-02-29"]) {
        expect(request.url.includes(secret), "order data appeared in a request URL").toBe(false);
      }
      expect(request.body).toBeTruthy();
    }

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/workspace/orders/" + orderId);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.goto("/workspace/customers/" + customerId + "/orders/new");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    // Blocked external hydration bundles: server-rendered order pages remain
    // visible and the create form stays inert.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/workspace/customers/" + customerId + "/orders/new");
    await setHydrationBlocked(true);
    await page.reload();
    const inertForm = page.getByRole("form", { name: "Create draft order", exact: true });
    await expect(page.getByRole("status").filter({ hasText: "Loading your workspace..." })).toHaveCount(0);
    await expect(inertForm).toBeVisible();
    await expect(inertForm).toHaveAttribute("method", "post");
    await expect(inertForm).toHaveAttribute("aria-busy", "true");
    await expect(inertForm.getByRole("button", { name: "Create draft order", exact: true })).toBeDisabled();
    await expect(inertForm.getByRole("button", { name: "Add clothing item", exact: true })).toBeDisabled();
    await expect(inertForm.getByRole("button", { name: "Remove clothing item 1", exact: true })).toBeDisabled();

    const markerDescription = "Synthetic pre-hydration order";
    const markerNotes = "Synthetic pre-hydration note";
    const markerPrice = "77.77";
    await inertForm.getByLabel("Clothing item 1 description", { exact: false }).fill(markerDescription);
    await inertForm.getByLabel("Clothing item 1 notes (optional)", { exact: false }).fill(markerNotes);
    await inertForm.getByLabel("Clothing item 1 proposed price in naira (optional)", { exact: false }).fill(markerPrice);
    const countBefore = await db.order.count({ where: { businessId } });
    const apiRequestsBefore = orderRequests.length;
    await markDocument();
    await inertForm.getByLabel("Clothing item 1 proposed price in naira (optional)", { exact: false }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument();
    await expect(page).toHaveURL(new RegExp("/workspace/customers/" + customerId + "/orders/new$"));
    expect(new URL(page.url()).search.length).toBe(0);
    expect(orderRequests.length).toBe(apiRequestsBefore);

    const nativePost = await nativeSubmit(page, inertForm);
    expect(nativePost.method()).toBe("POST");
    expect(new URL(nativePost.url()).pathname).toBe("/workspace/customers/" + customerId + "/orders/new");
    expect(new URL(nativePost.url()).search.length).toBe(0);
    for (const secret of [markerDescription, markerNotes, markerPrice]) {
      expect(nativePost.url().includes(secret)).toBe(false);
      expect(page.url().includes(secret)).toBe(false);
      expect((await page.content()).includes(secret)).toBe(false);
    }
    expect(orderRequests.length).toBe(apiRequestsBefore);
    expect(await db.order.count({ where: { businessId } })).toBe(countBefore);

    await setHydrationBlocked(false);
    await page.reload();
    await expect(page.getByRole("form", { name: "Create draft order", exact: true })
      .getByRole("button", { name: "Create draft order", exact: true })).toBeEnabled({ timeout: 30_000 });
  } finally {
    try {
      if (orderId) await db.clothingItem.deleteMany({ where: { orderId } });
      await db.clothingItem.deleteMany({ where: { orderId: foreignOrderId } });
      if (orderId) await db.order.deleteMany({ where: { id: orderId } });
      await db.order.deleteMany({ where: { id: foreignOrderId } });
      const customers = [customerId, foreignCustomerId].filter(Boolean);
      await db.measurementEntry.deleteMany({ where: { version: { customerId: { in: customers } } } });
      await db.measurementVersion.deleteMany({ where: { customerId: { in: customers } } });
      await db.customer.deleteMany({ where: { id: { in: customers } } });
      await db.business.deleteMany({ where: { id: { in: [businessId, foreignBusinessId].filter(Boolean) } } });
      await db.tailorEnrollment.deleteMany({ where: { userId: { in: [ownerId, foreignUserId].filter(Boolean) } } });
      await db.user.deleteMany({ where: { id: { in: [ownerId, foreignUserId].filter(Boolean) } } });
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});
