import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestError } from "../../src/lib/request.ts";
import { requireTailorCapability, requireVerifiedIdentity, type VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { requireBusinessOwner } from "../../src/modules/business/authorization.ts";
import type { PrismaClient } from "../../src/generated/prisma/client.ts";

const session = (id = "owner", verified = true): VerifiedSessionInput => ({ user: { id, emailVerified: verified }, session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" } });
const status = (expected: number) => (error: unknown) => error instanceof RequestError && error.status === expected;
function fixture() {
  const queries: unknown[] = [];
  const owned = { id: "owned-business", ownerId: "owner", name: "Synthetic studio" };
  const database = { business: { findFirst: async ({ where }: { where: { id: string; ownerId: string } }) => {
    queries.push(where); return where.id === owned.id && where.ownerId === owned.ownerId ? owned : null;
  } } } as unknown as Pick<PrismaClient, "business">;
  return { database, queries, owned };
}
test("verified identity rejects anonymous, unverified and expired sessions", () => {
  assert.throws(() => requireVerifiedIdentity(null), status(401));
  assert.throws(() => requireVerifiedIdentity(session("owner", false)), status(403));
  const expired = session()!; expired.session.expiresAt = new Date(0);
  assert.throws(() => requireVerifiedIdentity(expired), status(401));
  assert.equal(requireVerifiedIdentity(session()), "owner");
});
test("tailor capability rejects NONE, CLIENT, missing and unverified capabilities", () => {
  assert.throws(() => requireTailorCapability(null), status(401));
  assert.throws(() => requireTailorCapability(session("owner", false)), status(403));
  assert.throws(() => requireTailorCapability({ ...session()!, session: { expiresAt: session()!.session.expiresAt } }), status(403));
  assert.throws(() => requireTailorCapability({ ...session()!, session: { ...session()!.session, capability: "NONE" } }), status(403));
  assert.throws(() => requireTailorCapability({ ...session()!, session: { ...session()!.session, capability: "CLIENT" } }), status(403));
  assert.equal(requireTailorCapability(session()), "owner");
});
test("business lookup scopes the identifier to the server session owner", async () => {
  const f = fixture();
  assert.deepEqual(await requireBusinessOwner(f.database, session(), "owned-business"), f.owned);
  assert.deepEqual(f.queries, [{ id: "owned-business", ownerId: "owner" }]);
});
test("another owner's business and missing identifiers both return safe 404s", async () => {
  const f = fixture();
  await assert.rejects(requireBusinessOwner(f.database, session("other"), "owned-business"), status(404));
  await assert.rejects(requireBusinessOwner(f.database, session(), "unknown-business"), status(404));
});
test("rejected identities and manipulated identifiers never reach the database", async () => {
  const f = fixture();
  await assert.rejects(requireBusinessOwner(f.database, null, "owned-business"), status(401));
  await assert.rejects(requireBusinessOwner(f.database, session("owner", false), "owned-business"), status(403));
  await assert.rejects(requireBusinessOwner(f.database, session(), "../owned-business"), status(404));
  assert.deepEqual(f.queries, []);
});
