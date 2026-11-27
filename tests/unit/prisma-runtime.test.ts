import assert from "node:assert/strict";
import { test } from "node:test";
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { attachDatabasePool } from "@vercel/functions";
import { PrismaClient } from "../../src/generated/prisma/client.ts";

test("Prisma 7 and the pg/Vercel adapters construct and disconnect without database I/O", async (context) => {
  const connect = context.mock.method(Pool.prototype, "connect", () => { throw new Error("Database I/O forbidden in this test"); });
  const pool = new Pool({ connectionString: "postgresql://synthetic:secret@localhost:1/never_connect" });
  attachDatabasePool(pool);
  const client = new PrismaClient({ adapter: new PrismaPg(pool, { disposeExternalPool: true }) });
  assert.equal(typeof client.business.findMany, "function");
  await client.$disconnect();
  await pool.end();
  assert.equal(connect.mock.callCount(), 0);
});
