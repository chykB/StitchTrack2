import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  Business,
  Customer,
  MeasurementEntry,
  MeasurementVersion,
  PrismaClient,
} from "../../src/generated/prisma/client.ts";
import { Prisma } from "../../src/generated/prisma/client.ts";
import { DEFAULT_JSON_BODY_LIMIT, RequestError, readJsonBody } from "../../src/lib/request.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";
import {
  createMeasurement,
  isVersionConflict,
  listMeasurements,
  measurementProfile,
} from "../../src/modules/measurement/service.ts";
import { handleMeasurementRequest, MEASUREMENT_JSON_BODY_LIMIT } from "../../src/modules/measurement/handler.ts";
import { formatMeasurementDate } from "../../src/modules/measurement/format.ts";
import { measurementCreateSchema } from "../../src/modules/measurement/validation.ts";
import * as measurementService from "../../src/modules/measurement/service.ts";

const identity = (id = "owner", verified = true): VerifiedSessionInput => ({
  user: { id, emailVerified: verified },
  session: { expiresAt: new Date(Date.now() + 60_000), capability: "TAILOR" },
});
const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;
const stamp = (day: number) => new Date(Date.UTC(2026, 0, day, 0, 0, 0));

function business(ownerId: string): Business {
  return {
    id: "business-" + ownerId,
    name: "Synthetic " + ownerId,
    contactEmail: ownerId + "@example.invalid",
    phone: null,
    timezone: "Africa/Lagos",
    logoUrl: null,
    ownerId,
    createdAt: stamp(1),
    updatedAt: stamp(1),
  };
}

function customer(id: string, businessId: string, fullName: string): Customer {
  return {
    id,
    businessId,
    fullName,
    email: null,
    phone: null,
    notes: null,
    createdAt: stamp(2),
    updatedAt: stamp(2),
  };
}

type CreateData = {
  businessId: string;
  customerId: string;
  version: number;
  unit: string;
  note: string | null;
  entries: { create: Array<{ name: string; value: string; position: number }> };
};

