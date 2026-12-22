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
  createHmac,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
import {
  openApprovedAuthDatabase,
  resetClientChallengeRateLimits,
  resetSignInRateLimit,
  resetSignOutRateLimit,
  resetSignupRateLimit,
  resetVerifyEmailRateLimit,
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
const CLIENT_TERMS_TITLE = "StitchTrack Client Demonstration Terms";
const INVITATION_LIFETIME_MS = 72 * 60 * 60 * 1000;
const CLIENT_CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const CLIENT_VERIFICATION_SUBJECT = "Your StitchTrack verification code";

type StoredMail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  file: string;
  mtime: number;
};

type FixtureTracker = {
  userIds: Set<string>;
  businessIds: Set<string>;
  customerIds: Set<string>;
  emails: Set<string>;
};

type SeededClientIdentity = {
  id: string;
  email: string;
  verifiedEmailId: string;
};

function createFixtureTracker(): FixtureTracker {
  return {
    userIds: new Set(),
    businessIds: new Set(),
    customerIds: new Set(),
    emails: new Set(),
  };
}

function trackEmail(tracker: FixtureTracker, email: string) {
  const normalized = email.trim().toLowerCase();
  tracker.emails.add(normalized);
  return normalized;
}

const addMs = (date: Date, delta: number) => new Date(date.getTime() + delta);
const hex64 = () => (randomUUID() + randomUUID()).replaceAll("-", "");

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
      html: typeof message.html === "string" ? message.html : "",
      file,
      mtime: statSync(join(directory, file)).mtimeMs,
    };
  } catch {
    return undefined;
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

function invitationTokenFromMail(text: string) {
  const links = text.match(/https?:\/\/[^\s]+/g) ?? [];
  expect(links.length).toBe(1);
  const link = links[0]!;
  const url = new URL(link);
  expect(url.origin).toBe(ORIGIN);
  expect(url.pathname).toBe("/client/invite");
  expect(url.search).toBe("");
  expect(url.hash.startsWith("#token=")).toBe(true);
  const token = decodeURIComponent(url.hash.slice("#token=".length));
  expect(/^[A-Za-z0-9_-]{43}$/.test(token)).toBe(true);
  return { link, token, url };
}

async function seedOwnerAndBusiness(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  label: string,
  businessName: string,
) {
  const ownerId = randomUUID();
  const ownerEmail = trackEmail(
    tracker,
    `${label}-owner-${ownerId}@example.invalid`,
  );
  await db.user.create({
    data: {
      id: ownerId,
      name: `Synthetic ${label} owner`,
      email: ownerEmail,
      emailVerified: true,
    },
  });
  tracker.userIds.add(ownerId);
  const businessId = randomUUID();
  await db.business.create({
    data: {
      id: businessId,
      name: businessName,
      contactEmail: ownerEmail,
      ownerId,
    },
  });
  tracker.businessIds.add(businessId);
  return { ownerId, ownerEmail, businessId, businessName };
}

async function seedCustomerRecord(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  businessId: string,
  fullName: string,
  email: string,
  phone?: string,
) {
  const id = randomUUID();
  await db.customer.create({
    data: {
      id,
      businessId,
      fullName,
      email,
      ...(phone ? { phone } : {}),
    },
  });
  tracker.customerIds.add(id);
  return { id, fullName, email };
}

async function seedClientIdentity(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  email: string,
) {
  const normalized = trackEmail(tracker, email);
  const id = randomUUID();
  await db.user.create({
    data: {
      id,
      name: normalized,
      email: normalized,
      emailVerified: true,
      termsVersion: null,
      termsAcceptedAt: null,
    },
  });
  tracker.userIds.add(id);
  const verifiedEmailId = randomUUID();
  await db.verifiedEmail.create({
    data: {
      id: verifiedEmailId,
      userId: id,
      email: normalized,
      verifiedAt: new Date(),
    },
  });
  const client: SeededClientIdentity = {
    id,
    email: normalized,
    verifiedEmailId,
  };
  return client;
}

async function seedAcceptedRelationship(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  client: SeededClientIdentity,
  input: {
    label: string;
    businessName: string;
    customerName: string;
    customerEmail?: string;
    customerPhone?: string;
  },
) {
  const { businessId } = await seedOwnerAndBusiness(
    db,
    tracker,
    input.label,
    input.businessName,
  );
  const customer = await seedCustomerRecord(
    db,
    tracker,
    businessId,
    input.customerName,
    input.customerEmail ?? client.email,
    input.customerPhone,
  );
  const createdAt = new Date(Date.now() - 120_000);
  const acceptedAt = addMs(createdAt, 60_000);
  const expiresAt = addMs(createdAt, INVITATION_LIFETIME_MS);
  const invitationId = randomUUID();
  await db.clientInvitation.create({
    data: {
      id: invitationId,
      businessId,
      customerId: customer.id,
      email: client.email,
      tokenHash: hex64(),
      state: "ACCEPTED",
      deliveryState: "PENDING",
      createdAt,
      expiresAt,
      acceptedAt,
      acceptedByUserId: client.id,
      acceptedEmailId: client.verifiedEmailId,
      updatedAt: acceptedAt,
    },
  });
  const authorizedAt = new Date();
  const relationshipId = randomUUID();
  await db.clientRelationship.create({
    data: {
      id: relationshipId,
      businessId,
      customerId: customer.id,
      userId: client.id,
      invitationId,
      verifiedEmailId: client.verifiedEmailId,
      email: client.email,
      state: "ACTIVE",
      authorizedAt,
      revokedAt: null,
      createdAt: authorizedAt,
      updatedAt: authorizedAt,
    },
  });
  return {
    businessId,
    businessName: input.businessName,
    customer,
    invitationId,
    relationshipId,
    authorizedAt,
  };
}

async function seedSeededClient(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  input: {
    label: string;
    email: string;
    businessName: string;
    customerName: string;
    acceptTerms: boolean;
    customerEmail?: string;
    customerPhone?: string;
  },
) {
  const client = await seedClientIdentity(db, tracker, input.email);
  const relationship = await seedAcceptedRelationship(db, tracker, client, input);
  if (input.acceptTerms) {
    await db.clientTermsAcceptance.create({
      data: {
        id: randomUUID(),
        userId: client.id,
        termsVersion: CLIENT_TERMS_VERSION,
        acceptedAt: relationship.authorizedAt,
      },
    });
  }
  return { client, ...relationship };
}

async function seedPendingInvitation(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
  input: {
    label: string;
    email: string;
    businessName: string;
    customerName: string;
  },
) {
  const email = trackEmail(tracker, input.email);
  const { businessId } = await seedOwnerAndBusiness(
    db,
    tracker,
    input.label,
    input.businessName,
  );
  const customer = await seedCustomerRecord(
    db,
    tracker,
    businessId,
    input.customerName,
    email,
  );
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const createdAt = new Date();
  const expiresAt = addMs(createdAt, INVITATION_LIFETIME_MS);
  const id = randomUUID();
  await db.clientInvitation.create({
    data: {
      id,
      businessId,
      customerId: customer.id,
      email,
      tokenHash,
      state: "PENDING",
      deliveryState: "PENDING",
      expiresAt,
      createdAt,
    },
  });
  return {
    id,
    businessId,
    businessName: input.businessName,
    customer,
    email,
    token,
    tokenHash,
    link: ORIGIN + "/client/invite#token=" + encodeURIComponent(token),
  };
}

async function cleanupSyntheticFixtures(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
) {
  const emails = [...tracker.emails];
  const userIds = new Set(tracker.userIds);
  const usersByEmail = await db.user.findMany({
    where: { email: { in: emails } },
    select: { id: true },
  });
  for (const user of usersByEmail) userIds.add(user.id);

  const businessIds = new Set(tracker.businessIds);
  const businesses = await db.business.findMany({
    where: {
      OR: [
        { ownerId: { in: [...userIds] } },
        { id: { in: [...tracker.businessIds] } },
      ],
    },
    select: { id: true },
  });
  for (const business of businesses) businessIds.add(business.id);

  const customerIds = new Set(tracker.customerIds);
  const customers = await db.customer.findMany({
    where: {
      OR: [
        { businessId: { in: [...businessIds] } },
        { id: { in: [...tracker.customerIds] } },
      ],
    },
    select: { id: true },
  });
  for (const customer of customers) customerIds.add(customer.id);

  const invitations = await db.clientInvitation.findMany({
    where: {
      OR: [
        { businessId: { in: [...businessIds] } },
        { customerId: { in: [...customerIds] } },
        { email: { in: emails } },
      ],
    },
    select: { id: true },
  });
  const invitationIds = invitations.map((invitation) => invitation.id);
  const userIdList = [...userIds];
  const businessIdList = [...businessIds];
  const customerIdList = [...customerIds];

  await db.clientRelationship.deleteMany({
    where: {
      OR: [
        { businessId: { in: businessIdList } },
        { customerId: { in: customerIdList } },
        { userId: { in: userIdList } },
        { invitationId: { in: invitationIds } },
        { email: { in: emails } },
      ],
    },
  });
  await db.clientChallenge.deleteMany({
    where: {
      OR: [
        { email: { in: emails } },
        { invitationId: { in: invitationIds } },
        { userId: { in: userIdList } },
      ],
    },
  });
  await db.clientInvitation.deleteMany({
    where: {
      OR: [{ id: { in: invitationIds } }, { email: { in: emails } }],
    },
  });
  await db.clientTermsAcceptance.deleteMany({
    where: { userId: { in: userIdList } },
  });
  await db.verifiedEmail.deleteMany({
    where: {
      OR: [{ userId: { in: userIdList } }, { email: { in: emails } }],
    },
  });
  await db.session.deleteMany({ where: { userId: { in: userIdList } } });
  await db.account.deleteMany({ where: { userId: { in: userIdList } } });
  await db.tailorEnrollment.deleteMany({
    where: { userId: { in: userIdList } },
  });
  await db.verification.deleteMany({ where: { value: { in: userIdList } } });
  await db.customer.deleteMany({
    where: { businessId: { in: businessIdList } },
  });
  await db.business.deleteMany({ where: { id: { in: businessIdList } } });
  await db.user.deleteMany({ where: { id: { in: userIdList } } });
}

async function cleanupSyntheticRateLimits(
  db: ApprovedAuthDatabase,
  tracker: FixtureTracker,
) {
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("Missing synthetic authentication secret.");
  const keys = new Set<string>();
  for (const userId of tracker.userIds) {
    for (const scope of [
      "invitation-send",
      "invitation-cancel",
      "relationship-revoke",
    ]) {
      keys.add(
        "email:" +
          createHmac("sha256", secret)
            .update(scope + ":" + userId.toLowerCase())
            .digest("hex"),
      );
    }
  }
  if (keys.size > 0) {
    await db.rateLimit.deleteMany({ where: { key: { in: [...keys] } } });
  }
  await resetSignupRateLimit(db);
  await resetVerifyEmailRateLimit(db);
  await resetSignInRateLimit(db);
  await resetSignOutRateLimit(db);
  for (const email of tracker.emails) {
    await resetClientChallengeRateLimits(db, email);
  }
}

async function registerTailorAndCreateBusiness(
  page: Page,
  db: ApprovedAuthDatabase,
  email: string,
  password: string,
  businessName: string,
) {
  await resetSignupRateLimit(db);
  await page.goto("/auth/signup");
  await page.getByLabel("Your name").fill("Synthetic client browser tailor");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("checkbox").check();
  const verificationBaseline = baselineMailFiles();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/auth\/verify-email$/);
  const verificationMail = await waitForNewMail(
    verificationBaseline,
    email,
    "Verify your StitchTrack email",
  );
  const otp = sixDigitCode(verificationMail.text);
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
  const loginForm = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
  await expect(loginForm).toBeVisible();
  await resetSignInRateLimit(db);
  await loginForm.getByLabel("Email address").fill(email);
  await loginForm.getByLabel("Password", { exact: true }).fill(password);
  await loginForm
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await expect(page).toHaveURL(/\/workspace\/setup$/);
  await page.getByLabel("Business name", { exact: true }).fill(businessName);
  await page
    .getByLabel("Business contact email", { exact: true })
    .fill(email);
  await page
    .getByRole("button", { name: "Create business", exact: true })
    .click();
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

async function sessionCookie(context: BrowserContext) {
  const cookies = await context.cookies(ORIGIN);
  return cookies.find(
    (cookie) => cookie.name === "better-auth.session_token",
  );
}

async function expectClientSessionCookie(context: BrowserContext) {
  const cookie = await sessionCookie(context);
  expect(Boolean(cookie?.value)).toBe(true);
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe("Lax");
  expect(cookie?.path).toBe("/");
  expect(cookie?.secure).toBe(false);
  return cookie!;
}

async function browserContainsSecret(
  page: Page,
  secret: string,
  options: { includeUrl?: boolean } = {},
) {
  return page.evaluate(
    ({ secret, includeUrl }) => {
      const storageValues: string[] = [];
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)!;
        storageValues.push(key, localStorage.getItem(key) ?? "");
      }
      for (let index = 0; index < sessionStorage.length; index++) {
        const key = sessionStorage.key(index)!;
        storageValues.push(key, sessionStorage.getItem(key) ?? "");
      }
      const values = [
        document.documentElement.outerHTML,
        document.cookie,
        JSON.stringify(window.history.state ?? null),
        ...storageValues,
        ...(includeUrl ? [window.location.href] : []),
      ];
      return values.some((value) => value.includes(secret));
    },
    { secret, includeUrl: options.includeUrl ?? false },
  );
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

