import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try {
    return approvedAuthTarget(process.argv.slice(2));
  } catch {
    console.error("Order database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Order test database identity or isolation could not be verified.");
  process.exit(1);
});
const {
  addClothingItem,
  createOrder,
  getOrder,
  listCustomerOrders,
  listOrders,
  orderProfile,
  updateClothingItem,
} = await import("../../src/modules/order/service.ts");
const {
  handleOrderItemRequest,
  handleOrderItemsRequest,
  handleOrderRequest,
  handleOrdersRequest,
} = await import("../../src/modules/order/handler.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const { Prisma } = await import("../../src/generated/prisma/client.ts");

const ids = [randomUUID(), randomUUID(), randomUUID()];
const identity = (id = ids[0], verified = true): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;

type DriverCause = { kind?: unknown; originalCode?: unknown; originalMessage?: unknown; message?: unknown };

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function driverCause(error: unknown): DriverCause | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return undefined;
  const cause = (adapterError as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (cause as DriverCause) : undefined;
}

function driverText(error: unknown): string {
  const cause = driverCause(error);
  return [cause?.message, cause?.originalMessage]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
}

const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  driverText(error).includes(name);

const foreignKeyFailure = (error: unknown) => prismaCode(error) === "P2003";

function sanitizedDiagnostic(label: string, error: unknown): string {
  const parts = [`stage="${stage}"`, `testCase="${label}"`];
  const code = prismaCode(error);
  if (code !== undefined) parts.push(`prismaCode=${code}`);
  const cause = driverCause(error);
  if (typeof cause?.originalCode === "string") parts.push(`sqlstate=${cause.originalCode}`);
  if (typeof cause?.kind === "string") parts.push(`driverKind=${cause.kind}`);
  const constraint = /check constraint "([^"]+)"/.exec(driverText(error))?.[1];
  if (constraint !== undefined) parts.push(`constraint=${constraint}`);
  return parts.join(" ");
}

class SanitizedTestFailure extends Error {}

async function expectRejection(label: string, operation: () => Promise<unknown>, expected: (error: unknown) => boolean): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure("Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined));
}

let stage = "fixture creation";
let testCase = "fixture setup";
let failed = false;
let businessAId = "";
let businessBId = "";
let customerAId = "";
let customerA2Id = "";
let customerBId = "";
const orderIds: string[] = [];

