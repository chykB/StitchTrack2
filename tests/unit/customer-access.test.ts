import assert from "node:assert/strict";
import { test } from "node:test";
import { RequestError } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import {
  customerClientAccess,
  type CustomerAccessDatabase,
} from "../../src/modules/client-auth/customer-access.ts";

type BusinessRow = { id: string; ownerId: string };
type CustomerRow = { id: string; businessId: string; email: string | null };
type RelationshipRow = {
  id: string;
  businessId: string;
  customerId: string;
  userId: string;
  email: string;
  verifiedEmailId: string;
  invitationId: string;
  state: "ACTIVE" | "REVOKED";
  authorizedAt: Date;
  revokedAt: Date | null;
};

function tailorSession(
  capability: "TAILOR" | "CLIENT" = "TAILOR",
  emailVerified = true,
): VerifiedSessionInput {
  return {
    user: { id: "owner-1", emailVerified },
    session: { expiresAt: new Date(Date.now() + 3_600_000), capability },
  };
}

function fixture(
  state: {
    businesses?: BusinessRow[];
    customers?: CustomerRow[];
    relationships?: RelationshipRow[];
  } = {},
) {
  let relationshipQueries = 0;
  const businesses = state.businesses ?? [{ id: "business-1", ownerId: "owner-1" }];
  const customers = state.customers ?? [
    { id: "customer-1", businessId: "business-1", email: "client@example.invalid" },
  ];
  const relationships = state.relationships ?? [];

  const database = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) =>
        businesses.find((row) => row.ownerId === where.ownerId) ?? null,
    },
    customer: {
      findFirst: async ({ where }: { where: { id: string; businessId: string } }) =>
        customers.find(
          (row) => row.id === where.id && row.businessId === where.businessId,
        ) ?? null,
    },
    clientRelationship: {
      findMany: async ({
        where,
      }: {
        where: { businessId: string; customerId: string };
      }) => {
        relationshipQueries += 1;
        return relationships
          .filter(
            (row) =>
              row.businessId === where.businessId && row.customerId === where.customerId,
          )
          .map((row) => ({
            id: row.id,
            state: row.state,
            authorizedAt: row.authorizedAt,
            revokedAt: row.revokedAt,
            userId: row.userId,
            email: row.email,
            verifiedEmailId: row.verifiedEmailId,
            invitationId: row.invitationId,
          }));
      },
    },
  };
  return {
    database: database as unknown as CustomerAccessDatabase,
    relationshipQueries: () => relationshipQueries,
  };
}

const authorizedAt = new Date("2026-12-01T09:00:00.000Z");
const revokedAt = new Date("2026-12-10T11:30:00.000Z");

test("customerClientAccess returns active and revoked history without client identities", async () => {
  const { database } = fixture({
    relationships: [
      {
        id: "relationship-active",
        businessId: "business-1",
        customerId: "customer-1",
        userId: "user-secret",
        email: "client@example.invalid",
        verifiedEmailId: "verified-secret",
        invitationId: "invitation-secret",
        state: "ACTIVE",
        authorizedAt,
        revokedAt: null,
      },
      {
        id: "relationship-revoked",
        businessId: "business-1",
        customerId: "customer-1",
        userId: "user-secret",
        email: "client@example.invalid",
        verifiedEmailId: "verified-secret",
        invitationId: "invitation-secret-2",
        state: "REVOKED",
        authorizedAt: new Date("2026-11-01T09:00:00.000Z"),
        revokedAt,
      },
    ],
  });

  const access = await customerClientAccess(database, tailorSession(), "customer-1");
  assert.deepEqual(access, {
    active: {
      id: "relationship-active",
      state: "ACTIVE",
      authorizedAt: authorizedAt.toISOString(),
      revokedAt: null,
    },
    revoked: [
      {
        id: "relationship-revoked",
        state: "REVOKED",
        authorizedAt: "2026-11-01T09:00:00.000Z",
        revokedAt: revokedAt.toISOString(),
      },
    ],
  });
  for (const relationship of [access.active!, ...access.revoked]) {
    for (const forbidden of ["userId", "email", "verifiedEmailId", "invitationId"]) {
      assert.equal(Object.hasOwn(relationship, forbidden), false);
    }
  }
});

test("customerClientAccess returns no relationships for a customer without access history", async () => {
  const { database } = fixture();
  assert.deepEqual(
    await customerClientAccess(database, tailorSession(), "customer-1"),
    { active: null, revoked: [] },
  );
});

test("customerClientAccess rejects non-tailor sessions and unverified identities", async () => {
  const { database, relationshipQueries } = fixture();
  for (const session of [
    tailorSession("CLIENT"),
    tailorSession("TAILOR", false),
  ]) {
    await assert.rejects(
      () => customerClientAccess(database, session, "customer-1"),
      (error: unknown) =>
        error instanceof RequestError && (error.status === 403 || error.status === 401),
    );
  }
  assert.equal(relationshipQueries(), 0);
});

test("customerClientAccess rejects a missing business and foreign or missing customers", async () => {
  const noBusiness = fixture({ businesses: [] });
  await assert.rejects(
    () => customerClientAccess(noBusiness.database, tailorSession(), "customer-1"),
    (error: unknown) => error instanceof RequestError && error.status === 409,
  );

  const { database, relationshipQueries } = fixture();
  for (const customerId of ["customer-foreign", "not-a-valid-customer-id!"]) {
    await assert.rejects(
      () => customerClientAccess(database, tailorSession(), customerId),
      (error: unknown) =>
        error instanceof RequestError &&
        error.status === 404 &&
        error.message === "Customer not found.",
    );
  }
  assert.equal(relationshipQueries(), 0);
});
