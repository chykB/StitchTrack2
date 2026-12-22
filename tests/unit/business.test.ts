import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import type { Business, PrismaClient } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import { createBusiness, currentBusiness, updateBusiness } from "../../src/modules/business/service.ts";
import { createBusinessSchema, updateBusinessSchema } from "../../src/modules/business/validation.ts";
import { handleBusinessRequest } from "../../src/modules/business/handler.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
const input = { name: "Synthetic studio", contactEmail: "studio@example.invalid" };
const full = { ...input, phone: null, timezone: "Africa/Lagos" };
const session = (id = "owner", verified = true): VerifiedSessionInput => ({ user: { id, emailVerified: verified }, session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" } });
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;
// In-memory delegate exercises domain decisions; real constraint races are separately guarded.
function fixture() {
  const rows: Business[] = [];
  const writes: unknown[] = [];
  const database = { business: {
    create: async ({ data }: { data: typeof full & { ownerId: string } }) => {
      if (rows.some(row => row.ownerId === data.ownerId)) throw { code: "P2002" };
      const row = { ...data, id: "business-" + rows.length, logoUrl: null, createdAt: new Date(), updatedAt: new Date() };
      rows.push(row); writes.push(data); return row;
    },
    findUnique: async ({ where }: { where: { ownerId: string } }) => rows.find(row => row.ownerId === where.ownerId) || null,
    findFirst: async ({ where }: { where: { ownerId: string; id: string } }) => rows.find(row => row.ownerId === where.ownerId && row.id === where.id) || null,
    update: async ({ where, data }: { where: { ownerId: string; id: string }; data: typeof full }) => {
      const row = rows.find(row => row.ownerId === where.ownerId && row.id === where.id);
      if (!row) throw { code: "P2025" };
      writes.push({ where, data }); Object.assign(row, data); return row;
    },
  } } as unknown as Pick<PrismaClient, "business">;
  const request = (method = "GET", body?: unknown, id?: string, identity = session(), headers: Record<string, string> = {}) => handleBusinessRequest(new Request("http://localhost:3000/api/business" + (id ? "/" + id : ""), {
    method, headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), { session: async () => identity, database: () => database, origin: "http://localhost:3000" }, id);
  return { database, rows, writes, request };
}

test("creation assigns the server owner, normalizes contact details and defaults Lagos without a logo", async () => {
  const f = fixture(); assert.equal(await currentBusiness(f.database, session()), null);
  const result = await createBusiness(f.database, session(), { name: " Synthetic studio ", contactEmail: " STUDIO@example.invalid " });
  assert.equal(result.created, true); assert.equal(result.business.ownerId, "owner");
  assert.equal(result.business.name, input.name); assert.equal(result.business.contactEmail, input.contactEmail);
  assert.equal(result.business.timezone, "Africa/Lagos"); assert.equal(result.business.phone, null); assert.equal(result.business.logoUrl, null);
});

test("strict profile validation rejects owner, identifier, logo and unknown fields on create and update", () => {
  for (const extra of [{ ownerId: "other" }, { owner: { connect: { id: "other" } } }, { id: "other" }, { businessId: "other" }, { logoUrl: "https://example.invalid/logo" }, { logo: null }, { logoFile: "data:image/png;base64,anything" }, { subscription: "active" }]) {
    assert.equal(createBusinessSchema.safeParse({ ...full, ...extra }).success, false);
    assert.equal(updateBusinessSchema.safeParse({ ...full, ...extra }).success, false);
  }
});

test("profile fields enforce required values, limits, timezone validity and optional phone", () => {
  for (const patch of [{ name: " " }, { name: "x".repeat(121) }, { name: "studio\nname" }, { contactEmail: "invalid" }, { timezone: "MadeUp/Zone" }, { timezone: "" }, { phone: "x".repeat(51) }]) assert.equal(createBusinessSchema.safeParse({ ...full, ...patch }).success, false);
  assert.equal(createBusinessSchema.parse({ ...input, phone: "" }).phone, null);
  assert.equal(createBusinessSchema.parse({ ...input, phone: "   " }).phone, null);
  assert.equal(updateBusinessSchema.safeParse(input).success, false);
  assert.equal(updateBusinessSchema.parse({ ...full, timezone: "Europe/London", phone: "+234 123" }).timezone, "Europe/London");
});

test("matching concurrent requests return one business and conflicting retries cannot overwrite it", async () => {
  const f = fixture();
  const outcomes = await Promise.all(Array.from({ length: 5 }, () => createBusiness(f.database, session(), input)));
  assert.equal(outcomes.filter(result => result.created).length, 1); assert.equal(f.rows.length, 1);
  assert.equal(new Set(outcomes.map(result => result.business.id)).size, 1);
  await assert.rejects(createBusiness(f.database, session(), { ...input, name: "Different" }), status(409));
  assert.equal(f.rows[0].name, input.name); assert.equal(f.writes.length, 1);
  // Identical contact details do not merge businesses belonging to different accounts.
  assert.equal((await createBusiness(f.database, session("other"), input)).created, true);
});

test("owner-scoped retrieval and update keep owner and logo immutable", async () => {
  const f = fixture(); const { business } = await createBusiness(f.database, session(), input);
  const updated = await updateBusiness(f.database, session(), business.id, { ...full, name: "Updated", timezone: "Europe/London" });
  assert.equal(updated.name, "Updated"); assert.equal(updated.ownerId, "owner"); assert.equal(updated.logoUrl, null);
  assert.equal((await currentBusiness(f.database, session()))?.name, "Updated");
  assert.deepEqual((f.writes[1] as { where: unknown }).where, { id: business.id, ownerId: "owner" });
  await assert.rejects(updateBusiness(f.database, session("other"), business.id, full), status(404));
  assert.equal(await currentBusiness(f.database, session("other")), null);
  assert.equal(f.writes.length, 2);
});

test("domain operations reject missing and unverified identity before persistence", async () => {
  const f = fixture();
  for (const identity of [null, session("owner", false)]) {
    const expected = identity ? 403 : 401;
    await assert.rejects(createBusiness(f.database, identity, input), status(expected));
    await assert.rejects(currentBusiness(f.database, identity), status(expected));
    await assert.rejects(updateBusiness(f.database, identity, "guessed", full), status(expected));
  }
  assert.equal(f.writes.length, 0);
});

test("API permits setup without subscription, returns safe DTOs and distinguishes create from retry", async () => {
  const f = fixture(); assert.deepEqual(await (await f.request()).json(), { business: null });
  const created = await f.request("POST", input); assert.equal(created.status, 201);
  const dto = (await created.json()).business;
  assert.deepEqual(Object.keys(dto).sort(), ["contactEmail", "id", "name", "phone", "timezone"]);
  assert.equal((await f.request("POST", input)).status, 200);
  assert.equal((await f.request("POST", { ...input, name: "Conflict" })).status, 409);
  assert.equal((await f.request("PATCH", { ...full, name: "New name" }, dto.id)).status, 200);
  const read = await f.request("GET", undefined, dto.id); assert.equal(read.headers.get("cache-control"), "no-store");
  assert.equal((await read.json()).business.name, "New name");
});

test("API denies anonymous/unverified access, guessed identifiers and owner injection", async () => {
  const f = fixture(); const { business } = await createBusiness(f.database, session(), input);
  for (const method of ["GET", "POST", "PATCH"]) {
    const body = method === "GET" ? undefined : full;
    const id = method === "PATCH" ? business.id : undefined;
    assert.equal((await f.request(method, body, id, null)).status, 401);
    assert.equal((await f.request(method, body, id, session("owner", false))).status, 403);
  }
  for (const id of [business.id, "missing", "../manipulated"]) {
    assert.equal((await f.request("GET", undefined, id, session("other"))).status, 404);
    assert.equal((await f.request("PATCH", full, id, session("other"))).status, 404);
  }
  for (const extra of [{ ownerId: "other" }, { logoUrl: "https://example.invalid" }, { id: business.id }]) {
    assert.equal((await f.request("POST", { ...full, ...extra })).status, 400);
    assert.equal((await f.request("PATCH", { ...full, ...extra }, business.id)).status, 400);
  }
  assert.equal(f.writes.length, 1);
});

test("API rejects foreign/missing origins, cross-site requests, oversized and non-JSON bodies", async () => {
  const f = fixture();
  for (const headers of [{ origin: "https://foreign.invalid" }, { origin: "" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[]) assert.equal((await f.request("POST", full, undefined, session(), headers)).status, 403);
  assert.equal((await f.request("POST", full, undefined, session(), { "content-type": "text/plain" })).status, 400);
  assert.equal((await f.request("POST", { ...full, name: "x".repeat(9000) })).status, 400);
  assert.equal((await f.request("DELETE")).status, 405);
  const dependencies = { session: async () => session(), database: () => f.database, origin: "http://localhost:3000" };
  assert.equal((await handleBusinessRequest(new Request("http://localhost:3000/api/business?ownerId=other"), dependencies)).status, 400);
  assert.equal((await handleBusinessRequest(new Request("http://localhost:3000/api/business", { method: "POST", headers: { origin: dependencies.origin, "content-type": "application/json" }, body: "{" }), dependencies)).status, 400);
  assert.equal(f.writes.length, 0);
});

test("unexpected provider errors expose only fixed safe response and log categories", async t => {
  const logs: unknown[] = []; t.mock.method(console, "error", (...args: unknown[]) => { logs.push(args); });
  const response = await handleBusinessRequest(new Request("http://localhost:3000/api/business"), { session: async () => session(), database: () => { throw new Error("private-provider-url-and-secret"); }, origin: "http://localhost:3000" });
  assert.equal(response.status, 503); assert.doesNotMatch(await response.text(), /private-provider/);
  assert.deepEqual(logs, [["business_request_failed"]]);
});

test("business integration refuses missing approval before opening a database", () => {
  const result = spawnSync(process.execPath, ["--import", "./scripts/load-test-env.mjs", "tests/integration/business.test.ts"], { encoding: "utf8" });
  assert.equal(result.status, 1); assert.match(result.stderr, /Business database tests refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /postgresql:|ECONNREFUSED/);
});
