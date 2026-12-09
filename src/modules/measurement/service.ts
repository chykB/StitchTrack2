import type {
  MeasurementEntry,
  MeasurementVersion,
  PrismaClient,
} from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireCustomer } from "../customer/authorization.ts";
import {
  measurementCreateSchema,
  type MeasurementVersionProfile,
} from "./validation.ts";

type Database = Pick<PrismaClient, "business" | "customer" | "measurementVersion">;
type VersionWithEntries = MeasurementVersion & { entries: MeasurementEntry[] };

const MAX_VERSION_ATTEMPTS = 3;
const ENTRY_ORDER = { position: "asc" as const };
const VERSION_UNIQUE_FIELDS = ["customerId", "version"] as const;
const VERSION_UNIQUE_INDEX = "MeasurementVersion_customerId_version_key";

type ConflictMeta = {
  target?: unknown;
  driverAdapterError?: {
    cause?: {
      kind?: unknown;
      constraint?: { index?: unknown; fields?: unknown };
    };
  };
};

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function isVersionFieldSet(value: unknown) {
  if (!Array.isArray(value) || value.length !== VERSION_UNIQUE_FIELDS.length) return false;
  const names = value.filter((field): field is string => typeof field === "string");
  return names.length === value.length && VERSION_UNIQUE_FIELDS.every((field) => names.includes(field));
}

function isVersionConstraint(constraint: unknown) {
  if (constraint === null || typeof constraint !== "object") return false;
  const { index, fields } = constraint as { index?: unknown; fields?: unknown };
  // Prisma 7 driver adapters report either the physical index name or, when the
  // driver omits it, the exact field set. The (versionId, name) entry index must
  // never be treated as a numbering race.
  return index === VERSION_UNIQUE_INDEX || isVersionFieldSet(fields);
}

export function isVersionConflict(error: unknown) {
  if (!hasCode(error, "P2002")) return false;
  const meta = (error as { meta?: ConflictMeta }).meta;
  if (!meta) return false;
  const cause = meta.driverAdapterError?.cause;
  if (cause?.kind === "UniqueConstraintViolation" && isVersionConstraint(cause.constraint)) return true;
  // Compatibility for engines that expose the target directly on meta instead
  // of the driver-adapter cause. Missing or unrelated targets never retry.
  return meta.target === VERSION_UNIQUE_INDEX || isVersionFieldSet(meta.target);
}

function fields(input: unknown) {
  const result = measurementCreateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(400, "Check the unit, measurement names, values and note. Only these measurement fields are accepted.");
  }
  return result.data;
}

export function measurementProfile(version: VersionWithEntries): MeasurementVersionProfile {
  return {
    id: version.id,
    version: version.version,
    unit: version.unit,
    note: version.note,
    recordedAt: version.recordedAt.toISOString(),
    entries: version.entries.map((entry) => ({ name: entry.name, value: entry.value.toFixed(2) })),
  };
}

export async function listMeasurements(database: Database, session: VerifiedSessionInput, customerId: string) {
  const { business, customer } = await requireCustomer(database, session, customerId);
  // Repeat both ownership scopes in the read predicate.
  return database.measurementVersion.findMany({
    where: { businessId: business.id, customerId: customer.id },
    orderBy: { version: "desc" },
    include: { entries: { orderBy: ENTRY_ORDER } },
  });
}

export async function createMeasurement(
  database: Database,
  session: VerifiedSessionInput,
  customerId: string,
  input: unknown,
) {
  const { business, customer } = await requireCustomer(database, session, customerId);
  const data = fields(input);
  const ownership = { businessId: business.id, customerId: customer.id };

  for (let attempt = 1; attempt <= MAX_VERSION_ATTEMPTS; attempt++) {
    const latest = await database.measurementVersion.findFirst({
      where: ownership,
      orderBy: { version: "desc" },
      select: { version: true },
    });
    try {
      // Version and entries are one nested write, so a failure cannot leave a
      // partially created version. The unique (customerId, version) constraint
      // is the concurrency guard; a conflict retries with a fresh maximum.
      return await database.measurementVersion.create({
        data: {
          ...ownership,
          version: (latest?.version ?? 0) + 1,
          unit: data.unit,
          note: data.note,
          entries: {
            create: data.entries.map((entry, position) => ({
              name: entry.name,
              value: entry.value,
              position,
            })),
          },
        },
        include: { entries: { orderBy: ENTRY_ORDER } },
      });
    } catch (error) {
      if (!isVersionConflict(error)) throw error;
      if (attempt === MAX_VERSION_ATTEMPTS) {
        throw new RequestError(409, "Measurement history changed while saving. Please try again.");
      }
    }
  }

  throw new RequestError(409, "Measurement history changed while saving. Please try again.");
}