function fixture(options: { race?: boolean; createErrors?: unknown[] } = {}) {
  const businesses = [business("owner"), business("other")];
  const customers = [
    customer("customer-a", "business-owner", "Synthetic A"),
    customer("customer-b", "business-other", "Synthetic B"),
  ];
  const versions: MeasurementVersion[] = [];
  const entries: MeasurementEntry[] = [];
  const writes: CreateData[] = [];
  let createCalls = 0;
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });

  const database = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) =>
        businesses.find((row) => row.ownerId === where.ownerId) || null,
    },
    customer: {
      findFirst: async ({ where }: { where: { id: string; businessId: string } }) =>
        customers.find((row) => row.id === where.id && row.businessId === where.businessId) || null,
    },
    measurementVersion: {
      findFirst: async ({ where }: { where: { businessId: string; customerId: string } }) => {
        if (options.race && waiting < 2) {
          waiting += 1;
          if (waiting === 2) release();
          await gate;
        }
        const matches = versions
          .filter((row) => row.businessId === where.businessId && row.customerId === where.customerId)
          .sort((a, b) => b.version - a.version);
        return matches[0] ? { version: matches[0].version } : null;
      },
      findMany: async ({ where }: { where: { businessId: string; customerId: string } }) =>
        versions
          .filter((row) => row.businessId === where.businessId && row.customerId === where.customerId)
          .sort((a, b) => b.version - a.version)
          .map((row) => ({
            ...row,
            entries: entries
              .filter((entry) => entry.versionId === row.id)
              .sort((a, b) => a.position - b.position),
          })),
      create: async ({ data }: { data: CreateData }) => {
        await Promise.resolve();
        createCalls += 1;
        const injected = options.createErrors?.shift();
        if (injected !== undefined) throw injected;
        if (versions.some((row) => row.customerId === data.customerId && row.version === data.version)) {
          throw {
            code: "P2002",
            meta: {
              modelName: "MeasurementVersion",
              driverAdapterError: {
                cause: {
                  kind: "UniqueConstraintViolation",
                  constraint: { index: "MeasurementVersion_customerId_version_key" },
                  table: "MeasurementVersion",
                },
              },
            },
          };
        }
        const versionRow: MeasurementVersion = {
          id: "measurement-" + versions.length,
          businessId: data.businessId,
          customerId: data.customerId,
          version: data.version,
          unit: data.unit as MeasurementVersion["unit"],
          note: data.note,
          recordedAt: stamp(10 + versions.length),
        };
        writes.push(data);
        versions.push(versionRow);
        const created = data.entries.create.map((entry, index) => {
          const row: MeasurementEntry = {
            id: "entry-" + entries.length,
            versionId: versionRow.id,
            name: entry.name,
            value: new Prisma.Decimal(entry.value),
            position: entry.position,
          };
          entries.push(row);
          void index;
          return row;
        });
        return { ...versionRow, entries: created };
      },
    },
  } as unknown as Pick<PrismaClient, "business" | "customer" | "measurementVersion">;

  const request = (input: {
    method?: string;
    body?: unknown;
    identity?: VerifiedSessionInput;
    query?: string;
    headers?: Record<string, string>;
    customerId?: string;
  } = {}) => {
    const {
      method = "GET",
      body,
      identity: session = identity(),
      query = "",
      headers = {},
      customerId = "customer-a",
    } = input;
    const path = "/api/customers/" + customerId + "/measurements" + query;
    const init: RequestInit = {
      method,
      headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
    };
    if (body !== undefined) init.body = typeof body === "string" ? body : JSON.stringify(body);
    return handleMeasurementRequest(
      new Request("http://localhost:3000" + path, init),
      { session: async () => session, database: () => database, origin: "http://localhost:3000" },
      customerId,
    );
  };

  return {
    database,
    businesses,
    customers,
    versions,
    entries,
    writes,
    request,
    get createCalls() { return createCalls; },
  };
}

const valid = {
  unit: "CENTIMETRES",
  note: "  Fitting adjustment.  ",
  entries: [
    { name: "  Chest  ", value: "98.50" },
    { name: "Waist", value: "82" },
  ],
};

test("version creation derives ownership, normalizes fields and stores exact decimals", async () => {
  const f = fixture();
  const created = await createMeasurement(f.database, identity(), "customer-a", valid);
  const profile = measurementProfile(created as never);
  assert.equal(profile.version, 1);
  assert.equal(profile.unit, "CENTIMETRES");
  assert.equal(profile.note, "Fitting adjustment.");
  assert.deepEqual(profile.entries, [
    { name: "Chest", value: "98.50" },
    { name: "Waist", value: "82.00" },
  ]);
  assert.equal(f.versions[0].businessId, "business-owner");
  assert.equal(f.versions[0].customerId, "customer-a");
  assert.deepEqual(f.entries.map((entry) => entry.position), [0, 1]);
  assert.equal(f.writes.length, 1);
});

test("versions are sequential per customer and start at one", async () => {
  const f = fixture();
  const first = await createMeasurement(f.database, identity(), "customer-a", valid);
  const second = await createMeasurement(f.database, identity(), "customer-a", {
    unit: "INCHES",
    entries: [{ name: "Chest", value: "38.75" }],
  });
  assert.equal(first.version, 1);
  assert.equal(second.version, 2);
  assert.equal(f.versions.length, 2);
  assert.equal(f.versions[0].unit, "CENTIMETRES");
  assert.equal(f.versions[1].unit, "INCHES");
});

test("concurrent creation retries the version constraint instead of duplicating numbers", async () => {
  const f = fixture({ race: true });
  const [first, second] = await Promise.all([
    createMeasurement(f.database, identity(), "customer-a", valid),
    createMeasurement(f.database, identity(), "customer-a", {
      unit: "INCHES",
      entries: [{ name: "Waist", value: "32" }],
    }),
  ]);
  assert.deepEqual([first.version, second.version].sort(), [1, 2]);
  assert.deepEqual(f.versions.map((version) => version.version).sort(), [1, 2]);
  assert.equal(f.entries.length, 3);
});

