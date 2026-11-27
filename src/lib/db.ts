import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { attachDatabasePool } from "@vercel/functions";
import { Pool } from "pg";
import { PrismaClient } from "@/generated/prisma/client";
import { getDatabaseUrl } from "./database-config";
import { getPostgresPoolConfig } from "./postgres-pool-config";

const databaseGlobal = globalThis as typeof globalThis & {
  stitchtrackDatabase?: PrismaClient;
};

// Construction is lazy and does not connect. Reuse one pool per warm instance.
export function getDatabase(): PrismaClient {
  const connectionString = getDatabaseUrl();
  if (!databaseGlobal.stitchtrackDatabase) {
    const pool = new Pool(getPostgresPoolConfig({ connectionString, max: 3, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 10_000 }));
    if (process.env.VERCEL === "1") attachDatabasePool(pool);
    databaseGlobal.stitchtrackDatabase = new PrismaClient({
      adapter: new PrismaPg(pool, { disposeExternalPool: true }),
    });
  }
  return databaseGlobal.stitchtrackDatabase;
}
