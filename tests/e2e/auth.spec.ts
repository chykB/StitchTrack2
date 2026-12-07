import { expect, test } from "@playwright/test";
const views = ["login", "signup", "verify-email", "forgot-password", "reset-password", "terms", "privacy"];
test("authentication views support direct URLs, refreshes, and responsive layouts", async ({ page }, testInfo) => {
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  page.on("console", message => { if (message.type() === "error" && /hydrat/i.test(message.text())) errors.push(message.text()); });
  for (const view of views) {
    await page.goto("/auth/" + view);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Authentication policies" })).toBeVisible();
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
  await page.goto("/auth/signup");
  await page.setViewportSize({ width: testInfo.project.name.includes("mobile") ? 390 : 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath("signup.png"), fullPage: true, caret: "initial" });
  expect(errors).toEqual([]);
});
test("client navigation keeps the layout alive and respects browser history", async ({ page }) => {
  await page.goto("/auth"); await expect(page).toHaveURL(/\/auth\/login$/);
  // Retain browser-side object references without modifying React-managed markup.
  const originalLayout = await page.locator("aside").evaluateHandle(aside => ({ aside, shell: aside.parentElement }));
  await page.getByRole("link", { name: "Create an account", exact: true }).click();
  await expect(page).toHaveURL(/\/auth\/signup$/);
  await expect(page.getByLabel("Your name")).toBeVisible();
  expect(await originalLayout.evaluate(({ aside, shell }) => aside.isConnected && aside === document.querySelector("aside") && aside.parentElement === shell)).toBe(true);
  await page.goBack(); await expect(page).toHaveURL(/\/auth\/login$/);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
  expect(await originalLayout.evaluate(({ aside, shell }) => aside.isConnected && aside === document.querySelector("aside") && aside.parentElement === shell)).toBe(true);
  await page.goForward(); await expect(page).toHaveURL(/\/auth\/signup$/);
  await expect(page.getByLabel("Your name")).toBeVisible();
  expect(await originalLayout.evaluate(({ aside, shell }) => aside.isConnected && aside === document.querySelector("aside") && aside.parentElement === shell)).toBe(true);
  const invalid = await page.goto("/auth/unknown"); expect(invalid?.status()).toBe(404);
  await page.goto("/workspace"); await expect(page).toHaveURL(/\/auth\/login$/);
});
test("form validation, loading and safe errors use mocked requests only", async ({ page }) => {
  await page.route("**/api/auth/**", async route => {
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.fulfill({ status: 429, contentType: "application/json", body: '{"error":"private provider diagnostic"}' });
  });
  await page.goto("/auth/login");
  await page.getByLabel("Email address").fill("tailor@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Synthetic-passphrase-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Please wait..." })).toBeDisabled();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Too many requests");
  await expect(page.getByText("private provider diagnostic")).toHaveCount(0);
});
test("reset token is removed from the URL and sent only in the mocked POST body", async ({ page }) => {
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/auth/reset-password", async route => { submitted = route.request().postDataJSON(); await route.fulfill({ json: { success: true } }); });
  await page.goto("/auth/reset-password#token=synthetic-test-token");
  await expect(page).toHaveURL(/\/auth\/reset-password$/);
  await page.getByLabel("New password", { exact: true }).fill("Synthetic-passphrase-456");
  await page.getByLabel("Confirm new password").fill("Synthetic-passphrase-456");
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect.poll(() => submitted?.token).toBe("synthetic-test-token");
});

test("successful verification returns to the ready login form without reloading the layout", async ({ page }) => {
  // All authentication requests are intercepted; this test cannot contact the database.
  await page.route("**/api/auth/**", async route => {
    if (route.request().method() === "POST" && new URL(route.request().url()).pathname === "/api/auth/email-otp/verify-email") {
      await route.fulfill({ json: { success: true } });
    } else {
      await route.abort();
    }
  });
  await page.goto("/auth/verify-email");
  const verificationForm = page.locator("form").filter({ has: page.getByLabel("Six-digit code") });
  await verificationForm.getByLabel("Email address").fill("tailor@example.invalid");
  await verificationForm.getByLabel("Six-digit code").fill("001234");
  await verificationForm.getByRole("button", { name: "Verify email", exact: true }).click();
  await expect(verificationForm.getByRole("status")).toContainText("Email verified");
  await expect(page.getByLabel("Email address")).toHaveCount(2);
  const originalLayout = await page.locator("aside").evaluateHandle(aside => ({ aside, shell: aside.parentElement }));
  const documentRequests: string[] = [];
  page.on("request", request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests.push(request.url());
  });
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page).toHaveURL(/\/auth\/login$/);
  const loginForm = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in", exact: true }) });
  await expect(loginForm).toBeVisible();
  await expect(page.getByLabel("Email address")).toHaveCount(1);
  await loginForm.getByLabel("Email address").fill("tailor@example.invalid");
  await loginForm.getByLabel("Password", { exact: true }).fill("Synthetic-passphrase-123");
  await expect(loginForm.getByLabel("Email address")).toHaveValue("tailor@example.invalid");
  expect(await originalLayout.evaluate(({ aside, shell }) => aside.isConnected && aside === document.querySelector("aside") && aside.parentElement === shell)).toBe(true);
  expect(documentRequests).toEqual([]);
});
