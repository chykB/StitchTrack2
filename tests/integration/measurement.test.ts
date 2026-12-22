import assert, { AssertionError } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { approvedAuthTarget, openApprovedAuthDatabase } from "../helpers/approved-auth-database.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

const target = (() => {
  try { return approvedAuthTarget(process.argv.slice(2)); }
  catch {
    console.error("Measurement database tests refused. Supply --allow-write --database APPROVED_NAME_test for the isolated local test database.");
    process.exit(1);
  }
})();
const db = await openApprovedAuthDatabase(target).catch(() => {
  console.error("Measurement test database identity or isolation could not be verified.");
  process.exit(1);
});
const { createMeasurement, listMeasurements, measurementProfile } = await import("../../src/modules/measurement/service.ts");
const { handleMeasurementRequest } = await import("../../src/modules/measurement/handler.ts");
const { RequestError } = await import("../../src/lib/request.ts");
const { Prisma } = await import("../../src/generated/prisma/client.ts");

const ids = [randomUUID(), randomUUID(), randomUUID()];
const identity = (id = ids[0], verified = true): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;

// Prisma exposes the underlying driver error through meta.driverAdapterError.
// Only stable, non-record fields are read from it for assertions and diagnostics.
type DriverCause = { kind?: unknown; originalCode?: unknown; originalMessage?: unknown; message?: unknown };

function prismaCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function driverCause(error: unknown): DriverCause | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const meta = (error as { meta?: unknown }).meta;
  if (typeof meta !== "object" || meta === null) return undefined;
  const adapterError = (meta as { driverAdapterError?: unknown }).driverAdapterError;
  if (typeof adapterError !== "object" || adapterError === null) return undefined;
  const cause = (adapterError as { cause?: unknown }).cause;
  return typeof cause === "object" && cause !== null ? (cause as DriverCause) : undefined;
}

function driverText(error: unknown): string {
  const cause = driverCause(error);
  return [cause?.message, cause?.originalMessage]
    .filter((part): part is string => typeof part === "string")
    .join(" ");
}

// A CHECK violation reaches Prisma as P2039 while the adapter keeps the
// PostgreSQL SQLSTATE and constraint name on the driver cause.
const checkFailure = (name: string) => (error: unknown) =>
  prismaCode(error) === "P2039" &&
  driverCause(error)?.originalCode === "23514" &&
  driverText(error).includes(name);

// Infinity and -Infinity exceed DECIMAL(6,2) before the CHECK runs. PostgreSQL
// rejects them with SQLSTATE 22003, which Prisma maps to P2020.
const numericOverflowFailure = (error: unknown) =>
  prismaCode(error) === "P2020" &&
  driverCause(error)?.originalCode === "22003" &&
  driverCause(error)?.kind === "ValueOutOfRange";

const foreignKeyFailure = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "P2003";

function sanitizedDiagnostic(label: string, error: unknown): string {
  const parts = [`stage="${stage}"`, `testCase="${label}"`];
  const code = prismaCode(error);
  if (code !== undefined) parts.push(`prismaCode=${code}`);
  const cause = driverCause(error);
  if (typeof cause?.originalCode === "string") parts.push(`sqlstate=${cause.originalCode}`);
  if (typeof cause?.kind === "string") parts.push(`driverKind=${cause.kind}`);
  const constraint = /check constraint "([^"]+)"/.exec(driverText(error))?.[1];
  if (constraint !== undefined) parts.push(`constraint=${constraint}`);
  return parts.join(" ");
}

class SanitizedTestFailure extends Error {}

async function expectRejection(label: string, operation: () => Promise<unknown>, expected: (error: unknown) => boolean): Promise<void> {
  testCase = label;
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new SanitizedTestFailure("Unexpected database rejection: " + sanitizedDiagnostic(label, error));
  }
  throw new SanitizedTestFailure("Expected a database rejection but the write succeeded: " + sanitizedDiagnostic(label, undefined));
}

let stage = "fixture creation";
let testCase = "fixture setup";
let failed = false;
let businessAId = "";
let businessBId = "";
let customerAId = "";
let customerBId = "";