const conflict = (meta: unknown) => ({ code: "P2002", meta });
const adapterConflict = (constraint: unknown) => conflict({
  driverAdapterError: { cause: { kind: "UniqueConstraintViolation", constraint } },
});
const supportedConflict = () => adapterConflict({ index: "MeasurementVersion_customerId_version_key" });

test("only the customer/version unique constraint is recognized as a numbering conflict", () => {
  for (const error of [
    supportedConflict(),
    adapterConflict({ fields: ["customerId", "version"] }),
    adapterConflict({ fields: ["version", "customerId"] }),
    conflict({ target: ["customerId", "version"] }),
    conflict({ target: ["version", "customerId"] }),
    conflict({ target: "MeasurementVersion_customerId_version_key" }),
  ]) {
    assert.equal(isVersionConflict(error), true, JSON.stringify(error));
  }

  for (const error of [
    undefined,
    {},
    { code: "P2003", meta: {} },
    conflict({}),
    conflict({ target: [] }),
    conflict({ target: "MeasurementEntry_versionId_name_key" }),
    conflict({ target: ["versionId", "name"] }),
    adapterConflict({ index: "MeasurementEntry_versionId_name_key" }),
    adapterConflict({ fields: ["versionId", "name"] }),
    conflict({ driverAdapterError: { cause: { kind: "ForeignKeyConstraintViolation", constraint: { index: "MeasurementVersion_customerId_version_key" } } } }),
  ]) {
    assert.equal(isVersionConflict(error), false, JSON.stringify(error));
  }
});

test("a supported Prisma 7 adapter conflict retries until the version can be created", async () => {
  const f = fixture({ createErrors: [supportedConflict()] });
  const created = await createMeasurement(f.database, identity(), "customer-a", valid);
  assert.equal(created.version, 1);
  assert.equal(f.createCalls, 2);
});

test("unrelated or missing conflict metadata is surfaced without retrying", async () => {
  for (const error of [
    { code: "P2002" },
    conflict({}),
    conflict({ target: ["versionId", "name"] }),
    adapterConflict({ index: "MeasurementEntry_versionId_name_key" }),
  ]) {
    const f = fixture({ createErrors: [error] });
    await assert.rejects(
      createMeasurement(f.database, identity(), "customer-a", valid),
      (thrown) => thrown === error,
    );
    assert.equal(f.createCalls, 1);
  }
});

test("version retries stay bounded when the same conflict repeats", async () => {
  const f = fixture({ createErrors: [supportedConflict(), supportedConflict(), supportedConflict()] });
  await assert.rejects(createMeasurement(f.database, identity(), "customer-a", valid), status(409));
  assert.equal(f.createCalls, 3);
});

test("history is customer-scoped, newest first, with stable entry order", async () => {
  const f = fixture();
  await createMeasurement(f.database, identity(), "customer-a", valid);
  await createMeasurement(f.database, identity(), "customer-a", {
    unit: "INCHES",
    entries: [{ name: "Hips", value: "40" }],
  });
  const history = (await listMeasurements(f.database, identity(), "customer-a")).map(measurementProfile);
  assert.deepEqual(history.map((row) => row.version), [2, 1]);
  assert.deepEqual(history[1].entries.map((row) => row.name), ["Chest", "Waist"]);
  await assert.rejects(listMeasurements(f.database, identity(), "customer-b"), status(404));
});

test("cross-business customers and unverified sessions are rejected without writing", async () => {
  const f = fixture();
  await assert.rejects(createMeasurement(f.database, identity("other"), "customer-a", valid), status(404));
  await assert.rejects(listMeasurements(f.database, identity("other"), "customer-a"), status(404));
  await assert.rejects(createMeasurement(f.database, null, "customer-a", valid), status(401));
  await assert.rejects(createMeasurement(f.database, identity("owner", false), "customer-a", valid), status(403));
  assert.equal(f.versions.length, 0);
});

