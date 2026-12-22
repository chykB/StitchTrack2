import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type {
  Business,
  ClientInvitation,
  Customer,
  PrismaClient,
} from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import { invitationEmail } from "../../src/modules/auth/email.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import { updateCustomer } from "../../src/modules/customer/service.ts";
import {
  handleInvitationCancelRequest,
  handleInvitationReissueRequest,
  handleInvitationRequest,
  type InvitationDependencies,
} from "../../src/modules/invitation/handler.ts";
import { deliverInvitation, type DeliveryDependencies } from "../../src/modules/invitation/delivery.ts";
import {
  cancelInvitation,
  invitationSummary,
  issueInvitation,
  listInvitations,
  reissueInvitation,
} from "../../src/modules/invitation/service.ts";
import { INVITATION_LIFETIME_MS, INVITATION_SEND_LIMIT } from "../../src/modules/invitation/policy.ts";
import { consumeInvitationLimit } from "../../src/modules/invitation/rate-limit.ts";
import { createInvitationToken, hashInvitationToken } from "../../src/modules/invitation/token.ts";

const ORIGIN = "http://localhost:3000";
const SECRET = "synthetic-invitation-test-secret-000000000000";

// The complete public metadata contract for an invitation. Anything outside
// this list, especially token hashes and acceptor evidence, must never appear
// in a history listing or API response.
const METADATA_KEYS = [
  "acceptedAt",
  "cancelledAt",
  "createdAt",
  "deliveryAttemptedAt",
  "deliveryState",
  "email",
  "expiresAt",
  "id",
  "state",
];