async function nativeSubmit(page: Page, form: Locator) {
  const [request] = await Promise.all([
    page.waitForRequest(
      (candidate) =>
        candidate.isNavigationRequest() && candidate.method() === "POST",
    ),
    page.waitForEvent(
      "framenavigated",
      (frame) => frame === page.mainFrame(),
    ),
    form
      .evaluate((element) => (element as HTMLFormElement).submit())
      .catch(() => undefined),
  ]);
  await page.waitForLoadState("load");
  return request;
}

async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __guardedPreHydrationMarker?: string }).__guardedPreHydrationMarker =
      "present";
  });
}

async function expectSameDocument(page: Page) {
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __guardedPreHydrationMarker?: string })
          .__guardedPreHydrationMarker,
    ),
  ).toBe("present");
}

const blockScriptsRoute = (route: Route) =>
  route.request().resourceType() === "script"
    ? route.abort()
    : route.continue();

async function holdScripts(page: Page) {
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const handler = async (route: Route) => {
    if (route.request().resourceType() === "script") {
      await gate;
      await route.continue().catch(() => undefined);
    } else {
      await route.continue().catch(() => undefined);
    }
  };
  await page.route("**/*", handler);
  return {
    async release() {
      releaseGate();
      await page.unroute("**/*", handler);
    },
  };
}

