import assert from "node:assert/strict";
import { test } from "node:test";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import type { ClientTermsDatabase } from "../../src/modules/client-auth/terms-service.ts";
import {
  activeSessionSummary,
  classifyClientInviteSession,
  loadClientPortal,
} from "../../src/modules/client-auth/portal.ts";
import {
  CLIENT_TERMS_DOCUMENT,
  CLIENT_TERMS_VERSION,
} from "../../src/modules/client-auth/terms.ts";

type StoredSession = {
  id: string;
  userId: string;
  capability: string;
  expiresAt: Date;
};
type StoredUser = { id: string; email: string; emailVerified: boolean };
type StoredVerifiedEmail = { id: string; userId: string; email: string };
type StoredRelationship = {
  id: string;
  userId: string;
  email: string;
  verifiedEmailId: string;
  businessId: string;
  customerId: string;
  state: "ACTIVE" | "REVOKED";
  authorizedAt: Date;
  customerName: string;
  businessName: string;
};
type StoredTerms = {
  id: string;
  userId: string;
  termsVersion: string;
  acceptedAt: Date;
};

type State = {
  sessions?: StoredSession[];
  users?: StoredUser[];
  verifiedEmails?: StoredVerifiedEmail[];
  relationships?: StoredRelationship[];
  terms?: StoredTerms[];
  failRelationships?: boolean;
  failUsers?: boolean;
};

function makeSession(
  overrides: {
    capability?: string | null;
    expiresAt?: Date;
    email?: string;
    emailVerified?: boolean;
    userId?: string;
  } = {},
): VerifiedSessionInput {
  const raw = {
    user: {
      id: overrides.userId ?? "user-1",
      email: overrides.email ?? "client@example.invalid",
      emailVerified: overrides.emailVerified ?? true,
    },
    session: {
      id: "session-1",
      capability: overrides.capability === undefined ? "CLIENT" : overrides.capability,
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 3_600_000),
    },
  };
  return raw as unknown as VerifiedSessionInput;
}

function makeDatabase(state: State = {}): ClientTermsDatabase {
  const sessions = state.sessions ?? [];
  const users = state.users ?? [];
  const verifiedEmails = state.verifiedEmails ?? [];
  const relationships = state.relationships ?? [];
  const terms = state.terms ?? [];

  const database = {
    session: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        sessions.find((row) => row.id === where.id) ?? null,
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        if (state.failUsers) throw new Error("database unavailable");
        return users.find((row) => row.id === where.id) ?? null;
      },
    },
    verifiedEmail: {
      findFirst: async ({ where }: { where: { userId: string; email: string } }) =>
        verifiedEmails.find(
          (row) => row.userId === where.userId && row.email === where.email,
        ) ?? null,
    },
    clientTermsAcceptance: {
      findFirst: async ({
        where,
      }: {
        where: { userId: string; termsVersion?: string };
      }) =>
        terms.find(
          (row) =>
            row.userId === where.userId &&
            (!where.termsVersion || row.termsVersion === where.termsVersion),
        ) ?? null,
    },
    clientRelationship: {
      findFirst: async ({
        where,
      }: {
        where: {
          userId: string;
          email: string;
          verifiedEmailId: string;
          state: string;
        };
      }) =>
        relationships.find(
          (row) =>
            row.userId === where.userId &&
            row.email === where.email &&
            row.verifiedEmailId === where.verifiedEmailId &&
            row.state === where.state,
        ) ?? null,
      findMany: async ({
        where,
      }: {
        where: {
          userId: string;
          email: string;
          verifiedEmailId: string;
          state: string;
        };
      }) => {
        if (state.failRelationships) throw new Error("database unavailable");
        return relationships
          .filter(
            (row) =>
              row.userId === where.userId &&
              row.email === where.email &&
              row.verifiedEmailId === where.verifiedEmailId &&
              row.state === where.state,
          )
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((row) => ({
            id: row.id,
            businessId: row.businessId,
            customerId: row.customerId,
            authorizedAt: row.authorizedAt,
            customer: {
              fullName: row.customerName,
              business: { name: row.businessName },
            },
          }));
      },
    },
  };
  return database as unknown as ClientTermsDatabase;
}

