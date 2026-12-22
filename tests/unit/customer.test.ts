import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import type { Business, Customer, PrismaClient } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { requireCustomer, requireOwnedBusiness } from "../../src/modules/customer/authorization.ts";
import { createCustomer, getCustomer, listCustomers, searchCustomers, updateCustomer } from "../../src/modules/customer/service.ts";
import { customerSchema, customerSearchSchema, customerUpdateSchema, type CustomerFields } from "../../src/modules/customer/validation.ts";
import { handleCustomerRequest, handleCustomerSearchRequest } from "../../src/modules/customer/handler.ts";

const session = (id = "owner", verified = true): VerifiedSessionInput => ({ user: { id, emailVerified: verified }, session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" } });
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;
const stamp = (day: number) => new Date(Date.UTC(2026, 0, day, 0, 0, 0));

function business(ownerId: string): Business {
  return {
    id: "business-" + ownerId, name: "Synthetic " + ownerId, contactEmail: ownerId + "@example.invalid",
    phone: null, timezone: "Africa/Lagos", logoUrl: null, ownerId, createdAt: stamp(1), updatedAt: stamp(1),
  };
}

type SearchWhere = {
  businessId: string;
  OR?: Array<{
    fullName?: { contains: string; mode: "insensitive" };
    email?: { contains: string; mode: "insensitive" };
    phone?: { contains: string; mode: "insensitive" };
  }>;
};

function fixture() {
  const businesses = [business("owner"), business("other")];
  const customers: Customer[] = [];
  const writes: Array<{ operation: "create" | "update"; data: unknown }> = [];
  const database = {
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      const [id, businessId] = values;
      const row = customers.find((item) => item.id === id && item.businessId === businessId);
      return row ? [{ id: row.id, email: row.email }] : [];
    },
    $transaction: async (run: (client: unknown) => Promise<unknown>) => run(database),
    business: {
    findUnique: async ({ where }: { where: { ownerId: string } }) => businesses.find((row) => row.ownerId === where.ownerId) || null,
  }, clientInvitation: {
    findMany: async () => [],
  }, clientChallenge: {
    updateMany: async () => ({ count: 0 }),
  }, customer: {
    findMany: async ({ where }: { where: SearchWhere }) => {
      const term = where.OR?.[0]?.fullName?.contains.toLowerCase();
      return customers
        .filter((row) => row.businessId === where.businessId)
        .filter((row) => !term || [row.fullName, row.email, row.phone].some((value) => value?.toLowerCase().includes(term)))
        .sort((a, b) => a.fullName.localeCompare(b.fullName) || a.createdAt.getTime() - b.createdAt.getTime());
    },
    findFirst: async ({ where }: { where: { id: string; businessId: string } }) =>
      customers.find((row) => row.id === where.id && row.businessId === where.businessId) || null,
    create: async ({ data }: { data: CustomerFields & { businessId: string } }) => {
      const row: Customer = {
        id: "customer-" + customers.length, ...data,
        createdAt: stamp(10 + customers.length), updatedAt: stamp(10 + customers.length),
      };
      customers.push(row); writes.push({ operation: "create", data }); return row;
    },
    update: async ({ where, data }: { where: { id: string; businessId: string }; data: Partial<CustomerFields> }) => {
      const row = customers.find((item) => item.id === where.id && item.businessId === where.businessId);
      if (!row) throw { code: "P2025" };
      Object.assign(row, data, { updatedAt: stamp(20) }); writes.push({ operation: "update", data }); return row;
    },
  } } as unknown as Pick<PrismaClient, "business" | "customer" | "clientInvitation" | "clientChallenge" | "$transaction">;

  const request = (options: {
    method?: string; body?: unknown; id?: string; identity?: VerifiedSessionInput; query?: string; headers?: Record<string, string>;
  } = {}) => {
    const { method = "GET", body, id, identity = session(), query = "", headers = {} } = options;
    const path = "/api/customers" + (id === undefined ? "" : "/" + id) + (query ? "?" + query : "");
    return handleCustomerRequest(new Request("http://localhost:3000" + path, {
      method, headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { session: async () => identity, database: () => database, origin: "http://localhost:3000" }, id);
  };

  const searchRequest = (options: {
    method?: string; body?: unknown; identity?: VerifiedSessionInput; query?: string; headers?: Record<string, string>;
  } = {}) => {
    const { method = "POST", body, identity = session(), query = "", headers = {} } = options;
    return handleCustomerSearchRequest(new Request("http://localhost:3000/api/customers/search" + (query ? "?" + query : ""), {
      method, headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { session: async () => identity, database: () => database, origin: "http://localhost:3000" });
  };
  return { database, businesses, customers, writes, request, searchRequest };
}

test("creation derives the business from the session, normalizes fields and supports minimal records", async () => {
  const f = fixture();
  const full = await createCustomer(f.database, session(), {
    fullName: "  Ada Okafor  ", email: " ADA@Example.INVALID ", phone: " +234 801 234 5678 ", notes: "  Prefers a relaxed fit.\nSecond line.  ",
  });
  assert.equal(full.businessId, "business-owner");
  assert.equal(full.fullName, "Ada Okafor");
  assert.equal(full.email, "ada@example.invalid");
  assert.equal(full.phone, "+234 801 234 5678");
  assert.equal(full.notes, "Prefers a relaxed fit.\nSecond line.");

  const minimal = await createCustomer(f.database, session(), { fullName: "No contact details" });
  assert.equal(minimal.email, null); assert.equal(minimal.phone, null); assert.equal(minimal.notes, null);
  assert.equal(minimal.businessId, "business-owner");
  assert.equal(f.customers.length, 2);
});

test("strict validation rejects missing names, invalid email, control characters, limits and ownership fields", () => {
  for (const patch of [
    { fullName: "" }, { fullName: " " }, { fullName: "x".repeat(121) }, { fullName: "bad\nname" },
    { email: "not-an-email" }, { email: "x".repeat(240) + "@example.invalid" },
    { phone: "x".repeat(51) }, { phone: "bad\u0000phone" }, { notes: "x".repeat(2001) }, { notes: "bad\u0000note" },
  ]) assert.equal(customerSchema.safeParse({ fullName: "Valid name", ...patch }).success, false);
  for (const extra of [
    { id: "other" }, { businessId: "other" }, { ownerId: "other" }, { createdAt: new Date() },
    { updatedAt: new Date() }, { business: { connect: { id: "other" } } }, { mergedInto: "other" },
  ]) assert.equal(customerSchema.safeParse({ fullName: "Valid name", ...extra }).success, false);

  const parsed = customerSchema.parse({ fullName: " Valid name ", email: "", phone: "   ", notes: "" });
  assert.equal(parsed.fullName, "Valid name"); assert.equal(parsed.email, null); assert.equal(parsed.phone, null); assert.equal(parsed.notes, null);
  assert.equal(customerSchema.parse({ fullName: "Valid", notes: "Line one\nLine two\tTabbed" }).notes, "Line one\nLine two\tTabbed");
  assert.equal(customerSchema.safeParse({ fullName: "Valid", email: "tailor@example.invalid" }).success, true);
  assert.equal(customerSearchSchema.safeParse("x".repeat(121)).success, false);
  assert.equal(customerSearchSchema.parse(" ada "), "ada");

  // Partial updates keep omitted fields out of the parsed result and reject empty objects.
  assert.deepEqual(customerUpdateSchema.parse({ fullName: " Ada " }), { fullName: "Ada" });
  assert.deepEqual(customerUpdateSchema.parse({ email: null, phone: "  ", notes: "" }), { email: null, phone: null, notes: null });
  assert.deepEqual(customerUpdateSchema.parse({ email: " NEW@Example.INVALID " }), { email: "new@example.invalid" });
  for (const invalid of [{}, { fullName: "" }, { fullName: " " }, { fullName: null }, { fullName: "x".repeat(121) }, { email: "not-an-email" }, { phone: "bad\u0000phone" }, { businessId: "other" }, { id: "other" }, { updatedAt: new Date() }]) {
    assert.equal(customerUpdateSchema.safeParse(invalid).success, false, JSON.stringify(invalid));
  }
});

test("matching names and contact details create separate customer records, even across businesses", async () => {
  const f = fixture();
  const details = { fullName: "Matching Customer", email: "match@example.invalid", phone: "+234 000", notes: null };
  const first = await createCustomer(f.database, session(), details);
  const second = await createCustomer(f.database, session(), details);
  const other = await createCustomer(f.database, session("other"), details);
  assert.notEqual(first.id, second.id); assert.notEqual(first.id, other.id);
  assert.equal(first.businessId, "business-owner"); assert.equal(second.businessId, "business-owner");
  assert.equal(other.businessId, "business-other");
  assert.equal(f.customers.length, 3);
});

test("listing and search are business-scoped and match name, email or phone case-insensitively", async () => {
  const f = fixture();
  await createCustomer(f.database, session(), { fullName: "Ada Okafor", email: "ada@example.invalid", phone: "+234 801 111 2222", notes: null });
  await createCustomer(f.database, session(), { fullName: "Grace Bello", email: "grace@example.invalid", phone: "+234 802 333 4444", notes: null });
  await createCustomer(f.database, session("other"), { fullName: "Ada Other", email: "other@example.invalid", phone: "+234 803 555 6666", notes: null });

  const all = await listCustomers(f.database, session());
  assert.deepEqual(all.map((row) => row.fullName), ["Ada Okafor", "Grace Bello"]);
  for (const query of ["ada", "ADA", "okafor", "ada@example.invalid", "801 111", "grace"]) {
    const rows = await searchCustomers(f.database, session(), query);
    assert.equal(rows.length, 1, query); assert.equal(rows[0].fullName, query === "grace" ? "Grace Bello" : "Ada Okafor");
  }
  assert.equal((await searchCustomers(f.database, session(), "no-match")).length, 0);
  assert.equal((await searchCustomers(f.database, session("other"), "ada")).length, 1);
  assert.equal((await searchCustomers(f.database, session(), "")).length, 2);
  await assert.rejects(searchCustomers(f.database, session(), "x".repeat(121)), status(400));
});

test("retrieval and updates preserve identity and business scope while rejecting guessed identifiers", async () => {
  const f = fixture();
  const created = await createCustomer(f.database, session(), { fullName: "Ada Okafor", email: "ada@example.invalid", phone: null, notes: "Original" });
  const updated = await updateCustomer(f.database, session(), created.id, { fullName: "Ada Updated", email: "new@example.invalid", phone: "+234 1", notes: "Updated" });
  assert.equal(updated.id, created.id); assert.equal(updated.businessId, "business-owner");
  assert.equal(updated.createdAt.getTime(), created.createdAt.getTime());
  assert.equal(updated.fullName, "Ada Updated"); assert.equal(updated.email, "new@example.invalid");
  assert.equal((await getCustomer(f.database, session(), created.id)).notes, "Updated");

  await assert.rejects(getCustomer(f.database, session("other"), created.id), status(404));
  await assert.rejects(updateCustomer(f.database, session("other"), created.id, { fullName: "Hijacked" }), status(404));
  await assert.rejects(getCustomer(f.database, session(), "missing"), status(404));
  await assert.rejects(updateCustomer(f.database, session(), "../manipulated", { fullName: "Hijacked" }), status(404));
  assert.equal(f.writes.filter((write) => write.operation === "update").length, 1);
  assert.equal(f.customers[0].fullName, "Ada Updated");
});

test("partial updates preserve omitted fields while explicit null or blank values clear optional ones", async () => {
  const f = fixture();
  const created = await createCustomer(f.database, session(), { fullName: "Ada Okafor", email: "ada@example.invalid", phone: "+234 1", notes: "Original" });

  const renamed = await updateCustomer(f.database, session(), created.id, { fullName: "Ada Updated" });
  assert.equal(renamed.fullName, "Ada Updated");
  assert.equal(renamed.email, "ada@example.invalid");
  assert.equal(renamed.phone, "+234 1");
  assert.equal(renamed.notes, "Original");

  const cleared = await updateCustomer(f.database, session(), created.id, { email: null, phone: "   ", notes: "" });
  assert.equal(cleared.fullName, "Ada Updated");
  assert.equal(cleared.email, null);
  assert.equal(cleared.phone, null);
  assert.equal(cleared.notes, null);

  const normalized = await updateCustomer(f.database, session(), created.id, { email: " NEW@Example.INVALID ", phone: " +234 2 ", notes: " Line one\nLine two " });
  assert.equal(normalized.email, "new@example.invalid");
  assert.equal(normalized.phone, "+234 2");
  assert.equal(normalized.notes, "Line one\nLine two");
  assert.equal(normalized.id, created.id);
  assert.equal(normalized.businessId, "business-owner");
  assert.equal(normalized.createdAt.getTime(), created.createdAt.getTime());

  // Another business can never update this customer and its record remains unchanged.
  await assert.rejects(updateCustomer(f.database, session("other"), created.id, { fullName: "Hijacked" }), status(404));
  assert.equal(f.customers[0].fullName, "Ada Updated");
  assert.equal(f.customers[0].email, "new@example.invalid");
});

test("invalid or empty updates are rejected before persistence", async () => {
  const f = fixture();
  const created = await createCustomer(f.database, session(), { fullName: "Ada Okafor", email: "ada@example.invalid", phone: "+234 1", notes: "Original" });
  const writesBefore = f.writes.length;

  for (const patch of [
    {}, { fullName: "" }, { fullName: " " }, { fullName: null }, { fullName: "x".repeat(121) },
    { email: "not-an-email" }, { phone: "bad\u0000phone" }, { notes: "bad\u0000note" },
    { businessId: "other" }, { ownerId: "other" }, { id: "other" }, { createdAt: new Date() }, { mergedInto: "other" },
  ]) {
    await assert.rejects(updateCustomer(f.database, session(), created.id, patch), status(400), JSON.stringify(patch));
  }

  assert.equal(f.writes.length, writesBefore);
  assert.equal(f.customers[0].fullName, "Ada Okafor");
  assert.equal(f.customers[0].email, "ada@example.invalid");
  assert.equal(f.customers[0].phone, "+234 1");
  assert.equal(f.customers[0].notes, "Original");
});

test("authorization rejects anonymous, unverified and business-less identities before persistence", async () => {
  const f = fixture();
  for (const identity of [null, session("owner", false)]) {
    const expected = identity ? 403 : 401;
    await assert.rejects(createCustomer(f.database, identity, { fullName: "Synthetic" }), status(expected));
    await assert.rejects(listCustomers(f.database, identity), status(expected));
    await assert.rejects(searchCustomers(f.database, identity, "synthetic"), status(expected));
    await assert.rejects(getCustomer(f.database, identity, "customer-0"), status(expected));
    await assert.rejects(updateCustomer(f.database, identity, "customer-0", { fullName: "Synthetic" }), status(expected));
  }
  for (const call of [
    () => createCustomer(f.database, session("no-business"), { fullName: "Synthetic" }),
    () => listCustomers(f.database, session("no-business")),
    () => searchCustomers(f.database, session("no-business"), "synthetic"),
    () => getCustomer(f.database, session("no-business"), "customer-0"),
    () => updateCustomer(f.database, session("no-business"), "customer-0", { fullName: "Synthetic" }),
  ]) await assert.rejects(call, status(409));
  assert.equal(f.writes.length, 0);
});

test("authorization helpers scope the customer identifier to the derived owned business", async () => {
  const f = fixture();
  const created = await createCustomer(f.database, session(), { fullName: "Synthetic", email: null, phone: null, notes: null });
  assert.equal((await requireOwnedBusiness(f.database, session())).id, "business-owner");
  assert.equal((await requireCustomer(f.database, session(), created.id)).customer.id, created.id);
  await assert.rejects(requireCustomer(f.database, session("other"), created.id), status(404));
  await assert.rejects(requireCustomer(f.database, session(), "manipulated/../id"), status(404));
  await assert.rejects(requireOwnedBusiness(f.database, null), status(401));
  await assert.rejects(requireOwnedBusiness(f.database, session("owner", false)), status(403));
});

test("API distinguishes collection and detail operations, returns safe DTOs and no-store responses", async () => {
  const f = fixture();
  const empty = await f.request(); assert.equal(empty.status, 200); assert.equal(empty.headers.get("cache-control"), "no-store");
  assert.deepEqual(await empty.json(), { customers: [] });

  const created = await f.request({ method: "POST", body: { fullName: " Ada Okafor ", email: " ADA@Example.INVALID ", phone: "", notes: "Synthetic" } });
  assert.equal(created.status, 201); assert.equal(created.headers.get("cache-control"), "no-store");
  const customer = (await created.json()).customer;
  assert.deepEqual(Object.keys(customer).sort(), ["createdAt", "email", "fullName", "id", "notes", "phone", "updatedAt"]);
  assert.equal(customer.fullName, "Ada Okafor"); assert.equal(customer.email, "ada@example.invalid"); assert.equal(customer.phone, null);

  const list = await f.request(); assert.equal(list.status, 200); assert.equal((await list.json()).customers.length, 1);
  const search = await f.searchRequest({ body: { query: "ada" } });
  assert.equal(search.status, 200); assert.equal(search.headers.get("cache-control"), "no-store");
  assert.equal((await search.json()).customers.length, 1);
  const detail = await f.request({ id: customer.id }); assert.equal(detail.status, 200); assert.equal((await detail.json()).customer.id, customer.id);
  const updated = await f.request({ method: "PATCH", id: customer.id, body: { fullName: "Ada Updated", email: null, phone: "+234 1", notes: null } });
  assert.equal(updated.status, 200); assert.equal((await updated.json()).customer.fullName, "Ada Updated");
  assert.equal(f.customers[0].businessId, "business-owner"); assert.equal(f.customers[0].id, customer.id);

  // A partial PATCH leaves omitted fields untouched.
  const partial = await f.request({ method: "PATCH", id: customer.id, body: { notes: "Only notes changed" } });
  assert.equal(partial.status, 200);
  const partially = (await partial.json()).customer;
  assert.equal(partially.fullName, "Ada Updated");
  assert.equal(partially.email, null);
  assert.equal(partially.phone, "+234 1");
  assert.equal(partially.notes, "Only notes changed");
});

test("search API accepts only same-origin POST JSON and never reads terms from the URL", async () => {
  const f = fixture();
  await createCustomer(f.database, session(), { fullName: "Ada Okafor", email: "ada@example.invalid", phone: "+234 801 111 2222", notes: null });
  await createCustomer(f.database, session(), { fullName: "Grace Bello", email: "grace@example.invalid", phone: "+234 802 333 4444", notes: null });
  await createCustomer(f.database, session("other"), { fullName: "Ada Other", email: "other@example.invalid", phone: "+234 803 555 6666", notes: null });

  const found = await f.searchRequest({ body: { query: " ADA@example.invalid " } });
  assert.equal(found.status, 200); assert.equal(found.headers.get("cache-control"), "no-store");
  const results = (await found.json()).customers;
  assert.deepEqual(results.map((row: { fullName: string }) => row.fullName), ["Ada Okafor"]);
  assert.equal((await f.searchRequest({ body: { query: "000 0000" } })).status, 200);
  assert.equal((await (await f.searchRequest({ body: { query: "no-match" } })).json()).customers.length, 0);

  // No query parameters are accepted on either customer route.
  for (const query of ["q=ada", "query=ada", "businessId=other", "q=ada&query=ada"]) {
    assert.equal((await f.searchRequest({ query })).status, 400, query);
    assert.equal((await f.request({ query })).status, 400, query);
    assert.equal((await f.request({ id: "customer-0", query })).status, 400, query);
  }

  // Only POST is supported and terms must arrive as strict JSON.
  assert.equal((await f.searchRequest({ method: "GET" })).status, 405);
  assert.equal((await f.searchRequest({ method: "PUT", body: { query: "ada" } })).status, 405);
  for (const body of [{}, { query: "ada", businessId: "other" }, { query: "ada", ownerId: "other" }, { query: "x".repeat(121) }, { query: "bad\u0000term" }, "ada", null]) {
    assert.equal((await f.searchRequest({ body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await f.searchRequest({ body: { query: "ada" }, headers: { "content-type": "text/plain" } })).status, 400);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, headers: { origin: "" } })).status, 403);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, headers: { origin: "https://foreign.invalid" } })).status, 403);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, identity: null })).status, 401);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, identity: session("owner", false) })).status, 403);
  assert.equal((await f.searchRequest({ body: { query: "ada" }, identity: session("no-business") })).status, 409);

  // Search results remain business-scoped.
  const other = await f.searchRequest({ body: { query: "ada" }, identity: session("other") });
  assert.deepEqual((await other.json()).customers.map((row: { fullName: string }) => row.fullName), ["Ada Other"]);
});