test("tailor invitation, protected client acceptance, revocation, returning access and responsive client pages", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const tracker = createFixtureTracker();
  const tailorEmail = trackEmail(
    tracker,
    `client-tailor-${randomUUID()}@example.invalid`,
  );
  const password = "Synthetic-client-tailor-password-123";
  const businessName = "Synthetic client studio " + randomUUID().slice(0, 8);
  const clientEmail = trackEmail(
    tracker,
    `client-${randomUUID()}@example.invalid`,
  );
  const customerName = "Synthetic client customer " + randomUUID().slice(0, 8);
  const customerPhone = "+234 801 555 0101";
  const customerNotes = "Synthetic private customer note for invitation checks.";

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const clientContext = await freshClientContext(browser);
  const clientPage = await clientContext.newPage();
  const conflictPage = await page.context().newPage();
  const clientRequests: string[] = [];
  clientPage.on("request", (request) => clientRequests.push(request.url()));
  try {
    await registerTailorAndCreateBusiness(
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
    tracker.userIds.add(owner.id);
    tracker.businessIds.add(business.id);

    const navigation = page.getByRole("navigation", {
      name: "Workspace navigation",
    });
    await navigation
      .getByRole("link", { name: "Customers", exact: true })
      .click();
    await expect(page).toHaveURL(/\/workspace\/customers$/);
    await page
      .getByRole("link", { name: "Add customer", exact: true })
      .click();
    const addForm = page.getByRole("form", {
      name: "Add customer",
      exact: true,
    });
    await addForm.getByLabel("Full name", { exact: true }).fill(customerName);
    await addForm
      .getByLabel("Email address (optional)", { exact: true })
      .fill(clientEmail);
    await addForm
      .getByLabel("Phone number (optional)", { exact: true })
      .fill(customerPhone);
    await addForm
      .getByLabel("Notes (optional)", { exact: false })
      .fill(customerNotes);
    await addForm
      .getByRole("button", { name: "Add customer", exact: true })
      .click();
    await expect(page).toHaveURL(/\/workspace\/customers\/[^/]+$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      customerName,
    );
    const savedCustomer = await db.customer.findFirstOrThrow({
      where: { businessId: business.id, fullName: customerName },
    });
    tracker.customerIds.add(savedCustomer.id);
    expect(savedCustomer.email).toBe(clientEmail);
    expect(savedCustomer.phone).toBe(customerPhone);

    const accessCard = page.locator(
      'section[aria-labelledby="client-access-heading"]',
    );
    const historyCard = page.locator(
      'section[aria-labelledby="invitation-history-heading"]',
    );
    await expect(historyCard).toContainText(
      "No invitations have been sent for this customer.",
    );
    const invitationMailBaseline = baselineMailFiles();
    await accessCard
      .getByRole("button", { name: "Send invitation", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "The invitation was created." }),
    ).toHaveText(
      "The invitation was created. The email service accepted the message, but this does not confirm it reached the inbox. Ask the client to check their spam folder.",
    );
    await expect(historyCard.getByText("Pending", { exact: true })).toBeVisible();
    await expect(historyCard.getByText("Sent.", { exact: true })).toBeVisible();
    await expect(historyCard).toContainText(
      "The email service accepted the message. This does not confirm it reached the inbox; ask the client to check their spam folder.",
    );

    const invitationMail = await waitForNewMail(
      invitationMailBaseline,
      clientEmail,
      `${businessName} invited you to StitchTrack`,
    );
    expect(invitationMail.text).toContain(businessName);
    expect(invitationMail.text).toContain(clientEmail);
    expect(invitationMail.text).toContain("single-use");
    expect(invitationMail.text).toContain(
      "If you were not expecting this invitation, ignore this email.",
    );
    expect(invitationMail.text).toContain("Portfolio demonstration only.");
    const { link, token } = invitationTokenFromMail(invitationMail.text);
    const invitationRow = await db.clientInvitation.findFirstOrThrow({
      where: { businessId: business.id, customerId: savedCustomer.id },
    });
    expect(invitationRow.email).toBe(clientEmail);
    expect(invitationRow.state).toBe("PENDING");
    expect(invitationRow.deliveryState).toBe("SENT");
    expect(Boolean(invitationRow.deliveryAttemptedAt)).toBe(true);
    expect(
      invitationRow.deliveryAttemptedAt!.getTime() >=
        invitationRow.createdAt.getTime(),
    ).toBe(true);
    expect(Boolean(invitationRow.smtpAcceptedAt)).toBe(true);
    expect(
      invitationRow.smtpAcceptedAt!.getTime() >=
        invitationRow.deliveryAttemptedAt!.getTime(),
    ).toBe(true);
    expect(
      invitationRow.expiresAt.getTime() - invitationRow.createdAt.getTime(),
    ).toBe(INVITATION_LIFETIME_MS);
    expect(/^[0-9a-f]{64}$/.test(invitationRow.tokenHash)).toBe(true);
    const expectedTokenHash = createHash("sha256")
      .update(token)
      .digest("hex");
    expect(invitationRow.tokenHash === expectedTokenHash).toBe(true);
    expect(invitationMail.text.includes(invitationRow.tokenHash)).toBe(false);
    expect(invitationMail.text.includes(customerPhone)).toBe(false);
    expect(invitationMail.text.includes(customerNotes)).toBe(false);
    expect(invitationMail.text).toContain(
      invitationRow.expiresAt.toISOString(),
    );

    const invitationResponse = await page.request.get(
      `/api/customers/${savedCustomer.id}/invitations`,
    );
    expect(invitationResponse.status()).toBe(200);
    const invitationResponseText = await invitationResponse.text();
    expect(invitationResponseText.includes(token)).toBe(false);
    expect(invitationResponseText.includes(invitationRow.tokenHash)).toBe(false);
    expect(invitationResponseText).toContain(clientEmail);
    expect(invitationResponseText).toContain('"deliveryState":"SENT"');
    expect(invitationResponseText).toContain('"state":"PENDING"');
    expect(
      await browserContainsSecret(page, token, { includeUrl: true }),
    ).toBe(false);
    expect(
      await browserContainsSecret(page, invitationRow.tokenHash, {
        includeUrl: true,
      }),
    ).toBe(false);

    await conflictPage.goto(link);
    await expect(conflictPage.getByRole("heading", { level: 1 })).toHaveText(
      "Sign out to continue",
    );
    await expect(conflictPage.locator("main")).toContainText(
      `You are signed in as ${tailorEmail} with a tailor account.`,
    );
    await expect(conflictPage.locator("main")).toContainText(
      "Sign out before opening a client invitation. For your security, the invitation link is not stored after sign out; reopen the link from your email afterward.",
    );
    await expect(conflictPage.locator("main")).toContainText(
      "Signing out ends this session on this device.",
    );
    await expect(
      conflictPage.getByRole("link", { name: "Go to your tailor workspace" }),
    ).toBeVisible();
    await expect
      .poll(() =>
        conflictPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    expect(
      await browserContainsSecret(conflictPage, token, { includeUrl: true }),
    ).toBe(false);
    expect(
      await browserContainsSecret(conflictPage, invitationRow.tokenHash, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(await conflictPage.locator("form").count()).toBe(0);
    await expect(
      conflictPage.getByRole("heading", { name: "Accept your invitation." }),
    ).toHaveCount(0);
    await assertNoHorizontalOverflow(conflictPage);

    await conflictPage.route("**/*", blockScriptsRoute);
    // A fragment-only goto from /client/invite is same-document navigation and
    // would reuse the previously hydrated page. Navigate through about:blank to
    // force a fresh server-rendered document with scripts blocked.
    await conflictPage.goto("about:blank");
    await conflictPage.goto(link);
    await expect(conflictPage.getByRole("heading", { level: 1 })).toHaveText(
      "Sign out to continue",
    );
    await expect(
      conflictPage.getByRole("button", { name: "Sign out", exact: true }),
    ).toBeDisabled();
    expect(await conflictPage.locator("form").count()).toBe(0);
    expect(
      await browserContainsSecret(conflictPage, token, { includeUrl: false }),
    ).toBe(false);
    await conflictPage.unroute("**/*", blockScriptsRoute);

    clientRequests.length = 0;
    await clientPage.goto(link);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Accept your invitation.",
    );
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    expect(
      await browserContainsSecret(clientPage, token, { includeUrl: true }),
    ).toBe(false);
    expect(
      await browserContainsSecret(clientPage, invitationRow.tokenHash, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(await clientPage.locator("form").count()).toBe(1);
    await expect(
      clientPage.getByRole("button", {
        name: "Send verification code",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 30_000 });
    await assertNoHorizontalOverflow(clientPage);
    const inviteEmailForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(inviteEmailForm).toHaveAttribute("method", "post");
    await inviteEmailForm.getByLabel("Email address").fill(clientEmail);
    await resetClientChallengeRateLimits(db, clientEmail);
    const challengeMailBaseline = baselineMailFiles();
    const challengeResponsePromise = clientPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/client/invitations/challenge" &&
        response.request().method() === "POST",
    );
    await inviteEmailForm
      .getByRole("button", { name: "Send verification code", exact: true })
      .click();
    const challengeResponse = await challengeResponsePromise;
    expect(challengeResponse.status()).toBe(200);
    const challengePayload = (await challengeResponse.json()) as Record<
      string,
      unknown
    >;
    expect(Object.keys(challengePayload)).toEqual(["challengeId"]);
    expect(
      typeof challengePayload.challengeId === "string" &&
        challengePayload.challengeId.length > 0,
    ).toBe(true);
    const genericInvitationStatus =
      "If this invitation matches this email, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, the invitation may have expired or been replaced; ask the business to reissue it and reopen the new link from your email.";
    await expect(
      clientPage
        .getByRole("status")
        .filter({ hasText: "If this invitation matches this email" }),
    ).toHaveText(genericInvitationStatus);

    const challengeMail = await waitForNewMail(
      challengeMailBaseline,
      clientEmail,
      CLIENT_VERIFICATION_SUBJECT,
    );
    expect(challengeMail.text).toContain(
      "Your StitchTrack verification code is",
    );
    expect(challengeMail.text).toContain("It expires in five minutes.");
    expect(challengeMail.text).toContain("Portfolio demonstration only.");
    expect(challengeMail.text.includes(businessName)).toBe(false);
    expect(challengeMail.text.includes(customerName)).toBe(false);
    expect(challengeMail.text.includes(token)).toBe(false);
    const otp = sixDigitCode(challengeMail.text);
    const challengeRow = await db.clientChallenge.findFirstOrThrow({
      where: { email: clientEmail, invitationId: invitationRow.id },
      orderBy: { createdAt: "desc" },
    });
    expect(challengeRow.purpose).toBe("INVITATION");
    expect(challengeRow.state).toBe("PENDING");
    expect(challengeRow.userId).toBeNull();
    expect(challengeRow.verifiedEmailId).toBeNull();
    expect(challengeRow.attempts).toBe(0);
    expect(/^[0-9a-f]{64}$/.test(challengeRow.codeHash)).toBe(true);
    expect(challengeRow.codeHash === otp).toBe(false);
    expect(
      challengeRow.expiresAt.getTime() - challengeRow.createdAt.getTime(),
    ).toBe(CLIENT_CHALLENGE_LIFETIME_MS);

    const codeForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Accept invitation",
          exact: true,
        }),
      });
    await codeForm.getByLabel("Six-digit code").fill(otp);
    const termsCheckbox = codeForm.getByRole("checkbox");
    const acceptButton = codeForm.getByRole("button", {
      name: "Accept invitation",
      exact: true,
    });
    await expect(
      codeForm.getByRole("heading", { name: CLIENT_TERMS_TITLE, exact: true }),
    ).toBeVisible();
    await expect(codeForm).toContainText(
      `Version ${CLIENT_TERMS_VERSION}. Demonstration terms only; not legally approved production Terms.`,
    );
    await expect(
      codeForm.getByText(
        `I have read and accept the ${CLIENT_TERMS_TITLE}, version ${CLIENT_TERMS_VERSION}.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(acceptButton).toBeDisabled();
    await termsCheckbox.check();
    await expect(acceptButton).toBeEnabled();
    await acceptButton.click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );

    await expect(clientPage.locator("main")).toContainText(`Signed in as ${clientEmail}.`);
    const relationshipsSection = clientPage.locator(
      'section[aria-labelledby="client-relationships-heading"]',
    );
    await expect(
      relationshipsSection.getByRole("heading", { level: 2 }),
    ).toHaveText("Authorized relationships");
    const relationshipCards = relationshipsSection.locator("li");
    await expect(relationshipCards).toHaveCount(1);
    await expect(
      relationshipCards.getByRole("heading", { level: 3 }),
    ).toHaveText(businessName);
    await expect(relationshipCards).toContainText(
      `Customer record: ${customerName}`,
    );
    await expect(relationshipCards).toContainText(
      "Business relationship authorized",
    );
    await expect(
      clientPage.getByText(
        `Client terms version ${CLIENT_TERMS_VERSION} accepted.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(clientPage.locator("main")).not.toContainText(customerPhone);
    await expect(clientPage.locator("main")).not.toContainText(customerNotes);

    const clientUser = await db.user.findUniqueOrThrow({
      where: { email: clientEmail },
    });
    tracker.userIds.add(clientUser.id);
    expect(clientUser.name).toBe(clientEmail);
    expect(clientUser.emailVerified).toBe(true);
    expect(clientUser.termsVersion).toBeNull();
    expect(clientUser.termsAcceptedAt).toBeNull();
    expect(await db.account.count({ where: { userId: clientUser.id } })).toBe(0);
    expect(
      await db.tailorEnrollment.count({ where: { userId: clientUser.id } }),
    ).toBe(0);
    const verifiedEmail = await db.verifiedEmail.findFirstOrThrow({
      where: { userId: clientUser.id, email: clientEmail },
    });
    const acceptedInvitation = await db.clientInvitation.findUniqueOrThrow({
      where: { id: invitationRow.id },
    });
    expect(acceptedInvitation.state).toBe("ACCEPTED");
    expect(Boolean(acceptedInvitation.acceptedAt)).toBe(true);
    expect(
      acceptedInvitation.acceptedAt!.getTime() >=
        acceptedInvitation.createdAt.getTime(),
    ).toBe(true);
    expect(
      acceptedInvitation.acceptedAt!.getTime() <
        acceptedInvitation.expiresAt.getTime(),
    ).toBe(true);
    expect(acceptedInvitation.acceptedByUserId).toBe(clientUser.id);
    expect(acceptedInvitation.acceptedEmailId).toBe(verifiedEmail.id);
    expect(acceptedInvitation.deliveryState).toBe("SENT");
    const consumedChallenge = await db.clientChallenge.findUniqueOrThrow({
      where: { id: challengeRow.id },
    });
    expect(consumedChallenge.state).toBe("CONSUMED");
    expect(Boolean(consumedChallenge.consumedAt)).toBe(true);
    expect(
      consumedChallenge.consumedAt!.getTime() >=
        consumedChallenge.createdAt.getTime(),
    ).toBe(true);
    expect(
      consumedChallenge.consumedAt!.getTime() <
        consumedChallenge.expiresAt.getTime(),
    ).toBe(true);
    const termsRow = await db.clientTermsAcceptance.findFirstOrThrow({
      where: {
        userId: clientUser.id,
        termsVersion: CLIENT_TERMS_VERSION,
      },
    });
    expect(termsRow.acceptedAt.getTime()).toBe(
      acceptedInvitation.acceptedAt!.getTime(),
    );
    const activeRelationship = await db.clientRelationship.findFirstOrThrow({
      where: { userId: clientUser.id, state: "ACTIVE" },
    });
    expect(activeRelationship.businessId).toBe(business.id);
    expect(activeRelationship.customerId).toBe(savedCustomer.id);
    expect(activeRelationship.invitationId).toBe(acceptedInvitation.id);
    expect(activeRelationship.verifiedEmailId).toBe(verifiedEmail.id);
    expect(activeRelationship.email).toBe(clientEmail);
    expect(activeRelationship.revokedAt).toBeNull();
    expect(activeRelationship.authorizedAt.getTime()).toBe(
      acceptedInvitation.acceptedAt!.getTime(),
    );
    const clientSession = await db.session.findFirstOrThrow({
      where: { userId: clientUser.id },
      orderBy: { createdAt: "desc" },
    });
    expect(clientSession.capability).toBe("CLIENT");
    expect(/^[0-9a-f]{64}$/.test(clientSession.token)).toBe(true);
    expect(
      clientSession.expiresAt.getTime() - clientSession.createdAt.getTime(),
    ).toBe(SESSION_LIFETIME_MS);
    const clientCookie = await expectClientSessionCookie(clientContext);
    expect(clientCookie.value === clientSession.token).toBe(false);
    expect(
      await browserContainsSecret(clientPage, clientSession.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(
      await browserContainsSecret(clientPage, clientCookie.value, {
        includeUrl: true,
      }),
    ).toBe(false);
    const clientRelationshipsResponse = await clientPage.request.get(
      "/api/client/relationships",
    );
    expect(clientRelationshipsResponse.status()).toBe(200);
    const clientRelationshipsBody = (await clientRelationshipsResponse.json()) as {
      relationships: Array<{
        relationshipId: string;
        businessId: string;
        businessName: string;
        customerId: string;
        customerName: string;
      }>;
    };
    expect(clientRelationshipsBody.relationships.length).toBe(1);
    expect(clientRelationshipsBody.relationships[0].businessName).toBe(
      businessName,
    );
    expect(clientRelationshipsBody.relationships[0].customerName).toBe(
      customerName,
    );
    const clientRelationshipsText = JSON.stringify(clientRelationshipsBody);
    expect(clientRelationshipsText.includes(clientSession.token)).toBe(false);
    expect(clientRequests.some((url) => url.includes(token))).toBe(false);
    await assertNoHorizontalOverflow(clientPage);

    await page.reload();
    await expect(accessCard).toContainText("Client access is active.");
    await expect(
      historyCard.locator("strong").filter({ hasText: /^Accepted$/ }),
    ).toBeVisible();
    await accessCard
      .getByRole("button", { name: "Revoke access", exact: true })
      .click();
    const confirmGroup = page.getByRole("group", {
      name: "Confirm relationship revocation",
    });
    await expect(confirmGroup).toBeVisible();
    await expect(confirmGroup).toContainText(
      "Revoke this client's access? They will lose access immediately. You can send a new invitation afterward.",
    );
    await confirmGroup
      .getByRole("button", { name: "Yes, revoke access", exact: true })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: "Client access revoked." }),
    ).toHaveText(
      "Client access revoked. You can send a new invitation.",
    );
    await expect(accessCard).toContainText("No active client access.");
    await expect(
      accessCard.getByRole("heading", { level: 3, name: "Previous access" }),
    ).toBeVisible();
    await expect(
      accessCard.getByRole("button", { name: "Send invitation", exact: true }),
    ).toBeVisible();

    const revokedRelationship = await db.clientRelationship.findUniqueOrThrow({
      where: { id: activeRelationship.id },
    });
    expect(revokedRelationship.state).toBe("REVOKED");
    expect(Boolean(revokedRelationship.revokedAt)).toBe(true);
    expect(
      revokedRelationship.revokedAt!.getTime() >=
        revokedRelationship.authorizedAt.getTime(),
    ).toBe(true);
    const preservedInvitation = await db.clientInvitation.findUniqueOrThrow({
      where: { id: invitationRow.id },
    });
    expect(preservedInvitation.state).toBe("ACCEPTED");
    expect(preservedInvitation.acceptedAt?.getTime()).toBe(
      acceptedInvitation.acceptedAt!.getTime(),
    );
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: clientUser.id, termsVersion: CLIENT_TERMS_VERSION },
      }),
    ).toBe(1);

    await clientPage.reload();
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "No client access",
    );
    await expect(clientPage.locator("main")).not.toContainText(businessName);
    await expect(clientPage.locator("main")).not.toContainText(customerName);
    const noAccessRelationshipsResponse = await clientPage.request.get(
      "/api/client/relationships",
    );
    expect(noAccessRelationshipsResponse.status()).toBe(200);
    const noAccessRelationshipsBody =
      (await noAccessRelationshipsResponse.json()) as {
        relationships: unknown[];
      };
    expect(noAccessRelationshipsBody.relationships.length).toBe(0);
    const noAccessRelationshipsText = JSON.stringify(
      noAccessRelationshipsBody,
    );
    expect(noAccessRelationshipsText.includes(businessName)).toBe(false);
    expect(noAccessRelationshipsText.includes(customerName)).toBe(false);
    await assertNoHorizontalOverflow(clientPage);

    await resetSignOutRateLimit(db);
    await clientPage
      .getByRole("button", { name: "Sign out", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client\/login$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    expect(Boolean(await sessionCookie(clientContext))).toBe(false);
    expect(
      await db.session.count({ where: { userId: clientUser.id } }),
    ).toBe(0);
    await assertNoHorizontalOverflow(clientPage);

    await clientPage.goto("/client/terms");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Client Terms",
    );
    await expect(
      clientPage.getByRole("heading", {
        level: 2,
        name: CLIENT_TERMS_TITLE,
        exact: true,
      }),
    ).toBeVisible();
    await expect(clientPage.locator("main")).toContainText(
      `Version ${CLIENT_TERMS_VERSION}. Demonstration terms only; not legally approved production Terms.`,
    );
    await assertNoHorizontalOverflow(clientPage);

    const existingClient: SeededClientIdentity = {
      id: clientUser.id,
      email: clientEmail,
      verifiedEmailId: verifiedEmail.id,
    };
    const secondBusinessName =
      "Synthetic second studio " + randomUUID().slice(0, 8);
    const secondCustomerName =
      "Synthetic second customer " + randomUUID().slice(0, 8);
    const thirdBusinessName =
      "Synthetic third studio " + randomUUID().slice(0, 8);
    const thirdCustomerName =
      "Synthetic third customer " + randomUUID().slice(0, 8);
    const matchingBusinessName =
      "Synthetic matching studio " + randomUUID().slice(0, 8);
    const matchingCustomerName =
      "Synthetic matching customer " + randomUUID().slice(0, 8);
    await seedAcceptedRelationship(db, tracker, existingClient, {
      label: "second-relationship",
      businessName: secondBusinessName,
      customerName: secondCustomerName,
    });
    await seedAcceptedRelationship(db, tracker, existingClient, {
      label: "third-relationship",
      businessName: thirdBusinessName,
      customerName: thirdCustomerName,
    });
    const matchingBusiness = await seedOwnerAndBusiness(
      db,
      tracker,
      "matching-contact",
      matchingBusinessName,
    );
    await seedCustomerRecord(
      db,
      tracker,
      matchingBusiness.businessId,
      matchingCustomerName,
      clientEmail,
      customerPhone,
    );

    await clientPage.goto("/client/login");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    const returningEmailForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await returningEmailForm.getByLabel("Email address").fill(clientEmail);
    await resetClientChallengeRateLimits(db, clientEmail);
    const returningMailBaseline = baselineMailFiles();
    const returningChallengePromise = clientPage.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/client/returning-login/challenge" &&
        response.request().method() === "POST",
    );
    await returningEmailForm
      .getByRole("button", { name: "Send verification code", exact: true })
      .click();
    const returningChallengeResponse = await returningChallengePromise;
    expect(returningChallengeResponse.status()).toBe(200);
    const returningChallengePayload =
      (await returningChallengeResponse.json()) as Record<string, unknown>;
    expect(Object.keys(returningChallengePayload)).toEqual(["challengeId"]);
    expect(
      typeof returningChallengePayload.challengeId === "string" &&
        returningChallengePayload.challengeId.length > 0,
    ).toBe(true);
    const returningGenericStatus =
      "If this email has active client access, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, this email may not have active client access.";
    await expect(
      clientPage
        .getByRole("status")
        .filter({ hasText: "If this email has active client access" }),
    ).toHaveText(returningGenericStatus);
    const returningMail = await waitForNewMail(
      returningMailBaseline,
      clientEmail,
      CLIENT_VERIFICATION_SUBJECT,
    );
    expect(returningMail.text.includes(businessName)).toBe(false);
    expect(returningMail.text.includes(secondBusinessName)).toBe(false);
    expect(returningMail.text.includes(thirdBusinessName)).toBe(false);
    expect(returningMail.text.includes(token)).toBe(false);
    const returningOtp = sixDigitCode(returningMail.text);
    const returningChallengeRow = await db.clientChallenge.findFirstOrThrow({
      where: { email: clientEmail, purpose: "RETURNING_LOGIN" },
      orderBy: { createdAt: "desc" },
    });
    expect(returningChallengeRow.state).toBe("PENDING");
    expect(returningChallengeRow.invitationId).toBeNull();
    expect(returningChallengeRow.userId).toBe(clientUser.id);
    expect(returningChallengeRow.verifiedEmailId).toBe(verifiedEmail.id);
    expect(returningChallengeRow.attempts).toBe(0);
    expect(/^[0-9a-f]{64}$/.test(returningChallengeRow.codeHash)).toBe(true);
    expect(returningChallengeRow.codeHash === returningOtp).toBe(false);
    expect(
      returningChallengeRow.expiresAt.getTime() -
        returningChallengeRow.createdAt.getTime(),
    ).toBe(CLIENT_CHALLENGE_LIFETIME_MS);

    const returningCodeForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Sign in",
          exact: true,
        }),
      });
    await returningCodeForm.getByLabel("Six-digit code").fill(returningOtp);
    await returningCodeForm
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );

    const finalRelationshipsSection = clientPage.locator(
      'section[aria-labelledby="client-relationships-heading"]',
    );
    const finalRelationshipCards = finalRelationshipsSection.locator("li");
    await expect(finalRelationshipCards).toHaveCount(2);
    const expectedActiveRelationships =
      await db.clientRelationship.findMany({
        where: { userId: clientUser.id, state: "ACTIVE" },
        orderBy: { id: "asc" },
        select: {
          customer: { select: { fullName: true, business: { select: { name: true } } } },
        },
      });
    const expectedBusinessNames = expectedActiveRelationships.map(
      (row) => row.customer.business.name,
    );
    expect(expectedBusinessNames.length).toBe(2);
    await expect(finalRelationshipCards.locator("h3")).toHaveText(
      expectedBusinessNames,
    );
    await expect(clientPage.locator("main")).toContainText(secondBusinessName);
    await expect(clientPage.locator("main")).toContainText(secondCustomerName);
    await expect(clientPage.locator("main")).toContainText(thirdBusinessName);
    await expect(clientPage.locator("main")).toContainText(thirdCustomerName);
    await expect(clientPage.locator("main")).not.toContainText(businessName);
    await expect(clientPage.locator("main")).not.toContainText(customerName);
    await expect(clientPage.locator("main")).not.toContainText(matchingBusinessName);
    await expect(clientPage.locator("main")).not.toContainText(matchingCustomerName);

    const finalRelationshipsResponse = await clientPage.request.get(
      "/api/client/relationships",
    );
    expect(finalRelationshipsResponse.status()).toBe(200);
    const finalRelationshipsBody =
      (await finalRelationshipsResponse.json()) as {
        relationships: Array<{
          relationshipId: string;
          businessId: string;
          businessName: string;
          customerId: string;
          customerName: string;
        }>;
      };
    expect(
      finalRelationshipsBody.relationships.map(
        (relationship) => relationship.businessName,
      ),
    ).toEqual(expectedBusinessNames);
    expect(
      finalRelationshipsBody.relationships.some(
        (relationship) => relationship.businessId === matchingBusiness.businessId,
      ),
    ).toBe(false);
    const finalRelationshipsText = JSON.stringify(finalRelationshipsBody);
    expect(finalRelationshipsText.includes(matchingBusinessName)).toBe(false);
    expect(finalRelationshipsText.includes(matchingCustomerName)).toBe(false);

    expect(await db.user.count({ where: { email: clientEmail } })).toBe(1);
    expect(
      await db.clientTermsAcceptance.count({ where: { userId: clientUser.id } }),
    ).toBe(1);
    const allClientRelationships = await db.clientRelationship.findMany({
      where: { userId: clientUser.id },
    });
    expect(allClientRelationships.length).toBe(3);
    expect(
      allClientRelationships.filter((row) => row.state === "ACTIVE").length,
    ).toBe(2);
    expect(
      allClientRelationships.filter((row) => row.state === "REVOKED").length,
    ).toBe(1);
    const consumedReturningChallenge =
      await db.clientChallenge.findUniqueOrThrow({
        where: { id: returningChallengeRow.id },
      });
    expect(consumedReturningChallenge.state).toBe("CONSUMED");
    expect(Boolean(consumedReturningChallenge.consumedAt)).toBe(true);
    expect(
      consumedReturningChallenge.consumedAt!.getTime() >=
        consumedReturningChallenge.createdAt.getTime(),
    ).toBe(true);
    expect(
      consumedReturningChallenge.consumedAt!.getTime() <
        consumedReturningChallenge.expiresAt.getTime(),
    ).toBe(true);
    expect(
      await db.session.count({ where: { userId: clientUser.id } }),
    ).toBe(1);
    const finalSession = await db.session.findFirstOrThrow({
      where: { userId: clientUser.id },
      orderBy: { createdAt: "desc" },
    });
    expect(finalSession.capability).toBe("CLIENT");
    const finalCookie = await expectClientSessionCookie(clientContext);
    expect(finalCookie.value === finalSession.token).toBe(false);
    expect(
      await browserContainsSecret(clientPage, finalSession.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(
      await browserContainsSecret(clientPage, finalCookie.value, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(clientRequests.some((url) => url.includes(token))).toBe(false);
    await assertNoHorizontalOverflow(clientPage);
  } finally {
    await conflictPage.close().catch(() => undefined);
    await clientContext.close().catch(() => undefined);
    try {
      await cleanupSyntheticFixtures(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    try {
      await cleanupSyntheticRateLimits(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});

test("client terms gate protects pre-hydration forms and records acceptance after returning login", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const tracker = createFixtureTracker();
  const clientEmail = trackEmail(
    tracker,
    `client-terms-${randomUUID()}@example.invalid`,
  );
  const businessName = "Synthetic terms studio " + randomUUID().slice(0, 8);
  const customerName =
    "Synthetic terms customer " + randomUUID().slice(0, 8);

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const clientContext = await freshClientContext(browser);
  const clientPage = await clientContext.newPage();
  const clientRequests: string[] = [];
  clientPage.on("request", (request) => clientRequests.push(request.url()));
  const cdp = await clientContext.newCDPSession(clientPage);
  const setScripts = async (disabled: boolean) => {
    await cdp.send("Emulation.setScriptExecutionDisabled", {
      value: disabled,
    });
  };
  const termsRequestCount = () =>
    clientRequests.filter(
      (url) => new URL(url).pathname === "/api/client/terms",
    ).length;

  try {
    const seeded = await seedSeededClient(db, tracker, {
      label: "terms-client",
      email: clientEmail,
      businessName,
      customerName,
      acceptTerms: false,
    });
    const termsForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Accept and continue",
          exact: true,
        }),
      });
    const acceptTermsButton = termsForm.getByRole("button", {
      name: "Accept and continue",
      exact: true,
    });
    const termsCheckbox = termsForm.getByRole("checkbox");

    await clientPage.goto("/client/login");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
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
    const challengeMailBaseline = baselineMailFiles();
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
    const challengePayload = (await challengeResponse.json()) as Record<
      string,
      unknown
    >;
    expect(Object.keys(challengePayload)).toEqual(["challengeId"]);
    expect(
      typeof challengePayload.challengeId === "string" &&
        challengePayload.challengeId.length > 0,
    ).toBe(true);
    const genericLoginStatus =
      "If this email has active client access, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, this email may not have active client access.";
    await expect(
      clientPage
        .getByRole("status")
        .filter({ hasText: "If this email has active client access" }),
    ).toHaveText(genericLoginStatus);

    const challengeMail = await waitForNewMail(
      challengeMailBaseline,
      clientEmail,
      CLIENT_VERIFICATION_SUBJECT,
    );
    expect(challengeMail.text).toContain(
      "Your StitchTrack verification code is",
    );
    const otp = sixDigitCode(challengeMail.text);
    const challengeRow = await db.clientChallenge.findFirstOrThrow({
      where: { email: clientEmail, purpose: "RETURNING_LOGIN" },
      orderBy: { createdAt: "desc" },
    });
    expect(challengeRow.state).toBe("PENDING");
    expect(challengeRow.invitationId).toBeNull();
    expect(challengeRow.userId).toBe(seeded.client.id);
    expect(challengeRow.verifiedEmailId).toBe(seeded.client.verifiedEmailId);
    expect(/^[0-9a-f]{64}$/.test(challengeRow.codeHash)).toBe(true);
    expect(challengeRow.codeHash === otp).toBe(false);

    const loginCodeForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Sign in",
          exact: true,
        }),
      });
    await loginCodeForm.getByLabel("Six-digit code").fill(otp);
    await loginCodeForm
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Review the client terms",
    );

    const session = await db.session.findFirstOrThrow({
      where: { userId: seeded.client.id },
      orderBy: { createdAt: "desc" },
    });
    expect(session.capability).toBe("CLIENT");
    expect(
      await db.session.count({ where: { userId: seeded.client.id } }),
    ).toBe(1);
    const loginCookie = await expectClientSessionCookie(clientContext);
    expect(loginCookie.value === session.token).toBe(false);
    const consumedChallenge = await db.clientChallenge.findUniqueOrThrow({
      where: { id: challengeRow.id },
    });
    expect(consumedChallenge.state).toBe("CONSUMED");
    expect(Boolean(consumedChallenge.consumedAt)).toBe(true);

    await expect(
      clientPage.getByRole("heading", {
        level: 2,
        name: CLIENT_TERMS_TITLE,
        exact: true,
      }),
    ).toBeVisible();
    await expect(clientPage.locator("main")).toContainText(
      `Version ${CLIENT_TERMS_VERSION}. Demonstration terms only; not legally approved production Terms.`,
    );
    await expect(
      termsForm.getByText(
        `I have read and accept the ${CLIENT_TERMS_TITLE}, version ${CLIENT_TERMS_VERSION}.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(termsForm).toHaveAttribute("method", "post");
    await expect(acceptTermsButton).toBeDisabled();
    await expect(termsForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(clientPage.locator("main")).not.toContainText(businessName);
    await expect(clientPage.locator("main")).not.toContainText(customerName);
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);
    const userBeforeAcceptance = await db.user.findUniqueOrThrow({
      where: { id: seeded.client.id },
    });
    expect(userBeforeAcceptance.termsVersion).toBeNull();
    expect(userBeforeAcceptance.termsAcceptedAt).toBeNull();
    expect(
      await browserContainsSecret(clientPage, session.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(
      await browserContainsSecret(clientPage, loginCookie.value, {
        includeUrl: true,
      }),
    ).toBe(false);
    await assertNoHorizontalOverflow(clientPage);
    expect(termsRequestCount()).toBe(0);

    // Script execution disabled: the server-rendered form must stay inert.
    clientRequests.length = 0;
    await setScripts(true);
    await clientPage.reload();
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Review the client terms",
    );
    await expect(termsForm).toBeVisible();
    await expect(termsForm).toHaveAttribute("method", "post");
    await expect(acceptTermsButton).toBeDisabled();
    await termsCheckbox.check();
    await expect(acceptTermsButton).toBeDisabled();
    await markDocument(clientPage);
    await termsCheckbox.press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(termsRequestCount()).toBe(0);
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);

    const disabledTermsPost = await nativeSubmit(clientPage, termsForm);
    expect(disabledTermsPost.method()).toBe("POST");
    expect(new URL(disabledTermsPost.url()).pathname).toBe("/client");
    expect(new URL(disabledTermsPost.url()).search).toBe("");
    expect(clientPage.url().includes(businessName)).toBe(false);
    expect(clientPage.url().includes(customerName)).toBe(false);
    const disabledTermsContent = await clientPage.content();
    expect(disabledTermsContent.includes(businessName)).toBe(false);
    expect(disabledTermsContent.includes(customerName)).toBe(false);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Review the client terms",
    );
    expect(termsRequestCount()).toBe(0);
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);

    // External scripts blocked: server-rendered form still cannot submit.
    await setScripts(false);
    await clientPage.route("**/*", blockScriptsRoute);
    clientRequests.length = 0;
    await clientPage.reload();
    await expect(termsForm).toBeVisible();
    await expect(termsForm).toHaveAttribute("method", "post");
    await expect(termsForm).toHaveAttribute("aria-busy", "true");
    await expect(acceptTermsButton).toBeDisabled();
    await termsCheckbox.check();
    await expect(acceptTermsButton).toBeDisabled();
    await markDocument(clientPage);
    await termsCheckbox.press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(termsRequestCount()).toBe(0);
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);

    const blockedTermsPost = await nativeSubmit(clientPage, termsForm);
    expect(blockedTermsPost.method()).toBe("POST");
    expect(new URL(blockedTermsPost.url()).pathname).toBe("/client");
    expect(new URL(blockedTermsPost.url()).search).toBe("");
    expect(clientPage.url().includes(businessName)).toBe(false);
    const blockedTermsContent = await clientPage.content();
    expect(blockedTermsContent.includes(businessName)).toBe(false);
    expect(blockedTermsContent.includes(customerName)).toBe(false);
    expect(termsRequestCount()).toBe(0);
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);
    await clientPage.unroute("**/*", blockScriptsRoute);

    // Delayed scripts: form stays inert until hydration completes.
    clientRequests.length = 0;
    const delayedTerms = await holdScripts(clientPage);
    await clientPage.reload({ waitUntil: "commit" });
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Review the client terms",
      { timeout: 30_000 },
    );
    await expect(termsForm).toBeVisible({ timeout: 30_000 });
    await expect(termsForm).toHaveAttribute("method", "post");
    await expect(termsForm).toHaveAttribute("aria-busy", "true");
    await expect(acceptTermsButton).toBeDisabled();
    await markDocument(clientPage);
    await termsCheckbox.press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(termsRequestCount()).toBe(0);
    await delayedTerms.release();
    await expect(termsForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(termsCheckbox).not.toBeChecked();
    await termsCheckbox.check();
    await expect(acceptTermsButton).toBeEnabled({ timeout: 30_000 });
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(0);

    clientRequests.length = 0;
    let resolveTermsResponse!: (response: {
      status: number;
      body: string;
    }) => void;
    const termsResponsePromise = new Promise<{
      status: number;
      body: string;
    }>((resolve) => {
      resolveTermsResponse = resolve;
    });
    const termsRoutePattern = "**/api/client/terms";
    const interceptTermsAcceptance = async (route: Route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      // Capture the body before fulfilling the intercepted response so the
      // application's subsequent hard navigation cannot discard it.
      const response = await route.fetch();
      const body = await response.text();
      resolveTermsResponse({ status: response.status(), body });
      await route.fulfill({ response, body });
    };
    await clientPage.route(termsRoutePattern, interceptTermsAcceptance);
    let termsResponse: { status: number; body: string };
    try {
      await acceptTermsButton.click();
      termsResponse = await termsResponsePromise;
      expect(termsResponse.status).toBe(200);
      await expect(clientPage).toHaveURL(/\/client$/);
      await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
        "Your client access",
      );
    } finally {
      await clientPage.unroute(termsRoutePattern, interceptTermsAcceptance);
    }
    const termsPayload = JSON.parse(termsResponse.body) as {
      termsVersion?: unknown;
      acceptedAt?: unknown;
    };
    expect(Object.keys(termsPayload).sort()).toEqual([
      "acceptedAt",
      "termsVersion",
    ]);
    expect(termsPayload.termsVersion).toBe(CLIENT_TERMS_VERSION);
    expect(typeof termsPayload.acceptedAt).toBe("string");

    await expect(clientPage.locator("main")).toContainText(`Signed in as ${clientEmail}.`);
    const relationshipsSection = clientPage.locator(
      'section[aria-labelledby="client-relationships-heading"]',
    );
    const relationshipCards = relationshipsSection.locator("li");
    await expect(relationshipCards).toHaveCount(1);
    await expect(
      relationshipCards.getByRole("heading", { level: 3 }),
    ).toHaveText(businessName);
    await expect(relationshipCards).toContainText(
      `Customer record: ${customerName}`,
    );
    await expect(
      clientPage.getByText(
        `Client terms version ${CLIENT_TERMS_VERSION} accepted.`,
        { exact: true },
      ),
    ).toBeVisible();
    await assertNoHorizontalOverflow(clientPage);

    const relationshipsResponse = await clientPage.request.get(
      "/api/client/relationships",
    );
    expect(relationshipsResponse.status()).toBe(200);
    const relationshipsBody = (await relationshipsResponse.json()) as {
      relationships: Array<{
        relationshipId: string;
        businessName: string;
        customerName: string;
      }>;
    };
    expect(relationshipsBody.relationships.length).toBe(1);
    expect(relationshipsBody.relationships[0].relationshipId).toBe(
      seeded.relationshipId,
    );
    expect(relationshipsBody.relationships[0].businessName).toBe(
      businessName,
    );
    expect(relationshipsBody.relationships[0].customerName).toBe(
      customerName,
    );

    const termsRow = await db.clientTermsAcceptance.findFirstOrThrow({
      where: {
        userId: seeded.client.id,
        termsVersion: CLIENT_TERMS_VERSION,
      },
    });
    expect(termsRow.acceptedAt.getTime()).toBeGreaterThanOrEqual(
      seeded.authorizedAt.getTime(),
    );
    expect(termsPayload.acceptedAt).toBe(termsRow.acceptedAt.toISOString());
    expect(
      await db.clientTermsAcceptance.count({
        where: { userId: seeded.client.id },
      }),
    ).toBe(1);
    const userAfterAcceptance = await db.user.findUniqueOrThrow({
      where: { id: seeded.client.id },
    });
    expect(userAfterAcceptance.termsVersion).toBeNull();
    expect(userAfterAcceptance.termsAcceptedAt).toBeNull();
    const sessionsAfterAcceptance = await db.session.findMany({
      where: { userId: seeded.client.id },
    });
    expect(sessionsAfterAcceptance.length).toBe(1);
    expect(sessionsAfterAcceptance[0].id).toBe(session.id);
    expect(sessionsAfterAcceptance[0].token).toBe(session.token);
    const portalCookie = await expectClientSessionCookie(clientContext);
    expect(portalCookie.value === session.token).toBe(false);
    expect(
      await browserContainsSecret(clientPage, session.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(
      await browserContainsSecret(clientPage, portalCookie.value, {
        includeUrl: true,
      }),
    ).toBe(false);
  } finally {
    await clientContext.close().catch(() => undefined);
    try {
      await cleanupSyntheticFixtures(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    try {
      await cleanupSyntheticRateLimits(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});

test("client invitation and login pre-hydration forms remain inert and never expose invitation tokens", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const tracker = createFixtureTracker();
  const clientEmail = trackEmail(
    tracker,
    `client-pending-${randomUUID()}@example.invalid`,
  );
  const businessName = "Synthetic pending studio " + randomUUID().slice(0, 8);
  const customerName =
    "Synthetic pending customer " + randomUUID().slice(0, 8);

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const clientContext = await freshClientContext(browser);
  const clientPage = await clientContext.newPage();
  const requests: Array<{
    url: string;
    method: string;
    postData: string | null;
  }> = [];
  clientPage.on("request", (request) => {
    requests.push({
      url: request.url(),
      method: request.method(),
      postData: request.postData(),
    });
  });
  const cdp = await clientContext.newCDPSession(clientPage);
  const setScripts = async (disabled: boolean) => {
    await cdp.send("Emulation.setScriptExecutionDisabled", {
      value: disabled,
    });
  };
  const apiClientRequests = () =>
    requests.filter((entry) =>
      new URL(entry.url).pathname.startsWith("/api/client/"),
    );

  try {
    const pending = await seedPendingInvitation(db, tracker, {
      label: "pending-invite",
      email: clientEmail,
      businessName,
      customerName,
    });
    const expectPendingInvitation = async () => {
      const row = await db.clientInvitation.findUniqueOrThrow({
        where: { id: pending.id },
      });
      expect(row.state).toBe("PENDING");
      expect(row.acceptedAt).toBeNull();
      expect(row.acceptedByUserId).toBeNull();
      expect(row.acceptedEmailId).toBeNull();
      expect(row.tokenHash).toBe(pending.tokenHash);
      expect(
        await db.clientChallenge.count({
          where: { invitationId: pending.id },
        }),
      ).toBe(0);
      expect(
        await db.clientRelationship.count({
          where: { businessId: pending.businessId },
        }),
      ).toBe(0);
      expect(await db.user.count({ where: { email: clientEmail } })).toBe(0);
      expect(Boolean(await sessionCookie(clientContext))).toBe(false);
    };

    // Script execution disabled: invitation shows only the loading state.
    await setScripts(true);
    requests.length = 0;
    const loadingResponse = await clientPage.goto(pending.link);
    expect(loadingResponse?.status()).toBe(200);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Checking your invitation link",
    );
    await expect(clientPage.getByRole("status")).toHaveText(
      "Checking your invitation link...",
    );
    expect(await clientPage.locator("form").count()).toBe(0);
    expect(await clientPage.locator("input").count()).toBe(0);
    await expect(
      clientPage.getByRole("heading", { name: "Accept your invitation." }),
    ).toHaveCount(0);
    const loadingHtml = await clientPage.content();
    const loadingHtmlResponse = await loadingResponse!.text();
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(loadingHtml.includes(secret)).toBe(false);
      expect(loadingHtmlResponse.includes(secret)).toBe(false);
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: false,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);
    await expectPendingInvitation();

    // Enabling scripts and reloading parses the fragment and removes it.
    await setScripts(false);
    await clientPage.reload();
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Accept your invitation.",
    );
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    const inviteForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(inviteForm).toHaveCount(1);
    await expect(inviteForm).toHaveAttribute("method", "post");
    await expect(
      inviteForm.getByRole("button", {
        name: "Send verification code",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 30_000 });
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: true,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);
    await expectPendingInvitation();
    await assertNoHorizontalOverflow(clientPage);

    // Script execution disabled: the login form must stay inert.
    await setScripts(true);
    requests.length = 0;
    await clientPage.goto("/client/login");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    const loginForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(loginForm).toBeVisible();
    await expect(loginForm).toHaveAttribute("method", "post");
    const loginSend = loginForm.getByRole("button", {
      name: "Send verification code",
      exact: true,
    });
    await expect(loginSend).toBeDisabled();
    const disabledMarker = `disabled-login-${randomUUID().slice(0, 8)}@example.invalid`;
    await loginForm.getByLabel("Email address").fill(disabledMarker);
    await markDocument(clientPage);
    await loginForm.getByLabel("Email address").press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client\/login$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(apiClientRequests().length).toBe(0);
    expect(
      await db.clientChallenge.count({ where: { email: disabledMarker } }),
    ).toBe(0);
    expect(await db.user.count({ where: { email: disabledMarker } })).toBe(0);

    const disabledLoginPost = await nativeSubmit(clientPage, loginForm);
    expect(disabledLoginPost.method()).toBe("POST");
    expect(new URL(disabledLoginPost.url()).pathname).toBe("/client/login");
    expect(new URL(disabledLoginPost.url()).search).toBe("");
    expect(clientPage.url().includes(disabledMarker)).toBe(false);
    expect((await clientPage.content()).includes(disabledMarker)).toBe(false);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    expect(apiClientRequests().length).toBe(0);
    expect(
      await db.clientChallenge.count({ where: { email: disabledMarker } }),
    ).toBe(0);
    expect(await db.user.count({ where: { email: disabledMarker } })).toBe(0);
    expect(Boolean(await sessionCookie(clientContext))).toBe(false);

    // External scripts blocked: server-rendered login form stays inert.
    await setScripts(false);
    await clientPage.route("**/*", blockScriptsRoute);
    requests.length = 0;
    await clientPage.goto("/client/login");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    const blockedLoginForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(blockedLoginForm).toBeVisible();
    await expect(blockedLoginForm).toHaveAttribute("method", "post");
    await expect(blockedLoginForm).toHaveAttribute("aria-busy", "true");
    const blockedLoginSend = blockedLoginForm.getByRole("button", {
      name: "Send verification code",
      exact: true,
    });
    await expect(blockedLoginSend).toBeDisabled();
    const blockedMarker = `blocked-login-${randomUUID().slice(0, 8)}@example.invalid`;
    await blockedLoginForm.getByLabel("Email address").fill(blockedMarker);
    await markDocument(clientPage);
    await blockedLoginForm.getByLabel("Email address").press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client\/login$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(apiClientRequests().length).toBe(0);
    expect(
      await db.clientChallenge.count({ where: { email: blockedMarker } }),
    ).toBe(0);

    const blockedLoginPost = await nativeSubmit(
      clientPage,
      blockedLoginForm,
    );
    expect(blockedLoginPost.method()).toBe("POST");
    expect(new URL(blockedLoginPost.url()).pathname).toBe("/client/login");
    expect(new URL(blockedLoginPost.url()).search).toBe("");
    expect(clientPage.url().includes(blockedMarker)).toBe(false);
    expect((await clientPage.content()).includes(blockedMarker)).toBe(false);
    expect(apiClientRequests().length).toBe(0);
    expect(
      await db.clientChallenge.count({ where: { email: blockedMarker } }),
    ).toBe(0);
    expect(await db.user.count({ where: { email: blockedMarker } })).toBe(0);
    expect(Boolean(await sessionCookie(clientContext))).toBe(false);

    // External scripts blocked: invitation shows only loading, no form or API.
    requests.length = 0;
    await clientPage.goto(pending.link);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Checking your invitation link",
    );
    await expect(clientPage.getByRole("status")).toHaveText(
      "Checking your invitation link...",
    );
    expect(await clientPage.locator("form").count()).toBe(0);
    expect(await clientPage.locator("input").count()).toBe(0);
    const blockedInviteHtml = await clientPage.content();
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(blockedInviteHtml.includes(secret)).toBe(false);
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: false,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);
    await expectPendingInvitation();
    await clientPage.unroute("**/*", blockScriptsRoute);

    // Delayed scripts: invitation shows loading until scripts are released.
    await clientPage.goto("/client/login");
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
    );
    requests.length = 0;
    const delayedInvite = await holdScripts(clientPage);
    await clientPage.goto(pending.link, { waitUntil: "commit" });
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Checking your invitation link",
      { timeout: 30_000 },
    );
    await expect(clientPage.getByRole("status")).toHaveText(
      "Checking your invitation link...",
    );
    expect(await clientPage.locator("form").count()).toBe(0);
    expect(await clientPage.locator("input").count()).toBe(0);
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: false,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);
    await delayedInvite.release();

    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Accept your invitation.",
      { timeout: 30_000 },
    );
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    const hydratedInviteForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(hydratedInviteForm).toHaveCount(1);
    await expect(hydratedInviteForm).toHaveAttribute("method", "post");
    await expect(
      hydratedInviteForm.getByRole("button", {
        name: "Send verification code",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 30_000 });
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: true,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);

    // Native POST of the hydrated form must not include the token or mutate.
    await hydratedInviteForm.getByLabel("Email address").fill(clientEmail);
    requests.length = 0;
    const hydratedInvitePost = await nativeSubmit(
      clientPage,
      hydratedInviteForm,
    );
    expect(hydratedInvitePost.method()).toBe("POST");
    const invitePostUrl = new URL(hydratedInvitePost.url());
    expect(invitePostUrl.pathname).toBe("/client/invite");
    expect(invitePostUrl.search).toBe("");
    const invitePostBody = hydratedInvitePost.postData() ?? "";
    expect(invitePostBody.includes(pending.token)).toBe(false);
    expect(invitePostBody.includes(pending.tokenHash)).toBe(false);
    expect(new URLSearchParams(invitePostBody).has("token")).toBe(false);
    expect(clientPage.url().includes(pending.token)).toBe(false);
    expect(clientPage.url().includes(pending.tokenHash)).toBe(false);
    const invitePostPageUrl = new URL(clientPage.url());
    expect(invitePostPageUrl.pathname).toBe("/client/invite");
    expect(invitePostPageUrl.search).toBe("");
    expect(invitePostPageUrl.hash).toBe("");
    const invitePostHtml = await clientPage.content();
    expect(invitePostHtml.includes(pending.token)).toBe(false);
    expect(invitePostHtml.includes(pending.tokenHash)).toBe(false);
    expect(invitePostHtml.includes(clientEmail)).toBe(false);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Open your invitation link",
    );
    expect(await clientPage.locator("form").count()).toBe(0);
    expect(apiClientRequests().length).toBe(0);
    await expectPendingInvitation();

    // Reopening the original link still works after the native POST.
    requests.length = 0;
    await clientPage.goto(pending.link);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Accept your invitation.",
    );
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    const reopenedInviteForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(reopenedInviteForm).toHaveCount(1);
    await expect(reopenedInviteForm).toHaveAttribute("method", "post");
    await expect(
      reopenedInviteForm.getByRole("button", {
        name: "Send verification code",
        exact: true,
      }),
    ).toBeEnabled({ timeout: 30_000 });
    await expect(reopenedInviteForm.getByLabel("Email address")).toHaveValue(
      "",
    );
    for (const secret of [pending.token, pending.tokenHash]) {
      expect(
        await browserContainsSecret(clientPage, secret, {
          includeUrl: true,
        }),
      ).toBe(false);
    }
    expect(apiClientRequests().length).toBe(0);
    await expectPendingInvitation();

    // Delayed scripts: login form stays inert, then hydrates on release.
    requests.length = 0;
    const delayedLogin = await holdScripts(clientPage);
    await clientPage.goto("/client/login", { waitUntil: "commit" });
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Welcome back.",
      { timeout: 30_000 },
    );
    const delayedLoginForm = clientPage
      .locator("form")
      .filter({
        has: clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      });
    await expect(delayedLoginForm).toBeVisible({ timeout: 30_000 });
    await expect(delayedLoginForm).toHaveAttribute("method", "post");
    await expect(delayedLoginForm).toHaveAttribute("aria-busy", "true");
    const delayedLoginSend = delayedLoginForm.getByRole("button", {
      name: "Send verification code",
      exact: true,
    });
    await expect(delayedLoginSend).toBeDisabled();
    const delayedMarker = `delayed-login-${randomUUID().slice(0, 8)}@example.invalid`;
    await delayedLoginForm.getByLabel("Email address").fill(delayedMarker);
    await markDocument(clientPage);
    await delayedLoginForm.getByLabel("Email address").press("Enter");
    await clientPage.waitForTimeout(250);
    await expectSameDocument(clientPage);
    await expect(clientPage).toHaveURL(/\/client\/login$/);
    expect(new URL(clientPage.url()).search).toBe("");
    expect(apiClientRequests().length).toBe(0);
    expect(
      await db.clientChallenge.count({ where: { email: delayedMarker } }),
    ).toBe(0);
    expect(await db.user.count({ where: { email: delayedMarker } })).toBe(0);
    await delayedLogin.release();
    await expect(delayedLoginForm).toHaveAttribute("aria-busy", "false", {
      timeout: 30_000,
    });
    await expect(delayedLoginSend).toBeEnabled({ timeout: 30_000 });
  } finally {
    await clientContext.close().catch(() => undefined);
    try {
      await cleanupSyntheticFixtures(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    try {
      await cleanupSyntheticRateLimits(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});

test("an authenticated client accepts additional same-email invitations without signing out and is refused for a different email", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const tracker = createFixtureTracker();
  const clientEmail = trackEmail(
    tracker,
    `client-additional-${randomUUID()}@example.invalid`,
  );
  const firstBusinessName =
    "Synthetic existing studio " + randomUUID().slice(0, 8);
  const firstCustomerName =
    "Synthetic existing customer " + randomUUID().slice(0, 8);
  const secondBusinessName =
    "Synthetic additional studio " + randomUUID().slice(0, 8);
  const secondCustomerName =
    "Synthetic additional customer " + randomUUID().slice(0, 8);
  const thirdBusinessName =
    "Synthetic reinstated studio " + randomUUID().slice(0, 8);
  const thirdCustomerName =
    "Synthetic reinstated customer " + randomUUID().slice(0, 8);
  const otherEmail = trackEmail(
    tracker,
    `client-additional-other-${randomUUID()}@example.invalid`,
  );
  const otherBusinessName =
    "Synthetic other studio " + randomUUID().slice(0, 8);
  const otherCustomerName =
    "Synthetic other customer " + randomUUID().slice(0, 8);
  const genericInvitationStatus =
    "If this invitation matches this email, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, the invitation may have expired or been replaced; ask the business to reissue it and reopen the new link from your email.";

  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = env.STITCHTRACK_E2E_DEVELOPMENT_URL;
  const db = await openApprovedAuthDatabase(target);
  process.env.DATABASE_URL = previous;

  const clientContext = await freshClientContext(browser);
  const clientPage = await clientContext.newPage();
  const clientRequests: string[] = [];
  clientPage.on("request", (request) => clientRequests.push(request.url()));
  const challengeRequests = () =>
    clientRequests.filter(
      (url) =>
        new URL(url).pathname === "/api/client/invitations/challenge",
    );

  try {
    const existing = await seedSeededClient(db, tracker, {
      label: "additional-existing",
      email: clientEmail,
      businessName: firstBusinessName,
      customerName: firstCustomerName,
      acceptTerms: true,
    });
    const second = await seedPendingInvitation(db, tracker, {
      label: "additional-second",
      email: clientEmail,
      businessName: secondBusinessName,
      customerName: secondCustomerName,
    });
    const third = await seedPendingInvitation(db, tracker, {
      label: "additional-third",
      email: clientEmail,
      businessName: thirdBusinessName,
      customerName: thirdCustomerName,
    });
    const other = await seedPendingInvitation(db, tracker, {
      label: "additional-other",
      email: otherEmail,
      businessName: otherBusinessName,
      customerName: otherCustomerName,
    });

    const relationshipsSection = clientPage.locator(
      'section[aria-labelledby="client-relationships-heading"]',
    );
    const relationshipCards = relationshipsSection.locator("li");
    const emailFormFor = (buttonName: string) =>
      clientPage.locator("form").filter({
        has: clientPage.getByRole("button", {
          name: buttonName,
          exact: true,
        }),
      });
    const requestCode = async (
      form: Locator,
      email: string,
      path: string,
    ) => {
      await resetClientChallengeRateLimits(db, email);
      const baseline = baselineMailFiles();
      const responsePromise = clientPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path &&
          response.request().method() === "POST",
      );
      await form
        .getByRole("button", {
          name: "Send verification code",
          exact: true,
        })
        .click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      const payload = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(payload)).toEqual(["challengeId"]);
      const mail = await waitForNewMail(
        baseline,
        email,
        CLIENT_VERIFICATION_SUBJECT,
      );
      return sixDigitCode(mail.text);
    };
    const expectInviteReady = async (link: string, token: string) => {
      await clientPage.goto(link);
      await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
        "Accept your invitation.",
      );
      await expect
        .poll(() =>
          clientPage.evaluate(
            () => window.location.hash === "" && window.location.search === "",
          ),
        )
        .toBe(true);
      expect(
        await browserContainsSecret(clientPage, token, { includeUrl: true }),
      ).toBe(false);
      expect(await clientPage.locator("form").count()).toBe(1);
      await expect(
        clientPage.getByRole("button", {
          name: "Send verification code",
          exact: true,
        }),
      ).toBeEnabled({ timeout: 30_000 });
    };

    await clientPage.goto("/client/login");
    const loginEmailForm = emailFormFor("Send verification code");
    await expect(loginEmailForm).toHaveAttribute("method", "post");
    await loginEmailForm.getByLabel("Email address").fill(clientEmail);
    const loginOtp = await requestCode(
      loginEmailForm,
      clientEmail,
      "/api/client/returning-login/challenge",
    );
    const loginCodeForm = clientPage.locator("form").filter({
      has: clientPage.getByRole("button", { name: "Sign in", exact: true }),
    });
    await loginCodeForm.getByLabel("Six-digit code").fill(loginOtp);
    await loginCodeForm
      .getByRole("button", { name: "Sign in", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );
    await expect(relationshipCards).toHaveCount(1);
    await expect(relationshipsSection).toContainText(firstBusinessName);
    const initialCookie = await expectClientSessionCookie(clientContext);

    clientRequests.length = 0;
    await expectInviteReady(second.link, second.token);
    const secondInviteForm = emailFormFor("Send verification code");
    await secondInviteForm.getByLabel("Email address").fill(clientEmail);
    const secondOtp = await requestCode(
      secondInviteForm,
      clientEmail,
      "/api/client/invitations/challenge",
    );
    await expect(
      clientPage
        .getByRole("status")
        .filter({ hasText: "If this invitation matches this email" }),
    ).toHaveText(genericInvitationStatus);
    const secondCodeForm = clientPage.locator("form").filter({
      has: clientPage.getByRole("button", {
        name: "Accept invitation",
        exact: true,
      }),
    });
    await expect(
      secondCodeForm.getByRole("heading", {
        name: CLIENT_TERMS_TITLE,
        exact: true,
      }),
    ).toBeVisible();
    await secondCodeForm.getByLabel("Six-digit code").fill(secondOtp);
    await secondCodeForm.getByRole("checkbox").check();
    await secondCodeForm
      .getByRole("button", { name: "Accept invitation", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );
    await expect(relationshipCards).toHaveCount(2);
    await expect(relationshipsSection).toContainText(firstBusinessName);
    await expect(relationshipsSection).toContainText(secondBusinessName);
    await expect(relationshipsSection).not.toContainText(thirdBusinessName);
    await expect(relationshipsSection).not.toContainText(otherBusinessName);
    expect(
      await browserContainsSecret(clientPage, second.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(clientRequests.some((url) => url.includes(second.token))).toBe(false);
    const secondCookie = await expectClientSessionCookie(clientContext);
    expect(secondCookie.value).not.toBe(initialCookie.value);

    const clientUser = await db.user.findUniqueOrThrow({
      where: { email: clientEmail },
    });
    expect(await db.user.count({ where: { email: clientEmail } })).toBe(1);
    expect(
      await db.verifiedEmail.count({
        where: { userId: clientUser.id, email: clientEmail },
      }),
    ).toBe(1);
    expect(
      await db.clientTermsAcceptance.count({ where: { userId: clientUser.id } }),
    ).toBe(1);
    const activeAfterSecond = await db.clientRelationship.findMany({
      where: { userId: clientUser.id, state: "ACTIVE" },
    });
    expect(activeAfterSecond.length).toBe(2);
    const secondRelationship = await db.clientRelationship.findFirstOrThrow({
      where: { userId: clientUser.id, invitationId: second.id },
    });
    expect(secondRelationship.businessId).toBe(second.businessId);
    expect(secondRelationship.email).toBe(clientEmail);
    const preservedRelationship = await db.clientRelationship.findUniqueOrThrow(
      { where: { id: existing.relationshipId } },
    );
    expect(preservedRelationship.state).toBe("ACTIVE");
    expect(
      (await db.clientInvitation.findUniqueOrThrow({ where: { id: second.id } }))
        .state,
    ).toBe("ACCEPTED");

    clientRequests.length = 0;
    await clientPage.goto(other.link);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Accept your invitation.",
    );
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    expect(
      await browserContainsSecret(clientPage, other.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    const mismatchForm = emailFormFor("Send verification code");
    await mismatchForm.getByLabel("Email address").fill(other.email);
    await mismatchForm
      .getByRole("button", { name: "Send verification code", exact: true })
      .click();
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Sign out to continue",
    );
    await expect(clientPage.locator("main")).toContainText(
      `You are signed in as ${clientEmail} with a client account.`,
    );
    await expect(clientPage.locator("main")).toContainText(
      "Sign out before opening a client invitation. For your security, the invitation link is not stored after sign out; reopen the link from your email afterward.",
    );
    await expect(
      clientPage.getByRole("link", { name: "Return to your client portal" }),
    ).toBeVisible();
    await expect
      .poll(() =>
        clientPage.evaluate(
          () => window.location.hash === "" && window.location.search === "",
        ),
      )
      .toBe(true);
    expect(await clientPage.locator("form").count()).toBe(0);
    expect(challengeRequests().length).toBe(0);
    expect(
      await browserContainsSecret(clientPage, other.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    const cookieDuringConflict = await sessionCookie(clientContext);
    expect(cookieDuringConflict?.value).toBe(secondCookie.value);
    expect(
      (await db.clientInvitation.findUniqueOrThrow({ where: { id: other.id } }))
        .state,
    ).toBe("PENDING");
    expect(await db.clientChallenge.count({ where: { email: other.email } })).toBe(
      0,
    );
    expect(await db.user.count({ where: { email: other.email } })).toBe(0);
    expect(
      await db.clientRelationship.count({ where: { email: other.email } }),
    ).toBe(0);

    await clientPage
      .getByRole("link", { name: "Return to your client portal" })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );
    await expect(relationshipCards).toHaveCount(2);
    expect((await expectClientSessionCookie(clientContext)).value).toBe(
      secondCookie.value,
    );

    await db.clientRelationship.updateMany({
      where: { userId: clientUser.id, state: "ACTIVE" },
      data: { state: "REVOKED", revokedAt: new Date() },
    });
    await clientPage.reload();
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "No client access",
    );
    expect((await sessionCookie(clientContext))?.value).toBe(secondCookie.value);

    clientRequests.length = 0;
    await expectInviteReady(third.link, third.token);
    const thirdInviteForm = emailFormFor("Send verification code");
    await thirdInviteForm.getByLabel("Email address").fill(clientEmail);
    const thirdOtp = await requestCode(
      thirdInviteForm,
      clientEmail,
      "/api/client/invitations/challenge",
    );
    const thirdCodeForm = clientPage.locator("form").filter({
      has: clientPage.getByRole("button", {
        name: "Accept invitation",
        exact: true,
      }),
    });
    await thirdCodeForm.getByLabel("Six-digit code").fill(thirdOtp);
    await thirdCodeForm.getByRole("checkbox").check();
    await thirdCodeForm
      .getByRole("button", { name: "Accept invitation", exact: true })
      .click();
    await expect(clientPage).toHaveURL(/\/client$/);
    await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText(
      "Your client access",
    );
    await expect(relationshipCards).toHaveCount(1);
    await expect(relationshipsSection).toContainText(thirdBusinessName);
    await expect(relationshipsSection).toContainText(thirdCustomerName);
    await expect(relationshipsSection).not.toContainText(firstBusinessName);
    await expect(relationshipsSection).not.toContainText(secondBusinessName);
    expect(
      await browserContainsSecret(clientPage, third.token, {
        includeUrl: true,
      }),
    ).toBe(false);
    expect(clientRequests.some((url) => url.includes(third.token))).toBe(false);
    await expectClientSessionCookie(clientContext);

    const finalUser = await db.user.findUniqueOrThrow({
      where: { email: clientEmail },
    });
    expect(finalUser.id).toBe(clientUser.id);
    expect(await db.user.count({ where: { email: clientEmail } })).toBe(1);
    expect(
      await db.verifiedEmail.count({
        where: { userId: clientUser.id, email: clientEmail },
      }),
    ).toBe(1);
    expect(
      await db.clientTermsAcceptance.count({ where: { userId: clientUser.id } }),
    ).toBe(1);
    const finalRelationships = await db.clientRelationship.findMany({
      where: { userId: clientUser.id },
    });
    expect(finalRelationships.length).toBe(3);
    expect(
      finalRelationships.filter((row) => row.state === "REVOKED").length,
    ).toBe(2);
    const finalActive = finalRelationships.filter(
      (row) => row.state === "ACTIVE",
    );
    expect(finalActive.length).toBe(1);
    expect(finalActive[0].invitationId).toBe(third.id);
    expect(finalActive[0].businessId).toBe(third.businessId);
    expect(
      (await db.clientInvitation.findUniqueOrThrow({ where: { id: third.id } }))
        .state,
    ).toBe("ACCEPTED");
    expect(
      (await db.clientInvitation.findUniqueOrThrow({ where: { id: other.id } }))
        .state,
    ).toBe("PENDING");
    expect(await db.clientChallenge.count({ where: { email: other.email } })).toBe(
      0,
    );
    expect(await db.session.count({ where: { userId: clientUser.id } })).toBe(3);
    const sessionRows = await db.session.findMany({
      where: { userId: clientUser.id },
    });
    expect(sessionRows.every((row) => row.capability === "CLIENT")).toBe(true);
    await assertNoHorizontalOverflow(clientPage);
  } finally {
    await clientContext.close().catch(() => undefined);
    try {
      await cleanupSyntheticFixtures(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    try {
      await cleanupSyntheticRateLimits(db, tracker);
    } catch {
      /* Synthetic cleanup is reported by the guarded runner if it cannot complete. */
    }
    await db.$disconnect();
  }
});
