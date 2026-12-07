import { expect, test, type Locator, type Page } from "@playwright/test";

// Synthetic values only: these tests must never use real credentials or personal data.
const SYNTHETIC = {
  name: "Synthetic Form Tailor",
  email: "synthetic-forms@example.invalid",
  password: "Synthetic-forms-password-123",
  otp: "001234",
};
const SECRETS = [SYNTHETIC.name, SYNTHETIC.email, SYNTHETIC.password, SYNTHETIC.otp];

// Diagnostics from this file must not contain submitted values, so traces and screenshots are off.
test.use({ trace: "off", screenshot: "off" });

async function markDocument(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __sensitiveFormMarker?: string }).__sensitiveFormMarker = "present";
  });
}

async function expectSameDocument(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { __sensitiveFormMarker?: string }).__sensitiveFormMarker)).toBe("present");
}

function expectCleanUrl(page: Page) {
  const url = new URL(page.url());
  expect(url.search.length, "form submission exposed a query string").toBe(0);
  for (const secret of SECRETS) expect(page.url().includes(secret), "sensitive value appeared in the page URL").toBe(false);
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

test.describe("with JavaScript disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("auth forms declare POST and cannot submit before a handler exists", async ({ page }) => {
    const authRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/auth/")) authRequests.push(request.url());
    });

    for (const view of ["login", "signup", "verify-email", "forgot-password"]) {
      await page.goto("/auth/" + view);
      const forms = await page.$$eval("form", (nodes) => nodes.map((form) => ({
        method: form.getAttribute("method"),
        buttonsDisabled: Array.from(form.querySelectorAll("button")).map((button) => (button as HTMLButtonElement).disabled),
      })));
      expect(forms.length, view + " should render a form").toBeGreaterThan(0);
      for (const form of forms) {
        expect(form.method, view + " form must declare method=post").toBe("post");
        expect(form.buttonsDisabled.every(Boolean), view + " submit must be disabled before hydration").toBe(true);
      }
    }

    const navigations: string[] = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });

    await page.goto("/auth/login");
    navigations.length = 0;
    await page.getByLabel("Email address").fill(SYNTHETIC.email);
    await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);
    await page.getByLabel("Password", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    expect(navigations, "keyboard submission navigated before a handler could run").toEqual([]);
    expect(new URL(page.url()).pathname).toBe("/auth/login");
    expectCleanUrl(page);
    expect(authRequests.length, "authentication API was contacted without hydration").toBe(0);
  });

  test("unintended native POSTs cannot authenticate and expose no values in URLs or responses", async ({ page }) => {
    const authRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/auth/")) authRequests.push(request.url());
    });

    for (const view of ["login", "signup", "verify-email"]) {
      await page.goto("/auth/" + view);
      await page.getByLabel("Email address").first().fill(SYNTHETIC.email);
      if (view === "login") await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);
      if (view === "signup") {
        await page.getByLabel("Your name").fill(SYNTHETIC.name);
        await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);
      }
      if (view === "verify-email") await page.getByLabel("Six-digit code").fill(SYNTHETIC.otp);

      const form = page.locator("form").filter({ has: page.getByLabel("Email address") }).first();
      const request = await nativeSubmit(page, form);
      expect(request.method()).toBe("POST");
      expect(new URL(request.url()).pathname).toBe("/auth/" + view);
      expectCleanUrl(page);
      for (const secret of SECRETS) {
        expect(request.url().includes(secret), "sensitive value appeared in the navigation URL").toBe(false);
        expect(page.url().includes(secret), "sensitive value appeared in the page URL").toBe(false);
      }
      const content = await page.content();
      for (const secret of SECRETS) expect(content.includes(secret), "sensitive value was reflected in the response").toBe(false);
      expect(authRequests.length, "native POST reached the authentication API").toBe(0);
    }
  });
});

test.describe("with JavaScript enabled", () => {
  test("hydrated mouse and keyboard submissions use the JSON API and keep the URL clean", async ({ page }) => {
    const submissions: Array<{ method: string; contentType: string | null; body: string | null }> = [];
    await page.route("**/api/auth/sign-in/email", async (route) => {
      const request = route.request();
      submissions.push({
        method: request.method(),
        contentType: request.headers()["content-type"] ?? null,
        body: request.postData(),
      });
      await route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"synthetic"}' });
    });

    await page.goto("/auth/login");
    const button = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(button).toBeEnabled();
    await page.getByLabel("Email address").fill(SYNTHETIC.email);
    await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);

    await button.click();
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    expect(submissions.length).toBe(1);
    expect(submissions[0].method).toBe("POST");
    expect((submissions[0].contentType ?? "").startsWith("application/json")).toBe(true);
    const body = JSON.parse(submissions[0].body ?? "{}") as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["email", "password"]);
    expect(body.email === SYNTHETIC.email, "email was not sent in the JSON body").toBe(true);
    expect(body.password === SYNTHETIC.password, "password was not sent in the JSON body").toBe(true);
    expectCleanUrl(page);

    await page.getByLabel("Password", { exact: true }).press("Enter");
    await expect.poll(() => submissions.length).toBe(2);
    expect(submissions[1].method).toBe("POST");
    expectCleanUrl(page);
  });

  test("blocked JavaScript leaves forms inert and native POSTs unable to authenticate", async ({ page }) => {
    const authRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/auth/")) authRequests.push(request.url());
    });
    await page.route("**/_next/static/**/*.js", (route) => route.abort());

    await page.goto("/auth/login");
    const button = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(button).toBeDisabled();
    await page.getByLabel("Email address").fill(SYNTHETIC.email);
    await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);
    await markDocument(page);
    await page.getByLabel("Password", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument(page);
    expectCleanUrl(page);
    expect(authRequests.length, "authentication API was contacted without client bundles").toBe(0);

    const request = await nativeSubmit(page, page.locator("form").first());
    expect(request.method()).toBe("POST");
    expectCleanUrl(page);
    expect(authRequests.length, "native POST reached the authentication API").toBe(0);
  });

  test("delayed JavaScript blocks pre-hydration submission, then hydrates safely", async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/_next/static/**/*.js", async (route) => { await gate; await route.continue(); });

    const authRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/auth/")) authRequests.push(request.url());
    });
    let submission: string | null = null;
    await page.route("**/api/auth/sign-in/email", async (route) => {
      submission = route.request().postData();
      await route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"synthetic"}' });
    });

    await page.goto("/auth/login", { waitUntil: "domcontentloaded" });
    const button = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(button).toBeDisabled();
    await page.getByLabel("Email address").fill(SYNTHETIC.email);
    await page.getByLabel("Password", { exact: true }).fill(SYNTHETIC.password);
    await markDocument(page);
    await page.getByLabel("Password", { exact: true }).press("Enter");
    await page.waitForTimeout(250);
    await expectSameDocument(page);
    expectCleanUrl(page);
    expect(authRequests.length, "authentication API was contacted before hydration").toBe(0);

    release();
    await expect(button).toBeEnabled({ timeout: 30_000 });
    await button.click();
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    expect(submission === null, "hydrated submission did not use the JSON API").toBe(false);
    expectCleanUrl(page);
  });
});
