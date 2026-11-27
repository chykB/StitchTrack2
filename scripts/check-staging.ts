import "./load-env.mjs";
import { getStagingDatabaseUrls } from "../src/lib/staging-database-config.ts";
import { getPostgresPoolConfig } from "../src/lib/postgres-pool-config.ts";

let disconnect: (() => Promise<void>) | undefined;
try {
  const target = getStagingDatabaseUrls(process.env);
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { PrismaClient } = await import("../src/generated/prisma/client.ts");
  const client = new PrismaClient({ adapter: new PrismaPg(getPostgresPoolConfig({ connectionString: target.pooled, max: 1, connectionTimeoutMillis: 10_000 })) });
  disconnect = () => client.$disconnect();
  const rows = await client.$queryRaw<Array<{ database: string; business_exists: boolean }>>
    `SELECT current_database() AS database, to_regclass('public."Business"') IS NOT NULL AS business_exists`;
  if (rows[0]?.database !== "stitchtrack_staging" || !rows[0]?.business_exists) throw new Error();
  console.log("Staging pooled connectivity and Business table presence verified (read-only).");
} catch {
  console.error("Staging connectivity check failed. Review approved configuration, network access, and migration state. No provider diagnostics are logged.");
  process.exitCode = 1;
} finally {
  try {
    await disconnect?.();
  } catch {
    console.error("Staging database disconnect failed; provider diagnostics are withheld.");
    process.exitCode = 1;
  }
}
