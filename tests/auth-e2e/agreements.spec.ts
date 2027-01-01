import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import {
  createDecipheriv,
  createHash,
  randomUUID,
} from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import {
  clientChallengeRateLimitCleanups,
  openApprovedAuthDatabase,
  resetClientChallengeRateLimits,
  resetSignInRateLimit,
  resetSignupRateLimit,
  resetVerifyEmailRateLimit,
  SIGN_IN_RATE_LIMIT_KEY,
  SIGNUP_RATE_LIMIT_KEY,
  VERIFY_EMAIL_RATE_LIMIT_KEY,
  type ApprovedAuthDatabase,
} from "../helpers/approved-auth-database.ts";

const env = process.env;
const originalEnv = { ...env, DATABASE_URL: env.STITCHTRACK_E2E_DEVELOPMENT_URL };
const target = getApprovedTestDatabase(originalEnv, [
  "--allow-write",
  "--database",
  env.STITCHTRACK_AUTH_E2E_DATABASE || "",
]);

const ORIGIN = "http://localhost:3000";
const CLIENT_TERMS_VERSION = "client-demo-2026-12-14";
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const CLIENT_VERIFICATION_SUBJECT = "Your StitchTrack verification code";

type StoredMail = {
  to: string;
  subject: string;
  text: string;
  file: string;
  mtime: number;
};

function decryptStoredMail(file: string): StoredMail | undefined {
  const directory = env.STITCHTRACK_E2E_MAIL_DIR!;
  try {
    const stored = JSON.parse(readFileSync(join(directory, file), "utf8"));
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(env.STITCHTRACK_E2E_MAIL_KEY!, "hex"),
      Buffer.from(stored.iv, "hex"),
    );
    decipher.setAuthTag(Buffer.from(stored.tag, "hex"));
    const message = JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(stored.ciphertext, "hex")),
        decipher.final(),
      ]).toString(),
    );
    if (
      typeof message.to !== "string" ||
      typeof message.subject !== "string" ||
      typeof message.text !== "string"
    ) {
      return undefined;
    }
    return {
      to: message.to,
      subject: message.subject,
      text: message.text,
      file,
      mtime: statSync(join(directory, file)).mtimeMs,
    };
  } catch {
    return undefined;
  }
}

function messageFor(email: string, subject: string): string | undefined {
  for (const file of readdirSync(env.STITCHTRACK_E2E_MAIL_DIR!)) {
    const message = decryptStoredMail(file);
    if (message && message.to === email && message.subject === subject) {
      return message.text;
    }
  }
}

function baselineMailFiles() {
  return new Set(readdirSync(env.STITCHTRACK_E2E_MAIL_DIR!));
}

function newMailFor(
  baseline: Set<string>,
  recipient: string,
  subject: string,
) {
  const matches: StoredMail[] = [];
  for (const file of readdirSync(env.STITCHTRACK_E2E_MAIL_DIR!)) {
    if (baseline.has(file)) continue;
    const message = decryptStoredMail(file);
    if (message && message.to === recipient && message.subject === subject) {
      matches.push(message);
    }
  }
  matches.sort((left, right) => right.mtime - left.mtime);
  return matches[0];
}

async function waitForNewMail(
  baseline: Set<string>,
  recipient: string,
  subject: string,
) {
  await expect
    .poll(() => Boolean(newMailFor(baseline, recipient, subject)), {
      timeout: 15_000,
    })
    .toBe(true);
  const message = newMailFor(baseline, recipient, subject);
  if (!message) throw new Error("Synthetic email was not delivered.");
  return message;
}

function sixDigitCode(text: string) {
  const match = text.match(/\b(\d{6})\b/);
  expect(Boolean(match)).toBe(true);
  const code = match![1];
  expect(/^\d{6}$/.test(code)).toBe(true);
  return code;
}

function panel(page: Page, label: "Fabric" | "Style") {
  const imagesSection = page.locator(
    'section[aria-labelledby="item-images-heading"]',
  );
  return imagesSection
    .getByRole("heading", { name: label + " picture", exact: true })
    .locator("..");
}

async function registerAndCreateBusiness(
  page: Page,
  db: ApprovedAuthDatabase,
  email: string,
  password: string,
  businessName: string,
) {
  await resetSignupRateLimit(db);
  await page.goto("/auth/signup");
  await page.getByLabel("Your name").fill("Synthetic agreement browser tailor");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/auth\/verify-email$/);
  await expect
    .poll(() => Boolean(messageFor(email, "Verify your StitchTrack email")))
    .toBe(true);
  const otp = messageFor(email, "Verify your StitchTrack email")!.match(
    /\b(\d{6})\b/,
  )![1];
  const verificationForm = page
    .locator("form")
    .filter({ has: page.getByLabel("Six-digit code") });
  await verificationForm.getByLabel("Email address").fill(email);
  await verificationForm.getByLabel("Six-digit code").fill(otp);
  await resetVerifyEmailRateLimit(db);
  await verificationForm
    .getByRole("button", { name: "Verify email", exact: true })
    .click();
  await expect(verificationForm.getByRole("status")).toContainText(
    "Email verified",
  );
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/auth\/login$/);
  await resetSignInRateLimit(db);
  const loginForm = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
  await loginForm.getByLabel("Email address").fill(email);
  await loginForm.getByLabel("Password", { exact: true }).fill(password);
  await loginForm.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace\/setup$/);
  await page.getByLabel("Business name", { exact: true }).fill(businessName);
  await page
    .getByLabel("Business contact email", { exact: true })
    .fill(email);
  await page.getByRole("button", { name: "Create business", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace$/);
}

async function freshClientContext(browser: Browser) {
  const projectUse = test.info().project.use as {
    viewport?: { width: number; height: number } | null;
    userAgent?: string;
    deviceScaleFactor?: number;
    isMobile?: boolean;
    hasTouch?: boolean;
  };
  return browser.newContext({
    baseURL: ORIGIN,
    ...(projectUse.viewport !== undefined
      ? { viewport: projectUse.viewport }
      : {}),
    ...(projectUse.userAgent ? { userAgent: projectUse.userAgent } : {}),
    ...(projectUse.deviceScaleFactor !== undefined
      ? { deviceScaleFactor: projectUse.deviceScaleFactor }
      : {}),
    ...(projectUse.isMobile !== undefined
      ? { isMobile: projectUse.isMobile }
      : {}),
    ...(projectUse.hasTouch !== undefined
      ? { hasTouch: projectUse.hasTouch }
      : {}),
  });
}

async function nativeSubmit(page: Page, form: Locator) {
  const [request] = await Promise.all([
    page.waitForRequest(
      (candidate) =>
        candidate.isNavigationRequest() && candidate.method() === "POST",
    ),
    page.waitForEvent("framenavigated", (frame) => frame === page.mainFrame()),
    form
      .evaluate((element) => (element as HTMLFormElement).submit())
      .catch(() => undefined),
  ]);
  await page.waitForLoadState("load");
  return request;
}

async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __agreementPreHydrationMarker?: string }).__agreementPreHydrationMarker =
      "present";
  });
}

async function expectSameDocument(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __agreementPreHydrationMarker?: string })
          .__agreementPreHydrationMarker,
    ),
  ).toBe("present");
}

