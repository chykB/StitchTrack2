import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
const target = (() => { try { return approvedAuthTarget(process.argv.slice(2)); } catch { console.error("Business database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database."); process.exit(1); } })();
const db = await openApprovedAuthDatabase(target).catch(() => { console.error("Business test database identity or isolation could not be verified."); process.exit(1); });
const { createBusiness, currentBusiness, updateBusiness } = await import("../../src/modules/business/service.ts");
const { handleBusinessRequest } = await import("../../src/modules/business/handler.ts");
const { requireBusinessOwner } = await import("../../src/modules/business/authorization.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const ids = [randomUUID(), randomUUID(), randomUUID()];
const identity = (id = ids[0], verified = true): VerifiedSessionInput => ({ user: { id, emailVerified: verified }, session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" } });
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;
const profile = { name: "Synthetic business integration", contactEmail: "business-" + ids[0] + "@example.invalid", phone: null, timezone: "Africa/Lagos" };
let stage = "migrated owner index state"; let failed = false;
try {
  // Developer-controlled read after isolation verification, before any fixture writes.
  const indexes = await db.$queryRaw<Array<{ indexname: string; indexdef: string }>>`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'Business'`;
  assert.equal(indexes.some(index => index.indexname === "Business_ownerId_idx"), false);
  const uniqueOwner = indexes.find(index => index.indexname === "Business_ownerId_key");
  assert.ok(uniqueOwner); assert.match(uniqueOwner.indexdef, /^CREATE UNIQUE INDEX /);
  assert.match(uniqueOwner.indexdef, /\("ownerId"\)$/);
  stage = "fixture creation";
  for (const id of ids) await db.user.create({ data: { id, name: "Synthetic business owner", email: id + "@example.invalid", emailVerified: id !== ids[2] } });
  stage = "anonymous and unverified authorization";
  for (const session of [null, identity(ids[2], false)]) {
    await assert.rejects(createBusiness(db, session, profile), status(session ? 403 : 401));
    await assert.rejects(currentBusiness(db, session), status(session ? 403 : 401));
  }
  stage = "concurrent matching creation and committed persistence";
  const second = await openApprovedAuthDatabase(target);
  try {
    const results = await Promise.all([createBusiness(db, identity(), { name: profile.name, contactEmail: profile.contactEmail }), createBusiness(second, identity(), profile)]);
    assert.deepEqual(results.map(result => result.created).sort(), [false, true]);
    assert.equal(results[0].business.id, results[1].business.id);
    assert.equal(await db.business.count({ where: { ownerId: ids[0] } }), 1);
    const persisted = await currentBusiness(second, identity()); assert.ok(persisted);
    assert.equal(persisted.timezone, "Africa/Lagos"); assert.equal(persisted.logoUrl, null); assert.equal(persisted.ownerId, ids[0]);
    stage = "database unique owner constraint";
    await assert.rejects(second.business.create({ data: { ...profile, ownerId: ids[0] } }), (error: unknown) => error !== null && typeof error === "object" && "code" in error && error.code === "P2002");
    stage = "concurrent conflicting creation";
    const conflict = await Promise.allSettled([createBusiness(db, identity(ids[1]), profile), createBusiness(second, identity(ids[1]), { ...profile, name: "Other synthetic name" })]);
    assert.equal(conflict.filter(result => result.status === "fulfilled").length, 1);
    const rejected = conflict.find(result => result.status === "rejected"); assert.ok(rejected && rejected.status === "rejected" && status(409)(rejected.reason));
    assert.equal(await db.business.count({ where: { ownerId: ids[1] } }), 1);
    stage = "owner-scoped reads, updates and immutable ownership";
    await assert.rejects(requireBusinessOwner(db, identity(ids[1]), persisted.id), status(404));
    await assert.rejects(updateBusiness(db, identity(ids[1]), persisted.id, profile), status(404));
    for (const extra of [{ ownerId: ids[1] }, { logoUrl: "https://example.invalid/logo" }, { logo: null }, { id: "guessed" }]) {
      await assert.rejects(createBusiness(db, identity(), { ...profile, ...extra }), status(400));
      await assert.rejects(updateBusiness(db, identity(), persisted.id, { ...profile, ...extra }), status(400));
    }
    await updateBusiness(db, identity(), persisted.id, { ...profile, name: "Updated synthetic studio", timezone: "Europe/London", phone: "+234 000 000" });
    const updated = await currentBusiness(second, identity()); assert.equal(updated?.name, "Updated synthetic studio"); assert.equal(updated?.ownerId, ids[0]); assert.equal(updated?.timezone, "Europe/London");
    stage = "API boundary with server-supplied identities";
    const request = (method: string, session: VerifiedSessionInput, id: string, body?: unknown) => handleBusinessRequest(new Request("http://localhost:3000/api/business/" + id, { method, headers: { origin: "http://localhost:3000", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }), { session: async () => session, database: () => db, origin: "http://localhost:3000" }, id);
    assert.equal((await request("GET", null, persisted.id)).status, 401);
    assert.equal((await request("GET", identity(ids[2], false), persisted.id)).status, 403);
    assert.equal((await request("GET", identity(ids[1]), persisted.id)).status, 404);
    assert.equal((await request("PATCH", identity(ids[1]), persisted.id, profile)).status, 404);
    assert.equal((await request("PATCH", identity(), persisted.id, { ...profile, ownerId: ids[1] })).status, 400);
    assert.equal((await request("GET", identity(), persisted.id)).status, 200);
  } finally { await second.$disconnect(); }
} catch { failed = true; console.error("Business integration check failed at: " + stage); }
finally {
  try {
    await db.business.deleteMany({ where: { ownerId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  } catch { failed = true; console.error("Business fixture cleanup failed; review this test's synthetic fixtures."); }
  await db.$disconnect();
}
if (failed) process.exitCode = 1; else console.log("Guarded business integration passed: unique ownership, concurrency, persistence and authorization. Only synthetic fixtures were used.");