const identity = (
  userId = "owner",
  capability: "TAILOR" | "NONE" | "CLIENT" = "TAILOR",
  verified = true,
): VerifiedSessionInput => ({
  user: { id: userId, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});
const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

const stamp = (offset = 0) => new Date(Date.UTC(2026, 0, 1, 0, 0, offset));

function makeBusiness(ownerId: string, id: string): Business {
  return {
    id,
    name: "Synthetic Studio " + id,
    contactEmail: ownerId + "@example.invalid",
    phone: null,
    timezone: "Africa/Lagos",
    logoUrl: null,
    ownerId,
    createdAt: stamp(),
    updatedAt: stamp(),
  };
}

function makeCustomer(
  id: string,
  businessId: string,
  email: string | null,
  fullName = "Synthetic Client",
): Customer {
  return {
    id,
    businessId,
    fullName,
    email,
    phone: null,
    notes: null,
    createdAt: stamp(),
    updatedAt: stamp(),
  };
}

function makeInvitation(
  id: string,
  businessId: string,
  customerId: string,
  email: string,
  overrides: Partial<ClientInvitation> = {},
): ClientInvitation {
  const createdAt = overrides.createdAt ?? stamp();
  return {
    id,
    businessId,
    customerId,
    email,
    tokenHash: "a".repeat(64),
    state: "PENDING",
    deliveryState: "PENDING",
    expiresAt: new Date(createdAt.getTime() + INVITATION_LIFETIME_MS),
    deliveryAttemptedAt: null,
    smtpAcceptedAt: null,
    acceptedAt: null,
    acceptedByUserId: null,
    acceptedEmailId: null,
    cancelledAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

type Challenge = {
  id: string;
  invitationId: string;
  state: "PENDING" | "SUPERSEDED" | "CONSUMED";
  email: string;
  supersededAt: Date | null;
  createdAt: Date;
};

type FakeState = {
  businesses: Business[];
  customers: Customer[];
  invitations: ClientInvitation[];
  challenges: Challenge[];
  relationships: Array<{ id: string; businessId: string; customerId: string; state: "ACTIVE" | "REVOKED" }>;
  rateLimits: Array<{ id: string; key: string; count: number; lastRequest: bigint }>;
  messages: Array<{ to: string; subject: string; text: string; html: string }>;
};

type FakeDatabase = Pick<
  PrismaClient,
  | "business"
  | "customer"
  | "clientInvitation"
  | "clientChallenge"
  | "clientRelationship"
  | "rateLimit"
  | "$transaction"
  | "$queryRaw"
>;

function fixture(options: { email?: string | null } = {}) {
  const state: FakeState = {
    businesses: [makeBusiness("owner", "business-owner")],
    customers: [makeCustomer("customer-1", "business-owner", options.email === undefined ? "client@example.invalid" : options.email)],
    invitations: [],
    challenges: [],
    relationships: [],
    rateLimits: [],
    messages: [],
  };
  let idCounter = 0;
  let transactionTail: Promise<unknown> = Promise.resolve();

  const snapshot = () => structuredClone(state);
  const restore = (saved: FakeState) => {
    state.businesses = saved.businesses;
    state.customers = saved.customers;
    state.invitations = saved.invitations;
    state.challenges = saved.challenges;
    state.relationships = saved.relationships;
    state.rateLimits = saved.rateLimits;
  };

  const database = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("");
      if (sql.includes('FROM "ClientChallenge"')) {
        const [invitationId] = values;
        return state.challenges
          .filter((item) => item.invitationId === invitationId && item.state === "PENDING")
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((item) => ({ id: item.id, createdAt: item.createdAt }));
      }
      const [customerId, businessId] = values;
      const row = state.customers.find((item) => item.id === customerId && item.businessId === businessId);
      return row ? [{ id: row.id, email: row.email }] : [];
    },
    $transaction: async <T>(run: (client: FakeDatabase) => Promise<T>): Promise<T> => {
      const result = transactionTail.then(async () => {
        const saved = snapshot();
        try {
          return await run(database as unknown as FakeDatabase);
        } catch (error) {
          restore(saved);
          throw error;
        }
      });
      transactionTail = result.then(() => undefined, () => undefined);
      return result;
    },
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) =>
        state.businesses.find((row) => row.ownerId === where.ownerId) ?? null,
    },
    customer: {
      findFirst: async ({ where }: { where: { id?: string; businessId?: string } }) =>
        state.customers.find(
          (row) => (!where.id || row.id === where.id) && (!where.businessId || row.businessId === where.businessId),
        ) ?? null,
      update: async ({
        where,
        data,
      }: {
        where: { id: string; businessId: string };
        data: Partial<Customer>;
      }) => {
        const row = state.customers.find(
          (item) => item.id === where.id && item.businessId === where.businessId,
        );
        if (!row) throw { code: "P2025" };
        Object.assign(row, data, { updatedAt: stamp(30) });
        return row;
      },
    },
    clientInvitation: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        state.invitations.find((row) =>
          Object.entries(where).every(
            ([field, value]) => row[field as keyof ClientInvitation] === value,
          ),
        ) ?? null,
      findMany: async ({
        where,
        take,
        select,
      }: {
        where: Record<string, unknown>;
        take?: number;
        select?: Record<string, boolean>;
      }) => {
        const rows = state.invitations
          .filter((row) =>
            Object.entries(where).every(
              ([field, value]) => row[field as keyof ClientInvitation] === value,
            ),
          )
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
          );
        const limited = typeof take === "number" ? rows.slice(0, take) : rows;
        if (!select) return limited;
        // Mirror Prisma's select semantics so tests observe the restricted
        // metadata contract instead of every scalar column.
        return limited.map((row) =>
          Object.fromEntries(
            Object.keys(select)
              .filter((key) => select[key])
              .map((key) => [key, row[key as keyof ClientInvitation]]),
          ),
        );
      },
      create: async ({ data }: { data: Partial<ClientInvitation> }) => {
        if (data.tokenHash && state.invitations.some((row) => row.tokenHash === data.tokenHash)) {
          throw { code: "P2002" };
        }
        if (
          data.state !== "CANCELLED" &&
          data.state !== "ACCEPTED" &&
          state.invitations.some(
            (row) => row.customerId === data.customerId && row.state === "PENDING",
          )
        ) {
          throw { code: "P2002" };
        }
        const createdAt = data.createdAt ?? new Date();
        const row = makeInvitation(
          data.id ?? "invitation-" + ++idCounter,
          data.businessId!,
          data.customerId!,
          data.email!,
          {
            ...data,
            createdAt,
            updatedAt: createdAt,
          },
        );
        state.invitations.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<ClientInvitation> }) => {
        const row = state.invitations.find((item) => item.id === where.id);
        if (!row) throw { code: "P2025" };
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<ClientInvitation>;
      }) => {
        const row = state.invitations.find((item) => item.id === where.id);
        if (!row) return { count: 0 };
        Object.assign(row, data, { updatedAt: new Date() });
        return { count: 1 };
      },
    },
    clientChallenge: {
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          invitationId?: string;
          id?: { in: string[] };
          state?: Challenge["state"];
        };
        data: Partial<Challenge>;
      }) => {
        let count = 0;
        for (const challenge of state.challenges) {
          if (
            (!where.invitationId || challenge.invitationId === where.invitationId) &&
            (!where.id?.in || where.id.in.includes(challenge.id)) &&
            (!where.state || challenge.state === where.state)
          ) {
            Object.assign(challenge, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    clientRelationship: {
      findFirst: async ({
        where,
      }: {
        where: { businessId?: string; customerId?: string; state?: string };
      }) =>
        state.relationships.find(
          (row) =>
            (!where.businessId || row.businessId === where.businessId) &&
            (!where.customerId || row.customerId === where.customerId) &&
            (!where.state || row.state === where.state),
        ) ?? null,
    },
    rateLimit: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        state.rateLimits.find((row) => row.key === where.key) ?? null,
      createMany: async ({
        data,
        skipDuplicates,
      }: {
        data: Array<Record<string, unknown>>;
        skipDuplicates?: boolean;
      }) => {
        let count = 0;
        for (const item of data) {
          if (skipDuplicates && state.rateLimits.some((row) => row.key === item.key)) continue;
          if (!skipDuplicates && state.rateLimits.some((row) => row.key === item.key)) throw { code: "P2002" };
          state.rateLimits.push({
            id: String(item.id ?? "rate-" + ++idCounter),
            key: String(item.key),
            count: Number(item.count),
            lastRequest: BigInt(item.lastRequest as number | bigint),
          });
          count += 1;
        }
        return { count };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        let count = 0;
        for (const row of state.rateLimits) {
          const matches = Object.entries(where).every(
            ([field, value]) => row[field as keyof typeof row] === value,
          );
          if (!matches) continue;
          for (const [field, value] of Object.entries(data)) {
            if (typeof value === "object" && value !== null && "increment" in value) {
              (row as unknown as Record<string, unknown>)[field] =
                Number((row as unknown as Record<string, unknown>)[field]) +
                Number((value as { increment: number }).increment);
            } else {
              (row as unknown as Record<string, unknown>)[field] = value;
            }
          }
          count += 1;
        }
        return { count };
      },
    },
  };

  const addBusiness = (ownerId: string, id = "business-" + ownerId) => {
    state.businesses.push(makeBusiness(ownerId, id));
    return id;
  };
  const addCustomer = (
    businessId: string,
    email: string | null,
    id = "customer-" + (state.customers.length + 1),
  ) => {
    const customer = makeCustomer(id, businessId, email);
    state.customers.push(customer);
    return customer;
  };
  const addRelationship = (
    businessId: string,
    customerId: string,
    relationshipState: "ACTIVE" | "REVOKED" = "ACTIVE",
  ) => {
    const relationship = {
      id: "relationship-" + (state.relationships.length + 1),
      businessId,
      customerId,
      state: relationshipState,
    };
    state.relationships.push(relationship);
    return relationship;
  };
  const addChallenge = (invitation: ClientInvitation) => {
    const createdAt = new Date();
    const challenge: Challenge = {
      id: "challenge-" + (state.challenges.length + 1),
      invitationId: invitation.id,
      state: "PENDING",
      email: invitation.email,
      supersededAt: null,
      createdAt,
    };
    state.challenges.push(challenge);
    return challenge;
  };
  const addAcceptedInvitation = (
    customer: Customer,
    overrides: Partial<ClientInvitation> = {},
  ) => {
    const invitation = makeInvitation(
      "accepted-" + (state.invitations.length + 1),
      customer.businessId,
      customer.id,
      customer.email ?? "accepted@example.invalid",
      {
        state: "ACCEPTED",
        acceptedAt: new Date(stamp().getTime() + 60_000),
        acceptedByUserId: "client",
        acceptedEmailId: "verified-client",
        ...overrides,
      },
    );
    state.invitations.push(invitation);
    return invitation;
  };

  const databaseCast = database as unknown as FakeDatabase;
  const dependencies = (
    overrides: Partial<InvitationDependencies> = {},
  ): InvitationDependencies => ({
    session: async () => identity(),
    database: () => databaseCast,
    origin: ORIGIN,
    baseUrl: ORIGIN,
    secret: SECRET,
    sendEmail: async (message) => {
      state.messages.push(message);
    },
    deliveryDeadlineMs: 25,
    ...overrides,
  });

  return {
    state,
    database: databaseCast,
    addBusiness,
    addCustomer,
    addRelationship,
    addChallenge,
    addAcceptedInvitation,
    dependencies,
  };
}

function invitationRequest(
  method: string,
  path: string,
  dependencies: InvitationDependencies,
  body: string | undefined = method === "GET" ? undefined : "{}",
  query = "",
) {
  return new Request(ORIGIN + path + (query ? "?" + query : ""), {
    method,
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body }),
  });
}

