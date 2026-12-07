import { test, expect } from "@playwright/test";
test("anonymous visitors cannot open any workspace destination or business API", async ({ page, request }) => {
  // No session cookie: every request is rejected before database access.
  for (const path of ["/workspace", "/workspace/setup", "/workspace/business", "/workspace/account", "/workspace/subscription"]) {
    await page.goto(path); await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good to see you.");
  }
  for (const path of ["/api/business", "/api/business/guessed-business"]) {
    const response = await request.get(path); expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Sign in to continue." });
  }
  const create = await request.post("/api/business", { headers: { origin: "http://localhost:3000" }, data: { name: "Synthetic", contactEmail: "test@example.invalid" } });
  expect(create.status()).toBe(401);
  const update = await request.patch("/api/business/guessed-business", { headers: { origin: "http://localhost:3000" }, data: { name: "Synthetic" } });
  expect(update.status()).toBe(401);
});
