import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { getApprovedTestDatabase } from "../../src/lib/database-config.ts";

const target = (() => {
  try {
    return getApprovedTestDatabase(process.env, process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Database tests refused.");
    process.exit(1);
  }
})();

// The guard runs before loading either database library.
const { PrismaClient } = await import("../../src/generated/prisma/client.ts");
const { PrismaPg } = await import("@prisma/adapter-pg");

test("approved test database persists identity and business records and enforces constraints", async () => {
  const client = () => new PrismaClient({
    adapter: new PrismaPg({ connectionString: target.connectionString, connectionTimeoutMillis: 5_000 }),
  });
  const writer = client();
  const reader = client();
  const userId = randomUUID();
  const duplicateId = randomUUID();
  const businessId = randomUUID();
  const orphanId = randomUUID();
  const email = userId + "@example.invalid";
  const developmentName = decodeURIComponent(new URL(process.env.DATABASE_URL!).pathname.slice(1));
  let verified = false;
  let stage = "database identity and role isolation";
  let failedStage: string | undefined;

  try {
    for (const database of [writer, reader]) {
      const [identity] = await database.$queryRaw<Array<{
        database: string; role: string; developmentAccess: boolean; privileged: boolean;
      }>>`SELECT current_database()::text AS database, current_user::text AS role,
        has_database_privilege(current_user, ${developmentName}, 'CONNECT') AS "developmentAccess",
        (SELECT rolsuper OR rolcreatedb OR rolcreaterole FROM pg_roles
          WHERE rolname = current_user) AS privileged`;
      assert.equal(identity.database, target.database);
      assert.equal(identity.role, target.role);
      assert.equal(identity.developmentAccess, false);
      assert.equal(identity.privileged, false);
    }
    verified = true;

    stage = "committed writes";
    await writer.$transaction(async (transaction) => {
      await transaction.user.create({ data: { id: userId, name: "Foundation test", email } });
      await transaction.business.create({
        data: { id: businessId, name: "Foundation test", contactEmail: email, ownerId: userId },
      });
    });

    stage = "persistence through a separate client";
    const saved = await reader.business.findUniqueOrThrow({
      where: { id: businessId }, include: { owner: true },
    });
    assert.equal(saved.owner.id, userId);
    assert.equal(saved.owner.email, email);
    assert.equal(saved.owner.emailVerified, false);
    assert.equal(saved.timezone, "Africa/Lagos");

    stage = "unique email";
    await assert.rejects(writer.user.create({
      data: { id: duplicateId, name: "Duplicate fixture", email },
    }), (error: unknown) => error instanceof Error && "code" in error && error.code === "P2002");

    stage = "required owner foreign key";
    await assert.rejects(writer.business.create({
      data: { id: orphanId, name: "Orphan fixture", contactEmail: email, ownerId: randomUUID() },
    }), (error: unknown) => error instanceof Error && "code" in error && error.code === "P2003");

    stage = "business owner deletion protection";
    await assert.rejects(writer.user.delete({ where: { id: userId } }),
      (error: unknown) => error instanceof Error && "code" in error && error.code === "P2003");
  } catch {
    failedStage = stage;
  } finally {
    try {
      // Only these randomly identified fixtures may be removed, after server identity is verified.
      if (verified) {
        await writer.$transaction([
          writer.business.deleteMany({ where: { id: { in: [businessId, orphanId] } } }),
          writer.user.deleteMany({ where: { id: { in: [userId, duplicateId] }, email } }),
        ]);
      }
    } catch {
      failedStage ??= "fixture cleanup";
    }
    const disconnects = await Promise.allSettled([writer.$disconnect(), reader.$disconnect()]);
    if (disconnects.some((result) => result.status === "rejected")) failedStage ??= "disconnect";
  }
  assert.equal(failedStage, undefined, "Persistence verification failed at: " + failedStage);
});