test("invitation tokens use 32 random bytes and only the SHA-256 hash is persisted", async () => {
  const first = createInvitationToken();
  const second = createInvitationToken();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
  assert.equal(hashInvitationToken(first), createHash("sha256").update(first).digest("hex"));
  assert.equal(hashInvitationToken(first).length, 64);
  assert.notEqual(hashInvitationToken(first), first);

  const f = fixture();
  const issued = await issueInvitation(f.database, identity(), "customer-1");
  assert.equal(issued.invitation.tokenHash, hashInvitationToken(issued.token));
  assert.doesNotMatch(JSON.stringify(issued.invitation), new RegExp(issued.token));
  assert.doesNotMatch(JSON.stringify(f.state.invitations), new RegExp(issued.token));
  assert.deepEqual(
    Object.keys(invitationSummary(issued.invitation)).filter((key) => /token/i.test(key)),
    [],
  );
});

test("authorized issuance normalizes the customer email and uses an exact 72-hour validity", async () => {
  const f = fixture({ email: "  Client@Example.INVALID  " });
  const before = Date.now();
  const result = await issueInvitation(f.database, identity(), "customer-1");
  const after = Date.now();

  assert.equal(result.businessName, "Synthetic Studio business-owner");
  assert.equal(result.invitation.email, "client@example.invalid");
  assert.equal(result.invitation.state, "PENDING");
  assert.equal(result.invitation.deliveryState, "PENDING");
  assert.equal(
    result.invitation.expiresAt.getTime() - result.invitation.createdAt.getTime(),
    INVITATION_LIFETIME_MS,
  );
  assert.ok(result.invitation.createdAt.getTime() >= before);
  assert.ok(result.invitation.createdAt.getTime() <= after);
  assert.ok(result.token.length > 32);

  const listed = await listInvitations(f.database, identity(), "customer-1");
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, result.invitation.id);
  assert.deepEqual(Object.keys(listed[0]).sort(), METADATA_KEYS);
  assert.doesNotMatch(JSON.stringify(listed), /token/i);
  for (const field of ["tokenHash", "smtpAcceptedAt", "acceptedByUserId", "acceptedEmailId"]) {
    assert.equal(field in listed[0], false, field + " must not be listed");
  }
});