async function assertNoHorizontalOverflow(page: Page) {
  const original = page.viewportSize();
  try {
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

const blockScriptsRoute = (route: Route) =>
  route.request().resourceType() === "script"
    ? route.abort()
    : route.continue();

test("tailor and client agreement workflow enforces readiness, conflict recovery, immutable history, relationship scope and private images", async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(600_000);
  const tailorEmail = `agreement-tailor-${randomUUID()}@example.invalid`;
  const password = "Synthetic-agreement-tailor-password-123";
  const businessName = "Synthetic agreement studio " + randomUUID().slice(0, 8);
  const clientEmail = `agreement-client-${randomUUID()}@example.invalid`;
  const foreignClientEmail = `agreement-foreign-client-${randomUUID()}@example.invalid`;
  const customerName = "Synthetic agreement customer " + randomUUID().slice(0, 8);
  const foreignBusinessName =
    "Synthetic foreign agreement studio " + randomUUID().slice(0, 8);
  const foreignCustomerName =
    "Synthetic foreign agreement customer " + randomUUID().slice(0, 8);

  let ownerId = "";
  let businessId = "";
  let customerId = "";
  let measurementV1Id = "";
  let measurementV2Id = "";
  let orderId = "";
  let itemId = "";
  let draftItemId = "";
  let agreementId = "";
  let foreignRelationshipId = "";
  let clientContext: BrowserContext | undefined;

  const userIds = new Set<string>();
  const businessIds = new Set<string>();
  const customerIds = new Set<string>();
  const measurementIds = new Set<string>();
  const orderIds = new Set<string>();
  const itemIds = new Set<string>();
  const verifiedEmailIds = new Set<string>();
  const invitationIds = new Set<string>();
  const relationshipIds = new Set<string>();
  const emails = new Set<string>([tailorEmail, clientEmail, foreignClientEmail]);

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const redJpeg = await sharp({
    create: {
      width: 44,
      height: 32,
      channels: 3,
      background: { r: 200, g: 40, b: 40 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();
  const greenPng = await sharp({
    create: {
      width: 18,
      height: 18,
      channels: 4,
      background: { r: 40, g: 200, b: 80, alpha: 0.6 },
    },
  })
    .png()
    .toBuffer();
  const blueJpeg = await sharp({
    create: {
      width: 34,
      height: 42,
      channels: 3,
      background: { r: 30, g: 40, b: 200 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();

  try {
    await registerAndCreateBusiness(
      page,
      db,
      tailorEmail,
      password,
      businessName,
    );
    const owner = await db.user.findUniqueOrThrow({
      where: { email: tailorEmail },
    });
    const business = await db.business.findUniqueOrThrow({
      where: { ownerId: owner.id },
    });
    ownerId = owner.id;
    businessId = business.id;
    userIds.add(ownerId);
    businessIds.add(businessId);

    // Seed the customer, saved measurement versions, draft item and a second
    // unsubmitted draft item for the same relationship. Pictures are uploaded
    // through the real application below so the controlled image provider has
    // the exact private bytes.
    customerId = randomUUID();
    await db.customer.create({
      data: {
        id: customerId,
        businessId,
        fullName: customerName,
        email: clientEmail,
      },
    });
    customerIds.add(customerId);
    const measurementV1 = await db.measurementVersion.create({
      data: {
        businessId,
        customerId,
        version: 1,
        unit: "CENTIMETRES",
        note: "Historical agreement measurement.",
        entries: {
          create: [
            { name: "Chest", value: "98.50", position: 0 },
            { name: "Waist", value: "84.25", position: 1 },
          ],
        },
      },
    });
    measurementV1Id = measurementV1.id;
    measurementIds.add(measurementV1Id);
    const measurementV2 = await db.measurementVersion.create({
      data: {
        businessId,
        customerId,
        version: 2,
        unit: "CENTIMETRES",
        note: "Edited draft measurement.",
        entries: {
          create: [{ name: "Hips", value: "77.00", position: 0 }],
        },
      },
    });
    measurementV2Id = measurementV2.id;
    measurementIds.add(measurementV2Id);
    const order = await db.order.create({
      data: { id: randomUUID(), businessId, customerId },
    });
    orderId = order.id;
    orderIds.add(orderId);
    const item = await db.clothingItem.create({
      data: {
        id: randomUUID(),
        orderId,
        customerId,
        description: "Initial submitted agreement draft",
        notes: "Reviewed draft notes.",
        fabricNotes: "Reviewed fabric notes.",
        styleNotes: "Reviewed style notes.",
        price: "1234.50",
        deliveryDate: new Date("2030-01-15T00:00:00.000Z"),
        measurementVersionId: measurementV1Id,
        revision: 3,
      },
    });
    itemId = item.id;
    itemIds.add(itemId);
    const draftItem = await db.clothingItem.create({
      data: {
        id: randomUUID(),
        orderId,
        customerId,
        description: "Unsubmitted draft item that must stay private",
        price: "55.00",
        deliveryDate: new Date("2030-05-01T00:00:00.000Z"),
      },
    });
    draftItemId = draftItem.id;
    itemIds.add(draftItemId);

    // Seed an independently authorized client relationship for the customer,
    // plus an unrelated foreign relationship that must never be visible.
    {
      const normalizedClientEmail = clientEmail.trim().toLowerCase();
      const userId = randomUUID();
      await db.user.create({
        data: {
          id: userId,
          name: normalizedClientEmail,
          email: normalizedClientEmail,
          emailVerified: true,
        },
      });
      userIds.add(userId);
      const verifiedEmailId = randomUUID();
      await db.verifiedEmail.create({
        data: {
          id: verifiedEmailId,
          userId,
          email: normalizedClientEmail,
          verifiedAt: new Date(),
        },
      });
      verifiedEmailIds.add(verifiedEmailId);
      const createdAt = new Date(Date.now() - 120_000);
      const acceptedAt = new Date(createdAt.getTime() + 60_000);
      const invitationId = randomUUID();
      await db.clientInvitation.create({
        data: {
          id: invitationId,
          businessId,
          customerId,
          email: normalizedClientEmail,
          tokenHash: (randomUUID() + randomUUID()).replaceAll("-", ""),
          state: "ACCEPTED",
          deliveryState: "PENDING",
          createdAt,
          expiresAt: new Date(
            createdAt.getTime() + INVITATION_LIFETIME_MS,
          ),
          acceptedAt,
          acceptedByUserId: userId,
          acceptedEmailId: verifiedEmailId,
          updatedAt: acceptedAt,
        },
      });
      invitationIds.add(invitationId);
      const relationshipId = randomUUID();
      const authorizedAt = new Date();
      await db.clientRelationship.create({
        data: {
          id: relationshipId,
          businessId,
          customerId,
          userId,
          invitationId,
          verifiedEmailId,
          email: normalizedClientEmail,
          state: "ACTIVE",
          authorizedAt,
          createdAt: authorizedAt,
          updatedAt: authorizedAt,
        },
      });
      relationshipIds.add(relationshipId);
      await db.clientTermsAcceptance.create({
        data: {
          id: randomUUID(),
          userId,
          termsVersion: CLIENT_TERMS_VERSION,
          acceptedAt: authorizedAt,
        },
      });
    }
    const foreignOwnerId = randomUUID();
    await db.user.create({
      data: {
        id: foreignOwnerId,
        name: "Synthetic foreign owner",
        email: `foreign-owner-${randomUUID()}@example.invalid`,
        emailVerified: true,
      },
    });
    userIds.add(foreignOwnerId);
    const foreignBusinessId = randomUUID();
    await db.business.create({
      data: {
        id: foreignBusinessId,
        name: foreignBusinessName,
        contactEmail: "foreign-studio@example.invalid",
        ownerId: foreignOwnerId,
      },
    });
    businessIds.add(foreignBusinessId);
    const foreignCustomerId = randomUUID();
    await db.customer.create({
      data: {
        id: foreignCustomerId,
        businessId: foreignBusinessId,
        fullName: foreignCustomerName,
        email: foreignClientEmail.trim().toLowerCase(),
      },
    });
    customerIds.add(foreignCustomerId);
    {
      const normalizedForeignEmail = foreignClientEmail.trim().toLowerCase();
      const foreignUserId = randomUUID();
      await db.user.create({
        data: {
          id: foreignUserId,
          name: normalizedForeignEmail,
          email: normalizedForeignEmail,
          emailVerified: true,
        },
      });
      userIds.add(foreignUserId);
      const foreignVerifiedId = randomUUID();
      await db.verifiedEmail.create({
        data: {
          id: foreignVerifiedId,
          userId: foreignUserId,
          email: normalizedForeignEmail,
          verifiedAt: new Date(),
        },
      });
      verifiedEmailIds.add(foreignVerifiedId);
      const createdAt = new Date(Date.now() - 120_000);
      const acceptedAt = new Date(createdAt.getTime() + 60_000);
      const foreignInvitationId = randomUUID();
      await db.clientInvitation.create({
        data: {
          id: foreignInvitationId,
          businessId: foreignBusinessId,
          customerId: foreignCustomerId,
          email: normalizedForeignEmail,
          tokenHash: (randomUUID() + randomUUID()).replaceAll("-", ""),
          state: "ACCEPTED",
          deliveryState: "PENDING",
          createdAt,
          expiresAt: new Date(
            createdAt.getTime() + INVITATION_LIFETIME_MS,
          ),
          acceptedAt,
          acceptedByUserId: foreignUserId,
          acceptedEmailId: foreignVerifiedId,
          updatedAt: acceptedAt,
        },
      });
      invitationIds.add(foreignInvitationId);
      foreignRelationshipId = randomUUID();
      const authorizedAt = new Date();
      await db.clientRelationship.create({
        data: {
          id: foreignRelationshipId,
          businessId: foreignBusinessId,
          customerId: foreignCustomerId,
          userId: foreignUserId,
          invitationId: foreignInvitationId,
          verifiedEmailId: foreignVerifiedId,
          email: normalizedForeignEmail,
          state: "ACTIVE",
          authorizedAt,
          createdAt: authorizedAt,
          updatedAt: authorizedAt,
        },
      });
      relationshipIds.add(foreignRelationshipId);
      await db.clientTermsAcceptance.create({
        data: {
          id: randomUUID(),
          userId: foreignUserId,
          termsVersion: CLIENT_TERMS_VERSION,
          acceptedAt: authorizedAt,
        },
      });
    }

    const itemUrl = "/workspace/orders/" + orderId + "/items/" + itemId;
    await page.goto(itemUrl);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Clothing item details",
    );

    const submissionSection = page.locator(
      'section[aria-labelledby="agreement-submission-heading"]',
    );
    const readinessSection = submissionSection.locator(
      'section[aria-labelledby="agreement-readiness-heading"]',
    );
    const reviewSection = submissionSection.locator(
      'section[aria-labelledby="agreement-review-heading"]',
    );
    const agreementForm = page.getByRole("form", {
      name: "Submit agreement for client review",
    });
    const confirmation = agreementForm.getByRole("checkbox");
    const submitButton = agreementForm.getByRole("button");

    await expect(readinessSection.getByRole("status")).toHaveText(
      "This draft is not ready to submit. Resolve the missing or invalid requirements below.",
    );
    const requirementList = readinessSection.getByRole("list", {
      name: "Agreement readiness requirements",
    });
    await expect(requirementList).toContainText("Description: Ready");
    await expect(requirementList).toContainText(
      "Measurement version: Ready",
    );
    await expect(requirementList).toContainText("Fabric picture: Missing");
    await expect(requirementList).toContainText("Style picture: Missing");
    await expect(requirementList).toContainText("Proposed price: Ready");
    await expect(requirementList).toContainText(
      "Proposed delivery date: Ready",
    );
    await expect(confirmation).toBeDisabled();
    await expect(submitButton).toBeDisabled();

    // Upload both draft pictures through the real application proxy.
    const initialFabricPanel = panel(page, "Fabric");
    await initialFabricPanel.getByLabel("Choose fabric picture").setInputFiles({
      name: "agreement-fabric.jpg",
      mimeType: "image/jpeg",
      buffer: redJpeg,
    });
    await initialFabricPanel
      .getByRole("button", { name: "Upload picture", exact: true })
      .click();
    await expect(
      page.getByText("Fabric picture saved.", { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    // Wait for the first upload to finish settling before starting the second.
    // The saved status renders before the upload handler clears its busy state.
    await expect(
      initialFabricPanel.getByRole("button", {
        name: "Replace picture",
        exact: true,
      }),
    ).toBeEnabled();
    const initialStylePanel = panel(page, "Style");
    await initialStylePanel.getByLabel("Choose style picture").setInputFiles({
      name: "agreement-style.png",
      mimeType: "image/png",
      buffer: greenPng,
    });
    await initialStylePanel
      .getByRole("button", { name: "Upload picture", exact: true })
      .click();
    await expect(
      page.getByText("Style picture saved.", { exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    await expect(readinessSection.getByRole("status")).toHaveText(
      "This draft is ready to submit for client review.",
    );
    await expect(requirementList).toContainText("Fabric picture: Ready");
    await expect(requirementList).toContainText("Style picture: Ready");
    await expect(agreementForm).toHaveAttribute("method", "post");
    await expect(agreementForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(confirmation).toBeEnabled();
    await expect(submitButton).toBeDisabled();
    await expect(reviewSection).toContainText(
      "Initial submitted agreement draft",
    );
    await expect(reviewSection).toContainText("₦1,234.50");

    // Script execution disabled: the server-rendered submission form must stay
    // inert and a native form submission must not create an agreement.
    const agreementPosts: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/agreements")
      ) {
        agreementPosts.push(request.url());
      }
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
    await page.reload();
    // With all script execution disabled the workspace loading boundary remains
    // visible and Next.js leaves the streamed server-rendered page in hidden
    // markup, so the inert form must be matched from that hidden markup.
    const disabledForm = page.getByRole("form", {
      name: "Submit agreement for client review",
      includeHidden: true,
    });
    await expect(disabledForm).toHaveAttribute("method", "post");
    await expect(disabledForm).toHaveAttribute("aria-busy", "true");
    await expect(
      disabledForm.getByRole("checkbox", { includeHidden: true }),
    ).toBeDisabled();
    await expect(
      disabledForm.getByRole("button", { includeHidden: true }),
    ).toBeDisabled();
    await markDocument(page);
    await disabledForm
      .getByRole("checkbox", { includeHidden: true })
      .press("Enter")
      .catch(() => undefined);
    await page.waitForTimeout(250);
    await expectSameDocument(page);
    await expect(page).toHaveURL(new RegExp(itemUrl.replace(/\//g, "\\/") + "$"));
    const disabledPost = await nativeSubmit(page, disabledForm);
    expect(disabledPost.method()).toBe("POST");
    expect(new URL(disabledPost.url()).pathname).toBe(itemUrl);
    expect(new URL(disabledPost.url()).search).toBe("");
    expect(agreementPosts).toEqual([]);
    expect(
      await db.agreementVersion.count({ where: { clothingItemId: itemId } }),
    ).toBe(0);
    await cdp.send("Emulation.setScriptExecutionDisabled", { value: false });

    // External scripts blocked: the server-rendered form remains inert.
    await page.route("**/*", blockScriptsRoute);
    await page.goto(itemUrl);
    const blockedForm = page.getByRole("form", {
      name: "Submit agreement for client review",
    });
    await expect(blockedForm).toHaveAttribute("method", "post");
    await expect(blockedForm).toHaveAttribute("aria-busy", "true");
    await expect(blockedForm.getByRole("checkbox")).toBeDisabled();
    await expect(blockedForm.getByRole("button")).toBeDisabled();
    const blockedPost = await nativeSubmit(page, blockedForm);
    expect(blockedPost.method()).toBe("POST");
    expect(new URL(blockedPost.url()).pathname).toBe(itemUrl);
    expect(agreementPosts).toEqual([]);
    expect(
      await db.agreementVersion.count({ where: { clothingItemId: itemId } }),
    ).toBe(0);
    await page.unroute("**/*", blockScriptsRoute);

    // Delayed scripts: the form stays inert until hydration is released.
    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((resolve) => {
      releaseHydration = resolve;
    });
    await page.route("**/_next/static/**/*.js", async (route) => {
      await hydrationGate;
      await route.continue();
    });
    await page.goto(itemUrl, { waitUntil: "domcontentloaded" });
    const delayedForm = page.getByRole("form", {
      name: "Submit agreement for client review",
    });
    await expect(delayedForm).toHaveAttribute("aria-busy", "true");
    await expect(delayedForm.getByRole("checkbox")).toBeDisabled();
    await expect(delayedForm.getByRole("button")).toBeDisabled();
    releaseHydration();
    await expect(delayedForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(delayedForm.getByRole("checkbox")).toBeEnabled();
    await page.unroute("**/_next/static/**/*.js");

    // Force a stale revision: the external draft edit happens after this page
    // was reviewed but before submission. The server must refuse the stale
    // revision, the UI must reload the draft and clear confirmation, and the
    // subsequent explicit review must succeed once.
    await expect(confirmation).toBeEnabled();
    await expect(agreementForm).toContainText("draft revision 3");
    await confirmation.check();
    await expect(submitButton).toBeEnabled();
    await db.clothingItem.update({
      where: { id: itemId },
      data: {
        description: "Refreshed draft terms before submission",
        revision: { increment: 1 },
      },
    });
    await submitButton.click();
    const conflictAlert = agreementForm.getByRole("alert");
    await expect(conflictAlert).toContainText(
      "This clothing item changed while you were preparing the agreement. Reload and try again.",
    );
    await expect(submissionSection).toContainText(
      "Refreshed draft terms before submission",
    );
    await expect(confirmation).not.toBeChecked();
    await expect(confirmation).toBeEnabled({ timeout: 30_000 });
    await expect(submitButton).toBeDisabled();
    expect(await db.agreementVersion.count({ where: { clothingItemId: itemId } })).toBe(
      0,
    );

    await confirmation.check();
    await expect(submitButton).toBeEnabled();
    await submitButton.click();
    const historySection = page.locator(
      'section[aria-labelledby="item-agreements-heading"]',
    );
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 1",
      }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(agreementForm.getByRole("button")).toHaveText(
      "Agreement version submitted",
    );
    await expect(agreementForm.getByRole("button")).toBeDisabled();
    await expect(readinessSection.getByRole("status")).toHaveText(
      "This clothing item already has a submitted agreement version awaiting a decision and cannot be submitted again.",
    );
    await expect(
      page.getByText("Submitted agreement version 1", { exact: true }).first(),
    ).toBeVisible();

    const submittedAgreement = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, state: "SUBMITTED" },
      include: { images: { include: { asset: true } } },
    });
    agreementId = submittedAgreement.id;
    expect(submittedAgreement.version).toBe(1);
    expect(submittedAgreement.description).toBe(
      "Refreshed draft terms before submission",
    );
    expect(submittedAgreement.price.toFixed(2)).toBe("1234.50");
    expect(submittedAgreement.deliveryDate.toISOString().slice(0, 10)).toBe(
      "2030-01-15",
    );
    expect(submittedAgreement.measurementVersionId).toBe(measurementV1Id);
    expect(submittedAgreement.sourceRevision).toBe(4);
    expect(
      await db.agreementVersion.count({ where: { clothingItemId: itemId } }),
    ).toBe(1);
    const historicalFabric = submittedAgreement.images.find(
      (image) => image.kind === "FABRIC",
    )!;
    const historicalStyle = submittedAgreement.images.find(
      (image) => image.kind === "STYLE",
    )!;
    expect(historicalFabric.asset.originalSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(historicalFabric.asset.previewSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(historicalStyle.asset.originalSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(historicalStyle.asset.previewSha256).toMatch(/^[0-9a-f]{64}$/);

    // Historical integrity: edit the draft and replace the fabric picture
    // after submission. The submitted version and its pictures must not move.
    await db.clothingItem.update({
      where: { id: itemId },
      data: {
        description: "Edited draft after submission",
        notes: "Edited draft notes",
        price: "999.99",
        deliveryDate: new Date("2031-02-01T00:00:00.000Z"),
        measurementVersionId: measurementV2Id,
        revision: { increment: 1 },
      },
    });
    await page.reload();
    const imageManagement = page.locator(
      'section[aria-labelledby="item-images-heading"]',
    );
    await expect(
      imageManagement.getByRole("heading", { name: "Fabric picture", exact: true }),
    ).toBeVisible();
    const replaceFabricPanel = panel(page, "Fabric");
    await expect(
      replaceFabricPanel.getByLabel("Replace fabric picture"),
    ).toBeVisible({ timeout: 30_000 });
    await replaceFabricPanel
      .getByLabel("Replace fabric picture")
      .setInputFiles({
        name: "agreement-fabric-replacement.jpg",
        mimeType: "image/jpeg",
        buffer: blueJpeg,
      });
    await replaceFabricPanel
      .getByRole("button", { name: "Replace picture", exact: true })
      .click();
    await expect(
      page.getByText("Fabric picture saved.", { exact: true }),
    ).toBeVisible({ timeout: 30_000 });
    const replacementPointer = await db.clothingItemImage.findUniqueOrThrow({
      where: {
        clothingItemId_kind: { clothingItemId: itemId, kind: "FABRIC" },
      },
    });
    expect(replacementPointer.assetId).not.toBe(historicalFabric.assetId);

    await page.reload();
    const draftValuesSection = page.locator(
      'section[aria-labelledby="item-details-heading"]',
    );
    await expect(draftValuesSection).toContainText(
      "Edited draft after submission",
    );
    await expect(draftValuesSection).toContainText("₦999.99");
    await expect(draftValuesSection).toContainText("Version 2");
    await expect(draftValuesSection).toContainText("Hips");
    await expect(draftValuesSection).toContainText("77.00");

    const historyArticle = historySection.locator("article");
    await expect(historyArticle).toContainText(
      "Refreshed draft terms before submission",
    );
    await expect(historyArticle).toContainText("₦1,234.50");
    await expect(historyArticle).toContainText("2030-01-15");
    await expect(historyArticle).toContainText("Chest");
    await expect(historyArticle).toContainText("98.50");
    await expect(historyArticle).toContainText("Waist");
    await expect(historyArticle).toContainText("84.25");
    await expect(historyArticle).not.toContainText(
      "Edited draft after submission",
    );
    await expect(historyArticle).not.toContainText("₦999.99");
    await expect(historyArticle).not.toContainText("Hips");
    await expect(historyArticle).not.toContainText("77.00");

    const historicalFabricImage = historyArticle.getByRole("img", {
      name: "Fabric picture preserved in submitted agreement version 1",
    });
    const historicalFabricPreviewSrc =
      await historicalFabricImage.getAttribute("src");
    expect(historicalFabricPreviewSrc).toBe(
      "/api/orders/" +
        orderId +
        "/items/" +
        itemId +
        "/agreements/" +
        agreementId +
        "/images/fabric/preview",
    );
    const historicalFabricPreviewResponse = await page.request.get(
      historicalFabricPreviewSrc!,
    );
    expect(historicalFabricPreviewResponse.status()).toBe(200);
    expect(historicalFabricPreviewResponse.headers()["content-type"]).toBe(
      "image/webp",
    );
    expect(historicalFabricPreviewResponse.headers()["cache-control"]).toBe(
      "private, no-store, max-age=0",
    );
    expect(historicalFabricPreviewResponse.headers()["referrer-policy"]).toBe(
      "no-referrer",
    );
    const historicalPreviewBytes =
      await historicalFabricPreviewResponse.body();
    expect(
      createHash("sha256").update(historicalPreviewBytes).digest("hex"),
    ).toBe(historicalFabric.asset.previewSha256);
    expect(historicalPreviewBytes.length).toBe(
      historicalFabric.asset.previewBytes,
    );
    const historicalFabricOriginalResponse = await page.request.get(
      historicalFabricPreviewSrc!.replace(/\/preview$/, "/original"),
    );
    expect(historicalFabricOriginalResponse.status()).toBe(200);
    expect(historicalFabricOriginalResponse.headers()["content-type"]).toBe(
      "image/jpeg",
    );
    expect(
      createHash("sha256")
        .update(await historicalFabricOriginalResponse.body())
        .digest("hex"),
    ).toBe(historicalFabric.asset.originalSha256);

    const currentFabricImage = page.locator(
      'section[aria-labelledby="item-images-heading"] img[alt="Fabric picture for this clothing item"]',
    );
    const currentFabricSrc = await currentFabricImage.getAttribute("src");
    expect(currentFabricSrc).toBe(
      "/api/orders/" + orderId + "/items/" + itemId + "/images/fabric/preview",
    );
    const currentPreviewResponse = await page.request.get(currentFabricSrc!);
    expect(currentPreviewResponse.status()).toBe(200);
    const currentPreviewHash = createHash("sha256")
      .update(await currentPreviewResponse.body())
      .digest("hex");
    expect(currentPreviewHash).not.toBe(historicalFabric.asset.previewSha256);

    await assertNoHorizontalOverflow(page);

    // Client returning login through the real OTP interface.
    clientContext = await freshClientContext(browser);
    const clientPage = await clientContext.newPage();
    const clientApiRequests: string[] = [];
    clientPage.on("request", (request) =>
      clientApiRequests.push(request.url()),
    );
    await clientPage.goto("/client/login");
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("Welcome back.");
    const loginEmailForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(loginEmailForm).toHaveAttribute("method", "post");
    await expect(
      loginEmailForm.getByRole("button", {
        name: "Send verification code",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 30_000 });
    await loginEmailForm.getByLabel("Email address").fill(clientEmail);
    await resetClientChallengeRateLimits(db, clientEmail);
    const mailBaseline = baselineMailFiles();
    const challengeResponsePromise = clientPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/client/returning-login/challenge" &&
        response.request().method() === "POST",
    );
    await loginEmailForm
      .getByRole("button", { name: "Send verification code", exact: true })
      .click();
    const challengeResponse = await challengeResponsePromise;
    expect(challengeResponse.status()).toBe(200);
    const challengeMail = await waitForNewMail(
      mailBaseline,
      clientEmail.trim().toLowerCase(),
      CLIENT_VERIFICATION_SUBJECT,
    );
    const loginOtp = sixDigitCode(challengeMail.text);
    const loginCodeForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Sign in",
          exact: true,
        }),
      });
    await loginCodeForm.getByLabel("Six-digit code").fill(loginOtp);
    await loginCodeForm
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );

    const relationshipsSection = clientPage.locator(
      'section[aria-labelledby="client-relationships-heading"]',
    );
    const relationshipCard = relationshipsSection.locator("li");
    await expect(relationshipCard).toHaveCount(1);
    await expect(
      relationshipCard.getByRole("heading", { level: 3 }),
    ).toHaveText(businessName);
    await expect(relationshipCard).toContainText(
      `Customer record: ${customerName}`,
    );
    await expect(relationshipCard).not.toContainText(
      foreignBusinessName,
    );
    await expect(relationshipCard).not.toContainText(
      foreignCustomerName,
    );

    const relationshipLink = relationshipCard.getByRole("link", {
      name: `Open submitted agreements for ${businessName}`,
    });
    await expect(relationshipLink).toBeVisible();
    const relationshipHref = await relationshipLink.getAttribute("href");
    if (!relationshipHref) throw new Error("Relationship link is missing its href.");
    expect(relationshipHref).toMatch(/^\/client\/relationships\/[^/]+$/);
    // next dev compiles this new route on demand during the first navigation.
    // Wait for the real link navigation response before checking the URL update.
    const relationshipNavigation = clientPage.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === relationshipHref &&
        response.request().headers()["next-router-prefetch"] !== "1",
    );
    await relationshipLink.click();
    const relationshipResponse = await relationshipNavigation;
    expect(relationshipResponse.status()).toBe(200);
    await expect(clientPage).toHaveURL(/\/client\/relationships\/[^/]+$/);
    const relationshipId = new URL(clientPage.url()).pathname
      .split("/")
      .filter(Boolean)
      .pop()!;
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText(`Submitted agreements for ${businessName}`);
    await expect(clientPage.locator("main")).toContainText(
      `Customer record: ${customerName}`,
    );
    await expect(clientPage.locator("main")).toContainText(
      "Only submitted agreement versions for this authorized business relationship are shown.",
    );
    await expect(clientPage.locator("main")).not.toContainText(
      "Unsubmitted draft item that must stay private",
    );
    await expect(clientPage.locator("main")).not.toContainText(
      "Edited draft after submission",
    );
    await expect(clientPage.locator("main")).not.toContainText("₦999.99");
    await expect(clientPage.locator("main")).not.toContainText("Hips");
    await expect(clientPage.locator("main")).not.toContainText("77.00");
    for (const forbidden of [
      "idempotencyKey",
      "requestFingerprint",
      "sourceRevision",
      "providerEnvironment",
      "originalProviderPublicId",
      "previewProviderPublicId",
      "assetId",
    ]) {
      await expect(clientPage.locator("main")).not.toContainText(forbidden);
    }

    const clientAgreementArticle = clientPage
      .locator("main article")
      .filter({ hasText: "Refreshed draft terms before submission" });
    await expect(clientAgreementArticle).toHaveCount(1);
    await expect(
      clientAgreementArticle.getByRole("heading", {
        name: "Submitted agreement version 1",
      }),
    ).toBeVisible();
    await expect(clientAgreementArticle).toContainText(
      "Refreshed draft terms before submission",
    );
    await expect(clientAgreementArticle).toContainText("₦1,234.50");
    await expect(clientAgreementArticle).toContainText("2030-01-15");
    await expect(clientAgreementArticle).toContainText("Submitted");
    await expect(clientAgreementArticle).toContainText("Chest");
    await expect(clientAgreementArticle).toContainText("98.50");
    await expect(clientAgreementArticle).toContainText("Waist");
    await expect(clientAgreementArticle).toContainText("84.25");
    await expect(clientAgreementArticle).toContainText(
      "Historical agreement measurement.",
    );
    await expect(clientAgreementArticle).not.toContainText(
      "Unsubmitted draft item that must stay private",
    );

    const clientFabricImg = clientAgreementArticle.getByRole("img", {
      name: "Fabric picture preserved in submitted agreement version 1",
    });
    const clientFabricSrc = await clientFabricImg.getAttribute("src");
    expect(clientFabricSrc).toBe(
      "/api/client/relationships/" +
        relationshipId +
        "/agreements/" +
        agreementId +
        "/images/fabric/preview",
    );
    const clientFabricResponse = await clientPage.request.get(
      clientFabricSrc!,
    );
    expect(clientFabricResponse.status()).toBe(200);
    expect(clientFabricResponse.headers()["cache-control"]).toBe(
      "private, no-store, max-age=0",
    );
    expect(clientFabricResponse.headers()["cdn-cache-control"]).toBe(
      "no-store",
    );
    expect(
      clientFabricResponse.headers()["cross-origin-resource-policy"],
    ).toBe("same-origin");
    expect(clientFabricResponse.headers()["x-content-type-options"]).toBe(
      "nosniff",
    );
    expect(clientFabricResponse.headers()["referrer-policy"]).toBe(
      "no-referrer",
    );
    expect(clientFabricResponse.headers()["content-security-policy"]).toBe(
      "default-src 'none'; sandbox",
    );
    expect(
      createHash("sha256")
        .update(await clientFabricResponse.body())
        .digest("hex"),
    ).toBe(historicalFabric.asset.previewSha256);

    const clientFabricOriginal = await clientPage.request.get(
      clientFabricSrc!.replace(/\/preview$/, "/original"),
    );
    expect(clientFabricOriginal.status()).toBe(200);
    expect(clientFabricOriginal.headers()["content-type"]).toBe("image/jpeg");
    expect(
      createHash("sha256")
        .update(await clientFabricOriginal.body())
        .digest("hex"),
    ).toBe(historicalFabric.asset.originalSha256);

    const clientStyleImg = clientAgreementArticle.getByRole("img", {
      name: "Style picture preserved in submitted agreement version 1",
    });
    const clientStyleSrc = await clientStyleImg.getAttribute("src");
    const clientStyleResponse = await clientPage.request.get(clientStyleSrc!);
    expect(clientStyleResponse.status()).toBe(200);
    expect(clientStyleResponse.headers()["content-type"]).toBe("image/webp");
    expect(
      createHash("sha256")
        .update(await clientStyleResponse.body())
        .digest("hex"),
    ).toBe(historicalStyle.asset.previewSha256);

    // A browser/API context without cookies can never read the agreement or
    // its private historical pictures.
    expect(
      (
        await request.get(
          "/api/client/relationships/" + relationshipId + "/agreements",
        )
      ).status(),
    ).toBe(401);
    expect((await request.get(clientFabricSrc!)).status()).toBe(401);

    // The same client cannot cross into the unrelated foreign relationship or
    // guess an agreement identifier outside its authorized relationship.
    const foreignListResponse = await clientPage.request.get(
      "/api/client/relationships/" +
        foreignRelationshipId +
        "/agreements",
    );
    expect(foreignListResponse.status()).toBe(404);
    const foreignListText = await foreignListResponse.text();
    expect(foreignListText.includes(foreignBusinessName)).toBe(false);
    expect(foreignListText.includes(foreignCustomerName)).toBe(false);
    await clientPage.goto(
      "/client/relationships/" + foreignRelationshipId,
    );
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("Agreement not available");
    await expect(clientPage.locator("main")).not.toContainText(
      foreignBusinessName,
    );
    await expect(clientPage.locator("main")).not.toContainText(
      foreignCustomerName,
    );

    const foreignAgreementId = randomUUID();
    await clientPage.goto(
      "/client/relationships/" +
        relationshipId +
        "/agreements/" +
        foreignAgreementId,
    );
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("Agreement not available");

    // Navigate from the authorized relationship list to the dedicated detail
    // page. The submitted terms stay the same immutable snapshot.
    await clientPage.goto("/client/relationships/" + relationshipId);
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText(`Submitted agreements for ${businessName}`);
    await assertNoHorizontalOverflow(clientPage);
    await clientPage
      .getByRole("link", {
        name: "Open submitted agreement version 1 page",
      })
      .click();
    await expect(clientPage).toHaveURL(
      new RegExp(
        "/client/relationships/" + relationshipId + "/agreements/" + agreementId + "$",
      ),
    );
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("Submitted agreement");
    const clientDetailArticle = clientPage.locator("main article");
    await expect(clientDetailArticle).toContainText(
      "Refreshed draft terms before submission",
    );
    await expect(clientDetailArticle).toContainText("₦1,234.50");
    await expect(clientDetailArticle).toContainText("2030-01-15");
    await expect(clientDetailArticle).toContainText("98.50");
    await expect(clientDetailArticle).toContainText("84.25");
    await expect(clientDetailArticle).not.toContainText(
      "Edited draft after submission",
    );
    await expect(clientDetailArticle).not.toContainText("₦999.99");
    await expect(
      clientPage.getByRole("link", {
        name: `Back to submitted agreements for ${businessName}`,
      }),
    ).toBeVisible();

    const clientDecisionPath = (versionId: string) =>
      "/api/client/relationships/" +
      relationshipId +
      "/agreements/" +
      versionId +
      "/decision";
    const foreignDecisionPath = (versionId: string) =>
      "/api/client/relationships/" +
      foreignRelationshipId +
      "/agreements/" +
      versionId +
      "/decision";
    const withdrawalPath = (versionId: string) =>
      "/api/orders/" +
      orderId +
      "/items/" +
      itemId +
      "/agreements/" +
      versionId +
      "/withdraw";
    const statusSection = page.locator(
      'section[aria-labelledby="item-agreement-status-heading"]',
    );

    // Pending client version shows status and hydrated guarded decision forms.
    await expect(clientPage.locator("main")).toContainText(
      "Awaiting client decision",
    );
    await expect(clientPage.locator("main")).toContainText(
      "No effective agreement yet",
    );
    const approveForm = clientPage.getByRole("form", {
      name: "Approve agreement version 1",
    });
    const rejectForm = clientPage.getByRole("form", {
      name: "Reject agreement version 1",
    });
    await expect(approveForm).toHaveAttribute("method", "post");
    await expect(approveForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(rejectForm).toHaveAttribute("method", "post");
    await expect(rejectForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    const approveCheckbox = approveForm.getByRole("checkbox");
    const approveButton = approveForm.getByRole("button");
    await expect(approveCheckbox).toBeEnabled();
    await expect(approveButton).toBeDisabled();
    await approveCheckbox.check();
    await expect(approveButton).toBeEnabled();
    await approveCheckbox.uncheck();
    await expect(approveButton).toBeDisabled();
    await expect(
      rejectForm.getByLabel("Rejection reason (optional)"),
    ).toHaveAttribute("maxlength", "500");
    await expect(rejectForm.getByRole("button")).toBeEnabled();

    // Authorization: no session, a foreign relationship, or the wrong
    // capability cannot record a decision or withdrawal.
    const anonymousDecision = await request.post(
      clientDecisionPath(agreementId),
      { headers: { Origin: ORIGIN }, data: { decision: "APPROVED" } },
    );
    expect(anonymousDecision.status()).toBe(401);
    const foreignDecision = await clientPage.request.post(
      foreignDecisionPath(agreementId),
      { headers: { Origin: ORIGIN }, data: { decision: "APPROVED" } },
    );
    expect(foreignDecision.status()).toBe(404);
    const clientWithdrawal = await clientPage.request.post(
      withdrawalPath(agreementId),
      {
        headers: { Origin: ORIGIN },
        data: { reason: "A client must never withdraw an agreement." },
      },
    );
    expect(clientWithdrawal.status()).toBe(403);
    const tailorDecision = await page.request.post(
      clientDecisionPath(agreementId),
      { headers: { Origin: ORIGIN }, data: { decision: "APPROVED" } },
    );
    expect(tailorDecision.status()).toBe(403);
    expect(await db.agreementDecision.count({ where: { orderId } })).toBe(0);

    // Pre-hydration protection: with scripts disabled the client decision form
    // remains inert and a native submit never reaches the decision endpoint.
    const clientDecisionPosts: string[] = [];
    clientPage.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/decision")) {
        clientDecisionPosts.push(request.url());
      }
    });
    const clientCdp = await clientPage.context().newCDPSession(clientPage);
    await clientCdp.send("Emulation.setScriptExecutionDisabled", {
      value: true,
    });
    await clientPage.reload();
    const disabledDecisionForm = clientPage.getByRole("form", {
      name: "Approve agreement version 1",
      includeHidden: true,
    });
    await expect(disabledDecisionForm).toHaveAttribute("method", "post");
    await expect(disabledDecisionForm).toHaveAttribute("aria-busy", "true");
    await expect(
      disabledDecisionForm.getByRole("checkbox", { includeHidden: true }),
    ).toBeDisabled();
    await expect(
      disabledDecisionForm.getByRole("button", { includeHidden: true }),
    ).toBeDisabled();
    const disabledDecisionPost = await nativeSubmit(
      clientPage,
      disabledDecisionForm,
    );
    expect(disabledDecisionPost.method()).toBe("POST");
    expect(new URL(disabledDecisionPost.url()).pathname).toBe(
      "/client/relationships/" + relationshipId + "/agreements/" + agreementId,
    );
    expect(clientDecisionPosts).toEqual([]);
    expect(await db.agreementDecision.count({ where: { orderId } })).toBe(0);
    await clientCdp.send("Emulation.setScriptExecutionDisabled", {
      value: false,
    });
    await clientPage.goto(
      "/client/relationships/" + relationshipId + "/agreements/" + agreementId,
    );

    // Client rejection with an optional reason. The decided version becomes a
    // read-only historical record with the reason visible to both parties.
    await expect(rejectForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await rejectForm
      .getByLabel("Rejection reason (optional)")
      .fill("Please adjust the sleeve length before resubmission.");
    await rejectForm.getByRole("button").click();
    await expect(clientPage.locator("main")).toContainText(
      "Rejected — awaiting revised submission",
      { timeout: 30_000 },
    );
    await expect(clientPage.locator("main")).toContainText(
      "Please adjust the sleeve length before resubmission.",
    );
    await expect(
      clientPage.getByRole("form", { name: "Reject agreement version 1" }),
    ).toHaveCount(0);
    await expect(
      clientPage.getByRole("form", { name: "Approve agreement version 1" }),
    ).toHaveCount(0);
    const rejectedRow = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: agreementId },
    });
    expect(rejectedRow.outcome).toBe("REJECTED");
    expect(rejectedRow.actorType).toBe("CLIENT");
    expect(rejectedRow.reason).toBe(
      "Please adjust the sleeve length before resubmission.",
    );
    expect(rejectedRow.clientRelationshipId).toBe(relationshipId);
    expect(
      (
        await db.agreementVersion.findUniqueOrThrow({
          where: { id: agreementId },
        })
      ).state,
    ).toBe("REJECTED");
    const staleApproval = await clientPage.request.post(
      clientDecisionPath(agreementId),
      { headers: { Origin: ORIGIN }, data: { decision: "APPROVED" } },
    );
    expect(staleApproval.status()).toBe(409);
    expect(await db.agreementDecision.count({ where: { orderId } })).toBe(1);

    // Tailor sees the rejection reason and resubmits a revised version.
    await page.goto(itemUrl);
    await expect(statusSection).toContainText(
      "Rejected — awaiting revised submission",
    );
    await expect(statusSection).toContainText("No effective agreement yet");
    await expect(historySection).toContainText(
      "Please adjust the sleeve length before resubmission.",
    );
    await expect(
      page.getByRole("form", { name: "Withdraw agreement version 1" }),
    ).toHaveCount(0);
    await expect(readinessSection.getByRole("status")).toHaveText(
      "This draft is ready to submit for client review.",
    );
    await expect(agreementForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await agreementForm.getByRole("checkbox").check();
    await expect(agreementForm.getByRole("button")).toBeEnabled();
    await agreementForm.getByRole("button").click();
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 2",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const version2 = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, version: 2 },
    });
    expect(version2.state).toBe("SUBMITTED");
    expect(
      await db.agreementDecision.count({
        where: { agreementVersionId: version2.id },
      }),
    ).toBe(0);

    // Tailor withdrawal pre-hydration: the form stays inert until hydration.
    let releaseWithdrawalHydration!: () => void;
    const withdrawalHydrationGate = new Promise<void>((resolve) => {
      releaseWithdrawalHydration = resolve;
    });
    await page.route("**/_next/static/**/*.js", async (route) => {
      await withdrawalHydrationGate;
      await route.continue();
    });
    await page.goto(itemUrl, { waitUntil: "domcontentloaded" });
    const delayedWithdrawalForm = page.getByRole("form", {
      name: "Withdraw agreement version 2",
    });
    await expect(delayedWithdrawalForm).toHaveAttribute("method", "post");
    await expect(delayedWithdrawalForm).toHaveAttribute("aria-busy", "true");
    await expect(
      delayedWithdrawalForm.getByLabel("Withdrawal reason"),
    ).toBeDisabled();
    await expect(delayedWithdrawalForm.getByRole("checkbox")).toBeDisabled();
    await expect(delayedWithdrawalForm.getByRole("button")).toBeDisabled();
    releaseWithdrawalHydration();
    await expect(delayedWithdrawalForm).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30_000 },
    );
    await page.unroute("**/_next/static/**/*.js");

    // Tailor withdrawal requires a nonblank reason and explicit confirmation.
    const withdrawalForm = page.getByRole("form", {
      name: "Withdraw agreement version 2",
    });
    const withdrawalReason = withdrawalForm.getByLabel("Withdrawal reason");
    const withdrawalConfirmation = withdrawalForm.getByRole("checkbox");
    const withdrawButton = withdrawalForm.getByRole("button");
    await expect(withdrawButton).toBeDisabled();
    await withdrawalReason.fill("  Remeasuring customer before resubmission.  ");
    await expect(withdrawButton).toBeDisabled();
    await withdrawalConfirmation.check();
    await expect(withdrawButton).toBeEnabled();
    await withdrawButton.click();
    const version2Article = historySection.locator("article").filter({
      has: page.getByRole("heading", {
        name: "Submitted agreement version 2",
        exact: true,
      }),
    });
    await expect(version2Article).toContainText("Withdrawn", {
      timeout: 30_000,
    });
    await expect(version2Article).toContainText("Withdrawal reason");
    await expect(version2Article).toContainText(
      "Remeasuring customer before resubmission.",
    );
    await expect(
      page.getByRole("form", { name: "Withdraw agreement version 2" }),
    ).toHaveCount(0);
    const withdrawnRow = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: version2.id },
    });
    expect(withdrawnRow.outcome).toBe("WITHDRAWN");
    expect(withdrawnRow.actorType).toBe("TAILOR");
    expect(withdrawnRow.clientRelationshipId).toBeNull();
    expect(withdrawnRow.reason).toBe(
      "Remeasuring customer before resubmission.",
    );
    expect(
      (
        await db.agreementVersion.findUniqueOrThrow({
          where: { id: version2.id },
        })
      ).state,
    ).toBe("WITHDRAWN");

    // A withdrawn version can be revised and resubmitted as version 3.
    await expect(statusSection).toContainText(
      "Withdrawn — awaiting revised submission",
    );
    await expect(readinessSection.getByRole("status")).toHaveText(
      "This draft is ready to submit for client review.",
    );
    await expect(agreementForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await agreementForm.getByRole("checkbox").check();
    await expect(agreementForm.getByRole("button")).toBeEnabled();
    await agreementForm.getByRole("button").click();
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 3",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const version3 = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, version: 3 },
    });
    expect(version3.state).toBe("SUBMITTED");
    expect(version3.description).toBe("Edited draft after submission");
    expect(version3.price.toFixed(2)).toBe("999.99");
    expect(version3.deliveryDate.toISOString().slice(0, 10)).toBe(
      "2031-02-01",
    );
    expect(version3.measurementVersionId).toBe(measurementV2Id);

    // Client sees all historical decisions, reasons and effective status, then
    // approves version 3 with explicit confirmation.
    await clientPage.goto("/client/relationships/" + relationshipId);
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText(`Submitted agreements for ${businessName}`);
    await expect(clientPage.locator("main")).toContainText(
      "Please adjust the sleeve length before resubmission.",
    );
    await expect(clientPage.locator("main")).toContainText(
      "Remeasuring customer before resubmission.",
    );
    await clientPage
      .getByRole("link", { name: "Open submitted agreement version 3 page" })
      .click();
    await expect(clientPage).toHaveURL(
      new RegExp(
        "/client/relationships/" +
          relationshipId +
          "/agreements/" +
          version3.id +
          "$",
      ),
    );
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("Submitted agreement");
    const approveForm3 = clientPage.getByRole("form", {
      name: "Approve agreement version 3",
    });
    await expect(approveForm3).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    const approve3Checkbox = approveForm3.getByRole("checkbox");
    const approve3Button = approveForm3.getByRole("button");
    await expect(approve3Button).toBeDisabled();
    await approve3Checkbox.check();
    await expect(approve3Button).toBeEnabled();
    await approve3Button.click();
    await expect(clientPage.locator("main")).toContainText(
      "The effective agreement is the approved version currently in force.",
      { timeout: 30_000 },
    );
    const approvedArticle = clientPage.locator("main article");
    await expect(approvedArticle).toContainText("Approved");
    await expect(approvedArticle).toContainText("Effective agreement");
    await expect(approvedArticle).toContainText("Decision record");
    await expect(approvedArticle).toContainText("Client");
    await expect(
      clientPage.getByRole("form", { name: "Approve agreement version 3" }),
    ).toHaveCount(0);
    await expect(
      clientPage.getByRole("form", { name: "Reject agreement version 3" }),
    ).toHaveCount(0);
    const approvedRow = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: version3.id },
    });
    expect(approvedRow.outcome).toBe("APPROVED");
    expect(approvedRow.actorType).toBe("CLIENT");
    expect(approvedRow.reason).toBeNull();
    expect(approvedRow.clientRelationshipId).toBe(relationshipId);
    expect(
      (
        await db.agreementVersion.findUniqueOrThrow({
          where: { id: version3.id },
        })
      ).state,
    ).toBe("APPROVED");
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version3.id);

    // Approval makes version 3 effective and blocks initial resubmission while
    // directing later revisions to the amendment section.
    await page.goto(itemUrl);
    await expect(statusSection).toContainText("Approved");
    await expect(statusSection).toContainText("Current effective version");
    await expect(statusSection).toContainText(
      "Version 3 (approved by client)",
    );
    await expect(readinessSection.getByRole("status")).toHaveText(
      "This clothing item has an approved agreement and cannot be resubmitted as an initial submission. Use the amendment section to propose changes to the effective agreement.",
    );
    await expect(readinessSection).toContainText("Approved terms are locked.");
    await expect(readinessSection).toContainText(
      "amendment submitted from the amendment section below.",
    );
    await expect(agreementForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(agreementForm.getByRole("checkbox")).toBeDisabled();
    await expect(agreementForm.getByRole("button")).toHaveText(
      "Submission blocked after approval",
    );
    await expect(agreementForm.getByRole("button")).toBeDisabled();
    await expect(
      page.getByRole("form", { name: "Withdraw agreement version 3" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("form", { name: "Withdraw agreement version 2" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("form", { name: "Withdraw agreement version 1" }),
    ).toHaveCount(0);
    await expect(historySection.locator("article")).toHaveCount(3);
    await assertNoHorizontalOverflow(page);
    await assertNoHorizontalOverflow(clientPage);

    // Task 13E: clients create change requests against the effective version.
    const cr1Message = "Please adjust the sleeve length for the final fit.";
    const cr2Message = "Please remove the decorative cuff.";
    const cr3Message = "Please shorten the jacket hem.";
    const cr4Message = "Please add an inner lining to the jacket.";
    const relationshipUrl = "/client/relationships/" + relationshipId;
    const requestSection = page.locator(
      'section[aria-labelledby="item-change-requests-heading"]',
    );
    const amendmentSection = page.locator(
      'section[aria-labelledby="item-amendment-heading"]',
    );
    const amendmentForm = amendmentSection.getByRole("form", {
      name: "Submit agreement amendment",
    });
    const requestItem = (scope: Locator, message: string) =>
      scope.locator("li").filter({ hasText: message });

    await clientPage.goto(relationshipUrl);
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText(`Submitted agreements for ${businessName}`);
    await expect(clientPage.locator("main")).toContainText(
      "Effective agreement",
    );
    await expect(clientPage.locator("main")).toContainText(
      "Version 3 is the approved agreement currently in force.",
    );
    const createRequestForm = clientPage.getByRole("form", {
      name: "Request changes to effective agreement version 3",
    });
    await expect(createRequestForm).toHaveAttribute("method", "post");
    await expect(createRequestForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(
      createRequestForm.getByLabel("Change request message"),
    ).toHaveAttribute("maxlength", "500");

    for (const message of [
      cr1Message,
      cr2Message,
      cr3Message,
      cr4Message,
    ]) {
      const messageField = createRequestForm.getByLabel(
        "Change request message",
      );
      await expect(createRequestForm).toHaveAttribute("aria-busy", "false", {
        timeout: 30_000,
      });
      await messageField.fill(message);
      await expect(createRequestForm.getByRole("button")).toBeEnabled();
      await createRequestForm.getByRole("button").click();
      const createdRow = requestItem(clientPage.locator("main"), message);
      await expect(createdRow).toContainText("Open", { timeout: 30_000 });
      await expect(createdRow).toContainText(
        "Recorded against effective agreement version 3",
      );
      await expect(messageField).toHaveValue("");
    }

    const storedRequests = await db.agreementChangeRequest.findMany({
      where: { clothingItemId: itemId },
    });
    expect(storedRequests).toHaveLength(4);
    const requestFor = (message: string) => {
      const found = storedRequests.find((entry) => entry.message === message);
      if (!found) throw new Error("Missing stored change request.");
      return found;
    };
    const changeRequest1 = requestFor(cr1Message);
    const changeRequest2 = requestFor(cr2Message);
    const changeRequest3 = requestFor(cr3Message);
    const changeRequest4 = requestFor(cr4Message);
    for (const stored of storedRequests) {
      expect(stored.state).toBe("OPEN");
      expect(stored.effectiveAgreementVersionId).toBe(version3.id);
      expect(stored.resolutionReason).toBeNull();
    }

    // Client change request creation and withdrawal forms stay inert until
    // hydration.
    let releaseClientRequestHydration!: () => void;
    const clientRequestHydrationGate = new Promise<void>((resolve) => {
      releaseClientRequestHydration = resolve;
    });
    await clientPage.route("**/_next/static/**/*.js", async (route) => {
      await clientRequestHydrationGate;
      await route.continue();
    });
    await clientPage.goto(relationshipUrl, { waitUntil: "domcontentloaded" });
    const delayedCreateRequestForm = clientPage.getByRole("form", {
      name: "Request changes to effective agreement version 3",
    });
    await expect(delayedCreateRequestForm).toHaveAttribute("method", "post");
    await expect(delayedCreateRequestForm).toHaveAttribute("aria-busy", "true");
    await expect(
      delayedCreateRequestForm.getByLabel("Change request message"),
    ).toBeDisabled();
    await expect(
      delayedCreateRequestForm.getByRole("button"),
    ).toBeDisabled();
    const delayedWithdrawRequestForm = requestItem(
      clientPage.locator("main"),
      cr1Message,
    ).getByRole("form", { name: "Withdraw change request" });
    await expect(delayedWithdrawRequestForm).toHaveAttribute("method", "post");
    await expect(delayedWithdrawRequestForm).toHaveAttribute("aria-busy", "true");
    await expect(
      delayedWithdrawRequestForm.getByRole("checkbox"),
    ).toBeDisabled();
    await expect(
      delayedWithdrawRequestForm.getByRole("button"),
    ).toBeDisabled();
    releaseClientRequestHydration();
    await expect(delayedCreateRequestForm).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30_000 },
    );
    await clientPage.unroute("**/_next/static/**/*.js");

    // Tailor amendment and decline forms stay inert until hydration while an
    // effective approved agreement exists.
    await page.goto(itemUrl);
    await expect(statusSection).toContainText("Client change requests");
    await expect(statusSection).toContainText("4 open");
    let releaseAmendmentHydration!: () => void;
    const amendmentHydrationGate = new Promise<void>((resolve) => {
      releaseAmendmentHydration = resolve;
    });
    await page.route("**/_next/static/**/*.js", async (route) => {
      await amendmentHydrationGate;
      await route.continue();
    });
    await page.goto(itemUrl, { waitUntil: "domcontentloaded" });
    const delayedAmendmentForm = page.getByRole("form", {
      name: "Submit agreement amendment",
    });
    await expect(delayedAmendmentForm).toHaveAttribute("method", "post");
    await expect(delayedAmendmentForm).toHaveAttribute("aria-busy", "true");
    await expect(
      delayedAmendmentForm.getByLabel("Amendment reason"),
    ).toBeDisabled();
    await expect(
      delayedAmendmentForm.getByLabel("Linked client change request (optional)"),
    ).toBeDisabled();
    await expect(delayedAmendmentForm.getByRole("checkbox")).toBeDisabled();
    await expect(delayedAmendmentForm.getByRole("button")).toBeDisabled();
    const delayedDeclineForm = requestItem(requestSection, cr2Message).getByRole(
      "form",
      { name: "Decline change request" },
    );
    await expect(delayedDeclineForm).toHaveAttribute("method", "post");
    await expect(delayedDeclineForm).toHaveAttribute("aria-busy", "true");
    await expect(
      delayedDeclineForm.getByLabel("Decline reason (optional)"),
    ).toBeDisabled();
    await expect(delayedDeclineForm.getByRole("button")).toBeDisabled();
    releaseAmendmentHydration();
    await expect(delayedAmendmentForm).toHaveAttribute(
      "aria-busy",
      "false",
      { timeout: 30_000 },
    );
    await page.unroute("**/_next/static/**/*.js");

    // Tailor declines one open request with an optional reason.
    const cr2Row = requestItem(requestSection, cr2Message);
    const declineForm = cr2Row.getByRole("form", {
      name: "Decline change request",
    });
    await expect(declineForm).toHaveAttribute("method", "post");
    await expect(declineForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    const declineReason = "Not feasible for this garment.";
    await expect(
      declineForm.getByLabel("Decline reason (optional)"),
    ).toHaveAttribute("maxlength", "500");
    await declineForm
      .getByLabel("Decline reason (optional)")
      .fill("  " + declineReason + "  ");
    await declineForm.getByRole("button").click();
    await expect(cr2Row).toContainText("Declined", { timeout: 30_000 });
    await expect(cr2Row).toContainText(declineReason);
    await expect(
      cr2Row.getByRole("form", { name: "Decline change request" }),
    ).toHaveCount(0);
    const declinedRequest = await db.agreementChangeRequest.findUniqueOrThrow({
      where: { id: changeRequest2.id },
    });
    expect(declinedRequest.state).toBe("DECLINED");
    expect(declinedRequest.resolutionReason).toBe(declineReason);
    expect(declinedRequest.resolvedByUserId).toBe(ownerId);
    expect(declinedRequest.resolvedAt).not.toBeNull();

    // Client sees the decline reason and withdraws a different open request
    // without a reason.
    await clientPage.goto(relationshipUrl);
    const clientCr2Row = requestItem(clientPage.locator("main"), cr2Message);
    await expect(clientCr2Row).toContainText("Declined");
    await expect(clientCr2Row).toContainText(declineReason);
    const cr3Row = requestItem(clientPage.locator("main"), cr3Message);
    const withdrawForm = cr3Row.getByRole("form", {
      name: "Withdraw change request",
    });
    await expect(withdrawForm).toHaveAttribute("method", "post");
    await expect(withdrawForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(withdrawForm.getByRole("button")).toBeDisabled();
    await withdrawForm.getByRole("checkbox").check();
    await expect(withdrawForm.getByRole("button")).toBeEnabled();
    await withdrawForm.getByRole("button").click();
    await expect(cr3Row).toContainText("Withdrawn", { timeout: 30_000 });
    await expect(
      cr3Row.getByRole("form", { name: "Withdraw change request" }),
    ).toHaveCount(0);
    const withdrawnRequest =
      await db.agreementChangeRequest.findUniqueOrThrow({
        where: { id: changeRequest3.id },
      });
    expect(withdrawnRequest.state).toBe("WITHDRAWN");
    expect(withdrawnRequest.resolutionReason).toBeNull();
    expect(withdrawnRequest.resolvedAt).not.toBeNull();

    // Task 13E usability: eligible open requests link directly into the
    // existing draft editor, retain the selected request through a draft save,
    // and point back to the amendment review and submission form.
    await page.goto(itemUrl);
    const editSection = page.locator(
      'section[aria-labelledby="edit-item-heading"]',
    );
    const editForm = editSection.getByRole("form", {
      name: "Edit draft clothing item",
    });
    await expect(editSection).toContainText(
      "Prepare draft changes for the amendment",
    );
    await expect(
      editSection.getByRole("link", { name: "Record a new measurement version" }),
    ).toHaveAttribute(
      "href",
      "/workspace/customers/" + customerId + "/measurements",
    );
    await expect(
      editSection.getByRole("link", { name: "Review and submit amendment" }),
    ).toHaveAttribute("href", "#item-amendment-heading");
    await expect(
      editForm.getByLabel("Measurement version (optional)"),
    ).toBeVisible();
    await expect(editForm).toContainText(
      "Choose a saved measurement version for this customer. Saved versions cannot be edited.",
    );
    await expect(editForm).toContainText(
      "Choose the proposed delivery date. Clear the field to remove the proposed date.",
    );
    await expect(editForm).toContainText("This is a draft proposed price only.");

    const cr1PrepRow = requestItem(requestSection, cr1Message);
    const cr4PrepRow = requestItem(requestSection, cr4Message);
    await expect(
      cr1PrepRow.getByRole("link", { name: "Prepare amendment" }),
    ).toHaveAttribute(
      "href",
      itemUrl +
        "?changeRequest=" +
        changeRequest1.id +
        "#edit-item-heading",
    );
    await expect(
      cr4PrepRow.getByRole("link", { name: "Prepare amendment" }),
    ).toBeVisible();
    await expect(
      requestItem(requestSection, cr2Message).getByRole("link", {
        name: "Prepare amendment",
      }),
    ).toHaveCount(0);
    await expect(
      requestItem(requestSection, cr3Message).getByRole("link", {
        name: "Prepare amendment",
      }),
    ).toHaveCount(0);

    await cr1PrepRow
      .getByRole("link", { name: "Prepare amendment" })
      .click();
    await expect(page).toHaveURL(
      itemUrl + "?changeRequest=" + changeRequest1.id + "#edit-item-heading",
    );
    await expect(editSection.getByRole("note")).toContainText(cr1Message);
    await expect(amendmentForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    const preparedRequestSelect = amendmentForm.getByLabel(
      "Linked client change request (optional)",
    );
    await expect(preparedRequestSelect).toHaveValue(changeRequest1.id);
    await expect(amendmentSection).toContainText(
      "Effective agreement version 3 remains in force",
    );

    // Saving a draft change refreshes the page while retaining the selected
    // change request and the path to review and submit the amendment.
    await editForm
      .getByLabel("Description")
      .fill("Saved draft before linked amendment");
    await editForm
      .getByRole("button", { name: "Save draft clothing item", exact: true })
      .click();
    await expect(editForm.getByRole("status")).toContainText(
      "Draft clothing item saved",
      { timeout: 30_000 },
    );
    await expect(editSection.getByRole("note")).toContainText(cr1Message);
    await expect(preparedRequestSelect).toHaveValue(changeRequest1.id);
    await expect(
      editSection.getByRole("link", { name: "Review and submit amendment" }),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Tailor proposes a linked amendment from the current draft. A stale draft
    // revision is refused with 409, refreshes the page and clears confirmation;
    // the retry with the refreshed revision creates exactly one version 4.
    await db.clothingItem.update({
      where: { id: itemId },
      data: {
        description: "Initial revised draft for linked amendment",
        revision: { increment: 1 },
      },
    });
    await page.goto(itemUrl);
    await expect(amendmentForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(statusSection).toContainText(
      "2 open, 1 declined, 1 withdrawn",
    );
    await expect(amendmentSection).toContainText(
      "Effective agreement version 3 remains in force",
    );
    await expect(
      amendmentSection.getByRole("list", {
        name: "Terms changed by this amendment",
      }),
    ).toContainText("Description");
    const amendmentReason4 =
      "Adjust the sleeve length using the revised draft.";
    const amendmentReasonField = amendmentForm.getByLabel("Amendment reason");
    const amendmentRequestSelect = amendmentForm.getByLabel(
      "Linked client change request (optional)",
    );
    const amendmentConfirmation = amendmentForm.getByRole("checkbox");
    const amendmentSubmit = amendmentForm.getByRole("button");
    await expect(amendmentReasonField).toHaveAttribute("maxlength", "500");
    await expect(amendmentSubmit).toBeDisabled();
    await amendmentReasonField.fill(amendmentReason4);
    await expect(amendmentSubmit).toBeDisabled();
    await amendmentRequestSelect.selectOption({ label: cr1Message });
    await expect(amendmentRequestSelect).toHaveValue(changeRequest1.id);
    await amendmentConfirmation.check();
    await expect(amendmentSubmit).toBeEnabled();
    await db.clothingItem.update({
      where: { id: itemId },
      data: {
        description: "Tailor draft for linked amendment",
        revision: { increment: 1 },
      },
    });
    await amendmentSubmit.click();
    const amendmentConflict = amendmentForm.getByRole("alert");
    await expect(amendmentConflict).toContainText(
      "This clothing item changed while you were preparing the agreement. Reload and try again.",
    );
    await expect(draftValuesSection).toContainText(
      "Tailor draft for linked amendment",
    );
    await expect(amendmentConfirmation).not.toBeChecked();
    await expect(amendmentConfirmation).toBeEnabled({ timeout: 30_000 });
    expect(
      await db.agreementVersion.count({ where: { clothingItemId: itemId } }),
    ).toBe(3);
    if ((await amendmentReasonField.inputValue()) === "") {
      await amendmentReasonField.fill(amendmentReason4);
    }
    if ((await amendmentRequestSelect.inputValue()) !== changeRequest1.id) {
      await amendmentRequestSelect.selectOption({ label: cr1Message });
    }
    await amendmentConfirmation.check();
    await expect(amendmentSubmit).toBeEnabled();
    await amendmentSubmit.click();
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 4",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const version4 = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, version: 4 },
    });
    expect(version4.state).toBe("SUBMITTED");
    expect(version4.description).toBe("Tailor draft for linked amendment");
    const amendment4 = await db.agreementAmendment.findUniqueOrThrow({
      where: { agreementVersionId: version4.id },
    });
    expect(amendment4.baseAgreementVersionId).toBe(version3.id);
    expect(amendment4.changeRequestId).toBe(changeRequest1.id);
    expect(amendment4.reason).toBe(amendmentReason4);
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version3.id);
    await expect(statusSection).toContainText("Pending amendment reason");
    await expect(statusSection).toContainText(amendmentReason4);
    await expect(statusSection).toContainText(
      "1 open, 1 awaiting client decision, 1 declined, 1 withdrawn",
    );
    await expect(historySection).toContainText("Pending amendment proposal");
    await expect(historySection).toContainText(
      "Version 3 (the effective agreement before this proposal)",
    );
    const pendingCr1Row = requestItem(requestSection, cr1Message);
    await expect(pendingCr1Row).toContainText(
      "Amendment proposed — awaiting client decision",
    );
    await expect(
      pendingCr1Row.getByRole("form", { name: "Decline change request" }),
    ).toHaveCount(0);
    await expect(
      pendingCr1Row.getByRole("link", { name: "Prepare amendment" }),
    ).toHaveCount(0);
    await expect(
      requestItem(requestSection, cr4Message).getByRole("link", {
        name: "Prepare amendment",
      }),
    ).toHaveCount(0);

    // Client rejects the proposed amendment. Effective version 3 stays in
    // force and the still-open request becomes actionable again.
    await clientPage.goto(relationshipUrl);
    await expect(clientPage.locator("main")).toContainText("Pending amendment");
    await expect(clientPage.locator("main")).toContainText(amendmentReason4);
    await clientPage
      .getByRole("link", { name: "Open submitted agreement version 4 page" })
      .click();
    await expect(clientPage).toHaveURL(
      new RegExp(
        "/client/relationships/" +
          relationshipId +
          "/agreements/" +
          version4.id +
          "$",
      ),
    );
    const rejectForm4 = clientPage.getByRole("form", {
      name: "Reject agreement version 4",
    });
    await expect(rejectForm4).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    const rejectReason4 = "Please keep the original sleeve length.";
    await rejectForm4
      .getByLabel("Rejection reason (optional)")
      .fill(rejectReason4);
    await rejectForm4.getByRole("button").click();
    await expect(clientPage.locator("main")).toContainText(
      "Effective agreement version 3 remains in force until a replacement amendment is approved.",
      { timeout: 30_000 },
    );
    await expect(clientPage.locator("main")).toContainText(rejectReason4);
    await expect(rejectForm4).toHaveCount(0);
    await expect(
      clientPage.getByRole("form", { name: "Approve agreement version 4" }),
    ).toHaveCount(0);
    const clientDetailRequests = clientPage.locator(
      'section[aria-labelledby^="client-detail-requests-heading"]',
    );
    const rejectedCr1Row = requestItem(clientDetailRequests, cr1Message);
    await expect(rejectedCr1Row).toContainText("Open");
    await expect(rejectedCr1Row).toContainText("Linked amendment attempts");
    await expect(rejectedCr1Row).toContainText(
      "Version 4 (replacing version 3) — Rejected",
    );
    await expect(
      rejectedCr1Row.getByRole("form", { name: "Withdraw change request" }),
    ).toBeVisible();
    const rejected4Decision = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: version4.id },
    });
    expect(rejected4Decision.outcome).toBe("REJECTED");
    expect(rejected4Decision.actorType).toBe("CLIENT");
    expect(rejected4Decision.reason).toBe(rejectReason4);
    expect(
      (
        await db.agreementVersion.findUniqueOrThrow({
          where: { id: version4.id },
        })
      ).state,
    ).toBe("REJECTED");
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version3.id);
    const request1AfterRejection =
      await db.agreementChangeRequest.findUniqueOrThrow({
        where: { id: changeRequest1.id },
      });
    expect(request1AfterRejection.state).toBe("OPEN");
    expect(request1AfterRejection.resolvedAt).toBeNull();

    // Revising after rejection may link a new amendment to the same still-open
    // request. Version 5 supersedes version 4 as the second attempt.
    await page.goto(itemUrl);
    await expect(amendmentForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(historySection).toContainText(rejectReason4);
    await expect(historySection).toContainText(amendmentReason4);
    const reconsideredCr1Row = requestItem(requestSection, cr1Message);
    await expect(reconsideredCr1Row).toContainText("Open");
    const amendmentReason5 =
      "Revise sleeve adjustment following client feedback.";
    await amendmentForm
      .getByLabel("Amendment reason")
      .fill(amendmentReason5);
    await amendmentForm
      .getByLabel("Linked client change request (optional)")
      .selectOption({ label: cr1Message });
    await amendmentForm.getByRole("checkbox").check();
    await expect(amendmentForm.getByRole("button")).toBeEnabled();
    await amendmentForm.getByRole("button").click();
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 5",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const version5 = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, version: 5 },
    });
    expect(version5.state).toBe("SUBMITTED");
    const amendment5 = await db.agreementAmendment.findUniqueOrThrow({
      where: { agreementVersionId: version5.id },
    });
    expect(amendment5.baseAgreementVersionId).toBe(version3.id);
    expect(amendment5.changeRequestId).toBe(changeRequest1.id);
    expect(amendment5.reason).toBe(amendmentReason5);
    expect(
      await db.agreementAmendment.count({
        where: { changeRequestId: changeRequest1.id },
      }),
    ).toBe(2);
    const secondAttemptCr1Row = requestItem(requestSection, cr1Message);
    await expect(secondAttemptCr1Row).toContainText(
      "Version 4 (replacing version 3) — Rejected",
    );
    await expect(secondAttemptCr1Row).toContainText(
      "Version 5 (replacing version 3) — Proposed",
    );
    await expect(
      secondAttemptCr1Row.getByRole("form", {
        name: "Decline change request",
      }),
    ).toHaveCount(0);

    // Client approves version 5. It becomes the effective replacement while
    // version 3 remains preserved history and only the linked request resolves.
    await clientPage.goto(relationshipUrl);
    await expect(clientPage.locator("main")).toContainText("Pending amendment");
    await clientPage
      .getByRole("link", { name: "Open submitted agreement version 5 page" })
      .click();
    const approveForm5 = clientPage.getByRole("form", {
      name: "Approve agreement version 5",
    });
    await expect(approveForm5).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await approveForm5.getByRole("checkbox").check();
    await expect(approveForm5.getByRole("button")).toBeEnabled();
    await approveForm5.getByRole("button").click();
    await expect(clientPage.locator("main")).toContainText(
      "The effective agreement is the approved version currently in force.",
      { timeout: 30_000 },
    );
    await expect(
      clientPage.getByRole("form", { name: "Approve agreement version 5" }),
    ).toHaveCount(0);
    const effectiveArticle5 = clientPage
      .locator("main article")
      .filter({
        has: clientPage.getByRole("heading", {
          name: "Submitted agreement version 5",
          exact: true,
        }),
      });
    await expect(effectiveArticle5).toContainText(
      "Tailor draft for linked amendment",
    );
    await expect(effectiveArticle5).toContainText("₦999.99");
    await expect(effectiveArticle5).toContainText("2031-02-01");
    await expect(effectiveArticle5).toContainText("Hips");
    await expect(effectiveArticle5).toContainText("77.00");
    await expect(effectiveArticle5).toContainText("Effective agreement");
    await expect(effectiveArticle5).toContainText("Approved");
    await expect(effectiveArticle5).toContainText(amendmentReason5);
    await expect(effectiveArticle5).toContainText(
      "Version 3 (the effective agreement before this proposal)",
    );
    const resolvedCr1Row = requestItem(clientDetailRequests, cr1Message);
    await expect(resolvedCr1Row).toContainText(
      "Resolved by approved amendment",
    );
    await expect(resolvedCr1Row).toContainText(
      "Version 5 (replacing version 3) — Effective amendment",
    );
    await expect(
      resolvedCr1Row.getByRole("form", { name: "Withdraw change request" }),
    ).toHaveCount(0);
    const openCr4Row = requestItem(clientDetailRequests, cr4Message);
    await expect(openCr4Row).toContainText("Open");
    await expect(
      openCr4Row.getByRole("form", { name: "Withdraw change request" }),
    ).toBeVisible();
    const approved5Decision = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: version5.id },
    });
    expect(approved5Decision.outcome).toBe("APPROVED");
    expect(approved5Decision.actorType).toBe("CLIENT");
    expect(approved5Decision.reason).toBeNull();
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version5.id);
    const request1AfterApproval =
      await db.agreementChangeRequest.findUniqueOrThrow({
        where: { id: changeRequest1.id },
      });
    expect(request1AfterApproval.state).toBe("OPEN");
    expect(request1AfterApproval.resolutionReason).toBeNull();
    expect(request1AfterApproval.resolvedAt).toBeNull();
    const request4AfterApproval =
      await db.agreementChangeRequest.findUniqueOrThrow({
        where: { id: changeRequest4.id },
      });
    expect(request4AfterApproval.state).toBe("OPEN");
    expect(request4AfterApproval.resolvedAt).toBeNull();
    const preservedVersion3 = await db.agreementVersion.findUniqueOrThrow({
      where: { id: version3.id },
    });
    expect(preservedVersion3.state).toBe("APPROVED");
    expect(preservedVersion3.description).toBe(version3.description);
    expect(preservedVersion3.price.toFixed(2)).toBe(
      version3.price.toFixed(2),
    );
    expect(preservedVersion3.deliveryDate.toISOString()).toBe(
      version3.deliveryDate.toISOString(),
    );
    expect(preservedVersion3.measurementVersionId).toBe(
      version3.measurementVersionId,
    );
    expect(
      (
        await db.agreementDecision.findUniqueOrThrow({
          where: { agreementVersionId: version3.id },
        })
      ).outcome,
    ).toBe("APPROVED");

    // A no-op draft cannot propose another amendment; after a draft edit the
    // tailor initiates an unlinked amendment.
    await page.goto(itemUrl);
    await expect(amendmentForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(amendmentSection).toContainText(
      "No agreement terms have changed compared with effective agreement version 5.",
    );
    await expect(amendmentSection).toContainText(
      "leave this blank to initiate an amendment without a linked request",
    );
    await expect(
      requestItem(requestSection, cr4Message).getByRole("link", {
        name: "Prepare amendment",
      }),
    ).toBeVisible();
    await expect(
      requestItem(requestSection, cr1Message).getByRole("link", {
        name: "Prepare amendment",
      }),
    ).toHaveCount(0);
    await expect(amendmentSubmit).toBeDisabled();
    await expect(
      amendmentSection.getByRole("list", {
        name: "Terms changed by this amendment",
      }),
    ).toHaveCount(0);
    await db.clothingItem.update({
      where: { id: itemId },
      data: {
        description: "Tailor initiated refinement draft",
        price: "1450.00",
        revision: { increment: 1 },
      },
    });
    await page.reload();
    await expect(amendmentForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(draftValuesSection).toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(draftValuesSection).toContainText("₦1,450.00");
    const effective5TailorArticle = historySection
      .locator("article")
      .filter({
        has: page.getByRole("heading", {
          name: "Submitted agreement version 5",
          exact: true,
        }),
      });
    await expect(effective5TailorArticle).toContainText(
      "Tailor draft for linked amendment",
    );
    await expect(effective5TailorArticle).toContainText("₦999.99");
    await expect(effective5TailorArticle).not.toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(effective5TailorArticle).not.toContainText("₦1,450.00");
    const amendmentReason6 =
      "Tailor initiated fit refinement after final review.";
    await amendmentForm
      .getByLabel("Amendment reason")
      .fill(amendmentReason6);
    await expect(
      amendmentForm.getByLabel("Linked client change request (optional)"),
    ).toHaveValue("");
    await amendmentForm.getByRole("checkbox").check();
    await expect(amendmentForm.getByRole("button")).toBeEnabled();
    await amendmentForm.getByRole("button").click();
    await expect(
      historySection.getByRole("heading", {
        name: "Submitted agreement version 6",
        exact: true,
      }),
    ).toBeVisible({ timeout: 30_000 });
    const version6 = await db.agreementVersion.findFirstOrThrow({
      where: { clothingItemId: itemId, version: 6 },
    });
    expect(version6.state).toBe("SUBMITTED");
    const amendment6 = await db.agreementAmendment.findUniqueOrThrow({
      where: { agreementVersionId: version6.id },
    });
    expect(amendment6.changeRequestId).toBeNull();
    expect(amendment6.baseAgreementVersionId).toBe(version5.id);
    expect(amendment6.reason).toBe(amendmentReason6);
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version5.id);

    // Client approves the tailor-initiated amendment. Historical approved
    // amendments remain visible and the unlinked open request stays open.
    await clientPage.goto(relationshipUrl);
    await expect(clientPage.locator("main")).toContainText("Pending amendment");
    await expect(clientPage.locator("main")).toContainText(amendmentReason6);
    await clientPage
      .getByRole("link", { name: "Open submitted agreement version 6 page" })
      .click();
    const approveForm6 = clientPage.getByRole("form", {
      name: "Approve agreement version 6",
    });
    await expect(approveForm6).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await approveForm6.getByRole("checkbox").check();
    await expect(approveForm6.getByRole("button")).toBeEnabled();
    await approveForm6.getByRole("button").click();
    await expect(clientPage.locator("main")).toContainText(
      "The effective agreement is the approved version currently in force.",
      { timeout: 30_000 },
    );
    const effectiveArticle6 = clientPage
      .locator("main article")
      .filter({
        has: clientPage.getByRole("heading", {
          name: "Submitted agreement version 6",
          exact: true,
        }),
      });
    await expect(effectiveArticle6).toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(effectiveArticle6).toContainText("₦1,450.00");
    await expect(effectiveArticle6).toContainText(amendmentReason6);
    await expect(effectiveArticle6).toContainText(
      "Initiated by the tailor without a linked change request",
    );
    await expect(
      requestItem(clientDetailRequests, cr1Message),
    ).toContainText("Resolved by approved amendment");
    await expect(
      requestItem(clientDetailRequests, cr1Message),
    ).toContainText(
      "Version 5 (replacing version 3) — Historical approved amendment",
    );
    await expect(
      requestItem(clientDetailRequests, cr4Message),
    ).toContainText("Open");
    const approved6Decision = await db.agreementDecision.findUniqueOrThrow({
      where: { agreementVersionId: version6.id },
    });
    expect(approved6Decision.outcome).toBe("APPROVED");
    expect(approved6Decision.actorType).toBe("CLIENT");
    expect(approved6Decision.reason).toBeNull();
    expect(
      (
        await db.clothingItem.findUniqueOrThrow({ where: { id: itemId } })
      ).effectiveAgreementVersionId,
    ).toBe(version6.id);
    const request4AfterFinalApproval =
      await db.agreementChangeRequest.findUniqueOrThrow({
        where: { id: changeRequest4.id },
      });
    expect(request4AfterFinalApproval.state).toBe("OPEN");
    expect(request4AfterFinalApproval.resolvedAt).toBeNull();
    const preservedVersion5 = await db.agreementVersion.findUniqueOrThrow({
      where: { id: version5.id },
    });
    expect(preservedVersion5.state).toBe("APPROVED");
    expect(preservedVersion5.description).toBe(
      "Tailor draft for linked amendment",
    );
    expect(preservedVersion5.price.toFixed(2)).toBe("999.99");
    expect(preservedVersion5.measurementVersionId).toBe(measurementV2Id);
    const preservedAmendment5 =
      await db.agreementAmendment.findUniqueOrThrow({
        where: { agreementVersionId: version5.id },
      });
    expect(preservedAmendment5.baseAgreementVersionId).toBe(version3.id);
    expect(preservedAmendment5.changeRequestId).toBe(changeRequest1.id);
    expect(preservedAmendment5.reason).toBe(amendmentReason5);
    const preservedVersion3Final = await db.agreementVersion.findUniqueOrThrow(
      { where: { id: version3.id } },
    );
    expect(preservedVersion3Final.state).toBe("APPROVED");
    expect(preservedVersion3Final.description).toBe(
      version3.description,
    );
    expect(preservedVersion3Final.price.toFixed(2)).toBe(
      version3.price.toFixed(2),
    );
    expect(preservedVersion3Final.deliveryDate.toISOString()).toBe(
      version3.deliveryDate.toISOString(),
    );
    expect(preservedVersion3Final.measurementVersionId).toBe(
      version3.measurementVersionId,
    );
    const preservedVersion3Decision =
      await db.agreementDecision.findUniqueOrThrow({
        where: { agreementVersionId: version3.id },
      });
    expect(preservedVersion3Decision.outcome).toBe("APPROVED");
    expect(preservedVersion3Decision.reason).toBeNull();

    // Historical version 3 remains accessible from the client detail page
    // beside the effective version 6 without exposing decision controls.
    await clientPage
      .getByRole("link", { name: "Open submitted agreement version 3 page" })
      .click();
    await expect(clientPage).toHaveURL(
      new RegExp(
        "/client/relationships/" +
          relationshipId +
          "/agreements/" +
          version3.id +
          "$",
      ),
    );
    const historicalArticle3 = clientPage
      .locator("main article")
      .filter({
        has: clientPage.getByRole("heading", {
          name: "Submitted agreement version 3",
          exact: true,
        }),
      });
    await expect(historicalArticle3).toContainText(version3.description);
    await expect(historicalArticle3).toContainText(
      "₦" + version3.price.toFixed(2),
    );
    await expect(historicalArticle3).toContainText(
      version3.deliveryDate.toISOString().slice(0, 10),
    );
    await expect(historicalArticle3).toContainText("Hips");
    await expect(historicalArticle3).toContainText("77.00");
    await expect(historicalArticle3).toContainText("Approved");
    await expect(historicalArticle3).not.toContainText(
      "Tailor draft for linked amendment",
    );
    await expect(historicalArticle3).not.toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(historicalArticle3).not.toContainText("₦1,450.00");
    await expect(
      clientPage.getByRole("form", { name: "Approve agreement version 3" }),
    ).toHaveCount(0);
    await expect(
      clientPage.getByRole("form", { name: "Reject agreement version 3" }),
    ).toHaveCount(0);
    const currentEffectiveArticle6 = clientPage
      .locator("main article")
      .filter({
        has: clientPage.getByRole("heading", {
          name: "Submitted agreement version 6",
          exact: true,
        }),
      });
    await expect(currentEffectiveArticle6).toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(currentEffectiveArticle6).toContainText("₦1,450.00");

    await page.goto(itemUrl);
    await expect(statusSection).toContainText(
      "Version 6 (approved by client)",
    );
    await expect(
      requestItem(requestSection, cr1Message),
    ).toContainText("Resolved by approved amendment");
    await expect(
      requestItem(requestSection, cr4Message),
    ).toContainText("Open");
    await expect(historySection.locator("article")).toHaveCount(6);
    await assertNoHorizontalOverflow(page);
    await assertNoHorizontalOverflow(clientPage);

    // Revocation immediately removes all submitted agreement access while
    // keeping the response generic.
    await db.clientRelationship.update({
      where: { id: relationshipId },
      data: { state: "REVOKED", revokedAt: new Date() },
    });
    await clientPage.reload();
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("No client access");
    await expect(clientPage.locator("main")).not.toContainText(
      version3.description,
    );
    await expect(clientPage.locator("main")).not.toContainText(
      "₦" + version3.price.toFixed(2),
    );
    await expect(clientPage.locator("main")).not.toContainText(
      "Tailor initiated refinement draft",
    );
    await expect(clientPage.locator("main")).not.toContainText("₦1,450.00");
    const revokedListResponse = await clientPage.request.get(
      "/api/client/relationships/" + relationshipId + "/agreements",
    );
    expect(revokedListResponse.status()).toBe(404);
    const revokedListPayload = await revokedListResponse.text();
    expect(revokedListPayload.includes(version3.description)).toBe(false);
    expect(revokedListPayload.includes("Tailor initiated refinement draft")).toBe(
      false,
    );
    expect((await clientPage.request.get(clientFabricSrc!)).status()).toBe(
      404,
    );
    await clientPage.goto("/client/relationships/" + relationshipId);
    await expect(
      clientPage.getByRole("heading", { level: 1 }),
    ).toHaveText("No client access");
    expect(clientApiRequests.some((url) => url.includes("includeDrafts"))).toBe(
      false,
    );

    // The unrelated draft item remains separate from submitted history.
    expect(
      await db.agreementVersion.count({ where: { clothingItemId: draftItemId } }),
    ).toBe(0);
  } finally {
    if (clientContext) await clientContext.close().catch(() => undefined);
    try {
      if (orderIds.size) {
        // Clear the effective pointer and append-only decisions before
        // deleting the referenced agreement versions and parent records.
        await db.clothingItem.updateMany({
          where: { orderId: { in: [...orderIds] } },
          data: { effectiveAgreementVersionId: null },
        });
        await db.agreementAmendment.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.agreementChangeRequest.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.agreementDecision.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.agreementVersionImage.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.agreementVersion.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.imageUploadOperation.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.clothingItemImage.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.imageAsset.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.clothingItem.deleteMany({
          where: { orderId: { in: [...orderIds] } },
        });
        await db.order.deleteMany({ where: { id: { in: [...orderIds] } } });
      }
      if (customerIds.size) {
        await db.measurementEntry.deleteMany({
          where: { version: { customerId: { in: [...customerIds] } } },
        });
        await db.measurementVersion.deleteMany({
          where: { customerId: { in: [...customerIds] } },
        });
      }
      if (relationshipIds.size) {
        await db.clientRelationship.deleteMany({
          where: { id: { in: [...relationshipIds] } },
        });
      }
      if (invitationIds.size) {
        await db.clientInvitation.deleteMany({
          where: { id: { in: [...invitationIds] } },
        });
      }
      if (userIds.size) {
        await db.clientTermsAcceptance.deleteMany({
          where: { userId: { in: [...userIds] } },
        });
        await db.session.deleteMany({
          where: { userId: { in: [...userIds] } },
        });
      }
      if (verifiedEmailIds.size) {
        await db.verifiedEmail.deleteMany({
          where: { id: { in: [...verifiedEmailIds] } },
        });
      }
      const emailList = [...emails];
      if (emailList.length) {
        await db.clientChallenge.deleteMany({
          where: { email: { in: emailList } },
        });
        await db.verification.deleteMany({
          where: {
            identifier: {
              in: emailList.map((email) => "email-verification-otp-" + email),
            },
          },
        });
      }
      if (customerIds.size) {
        await db.customer.deleteMany({
          where: { id: { in: [...customerIds] } },
        });
      }
      if (businessIds.size) {
        await db.business.deleteMany({
          where: { id: { in: [...businessIds] } },
        });
      }
      if (ownerId) {
        await db.tailorEnrollment.deleteMany({ where: { userId: ownerId } });
      }
      if (userIds.size) {
        await db.account.deleteMany({
          where: { userId: { in: [...userIds] } },
        });
        await db.user.deleteMany({ where: { id: { in: [...userIds] } } });
      }
      const secret = env.BETTER_AUTH_SECRET;
      const rateLimitKeys = new Set<string>([
        SIGNUP_RATE_LIMIT_KEY,
        SIGN_IN_RATE_LIMIT_KEY,
        VERIFY_EMAIL_RATE_LIMIT_KEY,
      ]);
      if (secret) {
        for (const email of emailList) {
          for (const cleanup of clientChallengeRateLimitCleanups(
            secret,
            email,
          )) {
            rateLimitKeys.add(cleanup.where.key);
          }
        }
      }
      await db.rateLimit.deleteMany({
        where: { key: { in: [...rateLimitKeys] } },
      });
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});
