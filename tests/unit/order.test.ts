import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "../../src/generated/prisma/client.ts";
import { DEFAULT_JSON_BODY_LIMIT, RequestError, readJsonBody } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { requireOrder } from "../../src/modules/order/authorization.ts";
import {
  formatCalendarDate,
  formatNaira,
  formatOrderTimestamp,
  isCalendarDate,
  parseCalendarDate,
} from "../../src/modules/order/format.ts";
import {
  handleOrderItemRequest,
  handleOrderItemsRequest,
  handleOrderRequest,
  handleOrdersRequest,
  ORDER_CREATE_JSON_BODY_LIMIT,
  ORDER_ITEM_JSON_BODY_LIMIT,
  ORDER_ITEM_UPDATE_JSON_BODY_LIMIT,
} from "../../src/modules/order/handler.ts";
import { addClothingItem, orderProfile, updateClothingItem } from "../../src/modules/order/service.ts";
import {
  orderCreateSchema,
  orderItemCreateSchema,
  orderItemUpdateSchema,
} from "../../src/modules/order/validation.ts";

const identity = (id = "owner", verified = true): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const stamp = new Date("2026-01-02T03:04:05.000Z");

function item(price: string | null, overrides: Record<string, unknown> = {}) {
  return {
    id: "item-" + Math.random().toString(36).slice(2),
    orderId: "order-1",
    customerId: "customer-1",
    description: "Draft garment",
    notes: null,
    price: price === null ? null : new Prisma.Decimal(price),
    deliveryDate: null,
    measurementVersionId: null,
    revision: 0,
    createdAt: stamp,
    updatedAt: stamp,
    measurementVersion: null,
    ...overrides,
  };
}

function order(items: Array<ReturnType<typeof item>>) {
  return {
    id: "order-1",
    businessId: "business-1",
    customerId: "customer-1",
    createdAt: stamp,
    updatedAt: stamp,
    customer: {
      id: "customer-1",
      businessId: "business-1",
      fullName: "Synthetic customer",
      email: null,
      phone: null,
      notes: null,
      createdAt: stamp,
      updatedAt: stamp,
    },
    items,
  };
}

const validItem = { description: "Two-piece suit" };
const validCreate = { customerId: "customer-1", items: [validItem] };

test("order creation requires one to twenty clothing items with bounded text", () => {
  assert.equal(orderCreateSchema.safeParse(validCreate).success, true);
  assert.equal(
    orderCreateSchema.safeParse({
      customerId: "customer-1",
      items: Array.from({ length: 20 }, (_, index) => ({ description: "Garment " + index })),
    }).success,
    true,
  );
  assert.equal(orderCreateSchema.safeParse({ customerId: "customer-1", items: [] }).success, false);
  assert.equal(
    orderCreateSchema.safeParse({
      customerId: "customer-1",
      items: Array.from({ length: 21 }, (_, index) => ({ description: "Garment " + index })),
    }).success,
    false,
  );
  assert.equal(orderItemCreateSchema.safeParse({ description: "a".repeat(500) }).success, true);
  assert.equal(orderItemCreateSchema.safeParse({ description: "a".repeat(501) }).success, false);
  assert.equal(orderItemCreateSchema.safeParse({ description: "   " }).success, false);
  assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", notes: "a".repeat(2000) }).success, true);
  assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", notes: "a".repeat(2001) }).success, false);
  assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", lineBreaks: true }).success, false);
  assert.equal(orderCreateSchema.safeParse({ ...validCreate, businessId: "business-2" }).success, false);
});

test("prices are positive exact naira amounts with at most two decimal places", () => {
  for (const price of ["0", "0.00", "-1", "1.234", "10000000000", "NaN", "Infinity", "1e3", ".50"]) {
    assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", price }).success, false, price);
  }
  for (const price of ["0.01", "1", "1.2", "9999999999.99", "0001.50"]) {
    assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", price }).success, true, price);
  }
});