test("NONE, CLIENT, expired, unverified and missing sessions are rejected before data access", async () => {
  const f = fixture();
  const untouched = {
    business: {
      findUnique: () => {
        throw new Error("database must not be reached");
      },
    },
    $transaction: () => {
      throw new Error("database must not be reached");
    },
  } as unknown as FakeDatabase;

  for (const session of [
    identity("owner", "NONE"),
    identity("owner", "CLIENT"),
    identity("owner", "TAILOR", false),
    { ...identity()!, session: { expiresAt: new Date(Date.now() - 1), capability: "TAILOR" } },
    null,
  ]) {
    const expected = session === null || session.session.expiresAt.getTime() < Date.now() ? 401 : 403;
    await assert.rejects(
      issueInvitation(untouched, session, "customer-1"),
      status(expected),
    );
    await assert.rejects(
      reissueInvitation(untouched, session, "customer-1"),
      status(expected),
    );
    await assert.rejects(
      cancelInvitation(untouched, session, "customer-1", "invitation-1"),
      status(expected),
    );
    await assert.rejects(
      listInvitations(untouched, session, "customer-1"),
      status(expected),
    );
  }
  assert.equal(f.state.invitations.length, 0);
});

test("cross-business and cross-customer identifiers are denied without disclosing records", async () => {
  const f = fixture();
  f.addBusiness("other");
  const otherCustomer = f.addCustomer("business-other", "other-client@example.invalid", "customer-other");

  await assert.rejects(
    issueInvitation(f.database, identity("other"), "customer-1"),
    status(404),
  );
  await assert.rejects(
    issueInvitation(f.database, identity(), otherCustomer.id),
    status(404),
  );
  await assert.rejects(
    listInvitations(f.database, identity(), otherCustomer.id),
    status(404),
  );
  await assert.rejects(
    listInvitations(f.database, identity(), "../manipulated"),
    status(404),
  );

  const otherIssued = await issueInvitation(f.database, identity("other"), otherCustomer.id);
  await assert.rejects(
    cancelInvitation(f.database, identity(), otherCustomer.id, otherIssued.invitation.id),
    status(404),
  );
  await assert.rejects(
    cancelInvitation(f.database, identity(), "customer-1", otherIssued.invitation.id),
    status(404),
  );
  await assert.rejects(
    cancelInvitation(f.database, identity(), "customer-1", "../manipulated"),
    status(404),
  );
  assert.equal(f.state.invitations.length, 1);
  assert.equal(f.state.invitations[0].customerId, otherCustomer.id);
});

test("missing or invalid customer email addresses block issuance", async () => {
  const f = fixture({ email: null });
  const invalid = f.addCustomer("business-owner", "not-an-email", "customer-invalid");
  const blank = f.addCustomer("business-owner", "   ", "customer-blank");

  for (const customerId of ["customer-1", invalid.id, blank.id]) {
    await assert.rejects(
      issueInvitation(f.database, identity(), customerId),
      status(400),
    );
  }
  assert.equal(f.state.invitations.length, 0);
});

test("an active client relationship blocks issuance while revoked history does not", async () => {
  const f = fixture();
  f.addRelationship("business-owner", "customer-1", "ACTIVE");
  await assert.rejects(
    issueInvitation(f.database, identity(), "customer-1"),
    status(409),
  );
  await assert.rejects(
    reissueInvitation(f.database, identity(), "customer-1"),
    status(409),
  );
  assert.equal(f.state.invitations.length, 0);

  f.state.relationships[0].state = "REVOKED";
  const issued = await issueInvitation(f.database, identity(), "customer-1");
  assert.equal(issued.invitation.state, "PENDING");
});

