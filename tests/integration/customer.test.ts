import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => { try { return approvedAuthTarget(process.argv.slice(2)); } catch { console.error("Customer database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database."); process.exit(1); } })();
const db = await openApprovedAuthDatabase(target).catch(() => { console.error("Customer test database identity or isolation could not be verified."); process.exit(1); });
const { createCustomer, getCustomer, listCustomers, searchCustomers, updateCustomer } = await import("../../src/modules/customer/service.ts");
const { handleCustomerRequest, handleCustomerSearchRequest } = await import("../../src/modules/customer/handler.ts");
const { RequestError } = await import("../../src/lib/request.ts");

const ids = [randomUUID(), randomUUID(), randomUUID()];
const identity = (id = ids[0], verified = true): VerifiedSessionInput => ({ user: { id, emailVerified: verified }, session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" } });
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;
const sharedEmail = "customer-" + ids[0] + "@example.invalid";
const sharedPhone = "+234 801 000 0000";
let stage = "fixture creation";
let failed = false;

try {
  for (const id of ids) await db.user.create({ data: { id, name: "Synthetic customer owner", email: id + "@example.invalid", emailVerified: id !== ids[2] } });
  const businessA = await db.business.create({ data: { name: "Synthetic customer studio A", contactEmail: sharedEmail, ownerId: ids[0] } });
  const businessB = await db.business.create({ data: { name: "Synthetic customer studio B", contactEmail: sharedEmail, ownerId: ids[1] } });

  stage = "anonymous and unverified authorization";
  for (const session of [null, identity(ids[2], false)]) {
    await assert.rejects(createCustomer(db, session, { fullName: "Synthetic" }), status(session ? 403 : 401));
    await assert.rejects(listCustomers(db, session), status(session ? 403 : 401));
    await assert.rejects(searchCustomers(db, session, "synthetic"), status(session ? 403 : 401));
    await assert.rejects(getCustomer(db, session, "guessed"), status(session ? 403 : 401));
  }

  stage = "creation with all supported fields and without optional contact information";
  const full = await createCustomer(db, identity(), { fullName: "  Ada A " + ids[0] + "  ", email: " " + sharedEmail.toUpperCase() + " ", phone: sharedPhone, notes: "  First line.\nSecond line.  " });
  const minimal = await createCustomer(db, identity(), { fullName: "Minimal A " + ids[0] });
  const other = await createCustomer(db, identity(ids[1]), { fullName: "Ada B " + ids[1], email: sharedEmail, phone: sharedPhone });
  assert.equal(full.businessId, businessA.id); assert.equal(full.email, sharedEmail); assert.equal(full.notes, "First line.\nSecond line.");
  assert.equal(minimal.businessId, businessA.id); assert.equal(minimal.email, null); assert.equal(minimal.phone, null); assert.equal(minimal.notes, null);
  assert.equal(other.businessId, businessB.id); assert.notEqual(full.id, other.id);

  stage = "separate records may share names and contact details";
  const duplicate = await db.customer.create({ data: { businessId: businessA.id, fullName: full.fullName, email: full.email, phone: full.phone } });
  assert.notEqual(duplicate.id, full.id);
  assert.equal(await db.customer.count({ where: { businessId: businessA.id, email: sharedEmail } }), 2);

  stage = "persistence through a separate client";
  const second = await openApprovedAuthDatabase(target);
  try {
    const persisted = await getCustomer(second, identity(), full.id);
    assert.equal(persisted.fullName, full.fullName); assert.equal(persisted.businessId, businessA.id);

    stage = "business-scoped listing and search";
    const aList = await listCustomers(second, identity());
    assert.deepEqual(aList.map((row) => row.id).sort(), [full.id, minimal.id, duplicate.id].sort());
    assert.equal((await listCustomers(second, identity(ids[1]))).length, 1);
    assert.equal((await searchCustomers(second, identity(), "Minimal A " + ids[0])).length, 1);
    assert.equal((await searchCustomers(second, identity(), "000 0000")).length, 2);
    assert.equal((await searchCustomers(second, identity(ids[1]), "Ada A " + ids[0])).length, 0);
    assert.equal((await searchCustomers(second, identity(ids[1]), "Ada B " + ids[1])).length, 1);
    assert.equal((await searchCustomers(second, identity(), "no-match")).length, 0);

    stage = "owner-scoped partial updates preserve omitted fields and customer identity";
    await assert.rejects(getCustomer(second, identity(ids[1]), full.id), status(404));
    await assert.rejects(updateCustomer(second, identity(ids[1]), full.id, { fullName: "Hijacked" }), status(404));
    const renamed = await updateCustomer(second, identity(), full.id, { fullName: "Ada A updated" });
    assert.equal(renamed.fullName, "Ada A updated");
    assert.equal(renamed.email, full.email);
    assert.equal(renamed.phone, full.phone);
    assert.equal(renamed.notes, full.notes);
    const cleared = await updateCustomer(second, identity(), full.id, { email: null, phone: "  ", notes: "" });
    assert.equal(cleared.fullName, "Ada A updated");
    assert.equal(cleared.email, null); assert.equal(cleared.phone, null); assert.equal(cleared.notes, null);
    assert.equal(cleared.id, full.id); assert.equal(cleared.businessId, businessA.id); assert.equal(cleared.createdAt.getTime(), full.createdAt.getTime());
    assert.equal((await getCustomer(second, identity(ids[1]), other.id)).fullName, "Ada B " + ids[1]);

    stage = "invalid and empty updates are rejected without changing records";
    for (const patch of [{}, { fullName: "" }, { fullName: null }, { email: "not-an-email" }, { businessId: businessB.id }, { notes: "bad\u0000note" }]) {
      await assert.rejects(updateCustomer(second, identity(), full.id, patch), status(400));
    }
    const afterRejected = await getCustomer(second, identity(), full.id);
    assert.equal(afterRejected.fullName, "Ada A updated");
    assert.equal(afterRejected.email, null);
    assert.equal(afterRejected.phone, null);
    assert.equal(afterRejected.notes, null);

    stage = "client-supplied ownership fields and identifiers are rejected";
    for (const extra of [{ businessId: businessB.id }, { ownerId: ids[1] }, { id: other.id }, { createdAt: new Date() }]) {
      await assert.rejects(createCustomer(second, identity(), { fullName: "Injected", ...extra }), status(400));
      await assert.rejects(updateCustomer(second, identity(), full.id, { fullName: "Injected", ...extra }), status(400));
    }

    stage = "database foreign key and deletion protections";
    await assert.rejects(second.customer.create({ data: { businessId: randomUUID(), fullName: "Orphan customer" } }),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "P2003");
    await assert.rejects(second.business.delete({ where: { id: businessA.id } }),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "P2003");

    stage = "API boundary with server-supplied identities";
    const request = (method: string, session: VerifiedSessionInput, id?: string, body?: unknown, query = "") =>
      handleCustomerRequest(new Request("http://localhost:3000/api/customers" + (id ? "/" + id : "") + (query ? "?" + query : ""), {
        method, headers: { origin: "http://localhost:3000", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { session: async () => session, database: () => db, origin: "http://localhost:3000" }, id);
    assert.equal((await request("GET", null)).status, 401);
    assert.equal((await request("GET", identity(ids[2], false))).status, 403);
    assert.equal((await request("GET", identity(ids[1]), full.id)).status, 404);
    assert.equal((await request("PATCH", identity(ids[1]), full.id, { fullName: "Hijacked" })).status, 404);
    assert.equal((await request("POST", identity(), undefined, { fullName: "Injected", businessId: businessB.id })).status, 400);
    assert.equal((await request("GET", identity(), undefined, undefined, "q=" + encodeURIComponent("Ada A updated"))).status, 400);
    assert.equal((await request("GET", identity(), undefined, undefined, "businessId=" + businessB.id)).status, 400);
    assert.equal((await request("GET", identity(), full.id)).status, 200);
    assert.equal((await request("GET", identity(), full.id)).headers.get("cache-control"), "no-store");

    const search = (searchSession: VerifiedSessionInput, body: unknown) =>
      handleCustomerSearchRequest(new Request("http://localhost:3000/api/customers/search", {
        method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" }, body: JSON.stringify(body),
      }), { session: async () => searchSession, database: () => db, origin: "http://localhost:3000" });
    const found = await search(identity(), { query: "Ada A updated" });
    assert.equal(found.status, 200); assert.equal(found.headers.get("cache-control"), "no-store");
    assert.equal((await found.json()).customers.length, 1);
    assert.equal((await search(identity(ids[1]), { query: "Ada A updated" })).status, 200);
    assert.equal((await (await search(identity(ids[1]), { query: "Ada A updated" })).json()).customers.length, 0);
    assert.equal((await search(null, { query: "Ada A updated" })).status, 401);
    assert.equal((await search(identity(ids[2], false), { query: "Ada A updated" })).status, 403);
    assert.equal((await search(identity(), { query: "Ada A updated", businessId: businessB.id })).status, 400);
  } finally { await second.$disconnect(); }
} catch {
  failed = true; console.error("Customer integration check failed at: " + stage);
} finally {
  try {
    await db.customer.deleteMany({ where: { business: { ownerId: { in: ids } } } });
    await db.business.deleteMany({ where: { ownerId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  } catch {
    failed = true; console.error("Customer fixture cleanup failed; review this test's synthetic fixtures.");
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log("Guarded customer integration passed: ownership, persistence, search, immutability, constraints and authorization. Only synthetic fixtures were used.");
