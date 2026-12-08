import { test, expect } from "@playwright/test";

test("anonymous visitors cannot open customer pages or the customer API", async ({ page, request }) => {
  for (const path of ["/workspace/customers", "/workspace/customers/new", "/workspace/customers/guessed-customer"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/auth\/login$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Good to see you.");
  }

  for (const path of ["/api/customers", "/api/customers/guessed-customer"]) {
    const response = await request.get(path);
    expect(response.status()).toBe(401);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Sign in to continue." });
  }

  // Search terms in query parameters are rejected outright; search uses POST JSON.
  const queried = await request.get("/api/customers?q=synthetic");
  expect(queried.status()).toBe(400);
  expect(queried.headers()["cache-control"]).toBe("no-store");
  expect(await queried.json()).toEqual({ error: "Unexpected query parameters." });

  const search = await request.post("/api/customers/search", {
    headers: { origin: "http://localhost:3000" },
    data: { query: "Synthetic anonymous customer" },
  });
  expect(search.status()).toBe(401);
  expect(search.headers()["cache-control"]).toBe("no-store");
  expect(await search.json()).toEqual({ error: "Sign in to continue." });

  const searchWithQuery = await request.post("/api/customers/search?q=synthetic", {
    headers: { origin: "http://localhost:3000" },
    data: { query: "Synthetic anonymous customer" },
  });
  expect(searchWithQuery.status()).toBe(400);

  const create = await request.post("/api/customers", {
    headers: { origin: "http://localhost:3000" },
    data: { fullName: "Synthetic anonymous customer" },
  });
  expect(create.status()).toBe(401);
  expect(create.headers()["cache-control"]).toBe("no-store");

  const update = await request.patch("/api/customers/guessed-customer", {
    headers: { origin: "http://localhost:3000" },
    data: { fullName: "Synthetic anonymous customer" },
  });
  expect(update.status()).toBe(401);
  expect(update.headers()["cache-control"]).toBe("no-store");

  // Unsupported methods never reach application code and cannot mutate records.
  const remove = await request.delete("/api/customers");
  expect(remove.status()).toBe(405);
  const unsupportedDetail = await request.delete("/api/customers/guessed-customer");
  expect(unsupportedDetail.status()).toBe(405);
});
