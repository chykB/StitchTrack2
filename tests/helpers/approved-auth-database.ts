import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";
export function approvedAuthTarget(args: string[]) {
  if (process.env.VERCEL || process.env.STAGING_DATABASE_HOST) throw new Error("Hosted authentication tests are refused.");
  return getApprovedTestDatabase(process.env, args);
}
export async function openApprovedAuthDatabase(target: ReturnType<typeof approvedAuthTarget>) {
  const { PrismaClient } = await import("../../src/generated/prisma/client.ts");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { getPostgresPoolConfig } = await import("../../src/lib/postgres-pool-config.ts");
  const db = new PrismaClient({ adapter: new PrismaPg(getPostgresPoolConfig({ connectionString: target.connectionString, max: 3, connectionTimeoutMillis: 5000 })) });
  try {
    const developmentName = decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1));
    const [identity] = await db.$queryRaw<Array<{ database: string; role: string; developmentAccess: boolean; privileged: boolean }>>`SELECT current_database()::text AS database, current_user::text AS role,
      has_database_privilege(current_user, ${developmentName}, 'CONNECT') AS "developmentAccess",
      (SELECT rolsuper OR rolcreatedb OR rolcreaterole FROM pg_roles WHERE rolname = current_user) AS privileged`;
    if (identity.database !== target.database || identity.role !== target.role || identity.developmentAccess || identity.privileged) throw new Error();
    return db;
  } catch { await db.$disconnect(); throw new Error("Authentication test database identity or isolation could not be verified."); }
}