try {
  for (const id of ids) {
    await db.user.create({ data: { id, name: "Synthetic order owner", email: id + "@example.invalid", emailVerified: id !== ids[2] } });
  }
  const businessA = await db.business.create({ data: { name: "Synthetic order studio A", contactEmail: ids[0] + "@example.invalid", ownerId: ids[0] } });
  const businessB = await db.business.create({ data: { name: "Synthetic order studio B", contactEmail: ids[1] + "@example.invalid", ownerId: ids[1] } });
  businessAId = businessA.id;
  businessBId = businessB.id;
  const customerA = await db.customer.create({ data: { businessId: businessA.id, fullName: "Synthetic order customer A" } });
  const customerA2 = await db.customer.create({ data: { businessId: businessA.id, fullName: "Synthetic order customer A2" } });
  const customerB = await db.customer.create({ data: { businessId: businessB.id, fullName: "Synthetic order customer B" } });
  customerAId = customerA.id;
  customerA2Id = customerA2.id;
  customerBId = customerB.id;

  const versionA = await db.measurementVersion.create({
    data: {
      businessId: businessA.id,
      customerId: customerA.id,
      version: 1,
      unit: "CENTIMETRES",
      entries: { create: [{ name: "Chest", value: "98.50", position: 0 }] },
    },
  });
  const versionA2 = await db.measurementVersion.create({
    data: {
      businessId: businessA.id,
      customerId: customerA2.id,
      version: 1,
      unit: "INCHES",
      entries: { create: [{ name: "Waist", value: "32.00", position: 0 }] },
    },
  });
  const versionB = await db.measurementVersion.create({
    data: {
      businessId: businessB.id,
      customerId: customerB.id,
      version: 1,
      unit: "CENTIMETRES",
      entries: { create: [{ name: "Hips", value: "100.00", position: 0 }] },
    },
  });

  stage = "anonymous and unverified authorization";
  for (const session of [null, identity(ids[2], false)]) {
    await assert.rejects(listOrders(db, session), status(session ? 403 : 401));
    await assert.rejects(createOrder(db, session, { customerId: customerA.id, items: [{ description: "Shirt" }] }), status(session ? 403 : 401));
  }

  stage = "atomic multi-item order creation with exact draft values";
  const created = await createOrder(db, identity(), {
    customerId: customerA.id,
    items: [
      {
        description: "  Two-piece suit  ",
        notes: "Synthetic order notes.",
        price: "0.10",
        deliveryDate: "2024-02-29",
        measurementVersionId: versionA.id,
      },
      { description: "Draft shirt", price: "0.20" },
      { description: "Draft trousers" },
    ],
  });
  orderIds.push(created.id);
  assert.equal(created.businessId, businessA.id);
  assert.equal(created.customerId, customerA.id);
  assert.equal(created.items.length, 3);
  const createdProfile = orderProfile(created as never);
  assert.equal(createdProfile.items[0].description, "Two-piece suit");
  assert.equal(createdProfile.items[0].proposedPrice, "0.10");
  assert.equal(createdProfile.items[0].proposedDeliveryDate, "2024-02-29");
  assert.equal(createdProfile.items[0].measurementVersion?.id, versionA.id);
  assert.equal(createdProfile.draftTotal, "0.30");
  assert.equal(createdProfile.draftTotalComplete, false);
  assert.equal(createdProfile.pricedItemCount, 2);

  const [storedDate] = await db.$queryRaw<Array<{ value: string; type: string }>>`
    SELECT "deliveryDate"::text AS value, pg_typeof("deliveryDate")::text AS type
    FROM "ClothingItem" WHERE "orderId" = ${created.id} AND "description" = 'Two-piece suit'`;
  assert.equal(storedDate.type, "date");
  assert.equal(storedDate.value, "2024-02-29");
  const [storedPrice] = await db.$queryRaw<Array<{ value: string }>>`
    SELECT "price"::text AS value FROM "ClothingItem" WHERE "orderId" = ${created.id} AND "description" = 'Two-piece suit'`;
  assert.equal(storedPrice.value, "0.10");

  stage = "cross-customer and cross-business measurement references are rejected atomically";
  const ordersBeforeInvalid = await db.order.count({ where: { businessId: businessA.id } });
  for (const measurementVersionId of [versionA2.id, versionB.id, randomUUID()]) {
    await assert.rejects(createOrder(db, identity(), {
      customerId: customerA.id,
      items: [{ description: "Invalid measurement", measurementVersionId }],
    }), status(400));
  }
  assert.equal(await db.order.count({ where: { businessId: businessA.id } }), ordersBeforeInvalid);

  stage = "listing and reading are scoped to the verified owner's business";
  assert.equal((await listOrders(db, identity())).length, 1);
  assert.equal((await listCustomerOrders(db, identity(), customerA.id)).length, 1);
  assert.equal((await listCustomerOrders(db, identity(), customerA2.id)).length, 0);
  await assert.rejects(listCustomerOrders(db, identity(ids[1]), customerA.id), status(404));
  await assert.rejects(getOrder(db, identity(ids[1]), created.id), status(404));
  await assert.rejects(getOrder(db, identity(), randomUUID()), status(404));
  assert.equal((await getOrder(db, identity(), created.id)).id, created.id);

  stage = "adding an item and editing items independently";
  const added = await addClothingItem(db, identity(), created.id, { description: "Added jacket", price: "0.30" });
  assert.equal(added.items.length, 4);
  await assert.rejects(addClothingItem(db, identity(), created.id, {
    description: "Wrong customer measurement",
    measurementVersionId: versionA2.id,
  }), status(400));
  assert.equal(await db.clothingItem.count({ where: { orderId: created.id } }), 4);
  const item1 = added.items.find((item) => item.description === "Two-piece suit")!;
  const item2 = added.items.find((item) => item.description === "Draft shirt")!;
  const item3 = added.items.find((item) => item.description === "Draft trousers")!;
  const updated = await updateClothingItem(db, identity(), created.id, item3.id, {
    revision: item3.revision,
    price: "0.30",
    notes: "  Final draft note.  ",
    deliveryDate: "2026-12-31",
  });
  assert.equal(updated.revision, 1);
  assert.equal(updated.price?.toFixed(2), "0.30");
  assert.equal(updated.notes, "Final draft note.");
  assert.equal(updated.deliveryDate?.toISOString().slice(0, 10), "2026-12-31");
  const untouched = await db.clothingItem.findUniqueOrThrow({ where: { id: item1.id } });
  assert.equal(untouched.revision, 0);
  assert.equal(untouched.price?.toFixed(2), "0.10");
  assert.equal((await db.clothingItem.findUniqueOrThrow({ where: { id: item2.id } })).revision, 0);

  const complete = orderProfile(await getOrder(db, identity(), created.id) as never);
  assert.equal(complete.draftTotal, "0.90");
  assert.equal(complete.draftTotalComplete, true);

  stage = "stale revisions conflict and optional values can be cleared";
  await assert.rejects(updateClothingItem(db, identity(), created.id, item3.id, {
    revision: item3.revision,
    description: "Stale update",
  }), status(409));
  const cleared = await updateClothingItem(db, identity(), created.id, item3.id, {
    revision: updated.revision,
    notes: "",
    price: "",
    deliveryDate: "",
    measurementVersionId: "",
  });
  assert.equal(cleared.notes, null);
  assert.equal(cleared.price, null);
  assert.equal(cleared.deliveryDate, null);
  assert.equal(cleared.measurementVersionId, null);

  stage = "maximum revision is rejected without changing the record";
  const maxed = await db.clothingItem.update({
    where: { id: item3.id },
    data: { revision: 2147483647 },
  });
  await assert.rejects(updateClothingItem(db, identity(), created.id, item3.id, {
    revision: maxed.revision,
    description: "Overflow attempt",
  }), status(409));
  const afterMax = await db.clothingItem.findUniqueOrThrow({ where: { id: item3.id } });
  assert.equal(afterMax.revision, 2147483647);
  assert.equal(afterMax.description, "Draft trousers");
  assert.equal(afterMax.price, null);

  stage = "historical measurement versions stay unchanged";
  const beforeHistory = await db.measurementVersion.findUniqueOrThrow({ where: { id: versionA.id }, include: { entries: true } });
  const afterHistory = await db.measurementVersion.findUniqueOrThrow({ where: { id: versionA.id }, include: { entries: true } });
  assert.deepEqual(
    afterHistory.entries.map((entry) => [entry.name, entry.value.toFixed(2)]),
    beforeHistory.entries.map((entry) => [entry.name, entry.value.toFixed(2)]),
  );

  stage = "maximum item count is enforced under concurrent additions";
  const nineteen = await createOrder(db, identity(), {
    customerId: customerA.id,
    items: Array.from({ length: 19 }, (_, index) => ({ description: "Limit item " + index })),
  });
  orderIds.push(nineteen.id);
  const concurrent = await Promise.allSettled([
    addClothingItem(db, identity(), nineteen.id, { description: "Concurrent A" }),
    addClothingItem(db, identity(), nineteen.id, { description: "Concurrent B" }),
  ]);
  const fulfilled = concurrent.filter((result) => result.status === "fulfilled");
  const rejected = concurrent.filter((result) => result.status === "rejected");
  assert.equal(fulfilled.length, 1, "exactly one concurrent addition must succeed");
  assert.equal(rejected.length, 1);
  assert.ok(status(409)((rejected[0] as PromiseRejectedResult).reason));
  assert.equal(await db.clothingItem.count({ where: { orderId: nineteen.id } }), 20);
  await assert.rejects(addClothingItem(db, identity(), nineteen.id, { description: "Over limit" }), status(409));

  stage = "TWENTY-item creation is atomic and rejects further additions";
  const twenty = await createOrder(db, identity(), {
    customerId: customerA.id,
    items: Array.from({ length: 20 }, (_, index) => ({ description: "Batch item " + index, price: "0.01" })),
  });
  orderIds.push(twenty.id);
  assert.equal(twenty.items.length, 20);
  assert.equal(twenty.items.reduce((sum, item) => sum.add(item.price!), new Prisma.Decimal(0)).toFixed(2), "0.20");
  await assert.rejects(addClothingItem(db, identity(), twenty.id, { description: "Twenty-one" }), status(409));

  stage = "composite foreign keys and restrictive deletion";
  await expectRejection("order with mismatched business and customer", () => db.order.create({
    data: { businessId: businessB.id, customerId: customerA.id },
  }), foreignKeyFailure);
  await expectRejection("item with mismatched order and customer", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA2.id, description: "Wrong customer" },
  }), foreignKeyFailure);
  await expectRejection("item referencing another customer's measurement", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA.id, description: "Wrong measurement", measurementVersionId: versionA2.id },
  }), foreignKeyFailure);
  await expectRejection("order deletion with items", () => db.order.delete({ where: { id: nineteen.id } }), foreignKeyFailure);
  await expectRejection("measurement deletion while referenced", () => db.measurementVersion.delete({ where: { id: versionA.id } }), foreignKeyFailure);
  await expectRejection("customer deletion with orders", () => db.customer.delete({ where: { id: customerA.id } }), foreignKeyFailure);

  stage = "database CHECK constraints reject invalid prices and revisions";
  await expectRejection("zero price", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA.id, description: "Zero price", price: new Prisma.Decimal("0") },
  }), checkFailure("ClothingItem_price_check"));
  await expectRejection("negative price", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA.id, description: "Negative price", price: new Prisma.Decimal("-1") },
  }), checkFailure("ClothingItem_price_check"));
  await expectRejection("NaN price", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA.id, description: "NaN price", price: new Prisma.Decimal("NaN") },
  }), checkFailure("ClothingItem_price_check"));
  await expectRejection("negative revision", () => db.clothingItem.create({
    data: { orderId: nineteen.id, customerId: customerA.id, description: "Negative revision", revision: -1 },
  }), checkFailure("ClothingItem_revision_check"));

  stage = "API boundary with server-supplied identities";
  const dependencies = {
    session: async (headers: Headers) => {
      const value = headers.get("x-test-session");
      if (value === "owner") return identity();
      if (value === "other") return identity(ids[1]);
      if (value === "unverified") return identity(ids[2], false);
      return null;
    },
    database: () => db,
    origin: "http://localhost:3000",
  };
  const request = (method: string, session: string, path: string, body?: unknown, origin = "http://localhost:3000") =>
    new Request("http://localhost:3000" + path, {
      method,
      headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json", "x-test-session": session },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  assert.equal((await handleOrdersRequest(request("GET", "none", "/api/orders"), dependencies)).status, 401);
  assert.equal((await handleOrdersRequest(request("GET", "unverified", "/api/orders"), dependencies)).status, 403);
  const listed = await handleOrdersRequest(request("GET", "owner", "/api/orders"), dependencies);
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  assert.equal(((await listed.json()) as { orders: unknown[] }).orders.length, 3);
  const foreignList = await handleOrdersRequest(request("GET", "other", "/api/orders"), dependencies);
  assert.equal(foreignList.status, 200);
  assert.equal(((await foreignList.json()) as { orders: unknown[] }).orders.length, 0);

  const apiCreated = await handleOrdersRequest(request("POST", "owner", "/api/orders", {
    customerId: customerA.id,
    items: [
      { description: "API draft", price: "12.34", deliveryDate: "2025-02-28" },
      { description: "API early date", deliveryDate: "0050-06-15" },
    ],
  }), dependencies);
  assert.equal(apiCreated.status, 201);
  assert.equal(apiCreated.headers.get("cache-control"), "no-store");
  const apiCreatedBody = await apiCreated.json() as { order: { id: string; items: Array<{ proposedDeliveryDate: string; proposedPrice: string }> } };
  orderIds.push(apiCreatedBody.order.id);
  assert.equal(apiCreatedBody.order.items[0].proposedDeliveryDate, "2025-02-28");
  assert.equal(apiCreatedBody.order.items[0].proposedPrice, "12.34");
  assert.equal(apiCreatedBody.order.items[1].proposedDeliveryDate, "0050-06-15");
  const [earlyDate] = await db.$queryRaw<Array<{ value: string; type: string }>>`
    SELECT "deliveryDate"::text AS value, pg_typeof("deliveryDate")::text AS type
    FROM "ClothingItem" WHERE "orderId" = ${apiCreatedBody.order.id} AND "description" = 'API early date'`;
  assert.equal(earlyDate.type, "date");
  assert.equal(earlyDate.value, "0050-06-15");

  const foreignOrder = await handleOrderRequest(request("GET", "other", "/api/orders/" + apiCreatedBody.order.id), dependencies, apiCreatedBody.order.id);
  const missingOrder = await handleOrderRequest(request("GET", "owner", "/api/orders/" + randomUUID()), dependencies, randomUUID());
  assert.equal(foreignOrder.status, 404);
  assert.equal(missingOrder.status, 404);
  assert.equal(await foreignOrder.text(), await missingOrder.text());

  const apiAdded = await handleOrderItemsRequest(request("POST", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items", {
    description: "API second item",
    measurementVersionId: versionA.id,
  }), dependencies, apiCreatedBody.order.id);
  assert.equal(apiAdded.status, 201);
  const apiAddedBody = await apiAdded.json() as { order: { items: Array<{ id: string; description: string; revision: number }> } };
  const apiItem = apiAddedBody.order.items.find((item) => item.description === "API second item");
  assert.ok(apiItem);
  const itemDetail = await handleOrderItemRequest(request("GET", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items/" + apiItem.id), dependencies, apiCreatedBody.order.id, apiItem.id);
  assert.equal(itemDetail.status, 200);
  assert.equal(itemDetail.headers.get("cache-control"), "no-store");
  const itemDetailBody = await itemDetail.json() as { item: { measurementEntries: Array<{ name: string; value: string }> } };
  assert.deepEqual(itemDetailBody.item.measurementEntries, [{ name: "Chest", value: "98.50" }]);
  const itemId = apiItem.id;
  const patched = await handleOrderItemRequest(request("PATCH", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items/" + itemId, {
    revision: 0,
    price: "20.00",
    notes: "",
    deliveryDate: "",
  }), dependencies, apiCreatedBody.order.id, itemId);
  assert.equal(patched.status, 200);
  const patchedBody = await patched.json() as { item: { revision: number; proposedPrice: string; proposedDeliveryDate: null } };
  assert.equal(patchedBody.item.revision, 1);
  assert.equal(patchedBody.item.proposedPrice, "20.00");
  assert.equal(patchedBody.item.proposedDeliveryDate, null);

  const stale = await handleOrderItemRequest(request("PATCH", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items/" + itemId, {
    revision: 0,
    description: "Stale API update",
  }), dependencies, apiCreatedBody.order.id, itemId);
  assert.equal(stale.status, 409);
  assert.equal((await handleOrderItemsRequest(request("POST", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items", {
    description: "Injected", businessId: businessB.id,
  }), dependencies, apiCreatedBody.order.id)).status, 400);
  for (const method of ["PATCH", "PUT", "DELETE"]) {
    assert.equal((await handleOrdersRequest(request(method, "owner", "/api/orders", {}), dependencies)).status, 405);
  }
  assert.equal((await handleOrdersRequest(request("GET", "owner", "/api/orders?customerId=" + customerA.id), dependencies)).status, 400);
  assert.equal((await handleOrdersRequest(request("POST", "owner", "/api/orders", {
    customerId: customerA.id, items: [{ description: "Wrong origin" }],
  }, "https://evil.example"), dependencies)).status, 403);
  assert.equal((await handleOrderItemsRequest(request("GET", "owner", "/api/orders/" + apiCreatedBody.order.id + "/items"), dependencies, apiCreatedBody.order.id)).status, 405);
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Order integration check failed: " + detail);
} finally {
  try {
    await db.clothingItem.deleteMany({ where: { orderId: { in: orderIds } } });
    await db.order.deleteMany({ where: { id: { in: orderIds } } });
    await db.measurementEntry.deleteMany({ where: { version: { customerId: { in: [customerAId, customerA2Id, customerBId] } } } });
    await db.measurementVersion.deleteMany({ where: { customerId: { in: [customerAId, customerA2Id, customerBId] } } });
    await db.customer.deleteMany({ where: { id: { in: [customerAId, customerA2Id, customerBId] } } });
    await db.business.deleteMany({ where: { id: { in: [businessAId, businessBId] } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  } catch (error) {
    failed = true;
    console.error("Order fixture cleanup failed; review this test's synthetic fixtures. " + sanitizedDiagnostic("fixture cleanup", error));
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log("Guarded order integration passed: atomic creation, exact totals, calendar dates, item concurrency, revisions, constraints and authorization. Only synthetic fixtures were used.");
