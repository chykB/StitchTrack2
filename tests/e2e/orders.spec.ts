import { test, expect } from "@playwright/test";

test("anonymous visitors cannot open order pages or the order API", async ({ page, request }) => {
  for (const path of [
    "/workspace/orders",
    "/workspace/orders/guessed-order",
    "/workspace/orders/guessed-order/items/guessed-item",
    "/workspace/customers/guessed-customer/orders",
    "/workspace/customers/guessed-customer/orders/new",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good to see you.");
  }

  const listed = await request.get("/api/orders");
  expect(listed.status()).toBe(401);
  expect(listed.headers()["cache-control"]).toBe("no-store");
  expect(await listed.json()).toEqual({ error: "Sign in to continue." });

  const created = await request.post("/api/orders", {
    headers: { origin: "http://localhost:3000" },
    data: { customerId: "guessed-customer", items: [{ description: "Synthetic anonymous jacket" }] },
  });
  expect(created.status()).toBe(401);
  expect(created.headers()["cache-control"]).toBe("no-store");
  expect(await created.json()).toEqual({ error: "Sign in to continue." });
  expect(created.url()).not.toContain("Synthetic");
  expect(created.url()).not.toContain("guessed-customer");

  expect((await request.get("/api/orders/guessed-order")).status()).toBe(401);
  const added = await request.post("/api/orders/guessed-order/items", {
    headers: { origin: "http://localhost:3000" },
    data: { description: "Synthetic anonymous item" },
  });
  expect(added.status()).toBe(401);
  expect(added.headers()["cache-control"]).toBe("no-store");
  expect(added.url()).not.toContain("Synthetic");

  const item = await request.get("/api/orders/guessed-order/items/guessed-item");
  expect(item.status()).toBe(401);
  expect(item.headers()["cache-control"]).toBe("no-store");
  const patchedItem = await request.patch("/api/orders/guessed-order/items/guessed-item", {
    headers: { origin: "http://localhost:3000" },
    data: { revision: 0, description: "Synthetic anonymous change" },
  });
  expect(patchedItem.status()).toBe(401);
  expect(patchedItem.headers()["cache-control"]).toBe("no-store");

  // Query strings are rejected before authorization, and unsupported methods
  // are rejected by the route handler before authentication or database access.
  expect((await request.get("/api/orders?customerId=guessed-customer")).status()).toBe(400);
  for (const method of ["patch", "delete"] as const) {
    const unsupported = await request[method]("/api/orders", {
      headers: { origin: "http://localhost:3000" },
      data: {},
    });
    expect(unsupported.status()).toBe(405);
    expect(unsupported.headers()["cache-control"]).toBe("no-store");
  }
  const unsupportedItem = await request.delete("/api/orders/guessed-order/items/guessed-item", {
    headers: { origin: "http://localhost:3000" },
  });
  expect(unsupportedItem.status()).toBe(405);
  expect(unsupportedItem.headers()["cache-control"]).toBe("no-store");
});