test("plain issuance rejects an unexpired pending invitation and replaces an expired one", async () => {
  const f = fixture();
  const first = await issueInvitation(f.database, identity(), "customer-1");
  await assert.rejects(
    issueInvitation(f.database, identity(), "customer-1"),
    status(409),
  );
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);

  f.state.invitations[0].expiresAt = new Date(Date.now() - 1_000);
  const replacement = await issueInvitation(f.database, identity(), "customer-1");
  assert.notEqual(replacement.invitation.id, first.invitation.id);
  assert.equal(f.state.invitations[0].state, "CANCELLED");
  assert.ok(f.state.invitations[0].cancelledAt);
  assert.equal(replacement.invitation.state, "PENDING");
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);
});

test("reissue atomically cancels the previous invitation and supersedes pending challenges", async () => {
  const f = fixture();
  const first = await issueInvitation(f.database, identity(), "customer-1");
  const challenge = f.addChallenge(first.invitation);
  const second = await reissueInvitation(f.database, identity(), "customer-1");

  assert.equal(f.state.invitations[0].state, "CANCELLED");
  assert.ok(f.state.invitations[0].cancelledAt);
  assert.equal(f.state.challenges[0].state, "SUPERSEDED");
  assert.ok(f.state.challenges[0].supersededAt);
  assert.equal(second.invitation.state, "PENDING");
  assert.notEqual(second.invitation.tokenHash, first.invitation.tokenHash);
  assert.notEqual(second.token, first.token);
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);
  assert.equal(f.state.invitations.length, 2);
  assert.equal(challenge.invitationId, first.invitation.id);
});

test("concurrent issuance and reissue cannot create duplicate pending invitations", async () => {
  const f = fixture();
  const issued = await Promise.allSettled([
    issueInvitation(f.database, identity(), "customer-1"),
    issueInvitation(f.database, identity(), "customer-1"),
  ]);
  assert.equal(issued.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(issued.filter((result) => result.status === "rejected").length, 1);
  const rejected = issued.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected" && status(409)(rejected.reason));
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);

  const reissued = await Promise.allSettled([
    reissueInvitation(f.database, identity(), "customer-1"),
    reissueInvitation(f.database, identity(), "customer-1"),
  ]);
  assert.equal(reissued.filter((result) => result.status === "fulfilled").length, 2);
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);
  assert.equal(f.state.invitations.filter((row) => row.state === "CANCELLED").length, 2);
  assert.equal(f.state.invitations.length, 3);
});

test("cancellation invalidates only pending invitations and keeps historical evidence", async () => {
  const f = fixture();
  const issued = await issueInvitation(f.database, identity(), "customer-1");
  const challenge = f.addChallenge(issued.invitation);
  const cancelled = await cancelInvitation(
    f.database,
    identity(),
    "customer-1",
    issued.invitation.id,
  );

  assert.equal(cancelled.state, "CANCELLED");
  assert.ok(cancelled.cancelledAt);
  assert.ok(cancelled.cancelledAt >= cancelled.createdAt);
  assert.equal(f.state.challenges[0].state, "SUPERSEDED");
  assert.ok(f.state.challenges[0].supersededAt);
  assert.equal(challenge.id, f.state.challenges[0].id);
  assert.equal(f.state.invitations.length, 1);

  await assert.rejects(
    cancelInvitation(f.database, identity(), "customer-1", issued.invitation.id),
    status(409),
  );

  const secondCustomer = f.addCustomer("business-owner", "second@example.invalid", "customer-2");
  const accepted = f.addAcceptedInvitation(secondCustomer);
  await assert.rejects(
    cancelInvitation(f.database, identity(), secondCustomer.id, accepted.id),
    status(409),
  );
  assert.equal(f.state.invitations.find((row) => row.id === accepted.id)?.state, "ACCEPTED");
  assert.equal(f.state.invitations.find((row) => row.id === accepted.id)?.cancelledAt, null);
});