test("delivery dates must be real calendar dates including leap years", () => {
  for (const deliveryDate of [
    "0001-01-01",
    "0004-02-29",
    "0024-02-29",
    "0099-12-31",
    "0100-02-28",
    "2000-02-29",
    "2024-02-29",
    "2026-12-31",
  ]) {
    assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", deliveryDate }).success, true, deliveryDate);
  }
  for (const deliveryDate of [
    "0000-01-01",
    "0001-02-29",
    "0100-02-29",
    "1900-02-29",
    "2023-02-29",
    "2024-02-30",
    "2024-04-31",
    "2024-13-01",
    "2024-00-10",
    "24-01-01",
  ]) {
    assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", deliveryDate }).success, false, deliveryDate);
  }
});

test("draft updates require a revision and can clear optional values", () => {
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 0 }).success, false);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 0, description: "Updated" }).success, true);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 0, description: "" }).success, false);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 0, description: "Updated", orderId: "other" }).success, false);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: -1, description: "Updated" }).success, false);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 2147483648, description: "Updated" }).success, false);

  const cleared = orderItemUpdateSchema.parse({
    revision: 2,
    notes: "",
    price: "",
    deliveryDate: "",
    measurementVersionId: "",
  });
  assert.equal(cleared.notes, null);
  assert.equal(cleared.price, null);
  assert.equal(cleared.deliveryDate, null);
  assert.equal(cleared.measurementVersionId, null);

  const untouched = orderItemUpdateSchema.parse({ revision: 2, description: "Only this" });
  assert.equal("notes" in untouched, false);
  assert.equal("price" in untouched, false);
  assert.equal("deliveryDate" in untouched, false);
  assert.equal("measurementVersionId" in untouched, false);
});

test("fabric and style notes are editable only on persisted items and can be cleared", () => {
  const fabric = "f".repeat(1000);
  const style = "s".repeat(1000);
  const accepted = orderItemUpdateSchema.parse({
    revision: 3,
    fabricNotes: fabric,
    styleNotes: style,
  });
  assert.equal(accepted.fabricNotes, fabric);
  assert.equal(accepted.styleNotes, style);

  const cleared = orderItemUpdateSchema.parse({
    revision: 3,
    fabricNotes: "",
    styleNotes: null,
  });
  assert.equal(cleared.fabricNotes, null);
  assert.equal(cleared.styleNotes, null);

  assert.equal(orderItemUpdateSchema.safeParse({ revision: 3, fabricNotes: "f".repeat(1001) }).success, false);
  assert.equal(orderItemUpdateSchema.safeParse({ revision: 3, styleNotes: "s".repeat(1001) }).success, false);

  // Notes are not accepted while creating an order or adding an item.
  assert.equal(
    orderItemCreateSchema.safeParse({ description: "Shirt", fabricNotes: "Cotton" }).success,
    false,
  );
  assert.equal(
    orderCreateSchema.safeParse({
      customerId: "customer-1",
      items: [{ description: "Shirt", styleNotes: "Relaxed" }],
    }).success,
    false,
  );
});

test("draft totals use exact decimal arithmetic and expose incomplete subtotals", () => {
  const complete = orderProfile(
    order([item("0.10"), item("0.20"), item("0.30")]) as never,
  );
  assert.equal(complete.draftTotal, "0.60");
  assert.equal(complete.draftTotalComplete, true);
  assert.equal(complete.pricedItemCount, 3);

  const large = orderProfile(order([item("9999999999.99"), item("0.01")]) as never);
  assert.equal(large.draftTotal, "10000000000.00");

  const incomplete = orderProfile(order([item("100.00"), item(null), item("25.50")]) as never);
  assert.equal(incomplete.draftTotal, "125.50");
  assert.equal(incomplete.draftTotalComplete, false);
  assert.equal(incomplete.itemCount, 3);
  assert.equal(incomplete.pricedItemCount, 2);

  const missing = orderProfile(order([item(null), item(null)]) as never);
  assert.equal(missing.draftTotal, null);
  assert.equal(missing.draftTotalComplete, false);
  assert.equal(missing.pricedItemCount, 0);
});

