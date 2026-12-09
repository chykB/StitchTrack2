import { test, expect } from "@playwright/test";

test("anonymous visitors cannot open measurement pages or the measurement API", async ({ page, request }) => {
  await page.goto("/workspace/customers/guessed-customer/measurements");
  await expect(page).toHaveURL(/\/auth\/login$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good to see you.");

  const listed = await request.get("/api/customers/guessed-customer/measurements");
  expect(listed.status()).toBe(401);
  expect(listed.headers()["cache-control"]).toBe("no-store");
  expect(await listed.json()).toEqual({ error: "Sign in to continue." });

  const created = await request.post("/api/customers/guessed-customer/measurements", {
    headers: { origin: "http://localhost:3000" },
    data: { unit: "CENTIMETRES", entries: [{ name: "Synthetic chest", value: "98.50" }] },
  });
  expect(created.status()).toBe(401);
  expect(created.headers()["cache-control"]).toBe("no-store");
  expect(await created.json()).toEqual({ error: "Sign in to continue." });
  expect(created.url()).not.toContain("98.50");
  expect(created.url()).not.toContain("Synthetic");

  // Query strings are rejected before authorization, and unsupported methods
  // are rejected by the route handler before authentication or database access.
  expect((await request.get("/api/customers/guessed-customer/measurements?unit=INCHES")).status()).toBe(400);
  const patched = await request.patch("/api/customers/guessed-customer/measurements", {
    headers: { origin: "http://localhost:3000" },
    data: { unit: "INCHES" },
  });
  expect(patched.status()).toBe(405);
  expect(patched.headers()["cache-control"]).toBe("no-store");
  const deleted = await request.delete("/api/customers/guessed-customer/measurements");
  expect(deleted.status()).toBe(405);
  expect(deleted.headers()["cache-control"]).toBe("no-store");
});