test("customer email correction cancels pending invitations and supersedes challenges", async () => {
  const f = fixture({ email: "old@example.invalid" });
  const database = f.database as unknown as Pick<
    PrismaClient,
    "business" | "customer" | "clientInvitation" | "clientChallenge" | "$transaction"
  >;
  const first = await issueInvitation(f.database, identity(), "customer-1");
  f.addChallenge(first.invitation);

  const updated = await updateCustomer(database, identity(), "customer-1", {
    email: " NEW@Example.INVALID ",
  });
  assert.equal(updated.email, "new@example.invalid");
  assert.equal(f.state.invitations[0].state, "CANCELLED");
  assert.ok(f.state.invitations[0].cancelledAt);
  assert.equal(f.state.challenges[0].state, "SUPERSEDED");

  const second = await issueInvitation(f.database, identity(), "customer-1");
  await updateCustomer(database, identity(), "customer-1", {
    email: "new@example.invalid",
    fullName: "Renamed Client",
  });
  assert.equal(f.state.invitations.find((row) => row.id === second.invitation.id)?.state, "PENDING");

  await updateCustomer(database, identity(), "customer-1", { fullName: "Renamed Again" });
  assert.equal(f.state.invitations.find((row) => row.id === second.invitation.id)?.state, "PENDING");

  const established = f.addCustomer("business-owner", "history@example.invalid", "customer-history");
  const accepted = f.addAcceptedInvitation(established);
  const relationship = f.addRelationship("business-owner", established.id, "ACTIVE");
  await updateCustomer(database, identity(), established.id, { email: "changed@example.invalid" });
  assert.equal(
    f.state.invitations.find((row) => row.id === accepted.id)?.state,
    "ACCEPTED",
  );
  assert.equal(
    f.state.relationships.find((row) => row.id === relationship.id)?.state,
    "ACTIVE",
  );
});

test("delivery records SMTP acceptance, definitive failure and bounded uncertainty truthfully", async () => {
  const f = fixture();
  const issued = await issueInvitation(f.database, identity(), "customer-1");
  const base = {
    database: f.database as unknown as DeliveryDependencies["database"],
    baseUrl: ORIGIN,
    deadlineMs: 25,
  };

  const sent = await deliverInvitation(
    {
      ...base,
      sendEmail: async (message) => {
        f.state.messages.push(message);
      },
    },
    { invitation: issued.invitation, token: issued.token, businessName: "Synthetic Studio" },
  );
  assert.equal(sent.deliveryState, "SENT");
  assert.ok(sent.deliveryAttemptedAt);
  const sentRow = f.state.invitations.find((row) => row.id === issued.invitation.id)!;
  assert.equal(sentRow.deliveryState, "SENT");
  assert.ok(sentRow.deliveryAttemptedAt);
  assert.ok(sentRow.smtpAcceptedAt);
  assert.ok(sentRow.smtpAcceptedAt >= sentRow.deliveryAttemptedAt);

  const failed = await deliverInvitation(
    {
      ...base,
      sendEmail: async () => {
        throw new Error("smtp rejected");
      },
    },
    { invitation: issued.invitation, token: issued.token, businessName: "Synthetic Studio" },
  );
  assert.equal(failed.deliveryState, "FAILED");
  const failedRow = f.state.invitations.find((row) => row.id === issued.invitation.id)!;
  assert.equal(failedRow.deliveryState, "FAILED");
  assert.ok(failedRow.deliveryAttemptedAt);
  assert.equal(failedRow.smtpAcceptedAt, null);

  const uncertain = await deliverInvitation(
    {
      ...base,
      sendEmail: () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 100);
        }),
    },
    { invitation: issued.invitation, token: issued.token, businessName: "Synthetic Studio" },
  );
  assert.equal(uncertain.deliveryState, "UNCERTAIN");
  const uncertainRow = f.state.invitations.find((row) => row.id === issued.invitation.id)!;
  assert.equal(uncertainRow.deliveryState, "UNCERTAIN");
  assert.ok(uncertainRow.deliveryAttemptedAt);
  assert.equal(uncertainRow.smtpAcceptedAt, null);
});

test("invitation email uses the approved fragment link and contains no private order data", () => {
  const expiresAt = new Date("2026-01-03T12:00:00.000Z");
  const message = invitationEmail("client@example.invalid", {
    businessName: "Ada <Studio>",
    url: ORIGIN + "/client/invite#token=abc_DEF-123",
    expiresAt,
  });
  assert.equal(message.to, "client@example.invalid");
  assert.match(message.subject, /Ada <Studio>/);
  assert.match(message.text, /Ada <Studio>/);
  assert.match(message.text, /http:\/\/localhost:3000\/client\/invite#token=abc_DEF-123/);
  assert.match(message.text, /2026-01-03T12:00:00.000Z/);
  assert.match(message.html, /Ada &lt;Studio&gt;/);
  assert.doesNotMatch(message.html, /<Studio>/);
  for (const privateTerm of ["price", "measurement", "notes", "order", "image"]) {
    assert.doesNotMatch(message.text.toLowerCase(), new RegExp(privateTerm));
    assert.doesNotMatch(message.html.toLowerCase(), new RegExp(privateTerm));
  }
});

test("delivery-state persistence failure leaves PENDING and allows controlled reissue", async (t) => {
  const f = fixture();
  const issued = await issueInvitation(f.database, identity(), "customer-1");
  const logs: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => {
    logs.push(args);
  });

  const result = await deliverInvitation(
    {
      database: {
        clientInvitation: {
          updateMany: async () => {
            throw new Error("database unavailable");
          },
        },
      } as unknown as DeliveryDependencies["database"],
      sendEmail: async () => undefined,
      baseUrl: ORIGIN,
      deadlineMs: 25,
    },
    { invitation: issued.invitation, token: issued.token, businessName: "Synthetic Studio" },
  );
  assert.equal(result.deliveryState, "PENDING");
  assert.equal(result.deliveryAttemptedAt, null);
  assert.equal(f.state.invitations[0].deliveryState, "PENDING");
  assert.deepEqual(logs, [["invitation_delivery_state_failed"]]);
  assert.doesNotMatch(JSON.stringify(logs), new RegExp(issued.token));

  const replacement = await reissueInvitation(f.database, identity(), "customer-1");
  assert.equal(f.state.invitations[0].state, "CANCELLED");
  assert.equal(replacement.invitation.state, "PENDING");
});