test("calendar dates survive UTC conversion and display unchanged", () => {
  assert.equal(parseCalendarDate("2024-02-29").toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(parseCalendarDate("0050-01-01").getUTCFullYear(), 50);
  assert.equal(formatCalendarDate(parseCalendarDate("2026-01-01")), "2026-01-01");
  assert.equal(formatCalendarDate("9999-12-31"), "9999-12-31");
  for (const value of ["0001-01-01", "0004-02-29", "0050-06-15", "0099-12-31", "9999-12-31"]) {
    assert.equal(formatCalendarDate(parseCalendarDate(value)), value);
    assert.equal(isCalendarDate(value), true, value);
    assert.equal(orderItemCreateSchema.safeParse({ description: "Shirt", deliveryDate: value }).success, true, value);
  }
  assert.equal(formatOrderTimestamp("2025-12-31T23:30:00.000Z", "Africa/Lagos"), "2026-01-01");
  assert.equal(formatOrderTimestamp("2025-12-31T23:30:00.000Z", "UTC"), "2025-12-31");
  assert.equal(formatNaira("1234567.80"), "₦1,234,567.80");
  assert.equal(formatNaira("0.01"), "₦0.01");

  // The storage and display helpers use UTC/calendar conversion explicitly, so
  // the same input and stored date must survive a different process timezone.
  const originalTimeZone = process.env.TZ;
  try {
    for (const timeZone of ["UTC", "Africa/Lagos", "America/Los_Angeles", "Pacific/Kiritimati"]) {
      process.env.TZ = timeZone;
      assert.equal(parseCalendarDate("2024-02-29").toISOString(), "2024-02-29T00:00:00.000Z", timeZone);
      assert.equal(parseCalendarDate("0050-06-15").toISOString(), "0050-06-15T00:00:00.000Z", timeZone);
      assert.equal(formatCalendarDate(new Date("2024-02-29T00:00:00.000Z")), "2024-02-29", timeZone);
      assert.equal(formatOrderTimestamp("2025-12-31T23:30:00.000Z", "Africa/Lagos"), "2026-01-01", timeZone);
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  }
});

test("orders belonging to another business are indistinguishable from missing orders", async () => {
  const database = {
    business: { findUnique: async () => ({ id: "business-1" }) },
    order: { findFirst: async () => null },
  };
  await assert.rejects(
    requireOrder(database as never, identity(), "order-from-another-business"),
    (error: unknown) => error instanceof RequestError && error.status === 404,
  );
});

test("order handlers return JSON 405, reject queries, enforce same-origin and no-store", async () => {
  const dependencies = {
    session: async () => null,
    database: () => ({}) as never,
    origin: "http://localhost:3000",
  };
  const request = (method: string, path = "/api/orders", headers: Record<string, string> = {}) =>
    new Request("http://localhost:3000" + path, { method, headers });

  const unsupported = await handleOrdersRequest(request("PATCH"), dependencies);
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.get("cache-control"), "no-store");
  assert.deepEqual(await unsupported.json(), { error: "Method not allowed." });

  const query = await handleOrdersRequest(request("GET", "/api/orders?customerId=customer-1"), dependencies);
  assert.equal(query.status, 400);
  assert.equal(query.headers.get("cache-control"), "no-store");

  const crossOrigin = await handleOrdersRequest(
    request("POST", "/api/orders", { origin: "https://example.invalid", "sec-fetch-site": "cross-site" }),
    dependencies,
  );
  assert.equal(crossOrigin.status, 403);

  const anonymous = await handleOrdersRequest(request("GET"), dependencies);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get("cache-control"), "no-store");

  for (const response of [
    await handleOrderRequest(request("POST", "/api/orders/order-1"), dependencies, "order-1"),
    await handleOrderItemsRequest(request("GET", "/api/orders/order-1/items"), dependencies, "order-1"),
    await handleOrderItemRequest(request("DELETE", "/api/orders/order-1/items/item-1"), dependencies, "order-1", "item-1"),
  ]) {
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }

  const itemCrossOrigin = await handleOrderItemsRequest(
    request("POST", "/api/orders/order-1/items", { origin: "https://example.invalid", "sec-fetch-site": "cross-site" }),
    dependencies,
    "order-1",
  );
  assert.equal(itemCrossOrigin.status, 403);
});