const invalidValues = ["0", "0.00", "-1", "1.234", "1e2", "NaN", "Infinity", "-Infinity", "10000", "", " .5"];
for (const value of invalidValues) {
  test("value " + JSON.stringify(value) + " is rejected", () => {
    const result = measurementCreateSchema.safeParse({
      unit: "CENTIMETRES",
      entries: [{ name: "Chest", value }],
    });
    assert.equal(result.success, false);
  });
}

test("approved value limits accept the exact decimal boundary", () => {
  for (const value of ["0.01", "9999.99", "82", "82.5", "0001.20"]) {
    assert.equal(measurementCreateSchema.safeParse({ unit: "INCHES", entries: [{ name: "Chest", value }] }).success, true, value);
  }
});

test("entry count, name length, note length and duplicate names follow approved limits", async () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ name: "Entry " + index, value: "1.00" }));
  const tooMany = [...many, { name: "Entry 40", value: "1.00" }];
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [] }).success, false);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: many }).success, true);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: tooMany }).success, false);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name: "a".repeat(60), value: "1" }] }).success, true);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name: "a".repeat(61), value: "1" }] }).success, false);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", note: "a".repeat(500), entries: [{ name: "Chest", value: "1" }] }).success, true);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", note: "a".repeat(501), entries: [{ name: "Chest", value: "1" }] }).success, false);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", note: "Line one.\nLine two.", entries: [{ name: "Chest", value: "1" }] }).success, true);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name: "Waist", value: "1" }, { name: " waist ", value: "2" }] }).success, false);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name: "Upper   Arm", value: "1" }] }).success, true);
  assert.equal(measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name: "Upper\u0000Arm", value: "1" }] }).success, false);
});

test("measurement names reject control characters before trimming", () => {
  for (const name of ["\tChest", "\nChest", "Chest\n", "Chest\t", "\u0000Chest", "Chest\u007f"]) {
    assert.equal(
      measurementCreateSchema.safeParse({ unit: "CENTIMETRES", entries: [{ name, value: "1" }] }).success,
      false,
      JSON.stringify(name),
    );
  }
  const normalized = measurementCreateSchema.parse({
    unit: "CENTIMETRES",
    entries: [{ name: "  Chest  ", value: "1" }],
  });
  assert.equal(normalized.entries[0].name, "Chest");
});

test("client-supplied ownership, version and timestamp fields are rejected", () => {
  for (const extra of [{ id: "x" }, { businessId: "business-other" }, { customerId: "customer-b" }, { version: 9 }, { recordedAt: new Date() }, { extra: true }]) {
    assert.equal(measurementCreateSchema.safeParse({ ...valid, ...extra }).success, false);
  }
  for (const extra of [{ id: "x" }, { businessId: "business-other" }, { position: 0 }]) {
    assert.equal(measurementCreateSchema.safeParse({
      unit: "CENTIMETRES",
      entries: [{ name: "Chest", value: "1", ...extra }],
    }).success, false);
  }
});

test("invalid payloads never reach persistence", async () => {
  const f = fixture();
  for (const input of [
    {},
    { unit: "CENTIMETRES", entries: [] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "0" }] },
    { unit: "INCHES", entries: [{ name: "Waist", value: "1" }, { name: "waist", value: "2" }] },
    { unit: "CENTIMETRES", entries: [{ name: "Chest", value: "1" }], businessId: "business-other" },
  ]) {
    await assert.rejects(createMeasurement(f.database, identity(), "customer-a", input), status(400));
  }
  assert.equal(f.writes.length, 0);
  assert.equal(f.versions.length, 0);
});

test("service exposes no update or deletion surface", () => {
  for (const name of ["updateMeasurement", "deleteMeasurement", "updateVersion", "deleteVersion", "removeMeasurement"]) {
    assert.equal(name in measurementService, false);
  }
});