test("late SMTP completion after reissue cannot reactivate or alter the replacement", async () => {
  const f = fixture();
  const first = await issueInvitation(f.database, identity(), "customer-1");
  let complete: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const delivering = deliverInvitation(
    {
      database: f.database as unknown as DeliveryDependencies["database"],
      sendEmail: () => pending,
      baseUrl: ORIGIN,
      deadlineMs: 1_000,
    },
    { invitation: first.invitation, token: first.token, businessName: "Synthetic Studio" },
  );

  const replacement = await reissueInvitation(f.database, identity(), "customer-1");
  const replacementHash = replacement.invitation.tokenHash;
  complete!();
  const result = await delivering;

  assert.equal(result.deliveryState, "SENT");
  assert.equal(f.state.invitations[0].state, "CANCELLED");
  assert.equal(f.state.invitations[0].deliveryState, "SENT");
  assert.equal(f.state.invitations[1].state, "PENDING");
  assert.equal(f.state.invitations[1].tokenHash, replacementHash);
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);
});

test("persistent invitation limits survive concurrent requests and are shared by issue and reissue", async () => {
  const f = fixture();
  const decisions = await Promise.all(
    Array.from({ length: 8 }, () =>
      consumeInvitationLimit(f.database, SECRET, "owner", "invitation-send", 60, 2),
    ),
  );
  assert.equal(decisions.filter(Boolean).length, 2);
  assert.equal(f.state.rateLimits.length, 1);
  assert.doesNotMatch(f.state.rateLimits[0].key, /owner/);
  assert.equal(
    await consumeInvitationLimit(f.database, SECRET, "owner", "invitation-send", 60, 2),
    false,
  );
  assert.equal(
    await consumeInvitationLimit(
      f.database,
      SECRET,
      "owner",
      "invitation-send",
      60,
      2,
      Date.now() + 61_000,
    ),
    true,
  );
});