function paddedBody(value: unknown, size: number) {
  const json = JSON.stringify(value);
  const used = Buffer.byteLength(json, "utf8");
  assert.ok(used <= size, "the payload must fit the requested boundary");
  return json + " ".repeat(size - used);
}

function bodyRequest(method: string, path: string, body: string) {
  return new Request("http://localhost:3000" + path, {
    method,
    headers: {
      origin: "http://localhost:3000",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body,
  });
}

const reachableDatabase = () => ({
  business: { findUnique: async () => ({ id: "business-1", ownerId: "owner" }) },
  customer: { findFirst: async () => null },
  order: { findFirst: async () => null },
});

const limitDependencies = (database: () => unknown) => ({
  session: async () => identity(),
  database: database as never,
  origin: "http://localhost:3000",
});

test("order endpoints accept the exact scoped limit and reject one extra byte before database access", async () => {
  const createBody = { customerId: "customer-1", items: [validItem] };
  const itemBody = { ...validItem, notes: "A fitting note." };
  const updateBody = {
    revision: 0,
    description: "Updated draft",
    fabricNotes: "A textured cotton.",
    styleNotes: "A relaxed long-sleeve cut.",
  };

  // Exactly at the boundary: the request is read and then rejected by normal
  // authorization because no customer or order exists in the stub.
  assert.equal(
    (await handleOrdersRequest(
      bodyRequest("POST", "/api/orders", paddedBody(createBody, ORDER_CREATE_JSON_BODY_LIMIT)),
      limitDependencies(reachableDatabase),
    )).status,
    404,
  );
  assert.equal(
    (await handleOrderItemsRequest(
      bodyRequest("POST", "/api/orders/order-1/items", paddedBody(itemBody, ORDER_ITEM_JSON_BODY_LIMIT)),
      limitDependencies(reachableDatabase),
      "order-1",
    )).status,
    404,
  );
  assert.equal(
    (await handleOrderItemRequest(
      bodyRequest("PATCH", "/api/orders/order-1/items/item-1", paddedBody(updateBody, ORDER_ITEM_UPDATE_JSON_BODY_LIMIT)),
      limitDependencies(reachableDatabase),
      "order-1",
      "item-1",
    )).status,
    404,
  );

  // The create endpoint is not limited to the 20 KiB item boundary, and each
  // item endpoint is not limited to the 8 KiB global default.
  assert.equal(
    (await handleOrdersRequest(
      bodyRequest("POST", "/api/orders", paddedBody(createBody, 25 * 1024)),
      limitDependencies(reachableDatabase),
    )).status,
    404,
  );
  assert.equal(
    (await handleOrderItemsRequest(
      bodyRequest("POST", "/api/orders/order-1/items", paddedBody(itemBody, 9000)),
      limitDependencies(reachableDatabase),
      "order-1",
    )).status,
    404,
  );
  assert.equal(
    (await handleOrderItemRequest(
      bodyRequest("PATCH", "/api/orders/order-1/items/item-1", paddedBody(updateBody, 9000)),
      limitDependencies(reachableDatabase),
      "order-1",
      "item-1",
    )).status,
    404,
  );
  // The persisted-item PATCH limit is 32 KiB, so a 25 KiB update is still read.
  assert.equal(
    (await handleOrderItemRequest(
      bodyRequest("PATCH", "/api/orders/order-1/items/item-1", paddedBody(updateBody, 25 * 1024)),
      limitDependencies(reachableDatabase),
      "order-1",
      "item-1",
    )).status,
    404,
  );

  // One byte over: rejected before the database factory is used at all.
  let createDatabaseCalls = 0;
  assert.equal(
    (await handleOrdersRequest(
      bodyRequest("POST", "/api/orders", paddedBody(createBody, ORDER_CREATE_JSON_BODY_LIMIT + 1)),
      limitDependencies(() => {
        createDatabaseCalls += 1;
        throw new Error("database must not be accessed");
      }),
    )).status,
    400,
  );
  assert.equal(createDatabaseCalls, 0);

  let itemDatabaseCalls = 0;
  assert.equal(
    (await handleOrderItemsRequest(
      bodyRequest("POST", "/api/orders/order-1/items", paddedBody(itemBody, ORDER_ITEM_JSON_BODY_LIMIT + 1)),
      limitDependencies(() => {
        itemDatabaseCalls += 1;
        throw new Error("database must not be accessed");
      }),
      "order-1",
    )).status,
    400,
  );
  assert.equal(itemDatabaseCalls, 0);

  let updateDatabaseCalls = 0;
  assert.equal(
    (await handleOrderItemRequest(
      bodyRequest("PATCH", "/api/orders/order-1/items/item-1", paddedBody(updateBody, ORDER_ITEM_UPDATE_JSON_BODY_LIMIT + 1)),
      limitDependencies(() => {
        updateDatabaseCalls += 1;
        throw new Error("database must not be accessed");
      }),
      "order-1",
      "item-1",
    )).status,
    400,
  );
  assert.equal(updateDatabaseCalls, 0);
});

test("the shared JSON body reader accepts the exact default limit and rejects one extra byte", async () => {
  const body = (size: number) =>
    new Request("http://localhost:3000/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}" + " ".repeat(size - 2),
    });
  assert.deepEqual(await readJsonBody(body(DEFAULT_JSON_BODY_LIMIT)), {});
  await assert.rejects(readJsonBody(body(DEFAULT_JSON_BODY_LIMIT + 1)));
});