test("GET and POST use no-store responses and derive the version on the server", async () => {
  const f = fixture();
  const created = await f.request({ method: "POST", body: valid });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "no-store");
  const body = await created.json() as { measurement: { version: number; recordedAt: string; entries: Array<{ value: string }> } };
  assert.equal(body.measurement.version, 1);
  assert.equal(body.measurement.recordedAt, f.versions[0].recordedAt.toISOString());
  assert.match(body.measurement.recordedAt, /Z$/);
  assert.deepEqual(body.measurement.entries.map((entry) => entry.value), ["98.50", "82.00"]);

  const listed = await f.request();
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("cache-control"), "no-store");
  const history = await listed.json() as { measurements: Array<{ version: number }> };
  assert.deepEqual(history.measurements.map((row) => row.version), [1]);
});

test("unsupported methods, query strings and cross-origin writes are rejected safely", async () => {
  const f = fixture();
  for (const method of ["PATCH", "PUT", "DELETE"]) {
    const response = await f.request({ method, body: valid });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  const queried = await f.request({ query: "?unit=CENTIMETRES" });
  assert.equal(queried.status, 400);
  const crossOrigin = await f.request({ method: "POST", body: valid, headers: { origin: "http://evil.example" } });
  assert.equal(crossOrigin.status, 403);
  assert.equal(f.versions.length, 0);
});

test("anonymous, unverified, malformed and cross-business requests return safe responses", async () => {
  const f = fixture();
  const anonymous = await f.request({ identity: null });
  assert.equal(anonymous.status, 401);
  const unverified = await f.request({ identity: identity("owner", false) });
  assert.equal(unverified.status, 403);
  const malformed = await f.request({ method: "POST", body: "{not json" });
  assert.equal(malformed.status, 400);
  const wrongType = await f.request({ method: "POST", body: valid, headers: { "content-type": "text/plain" } });
  assert.equal(wrongType.status, 400);
  const foreign = await f.request({ customerId: "customer-b" });
  assert.equal(foreign.status, 404);
  const foreignWrite = await f.request({ method: "POST", customerId: "customer-b", body: valid });
  assert.equal(foreignWrite.status, 404);
  assert.equal((await foreign.text()).includes("Synthetic B"), false);
  assert.equal(f.versions.length, 0);
});

test("measurement dates follow the business timezone across UTC date boundaries", () => {
  // Backwards: 00:30 UTC is still the previous evening in New York.
  assert.equal(formatMeasurementDate("2026-01-01T00:30:00.000Z", "America/New_York"), "2025-12-31");
  // Forwards: 23:30 UTC is already the next morning in Tokyo.
  assert.equal(formatMeasurementDate("2026-01-01T23:30:00.000Z", "Asia/Tokyo"), "2026-01-02");
  // Africa/Lagos is UTC+1 all year, so the same UTC day can roll forwards.
  assert.equal(formatMeasurementDate("2025-12-31T23:30:00.000Z", "Africa/Lagos"), "2026-01-01");
  assert.equal(formatMeasurementDate("2026-01-01T00:30:00.000Z", "Africa/Lagos"), "2026-01-01");
});

test("measurement dates honour daylight saving time offsets", () => {
  // London is UTC in winter and UTC+1 during British Summer Time.
  assert.equal(formatMeasurementDate("2026-01-01T00:30:00.000Z", "Europe/London"), "2026-01-01");
  assert.equal(formatMeasurementDate("2026-06-30T23:30:00.000Z", "Europe/London"), "2026-07-01");
  // New York is UTC-5 in winter and UTC-4 in summer.
  assert.equal(formatMeasurementDate("2026-01-01T04:30:00.000Z", "America/New_York"), "2025-12-31");
  assert.equal(formatMeasurementDate("2026-07-01T03:30:00.000Z", "America/New_York"), "2026-06-30");
});

test("the scoped body limit supports approved maximum payloads while the default stays at 8 KB", async () => {
  assert.equal(DEFAULT_JSON_BODY_LIMIT, 8192);
  assert.ok(MEASUREMENT_JSON_BODY_LIMIT > DEFAULT_JSON_BODY_LIMIT);

  // 29 astral characters (58 UTF-16 units) plus a unique index stays within
  // the 60-unit name limit, and each name is escaped as 348+ bytes.
  const escapedBase = "\\uD83D\\uDE00".repeat(29);
  const escapedNote = "\\uD83D\\uDE00".repeat(250);
  const entries = Array.from({ length: 40 }, (_, index) => '{"name":"' + escapedBase + index + '","value":"9999.99"}');
  const maximum = '{"unit":"CENTIMETRES","note":"' + escapedNote + '","entries":[' + entries.join(",") + ']}';
  const bytes = new TextEncoder().encode(maximum).length;
  assert.ok(bytes > DEFAULT_JSON_BODY_LIMIT);
  assert.ok(bytes < MEASUREMENT_JSON_BODY_LIMIT, "approved maxima must fit the scoped limit");

  const parsed = await readJsonBody(new Request("http://localhost:3000/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: maximum,
  }), MEASUREMENT_JSON_BODY_LIMIT);
  assert.equal(measurementCreateSchema.safeParse(parsed).success, true);

  await assert.rejects(readJsonBody(new Request("http://localhost:3000/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: maximum,
  })), /Body too large/);

  const f = fixture();
  const oversized = '{"unit":"CENTIMETRES","note":"' + "a".repeat(MEASUREMENT_JSON_BODY_LIMIT) + '","entries":[]}';
  const response = await f.request({ method: "POST", body: oversized });
  assert.equal(response.status, 400);
  assert.equal(f.versions.length, 0);
});

