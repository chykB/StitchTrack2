import { randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.ts";
import { SESSION_SECONDS } from "../auth/policy.ts";

export type ClientSession = {
  id: string;
  token: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  capability: "CLIENT";
};

export type CreateClientSessionInput = {
  userId: string;
  now: Date;
  ip?: string | null;
  userAgent?: string | null;
};

function optionalSessionText(value: string | null | undefined, maxLength: number) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

// Shared CLIENT session creation for invitation acceptance and returning-client
// authentication. The caller's transaction owns commit/rollback; this helper
// only writes the fixed seven-day, non-refreshable server-owned session row.
export async function createClientSession(
  transaction: Pick<Prisma.TransactionClient, "session">,
  input: CreateClientSessionInput,
): Promise<ClientSession> {
  const now = new Date(input.now);
  const session: ClientSession = {
    id: randomUUID(),
    token: randomBytes(32).toString("hex"),
    userId: input.userId,
    expiresAt: new Date(now.getTime() + SESSION_SECONDS * 1000),
    createdAt: now,
    updatedAt: now,
    ipAddress: optionalSessionText(input.ip, 128),
    userAgent: optionalSessionText(input.userAgent, 512),
    capability: "CLIENT",
  };
  await transaction.session.create({ data: session });
  return session;
}