function baseState(overrides: Partial<State> = {}): State {
  return {
    sessions: [
      {
        id: "session-1",
        userId: "user-1",
        capability: "CLIENT",
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    ],
    users: [{ id: "user-1", email: "client@example.invalid", emailVerified: true }],
    verifiedEmails: [
      { id: "verified-1", userId: "user-1", email: "client@example.invalid" },
    ],
    relationships: [
      {
        id: "relationship-1",
        userId: "user-1",
        email: "client@example.invalid",
        verifiedEmailId: "verified-1",
        businessId: "business-1",
        customerId: "customer-1",
        state: "ACTIVE",
        authorizedAt: new Date("2026-12-10T10:00:00.000Z"),
        customerName: "Synthetic Client",
        businessName: "Synthetic Studio",
      },
    ],
    terms: [
      {
        id: "terms-1",
        userId: "user-1",
        termsVersion: CLIENT_TERMS_VERSION,
        acceptedAt: new Date("2026-12-10T10:00:00.000Z"),
      },
    ],
    ...overrides,
  };
}

test("activeSessionSummary ignores missing, expired and malformed sessions", () => {
  assert.equal(activeSessionSummary(null), null);
  assert.equal(
    activeSessionSummary(
      makeSession({ expiresAt: new Date(1_000) }),
      2_000,
    ),
    null,
  );
  assert.equal(
    activeSessionSummary(
      makeSession({ expiresAt: new Date(2_000) }),
      2_000,
    ),
    null,
  );

  assert.deepEqual(
    activeSessionSummary(
      makeSession({
        capability: "TAILOR",
        email: "  Tailor@Example.Invalid ",
        expiresAt: new Date(5_000),
      }),
      2_000,
    ),
    { email: "tailor@example.invalid", capability: "TAILOR" },
  );

  assert.deepEqual(
    activeSessionSummary(
      makeSession({
        capability: null,
        email: "",
        expiresAt: new Date(5_000),
      }),
      2_000,
    ),
    { email: null, capability: null },
  );
});

test("classifyClientInviteSession allows an active client while refusing other sessions", () => {
  const now = 5_000;
  assert.deepEqual(
    classifyClientInviteSession(null, now),
    { state: "anonymous" },
  );
  assert.deepEqual(
    classifyClientInviteSession(
      makeSession({ expiresAt: new Date(now - 1) }),
      now,
    ),
    { state: "anonymous" },
  );
  assert.deepEqual(
    classifyClientInviteSession(
      makeSession({
        capability: "CLIENT",
        email: "  Client@Example.Invalid ",
        expiresAt: new Date(now + 1),
      }),
      now,
    ),
    { state: "client", email: "client@example.invalid" },
  );
  for (const session of [
    makeSession({
      capability: "TAILOR",
      email: "tailor@example.invalid",
      expiresAt: new Date(now + 1),
    }),
    makeSession({
      capability: "CLIENT",
      email: "",
      expiresAt: new Date(now + 1),
    }),
    makeSession({
      capability: null,
      email: "client@example.invalid",
      expiresAt: new Date(now + 1),
    }),
  ]) {
    const result = classifyClientInviteSession(session, now);
    assert.equal(result.state, "conflict");
  }
});

test("loadClientPortal sends signed-out visitors to authentication", async () => {
  assert.deepEqual(
    await loadClientPortal(makeDatabase(), null),
    { state: "unauthenticated" },
  );
});

test("loadClientPortal reports an active non-client session as a conflict", async () => {
  const state = await loadClientPortal(
    makeDatabase(),
    makeSession({ capability: "TAILOR", email: "tailor@example.invalid" }),
  );
  assert.deepEqual(state, {
    state: "conflict",
    email: "tailor@example.invalid",
    capability: "TAILOR",
  });
});

test("loadClientPortal treats a missing persisted session as signed out", async () => {
  const state = await loadClientPortal(
    makeDatabase(baseState({ sessions: [] })),
    makeSession(),
  );
  assert.deepEqual(state, { state: "unauthenticated" });
});

test("loadClientPortal denies access without an independently active relationship", async () => {
  const noRelationship = await loadClientPortal(
    makeDatabase(baseState({ relationships: [] })),
    makeSession(),
  );
  assert.deepEqual(noRelationship, { state: "no-access" });

  const foreignVerifiedEmail = await loadClientPortal(
    makeDatabase(
      baseState({
        relationships: [
          {
            id: "relationship-1",
            userId: "user-1",
            email: "client@example.invalid",
            verifiedEmailId: "other-verified",
            businessId: "business-1",
            customerId: "customer-1",
            state: "ACTIVE",
            authorizedAt: new Date("2026-12-10T10:00:00.000Z"),
            customerName: "Synthetic Client",
            businessName: "Synthetic Studio",
          },
        ],
      }),
    ),
    makeSession(),
  );
  assert.deepEqual(foreignVerifiedEmail, { state: "no-access" });
});

test("loadClientPortal gates protected relationships behind current Terms acceptance", async () => {
  const state = await loadClientPortal(
    makeDatabase(baseState({ terms: [] })),
    makeSession(),
  );
  assert.equal(state.state, "terms-required");
  if (state.state !== "terms-required") return;
  assert.equal(state.terms.version, CLIENT_TERMS_VERSION);
  assert.equal(state.terms.title, CLIENT_TERMS_DOCUMENT.title);
  assert.equal(state.terms.notice, CLIENT_TERMS_DOCUMENT.notice);
  assert.deepEqual(state.terms.sections, CLIENT_TERMS_DOCUMENT.sections);
  assert.equal(state.terms.accepted, false);
  assert.equal(state.terms.acceptedAt, null);
});

test("loadClientPortal returns only authorized relationships after Terms acceptance", async () => {
  const state = await loadClientPortal(makeDatabase(baseState()), makeSession());
  assert.equal(state.state, "ready");
  if (state.state !== "ready") return;
  assert.equal(state.email, "client@example.invalid");
  assert.equal(state.terms.accepted, true);
  assert.equal(state.relationships.length, 1);
  const relationship = state.relationships[0];
  assert.deepEqual(relationship, {
    relationshipId: "relationship-1",
    businessId: "business-1",
    businessName: "Synthetic Studio",
    customerId: "customer-1",
    customerName: "Synthetic Client",
    authorizedAt: new Date("2026-12-10T10:00:00.000Z"),
  });
  for (const forbidden of ["email", "userId", "verifiedEmailId", "tokenHash"]) {
    assert.equal(Object.hasOwn(relationship, forbidden), false);
  }
});

test("loadClientPortal supports multiple independently authorized relationships", async () => {
  const state = await loadClientPortal(
    makeDatabase(
      baseState({
        relationships: [
          {
            id: "relationship-2",
            userId: "user-1",
            email: "client@example.invalid",
            verifiedEmailId: "verified-1",
            businessId: "business-2",
            customerId: "customer-2",
            state: "ACTIVE",
            authorizedAt: new Date("2026-12-11T10:00:00.000Z"),
            customerName: "Second Synthetic Client",
            businessName: "Second Synthetic Studio",
          },
          {
            id: "relationship-1",
            userId: "user-1",
            email: "client@example.invalid",
            verifiedEmailId: "verified-1",
            businessId: "business-1",
            customerId: "customer-1",
            state: "ACTIVE",
            authorizedAt: new Date("2026-12-10T10:00:00.000Z"),
            customerName: "Synthetic Client",
            businessName: "Synthetic Studio",
          },
        ],
      }),
    ),
    makeSession(),
  );
  assert.equal(state.state, "ready");
  if (state.state !== "ready") return;
  assert.deepEqual(
    state.relationships.map((relationship) => [
      relationship.relationshipId,
      relationship.businessName,
      relationship.customerName,
    ]),
    [
      ["relationship-1", "Synthetic Studio", "Synthetic Client"],
      ["relationship-2", "Second Synthetic Studio", "Second Synthetic Client"],
    ],
  );
});

test("loadClientPortal reports unexpected authorization failures as unavailable", async () => {
  const userFailure = await loadClientPortal(
    makeDatabase(baseState({ failUsers: true })),
    makeSession(),
  );
  assert.deepEqual(userFailure, { state: "unavailable" });

  const relationshipFailure = await loadClientPortal(
    makeDatabase(baseState({ failRelationships: true })),
    makeSession(),
  );
  assert.deepEqual(relationshipFailure, { state: "unavailable" });
});