test("the shared default still enforces the 8 KB boundary for existing endpoints", async () => {
  const atLimit = '"' + "a".repeat(DEFAULT_JSON_BODY_LIMIT - 2) + '"';
  const overLimit = '"' + "a".repeat(DEFAULT_JSON_BODY_LIMIT - 1) + '"';
  const request = (body: string) => new Request("http://localhost:3000/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  assert.equal(new TextEncoder().encode(atLimit).length, DEFAULT_JSON_BODY_LIMIT);
  assert.equal(await readJsonBody(request(atLimit)), "a".repeat(DEFAULT_JSON_BODY_LIMIT - 2));
  await assert.rejects(readJsonBody(request(overLimit)), /Body too large/);
});

test("a maximum approved escaped payload persists without truncation", async () => {
  const escapedBase = "\\uD83D\\uDE00".repeat(29);
  const entries = Array.from({ length: 40 }, (_, index) => ({
    name: escapedBase + index,
    value: "9999.99",
  }));
  const raw = '{"unit":"INCHES","entries":[' + entries.map((entry) => '{"name":"' + entry.name + '","value":"' + entry.value + '"}').join(",") + ']}';
  const f = fixture();
  const response = await f.request({ method: "POST", body: raw });
  assert.equal(response.status, 201);
  const body = await response.json() as { measurement: { entries: Array<{ name: string; value: string }> } };
  assert.equal(body.measurement.entries.length, 40);
  assert.equal(body.measurement.entries[0].name.length, 59);
  assert.equal(body.measurement.entries[0].value, "9999.99");
  assert.equal(f.entries.length, 40);
});

test("unexpected database failures return a generic 503 without logging payloads", async () => {
  const f = fixture();
  const original = f.database.measurementVersion.findMany;
  const logged: unknown[][] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    f.database.measurementVersion.findMany = (async () => { throw new Error("private database detail"); }) as never;
    const response = await f.request();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "Measurement history is temporarily unavailable. Please try again." });
    assert.deepEqual(logged, [["measurement_request_failed"]]);
    assert.equal(JSON.stringify(logged).includes("Chest"), false);
  } finally {
    f.database.measurementVersion.findMany = original;
    console.error = originalError;
  }
});