try {
  for (const id of ids) {
    await db.user.create({ data: { id, name: "Synthetic measurement owner", email: id + "@example.invalid", emailVerified: id !== ids[2] } });
  }
  const businessA = await db.business.create({ data: { name: "Synthetic measurement studio A", contactEmail: ids[0] + "@example.invalid", ownerId: ids[0] } });
  const businessB = await db.business.create({ data: { name: "Synthetic measurement studio B", contactEmail: ids[1] + "@example.invalid", ownerId: ids[1] } });
  businessAId = businessA.id; businessBId = businessB.id;
  const customerA = await db.customer.create({ data: { businessId: businessA.id, fullName: "Synthetic measurement customer A" } });
  const customerB = await db.customer.create({ data: { businessId: businessB.id, fullName: "Synthetic measurement customer B" } });
  customerAId = customerA.id; customerBId = customerB.id;

  stage = "anonymous and unverified authorization";
  for (const session of [null, identity(ids[2], false)]) {
    await assert.rejects(listMeasurements(db, session, customerA.id), status(session ? 403 : 401));
    await assert.rejects(createMeasurement(db, session, customerA.id, {
      unit: "CENTIMETRES", entries: [{ name: "Chest", value: "98.5" }],
    }), status(session ? 403 : 401));
  }

  stage = "exact decimal persistence and normalized values";
  const first = await createMeasurement(db, identity(), customerA.id, {
    unit: "CENTIMETRES",
    note: "  First fitting.  ",
    entries: [{ name: "  Upper   Arm  ", value: "98.50" }, { name: "Waist", value: "82" }],
  });
  assert.equal(first.version, 1);
  assert.equal(first.businessId, businessA.id);
  assert.equal(first.customerId, customerA.id);
  assert.equal(first.note, "First fitting.");
  const firstProfile = measurementProfile(first as never);
  assert.deepEqual(firstProfile.entries, [{ name: "Upper Arm", value: "98.50" }, { name: "Waist", value: "82.00" }]);
  const [raw] = await db.$queryRaw<Array<{ value: string }>>`
    SELECT "value"::text AS value FROM "MeasurementEntry" WHERE "versionId" = ${first.id} AND "name" = 'Upper Arm'`;
  assert.equal(raw.value, "98.50");

  stage = "historical versions remain unchanged when a correction is added";
  const second = await createMeasurement(db, identity(), customerA.id, {
    unit: "INCHES",
    note: "Correction after fitting.",
    entries: [{ name: "Waist", value: "32.25" }],
  });
  assert.equal(second.version, 2);
  const history = (await listMeasurements(db, identity(), customerA.id)).map(measurementProfile);
  assert.deepEqual(history.map((row) => row.version), [2, 1]);
  assert.equal(history[1].note, "First fitting.");
  assert.deepEqual(history[1].entries, [{ name: "Upper Arm", value: "98.50" }, { name: "Waist", value: "82.00" }]);
  assert.deepEqual(history[0].entries, [{ name: "Waist", value: "32.25" }]);

  stage = "concurrent creation assigns unique sequential versions";
  const concurrent = await Promise.all(Array.from({ length: 3 }, (_, index) =>
    createMeasurement(db, identity(), customerA.id, {
      unit: "CENTIMETRES",
      entries: [{ name: "Concurrent " + index, value: "10.00" }],
    })));
  assert.deepEqual(concurrent.map((row) => row.version).sort((a, b) => a - b), [3, 4, 5]);
  assert.equal((await listMeasurements(db, identity(), customerA.id)).length, 5);

  stage = "cross-business and cross-customer access";
  await assert.rejects(createMeasurement(db, identity(ids[1]), customerA.id, {
    unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }],
  }), status(404));
  await assert.rejects(listMeasurements(db, identity(ids[1]), customerA.id), status(404));
  const isolated = await createMeasurement(db, identity(ids[1]), customerB.id, {
    unit: "INCHES", entries: [{ name: "Chest", value: "40" }],
  });
  assert.equal(isolated.version, 1);
  assert.equal((await listMeasurements(db, identity(ids[1]), customerB.id)).length, 1);
  assert.equal((await listMeasurements(db, identity(ids[1]), customerB.id)).some((row) => row.customerId === customerA.id), false);

  stage = "invalid and ownership-injected payloads create nothing";
  const beforeInvalid = await db.measurementVersion.count({ where: { businessId: businessA.id } });
  for (const input of [
    { unit: "CENTIMETRES", entries: [] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "0" }] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1.234" }] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }, { name: " chest ", value: "2" }] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }], businessId: businessB.id },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }], customerId: customerB.id },
  ]) {
    await assert.rejects(createMeasurement(db, identity(), customerA.id, input), status(400));
  }
  assert.equal(await db.measurementVersion.count({ where: { businessId: businessA.id } }), beforeInvalid);

  stage = "database CHECK constraints reject invalid versions and entries atomically";
  const versionsBeforeChecks = await db.measurementVersion.count({ where: { businessId: businessA.id } });
  const entriesBeforeChecks = await db.measurementEntry.count({ where: { version: { customerId: customerA.id } } });
  await expectRejection("version 0", () => db.measurementVersion.create({
    data: { businessId: businessA.id, customerId: customerA.id, version: 0, unit: "CENTIMETRES" },
  }), checkFailure("MeasurementVersion_version_check"));
  for (const value of ["0", "-1", "NaN"]) {
    await expectRejection("entry value " + value, () => db.measurementVersion.create({
      data: {
        businessId: businessA.id, customerId: customerA.id, version: 99, unit: "CENTIMETRES",
        entries: { create: [{ name: "Invalid " + value, value: new Prisma.Decimal(value), position: 0 }] },
      },
    }), checkFailure("MeasurementEntry_value_check"));
  }
  for (const value of ["Infinity", "-Infinity"]) {
    await expectRejection("entry value " + value, () => db.measurementVersion.create({
      data: {
        businessId: businessA.id, customerId: customerA.id, version: 99, unit: "CENTIMETRES",
        entries: { create: [{ name: "Invalid " + value, value: new Prisma.Decimal(value), position: 0 }] },
      },
    }), numericOverflowFailure);
  }
  await expectRejection("entry position -1", () => db.measurementVersion.create({
    data: {
      businessId: businessA.id, customerId: customerA.id, version: 98, unit: "CENTIMETRES",
      entries: { create: [{ name: "Negative position", value: new Prisma.Decimal("1.00"), position: -1 }] },
    },
  }), checkFailure("MeasurementEntry_position_check"));
  assert.equal(await db.measurementVersion.count({ where: { businessId: businessA.id } }), versionsBeforeChecks, "failed nested writes must not leave versions");
  assert.equal(await db.measurementEntry.count({ where: { version: { customerId: customerA.id } } }), entriesBeforeChecks, "failed nested writes must not leave entries");
  testCase = "stage-level assertion";

  stage = "composite foreign key and restrictive deletion";
  await assert.rejects(db.measurementVersion.create({
    data: { businessId: businessB.id, customerId: customerA.id, version: 100, unit: "CENTIMETRES" },
  }), foreignKeyFailure);
  await assert.rejects(db.customer.delete({ where: { id: customerA.id } }), foreignKeyFailure);
  await assert.rejects(db.measurementVersion.delete({ where: { id: first.id } }), foreignKeyFailure);
  await assert.rejects(db.business.delete({ where: { id: businessA.id } }), foreignKeyFailure);

  stage = "API boundary with server-supplied identities";
  const request = (method: string, session: VerifiedSessionInput, body?: unknown, query = "", customerId = customerA.id) =>
    handleMeasurementRequest(new Request("http://localhost:3000/api/customers/" + customerId + "/measurements" + query, {
      method,
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { session: async () => session, database: () => db, origin: "http://localhost:3000" }, customerId);

  assert.equal((await request("GET", null)).status, 401);
  assert.equal((await request("GET", identity(ids[2], false))).status, 403);
  assert.equal((await request("GET", identity(ids[1]))).status, 404);
  const missing = await request("GET", identity(), undefined, "", randomUUID());
  assert.equal(missing.status, 404);
  const foreign = await request("GET", identity(ids[1]));
  assert.equal(foreign.status, 404);
  assert.equal(await foreign.text(), await missing.text());
  assert.equal((await request("POST", identity(), {
    unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }], businessId: businessB.id,
  })).status, 400);
  const created = await request("POST", identity(), {
    unit: "CENTIMETRES", entries: [{ name: "API entry", value: "12.30" }],
  });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const createdBody = await created.json() as { measurement: { version: number; entries: Array<{ value: string }> } };
  assert.equal(createdBody.measurement.version, 6);
  assert.equal(createdBody.measurement.entries[0].value, "12.30");
  const listed = await request("GET", identity());
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  assert.equal((await listed.json() as { measurements: unknown[] }).measurements.length, 6);
  for (const method of ["PATCH", "PUT", "DELETE"]) assert.equal((await request(method, identity(), {})).status, 405);
  assert.equal((await request("GET", identity(), undefined, "?unit=INCHES")).status, 400);
  const foreignOrigin = await handleMeasurementRequest(new Request("http://localhost:3000/api/customers/" + customerA.id + "/measurements", {
    method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }] }),
  }), { session: async () => identity(), database: () => db, origin: "http://localhost:3000" }, customerA.id);
  assert.equal(foreignOrigin.status, 403);
} catch (error) {
  failed = true;
  const detail = error instanceof SanitizedTestFailure
    ? error.message
    : sanitizedDiagnostic(testCase, error) + (error instanceof AssertionError
      // assert.rejects appends the raw rejection reason after "Caught error:",
      // which can contain failing-row details from PostgreSQL.
      ? " assertion=" + JSON.stringify(error.message.split(/\n+Caught error:/)[0])
      : "");
  console.error("Measurement integration check failed: " + detail);
} finally {
  try {
    await db.measurementEntry.deleteMany({ where: { version: { customerId: { in: [customerAId, customerBId] } } } });
    await db.measurementVersion.deleteMany({ where: { customerId: { in: [customerAId, customerBId] } } });
    await db.customer.deleteMany({ where: { id: { in: [customerAId, customerBId] } } });
    await db.business.deleteMany({ where: { id: { in: [businessAId, businessBId] } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  } catch (error) {
    failed = true;
    console.error("Measurement fixture cleanup failed; review this test's synthetic fixtures. " + sanitizedDiagnostic("fixture cleanup", error));
  }
  await db.$disconnect();
}
if (failed) process.exitCode = 1;
else console.log("Guarded measurement integration passed: exact decimals, sequential concurrency, immutability, constraints and authorization. Only synthetic fixtures were used.");