test("API contracts reject unsafe mutations, enforce bounded bodies and never expose tokens", async (t) => {
  const f = fixture();
  const deps = f.dependencies();
  const logs: unknown[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => {
    logs.push(args);
  });

  const statusResponse = await handleInvitationRequest(
    invitationRequest("GET", "/api/customers/customer-1/invitations", deps),
    deps,
    "customer-1",
  );
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(await statusResponse.json(), { invitations: [] });

  for (const headers of [
    {},
    { origin: "https://foreign.invalid" },
    { origin: ORIGIN, "sec-fetch-site": "cross-site" },
  ] as Array<Record<string, string>>) {
    const response = await handleInvitationRequest(
      new Request(ORIGIN + "/api/customers/customer-1/invitations", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      }),
      deps,
      "customer-1",
    );
    assert.equal(response.status, 403);
  }

  assert.equal(
    (
      await handleInvitationRequest(
        invitationRequest("GET", "/api/customers/customer-1/invitations", deps, undefined, "x=1"),
        deps,
        "customer-1",
      )
    ).status,
    400,
  );
  for (const method of ["PUT", "PATCH", "DELETE"]) {
    assert.equal(
      (
        await handleInvitationRequest(
          invitationRequest(method, "/api/customers/customer-1/invitations", deps),
          deps,
          "customer-1",
        )
      ).status,
      405,
    );
  }
  for (const body of ["{", "[]", '{"email":"other@example.invalid"}', "null", '"text"']) {
    assert.equal(
      (
        await handleInvitationRequest(
          invitationRequest("POST", "/api/customers/customer-1/invitations", deps, body),
          deps,
          "customer-1",
        )
      ).status,
      400,
    );
  }
  assert.equal(
    (
      await handleInvitationRequest(
        invitationRequest(
          "POST",
          "/api/customers/customer-1/invitations",
          deps,
          '{"padding":"' + "x".repeat(9000) + '"}',
        ),
        deps,
        "customer-1",
      )
    ).status,
    400,
  );

  const issued = await handleInvitationRequest(
    invitationRequest("POST", "/api/customers/customer-1/invitations", deps),
    deps,
    "customer-1",
  );
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get("cache-control"), "no-store");
  const issuedBody = await issued.json();
  assert.deepEqual(Object.keys(issuedBody), ["invitation"]);
  assert.deepEqual(Object.keys(issuedBody.invitation).sort(), METADATA_KEYS);
  assert.equal(issuedBody.invitation.state, "PENDING");
  assert.equal(issuedBody.invitation.deliveryState, "SENT");
  const sent = f.state.messages.at(-1)!;
  const token = /#token=([A-Za-z0-9_-]+)/.exec(sent.text)?.[1];
  assert.ok(token);
  assert.doesNotMatch(JSON.stringify(issuedBody), new RegExp(token));
  assert.doesNotMatch(JSON.stringify(issuedBody), new RegExp(f.state.invitations[0].tokenHash));

  const historyResponse = await handleInvitationRequest(
    invitationRequest("GET", "/api/customers/customer-1/invitations", deps),
    deps,
    "customer-1",
  );
  assert.equal(historyResponse.status, 200);
  assert.equal(historyResponse.headers.get("cache-control"), "no-store");
  const historyBody = await historyResponse.json();
  assert.equal(historyBody.invitations.length, 1);
  assert.deepEqual(Object.keys(historyBody.invitations[0]).sort(), METADATA_KEYS);
  assert.doesNotMatch(JSON.stringify(historyBody), /token/i);
  assert.doesNotMatch(JSON.stringify(historyBody), new RegExp(f.state.invitations[0].tokenHash));

  const reissued = await handleInvitationReissueRequest(
    invitationRequest("POST", "/api/customers/customer-1/invitations/reissue", deps),
    deps,
    "customer-1",
  );
  assert.equal(reissued.status, 201);
  assert.notEqual((await reissued.json()).invitation.id, issuedBody.invitation.id);

  const pending = f.state.invitations.find((row) => row.state === "PENDING")!;
  const cancelled = await handleInvitationCancelRequest(
    invitationRequest(
      "POST",
      "/api/customers/customer-1/invitations/" + pending.id + "/cancel",
      deps,
    ),
    deps,
    "customer-1",
    pending.id,
  );
  assert.equal(cancelled.status, 200);
  const cancelledBody = await cancelled.json();
  assert.equal(cancelledBody.invitation.state, "CANCELLED");
  assert.deepEqual(Object.keys(cancelledBody.invitation).sort(), METADATA_KEYS);
  assert.doesNotMatch(JSON.stringify(cancelledBody), /token/i);
  assert.doesNotMatch(JSON.stringify(cancelledBody), new RegExp(f.state.invitations[0].tokenHash));

  const unavailable = await handleInvitationRequest(
    invitationRequest("POST", "/api/customers/customer-1/invitations", deps),
    {
      ...deps,
      database: () => ({ rateLimit: undefined }) as unknown as ReturnType<
        InvitationDependencies["database"]
      >,
    },
    "customer-1",
  );
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), {
    error: "Invitations are temporarily unavailable. Please try again.",
  });
  assert.deepEqual(logs, [["invitation_request_failed"]]);
});

test("invitation issuance and reissue share the persistent send limit", async () => {
  const f = fixture();
  const deps = f.dependencies();
  for (let index = 0; index < INVITATION_SEND_LIMIT.max; index += 1) {
    const response = index === 0
      ? await handleInvitationRequest(
          invitationRequest("POST", "/api/customers/customer-1/invitations", deps),
          deps,
          "customer-1",
        )
      : await handleInvitationReissueRequest(
          invitationRequest("POST", "/api/customers/customer-1/invitations/reissue", deps),
          deps,
          "customer-1",
        );
    assert.equal(response.status, 201, "request " + (index + 1));
  }
  const blocked = await handleInvitationReissueRequest(
    invitationRequest("POST", "/api/customers/customer-1/invitations/reissue", deps),
    deps,
    "customer-1",
  );
  assert.equal(blocked.status, 429);
  assert.equal(f.state.invitations.filter((row) => row.state === "PENDING").length, 1);
  assert.equal(f.state.rateLimits.length, 1);
});

test("invitation integration refuses missing approval before opening a database", () => {
  const result = spawnSync(
    process.execPath,
    ["--import", "./scripts/load-test-env.mjs", "tests/integration/invitation.test.ts"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: "postgresql://dev_role:synthetic@localhost:5432/stitchtrack_mvp_dev",
        TEST_DATABASE_URL: "postgresql://test_role:synthetic@127.0.0.1:5432/stitchtrack_mvp_test",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invitation database tests refused/);
  assert.doesNotMatch(result.stdout + result.stderr, /postgresql:|synthetic|ECONNREFUSED/);
});