test("a clothing item at the maximum revision is rejected without an update", async () => {
  const atLimit = item("10.00", { revision: 2147483647 });
  let updates = 0;
  const database = {
    business: { findUnique: async () => ({ id: "business-1" }) },
    order: { findFirst: async () => ({ id: "order-1", customerId: "customer-1" }) },
    clothingItem: {
      findFirst: async () => atLimit,
      updateMany: async () => {
        updates += 1;
        return { count: 1 };
      },
    },
  };
  await assert.rejects(
    updateClothingItem(database as never, identity(), "order-1", atLimit.id, {
      revision: 2147483647,
      description: "Overflow attempt",
    }),
    (error: unknown) => error instanceof RequestError && error.status === 409,
  );
  assert.equal(updates, 0);
});

test("adding an item locks, counts and creates on the same transaction client", async () => {
  const calls: string[] = [];
  const orderRow = {
    id: "order-1",
    businessId: "business-1",
    customerId: "customer-1",
    createdAt: stamp,
    updatedAt: stamp,
    customer: {
      id: "customer-1",
      businessId: "business-1",
      fullName: "Synthetic customer",
      email: null,
      phone: null,
      notes: null,
      createdAt: stamp,
      updatedAt: stamp,
    },
    items: [],
  };
  const tx = {
    $queryRaw: async () => {
      calls.push("lock");
      return [];
    },
    clothingItem: {
      count: async () => {
        calls.push("count");
        return 0;
      },
      create: async () => {
        calls.push("create");
        return {};
      },
    },
    order: {
      findFirstOrThrow: async () => {
        calls.push("reload");
        return orderRow;
      },
    },
  };
  const database = {
    business: { findUnique: async () => ({ id: "business-1" }) },
    order: { findFirst: async () => ({ id: "order-1", customerId: "customer-1" }) },
    clothingItem: {
      count: async () => {
        throw new Error("the outer client must not count items");
      },
      create: async () => {
        throw new Error("the outer client must not create items");
      },
    },
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  };
  const result = await addClothingItem(database as never, identity(), "order-1", { description: "Added jacket" });
  assert.deepEqual(calls, ["lock", "count", "create", "reload"]);
  assert.equal(result.id, "order-1");
});
