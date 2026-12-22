import { randomUUID } from "node:crypto";
import type { DBAdapter } from "better-auth/types";
import type { PrismaClient } from "../../generated/prisma/client.ts";

type LimitStore = Pick<DBAdapter, "findOne" | "create" | "incrementOne">;
type Where = Array<{ field: string; value: unknown }>;

function whereData(where: Where): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const condition of where) {
    data[condition.field] = condition.field === "lastRequest" ? BigInt(condition.value as number | bigint) : condition.value;
  }
  return data;
}

function rowData(data: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(data)) {
    result[field] = field === "lastRequest" ? BigInt(value as number | bigint) : value;
  }
  return result;
}

// Adapts the application's existing Better Auth RateLimit table to the shared
// conditional-increment helper. Conditional updates make each decision atomic
// across server instances and persistent across restarts.
export function prismaRateLimitStore(database: Pick<PrismaClient, "rateLimit">): LimitStore {
  return {
    findOne: (async ({ where }: { where: Where }) =>
      database.rateLimit.findUnique({ where: { key: where[0].value as string } })
    ) as unknown as LimitStore["findOne"],
    create: (async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: randomUUID(), ...rowData(data) };
      // ON CONFLICT DO NOTHING avoids aborting an interactive transaction on a
      // concurrent insert race, then reports the conflict to the shared helper
      // so it can re-read and retry the conditional increment.
      const created = await database.rateLimit.createMany({
        data: [row] as never,
        skipDuplicates: true,
      });
      if (created.count !== 1) throw new Error("Rate limit row already exists.");
      return row;
    }) as unknown as LimitStore["create"],
    incrementOne: (async ({ where, increment, set }: { where: Where; increment: Record<string, number>; set?: Record<string, unknown> }) => {
      const data: Record<string, unknown> = { ...(set ? rowData(set) : {}) };
      for (const [field, amount] of Object.entries(increment)) {
        data[field] = { increment: amount };
      }
      const updated = await database.rateLimit.updateMany({ where: whereData(where) as never, data: data as never });
      return updated.count === 1 ? 1 : null;
    }) as unknown as LimitStore["incrementOne"],
  };
}
