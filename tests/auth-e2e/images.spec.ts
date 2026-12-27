import { test, expect, type Page } from "@playwright/test";
import { randomUUID, createDecipheriv, createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import {
  openApprovedAuthDatabase,
  resetSignInRateLimit,
  resetSignupRateLimit,
  resetVerifyEmailRateLimit,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";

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
  await page.getByLabel("Your name").fill("Synthetic image browser tailor");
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

function imagesSection(page: Page) {
  return page.getByRole("region", {
    name: "Fabric and style pictures",
    exact: true,
  });
}

function panel(page: Page, label: "Fabric" | "Style") {
  return imagesSection(page)
    .getByRole("heading", { name: label + " picture", exact: true })
    .locator("..");
}

async function nativeSubmit(page: Page, form: import("@playwright/test").Locator) {
  const [request] = await Promise.all([
    page.waitForRequest((candidate) => candidate.isNavigationRequest() && candidate.method() === "POST"),
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    form.evaluate((element) => (element as HTMLFormElement).submit()).catch(() => undefined),
  ]);
  await page.waitForLoadState("load");
  return request;
}

test("fabric and style pictures stay private and revisions retain earlier assets", async ({ page, request }) => {
  test.setTimeout(180_000);
  const email = "image-browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-image-browser-password-123";
  const businessName = "Synthetic image studio";
  let ownerId = "";
  let businessId = "";
  let customerId = "";
  let orderId = "";
  let itemId = "";

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const redJpeg = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 40, b: 40 } } })
    .jpeg({ quality: 95 })
    .toBuffer();
  const blueJpeg = await sharp({ create: { width: 30, height: 40, channels: 3, background: { r: 30, g: 40, b: 200 } } })
    .jpeg({ quality: 95 })
    .toBuffer();
  const greenPng = await sharp({ create: { width: 12, height: 12, channels: 4, background: { r: 40, g: 200, b: 40, alpha: 0.5 } } })
    .png()
    .toBuffer();

  try {
    await registerAndCreateBusiness(page, db, email, password, businessName);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    ownerId = owner.id;
    businessId = business.id;

    const customer = await db.customer.create({
      data: { businessId: business.id, fullName: "Synthetic image customer" },
    });
    customerId = customer.id;
    const order = await db.order.create({
      data: { businessId: business.id, customerId: customer.id },
    });
    const item = await db.clothingItem.create({
      data: { orderId: order.id, customerId: customer.id, description: "Synthetic image garment" },
    });
    orderId = order.id;
    itemId = item.id;

    await page.goto("/workspace/orders/" + orderId + "/items/" + itemId);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Clothing item details");
    const imageManagement = imagesSection(page);
    await expect(imageManagement.getByRole("heading", { name: "Fabric picture", exact: true })).toBeVisible();
    await expect(imageManagement.getByText("No fabric picture yet.")).toBeVisible();
    await expect(imageManagement.getByText("No style picture yet.")).toBeVisible();

    // Upload a fabric picture through the real application and proxy.
    const fabricPanel = panel(page, "Fabric");
    await fabricPanel.getByLabel("Choose fabric picture").setInputFiles({
      name: "fabric.jpg",
      mimeType: "image/jpeg",
      buffer: redJpeg,
    });
    await fabricPanel.getByRole("button", { name: "Upload picture", exact: true }).click();
    await expect(imageManagement.getByText("Fabric picture saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const fabricImage = fabricPanel.getByRole("img", { name: "Fabric picture for this clothing item" });
    await expect(fabricImage).toBeVisible();
    const previewSource = await fabricImage.getAttribute("src");
    expect(previewSource).toBe("/api/orders/" + orderId + "/items/" + itemId + "/images/fabric/preview");
    expect(previewSource).not.toMatch(/cloudinary|res\.cloudinary/i);

    const fabricPointer = await db.clothingItemImage.findUniqueOrThrow({
      where: { clothingItemId_kind: { clothingItemId: itemId, kind: "FABRIC" } },
    });
    const firstFabricAsset = await db.imageAsset.findUniqueOrThrow({ where: { id: fabricPointer.assetId } });
    expect(firstFabricAsset.businessId).toBe(businessId);
    expect(firstFabricAsset.clothingItemId).toBe(itemId);
    expect(firstFabricAsset.kind).toBe("FABRIC");
    expect(firstFabricAsset.previewFormat).toBe("webp");

    // Authenticated delivery through the browser session returns private bytes.
    const delivered = await page.request.get(previewSource!, {
      headers: {
        "Accept-Encoding": "identity",
      },
    });
    const contentLength = delivered.headers()["content-length"];
    if (contentLength !== undefined) {
      expect(contentLength).toBe(String(firstFabricAsset.previewBytes));
    } else {
      expect(delivered.headers()["transfer-encoding"]?.toLowerCase()).toBe("chunked");
    }
    expect(delivered.status()).toBe(200);
    expect(delivered.headers()["cache-control"]).toBe("private, no-store, max-age=0");
    expect(delivered.headers()["cdn-cache-control"]).toBe("no-store");
    expect(delivered.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    expect(delivered.headers()["content-type"]).toBe("image/webp");
    expect(delivered.headers()["content-disposition"]).toBe('inline; filename="fabric-preview.webp"');
    expect(delivered.headers()["x-content-type-options"]).toBe("nosniff");
    expect(delivered.headers()["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(delivered.headers()["referrer-policy"]).toBe("no-referrer");
    const deliveredBody = await delivered.body();
    expect(deliveredBody.length).toBe(firstFabricAsset.previewBytes);
    expect(createHash("sha256").update(deliveredBody).digest("hex")).toBe(firstFabricAsset.previewSha256);

    // A different browser session without cookies can never read the picture.
    expect((await request.get(previewSource!)).status()).toBe(401);
    expect((await request.get("/api/orders/" + orderId + "/items/" + itemId + "/images")).status()).toBe(401);
    expect((await page.request.get("/api/orders/" + randomUUID() + "/items/" + randomUUID() + "/images")).status()).toBe(404);

    // Replace the fabric picture; the previous immutable asset is retained.
    await page.reload();
    await expect(imageManagement.getByText("No fabric picture yet.")).toHaveCount(0);
    const reloadedFabric = panel(page, "Fabric");
    await reloadedFabric.getByLabel("Replace fabric picture").setInputFiles({
      name: "fabric-replacement.jpg",
      mimeType: "image/jpeg",
      buffer: blueJpeg,
    });
    await reloadedFabric.getByRole("button", { name: "Replace picture", exact: true }).click();
    await expect(imageManagement.getByText("Fabric picture saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const replacementPointer = await db.clothingItemImage.findUniqueOrThrow({
      where: { clothingItemId_kind: { clothingItemId: itemId, kind: "FABRIC" } },
    });
    expect(replacementPointer.assetId).not.toBe(firstFabricAsset.id);
    expect(await db.imageAsset.findUnique({ where: { id: firstFabricAsset.id } })).not.toBeNull();
    expect(await db.imageAsset.count({ where: { clothingItemId: itemId, kind: "FABRIC" } })).toBe(2);
    expect(await db.clothingItemImage.count({ where: { clothingItemId: itemId, kind: "FABRIC" } })).toBe(1);

    // Style pictures use the same private path and never touch the fabric asset.
    const stylePanel = panel(page, "Style");
    await stylePanel.getByLabel("Choose style picture").setInputFiles({
      name: "style.png",
      mimeType: "image/png",
      buffer: greenPng,
    });
    await stylePanel.getByRole("button", { name: "Upload picture", exact: true }).click();
    await expect(imageManagement.getByText("Style picture saved.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(stylePanel.getByRole("img", { name: "Style picture for this clothing item" })).toBeVisible();
    expect(await db.clothingItemImage.count({ where: { clothingItemId: itemId, kind: "STYLE" } })).toBe(1);
    expect(await db.clothingItemImage.count({ where: { clothingItemId: itemId, kind: "FABRIC" } })).toBe(1);

    // A recent definitive failure remains discoverable after a refresh, with
    // safe retry guidance. Seed one synthetic terminal operation.
    await db.imageUploadOperation.create({
      data: {
        id: randomUUID(),
        businessId,
        orderId,
        clothingItemId: itemId,
        kind: "FABRIC",
        providerEnvironment: "fake:test",
        idempotencyKey: randomUUID().replace(/-/g, ""),
        fingerprint: "f".repeat(64),
        expectedAssetId: null,
        state: "FAILED",
        rawSha256: "a".repeat(64),
        originalProviderPublicId: "stitchtrack/images/test/fabric/" + randomUUID() + "/original",
        previewProviderPublicId: "stitchtrack/images/test/fabric/" + randomUUID() + "/preview",
        originalFormat: "jpeg",
        originalWidth: 40,
        originalHeight: 30,
        originalBytes: 100,
        originalSha256: "b".repeat(64),
        previewFormat: "webp",
        previewWidth: 40,
        previewHeight: 30,
        previewBytes: 50,
        previewSha256: "c".repeat(64),
        failureCode: "PROVIDER_REJECTED",
      },
    });
    await page.reload();
    await expect(imageManagement.getByRole("heading", { name: "Recent failed picture uploads", exact: true })).toBeVisible();
    await expect(imageManagement.getByText(/Fabric picture failed\. Choose the file again to retry with a new upload key/)).toBeVisible();

    // Pre-hydration and blocked JavaScript leave the upload form inert, and a
    // native form submission cannot reach the image API or create an asset.
    const itemUrl = "/workspace/orders/" + orderId + "/items/" + itemId;
    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((resolve) => { releaseHydration = resolve; });
    await page.route("**/_next/static/**/*.js", async (route) => { await hydrationGate; await route.continue(); });
    await page.goto(itemUrl, { waitUntil: "domcontentloaded" });
    const preHydrationForm = panel(page, "Fabric").locator("form");
    await expect(preHydrationForm).toHaveAttribute("method", "post");
    await expect(preHydrationForm).toHaveAttribute("aria-busy", "true");
    await expect(panel(page, "Fabric").getByRole("button", { name: "Replace picture", exact: true })).toBeDisabled();
    await expect(panel(page, "Fabric").getByLabel("Replace fabric picture")).toBeDisabled();
    releaseHydration();
    await expect(panel(page, "Fabric").getByRole("button", { name: "Replace picture", exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.unroute("**/_next/static/**/*.js");

    const imagePosts: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/images")) imagePosts.push(request.url());
    });
    await page.route("**/_next/static/**/*.js", (route) => route.abort());
    await page.reload();
    const inertUploadForm = panel(page, "Fabric").locator("form");
    await expect(inertUploadForm).toHaveAttribute("method", "post");
    await expect(inertUploadForm).toHaveAttribute("aria-busy", "true");
    await expect(panel(page, "Fabric").getByRole("button", { name: "Replace picture", exact: true })).toBeDisabled();
    await page.evaluate(() => {
      (window as unknown as { __imageFormMarker?: string }).__imageFormMarker = "present";
    });
    const nativePost = await nativeSubmit(page, inertUploadForm);
    expect(nativePost.method()).toBe("POST");
    expect(new URL(nativePost.url()).pathname).toBe(itemUrl);
    expect(new URL(nativePost.url()).search).toBe("");
    expect(imagePosts).toEqual([]);
    const assetCountAfterNativePost = await db.imageAsset.count({ where: { clothingItemId: itemId } });
    await page.unroute("**/_next/static/**/*.js");
    await page.goto(itemUrl);
    await expect(imagesSection(page).getByRole("heading", { name: "Fabric picture", exact: true })).toBeVisible();
    expect(await db.imageAsset.count({ where: { clothingItemId: itemId } })).toBe(assetCountAfterNativePost);

    // Fabric and style notes are editable on a persisted item and can be cleared.
    const editForm = page.getByRole("form", { name: "Edit draft clothing item", exact: true });
    await editForm.getByLabel("Fabric notes (optional)").fill("Synthetic blue cotton.");
    await editForm.getByLabel("Style notes (optional)").fill("Synthetic relaxed cut.");
    await editForm.getByRole("button", { name: "Save draft clothing item", exact: true }).click();
    await expect(editForm.getByRole("status")).toContainText("Draft clothing item saved");
    const draftValues = page.getByRole("heading", { name: "Draft values", exact: true }).locator("..");
    await expect(draftValues.getByText("Synthetic blue cotton.", { exact: true })).toBeVisible();
    await expect(draftValues.getByText("Synthetic relaxed cut.", { exact: true })).toBeVisible();
    const noted = await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(noted.fabricNotes).toBe("Synthetic blue cotton.");
    expect(noted.styleNotes).toBe("Synthetic relaxed cut.");

    const clearedForm = page.getByRole("form", { name: "Edit draft clothing item", exact: true });
    await clearedForm.getByLabel("Fabric notes (optional)").fill("");
    await clearedForm.getByLabel("Style notes (optional)").fill("");
    await clearedForm.getByRole("button", { name: "Save draft clothing item", exact: true }).click();
    await expect(clearedForm.getByRole("status")).toContainText("Draft clothing item saved");
    const cleared = await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } });
    expect(cleared.fabricNotes).toBeNull();
    expect(cleared.styleNotes).toBeNull();
  } finally {
    try {
      if (orderId) await db.imageUploadOperation.deleteMany({ where: { orderId } });
      if (orderId) await db.clothingItemImage.deleteMany({ where: { orderId } });
      if (orderId) await db.imageAsset.deleteMany({ where: { orderId } });
      if (orderId) await db.clothingItem.deleteMany({ where: { orderId } });
      if (orderId) await db.order.deleteMany({ where: { id: orderId } });
      if (customerId) await db.customer.deleteMany({ where: { id: customerId } });
      if (businessId) await db.business.deleteMany({ where: { id: businessId } });
      if (ownerId) await db.tailorEnrollment.deleteMany({ where: { userId: ownerId } });
      if (ownerId) await db.user.deleteMany({ where: { id: ownerId } });
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});

test("the complete M2 journey creates a customer, measurement, multi-item order and both private pictures", async ({ page }) => {
  test.setTimeout(240_000);
  const email = "m2-browser-" + randomUUID() + "@example.invalid";
  const password = "Synthetic-m2-browser-password-123";
  const businessName = "Synthetic M2 studio";
  const customerName = "Synthetic M2 customer " + randomUUID();
  let ownerId = "";
  let businessId = "";
  let customerId = "";
  let orderId = "";

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const redJpeg = await sharp({ create: { width: 36, height: 28, channels: 3, background: { r: 190, g: 50, b: 60 } } })
    .jpeg({ quality: 92 })
    .toBuffer();
  const greenPng = await sharp({ create: { width: 14, height: 14, channels: 4, background: { r: 40, g: 190, b: 80, alpha: 0.6 } } })
    .png()
    .toBuffer();

  const formUnit = (form: import("@playwright/test").Locator) =>
    form.getByRole("combobox", { name: /^Unit\b/ });
  const formEntryName = (form: import("@playwright/test").Locator, position: number) =>
    form.getByRole("combobox", { name: new RegExp("^Measurement " + position + " name\\b") });
  const formEntryValue = (form: import("@playwright/test").Locator, position: number) =>
    form.getByRole("textbox", { name: new RegExp("^Measurement " + position + " value\\b") });

  try {
    await registerAndCreateBusiness(page, db, email, password, businessName);
    const owner = await db.user.findUniqueOrThrow({ where: { email } });
    const business = await db.business.findUniqueOrThrow({ where: { ownerId: owner.id } });
    ownerId = owner.id;
    businessId = business.id;

    // Customer through the real interface.
    await page.goto("/workspace/customers/new");
    const customerForm = page.getByRole("form", { name: "Add customer", exact: true });
    await customerForm.getByLabel("Full name", { exact: true }).fill(customerName);
    await customerForm.getByLabel("Email address (optional)", { exact: true }).fill("m2-customer@example.invalid");
    await customerForm.getByRole("button", { name: "Add customer", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(customerName);
    customerId = new URL(page.url()).pathname.split("/").filter(Boolean).pop()!;

    // Measurement version through the real interface.
    await page.getByRole("link", { name: "Measurement history", exact: true }).click();
    const measurementForm = page.getByRole("form", { name: "Record measurements", exact: true });
    await formUnit(measurementForm).selectOption("INCHES");
    await formEntryName(measurementForm, 1).fill("Chest");
    await formEntryValue(measurementForm, 1).fill("38.50");
    await measurementForm.getByRole("button", { name: "Add measurement", exact: true }).click();
    await formEntryName(measurementForm, 2).fill("Waist");
    await formEntryValue(measurementForm, 2).fill("32");
    await measurementForm.getByRole("button", { name: "Save measurement version", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
    const measurement = await db.measurementVersion.findFirstOrThrow({
      where: { customerId },
      orderBy: { version: "desc" },
    });

    // Multi-item order through the real interface, bound to the new measurement.
    await page.goto("/workspace/customers/" + customerId);
    await page.getByRole("link", { name: "Customer orders", exact: true }).click();
    await page.getByRole("link", { name: "Create draft order", exact: true }).click();
    const orderForm = page.getByRole("form", { name: "Create draft order", exact: true });
    await orderForm.getByLabel("Clothing item 1 description", { exact: false }).fill("Synthetic M2 jacket");
    await orderForm.getByLabel("Clothing item 1 proposed price in naira (optional)", { exact: false }).fill("80.00");
    await orderForm.getByLabel("Clothing item 1 measurement version (optional)", { exact: false }).selectOption(measurement.id);
    await orderForm.getByRole("button", { name: "Add clothing item", exact: true }).click();
    await orderForm.getByLabel("Clothing item 2 description", { exact: false }).fill("Synthetic M2 trousers");
    await orderForm.getByLabel("Clothing item 2 proposed price in naira (optional)", { exact: false }).fill("70.00");
    await orderForm.getByRole("button", { name: "Create draft order", exact: true }).click();
    await expect(page).toHaveURL(/\/workspace\/orders\/[^/]+$/);
    orderId = new URL(page.url()).pathname.split("/").filter(Boolean).pop()!;
    const storedOrder = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
    expect(storedOrder.items).toHaveLength(2);
    const jacket = storedOrder.items.find((item) => item.description === "Synthetic M2 jacket")!;
    expect(jacket.measurementVersionId).toBe(measurement.id);

    // Both private pictures through the real interface for the first item.
    await page.goto("/workspace/orders/" + orderId + "/items/" + jacket.id);
    const fabricPanel = panel(page, "Fabric");
    await fabricPanel.getByLabel("Choose fabric picture").setInputFiles({
      name: "m2-fabric.jpg",
      mimeType: "image/jpeg",
      buffer: redJpeg,
    });
    await fabricPanel.getByRole("button", { name: "Upload picture", exact: true }).click();
    await expect(imagesSection(page).getByText("Fabric picture saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

    const stylePanel = panel(page, "Style");
    await stylePanel.getByLabel("Choose style picture").setInputFiles({
      name: "m2-style.png",
      mimeType: "image/png",
      buffer: greenPng,
    });
    await stylePanel.getByRole("button", { name: "Upload picture", exact: true }).click();
    await expect(imagesSection(page).getByText("Style picture saved.", { exact: true })).toBeVisible({ timeout: 30_000 });

    const pointers = await db.clothingItemImage.findMany({ where: { clothingItemId: jacket.id } });
    expect(pointers.map((pointer) => pointer.kind).sort()).toEqual(["FABRIC", "STYLE"]);
    const preview = await page.request.get(
      "/api/orders/" + orderId + "/items/" + jacket.id + "/images/fabric/preview",
    );
    expect(preview.status()).toBe(200);
    expect(preview.headers()["cache-control"]).toBe("private, no-store, max-age=0");
    expect(preview.headers()["cross-origin-resource-policy"]).toBe("same-origin");
    expect((await preview.body()).length).toBeGreaterThan(0);
  } finally {
    try {
      if (orderId) await db.imageUploadOperation.deleteMany({ where: { orderId } });
      if (orderId) await db.clothingItemImage.deleteMany({ where: { orderId } });
      if (orderId) await db.imageAsset.deleteMany({ where: { orderId } });
      if (orderId) await db.clothingItem.deleteMany({ where: { orderId } });
      if (orderId) await db.order.deleteMany({ where: { id: orderId } });
      if (customerId) {
        await db.measurementEntry.deleteMany({ where: { version: { customerId } } });
        await db.measurementVersion.deleteMany({ where: { customerId } });
        await db.customer.deleteMany({ where: { id: customerId } });
      }
      if (businessId) await db.business.deleteMany({ where: { id: businessId } });
      if (ownerId) await db.tailorEnrollment.deleteMany({ where: { userId: ownerId } });
      if (ownerId) await db.user.deleteMany({ where: { id: ownerId } });
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});