test("API rejects cross-business access, client ownership fields, unsafe origins and unsupported methods", async () => {
  const f = fixture();
  const created = await createCustomer(f.database, session(), { fullName: "Synthetic", email: null, phone: null, notes: null });
  assert.equal((await f.request({ id: created.id, identity: session("other") })).status, 404);
  assert.equal((await f.request({ method: "PATCH", id: created.id, identity: session("other"), body: { fullName: "Hijacked" } })).status, 404);
  assert.equal((await f.request({ identity: null })).status, 401);
  assert.equal((await f.request({ identity: session("owner", false) })).status, 403);
  assert.equal((await f.request({ identity: session("no-business") })).status, 409);
  for (const extra of [{ businessId: "other" }, { ownerId: "other" }, { id: "other" }, { createdAt: new Date() }]) {
    assert.equal((await f.request({ method: "POST", body: { fullName: "Synthetic", ...extra } })).status, 400);
    assert.equal((await f.request({ method: "PATCH", id: created.id, body: { fullName: "Synthetic", ...extra } })).status, 400);
  }
  const unsafeHeaders: Record<string, string>[] = [{ origin: "https://foreign.invalid" }, { origin: "" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of unsafeHeaders) {
    assert.equal((await f.request({ method: "POST", body: { fullName: "Synthetic" }, headers })).status, 403);
  }
  for (const method of ["DELETE", "PUT"]) {
    assert.equal((await f.request({ method })).status, 405);
    assert.equal((await f.request({ method, id: created.id })).status, 405);
  }
  assert.equal(f.writes.length, 1);
});

test("API rejects unexpected query parameters, malformed and oversized bodies and non-JSON content", async () => {
  const f = fixture();
  for (const query of ["businessId=other", "ownerId=other", "q=a&q=b", "q=" + "x".repeat(121)]) {
    assert.equal((await f.request({ query })).status, 400, query);
  }
  assert.equal((await f.request({ id: "customer-0", query: "q=ada" })).status, 400);
  assert.equal((await f.request({ method: "POST", body: { fullName: "Synthetic" }, headers: { "content-type": "text/plain" } })).status, 400);
  assert.equal((await f.request({ method: "POST", body: { fullName: "x".repeat(9000) } })).status, 400);

  const dependencies = { session: async () => session(), database: () => f.database, origin: "http://localhost:3000" };
  assert.equal((await handleCustomerRequest(new Request("http://localhost:3000/api/customers", {
    method: "POST", headers: { origin: dependencies.origin, "content-type": "application/json" }, body: "{",
  }), dependencies)).status, 400);
  assert.equal(f.writes.length, 0);
});

test("unexpected provider errors expose only a fixed safe response and log category", async (t) => {
  const logs: unknown[] = []; t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const response = await handleCustomerRequest(new Request("http://localhost:3000/api/customers"), {
    session: async () => session(), database: () => { throw new Error("private-provider-url-and-secret"); }, origin: "http://localhost:3000",
  });
  assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /private-provider/);
  assert.deepEqual(logs, [["customer_request_failed"]]);
});

test("customer integration refuses missing approval before opening a database", () => {
  const result = spawnSync(process.execPath, ["--import", "./scripts/load-test-env.mjs", "tests/integration/customer.test.ts"], { encoding: "utf8" });
  assert.equal(result.status, 1); assert.match(result.stderr, /Customer database tests refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /postgresql:|ECONNREFUSED/);
});
