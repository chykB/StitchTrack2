import { Prisma } from "../../src/generated/prisma/client.ts";
import { RequestError } from "../../src/lib/request.ts";
import { CLIENT_TERMS_VERSION } from "../../src/modules/client-auth/terms.ts";
import type { VerifiedSessionInput } from "../../src/modules/auth/identity.ts";

export const STAMP = new Date("2026-01-02T03:04:05.000Z");
export const DECIDED_AT = new Date("2026-02-03T04:05:06.000Z");

export const status = (code: number) => (error: unknown) =>
  error instanceof RequestError && error.status === code;

export function tailorSession(
  id = "tailor-1",
  capability: "TAILOR" | "CLIENT" | "NONE" = "TAILOR",
  verified = true,
): VerifiedSessionInput {
  return {
    user: { id, emailVerified: verified },
    session: { expiresAt: new Date(Date.now() + 60_000), capability },
  };
}

export function clientSession(options: {
  userId?: string;
  sessionId?: string;
  capability?: "TAILOR" | "CLIENT" | "NONE";
  verified?: boolean;
  expiresAt?: Date;
} = {}): VerifiedSessionInput {
  return {
    user: {
      id: options.userId ?? "client-1",
      emailVerified: options.verified ?? true,
    },
    session: {
      id: options.sessionId ?? "session-1",
      expiresAt: options.expiresAt ?? new Date(Date.now() + 60_000),
      capability: options.capability ?? "CLIENT",
    },
  } as VerifiedSessionInput;
}

export function matchesWhere(row: object, where: object): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where as Record<string, unknown>).every(([key, value]) => {
    if (value === undefined) return true;
    const field = record[key];
    if (
      value !== null &&
      typeof value === "object" &&
      !(value instanceof Date) &&
      !(value instanceof Prisma.Decimal)
    ) {
      if (field === null || typeof field !== "object") return false;
      return matchesWhere(field as object, value as object);
    }
    return field === value;
  });
}

export type ImageKind = "FABRIC" | "STYLE";
export type VersionState = "SUBMITTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
export type DecisionOutcome = "APPROVED" | "REJECTED" | "WITHDRAWN";
export type ActorType = "CLIENT" | "TAILOR";
export type RequestState = "OPEN" | "DECLINED" | "WITHDRAWN";

export type AssetRow = {
  id: string;
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKind;
  originalFormat: "jpeg";
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
  previewFormat: "webp";
  previewWidth: number;
  previewHeight: number;
  previewBytes: number;
};

export type MeasurementRow = {
  id: string;
  businessId: string;
  customerId: string;
  version: number;
  unit: "CENTIMETRES";
  note: string | null;
  recordedAt: Date;
  entries: Array<{ name: string; value: string }>;
};

export type VersionRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: VersionState;
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  price: Prisma.Decimal;
  deliveryDate: Date;
  measurementVersionId: string;
  sourceRevision: number;
  idempotencyKey: string;
  requestFingerprint: string;
  submittedAt: Date;
};

export type VersionImageRow = {
  id: string;
  agreementVersionId: string;
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKind;
  assetId: string;
  createdAt: Date;
};

export type PointerRow = {
  businessId: string;
  orderId: string;
  clothingItemId: string;
  kind: ImageKind;
  assetId: string;
};

export type DecisionRow = {
  id: string;
  agreementVersionId: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  outcome: DecisionOutcome;
  actorType: ActorType;
  actorUserId: string;
  clientRelationshipId: string | null;
  reason: string | null;
  decidedAt: Date;
};

export type ChangeRequestRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  effectiveAgreementVersionId: string;
  message: string;
  state: RequestState;
  submittedByUserId: string;
  clientRelationshipId: string;
  resolutionReason: string | null;
  resolvedByUserId: string | null;
  resolvedAt: Date | null;
  idempotencyKey: string;
  requestFingerprint: string;
  createdAt: Date;
};

export type AmendmentRow = {
  id: string;
  businessId: string;
  customerId: string;
  orderId: string;
  clothingItemId: string;
  agreementVersionId: string;
  baseAgreementVersionId: string;
  changeRequestId: string | null;
  reason: string;
  recordedByUserId: string;
  createdAt: Date;
};

type FixtureOptions = {
  failAmendmentCreate?: boolean;
  failImageCreate?: boolean;
  failPointerUpdate?: boolean;
  competitorVersion?: "match" | "conflict";
  competitorChangeRequest?: "match" | "conflict";
};

export function createFixture(options: FixtureOptions = {}) {
  const state = {
    calls: [] as string[],
    writes: [] as string[],
    transactions: 0,
    nextVersionId: 1,
    nextVersionNumber: 1,
    nextVersionImageId: 1,
    nextRequestId: 1,
    nextAmendmentId: 1,
    nextDecisionId: 1,
    beforeMutation: null as ((label: string) => void) | null,
    rejectNextRequestUpdate: false,
    pendingRaceVersion: null as VersionRow | null,
    pendingRaceRequest: null as ChangeRequestRow | null,
    raceVersionApplied: false,
    raceRequestApplied: false,
    business: { id: "business-1", ownerId: "tailor-1" } as {
      id: string;
      ownerId: string;
    } | null,
    order: {
      id: "order-1",
      businessId: "business-1",
      customerId: "customer-1",
    } as { id: string; businessId: string; customerId: string } | null,
    item: {
      id: "item-1",
      orderId: "order-1",
      customerId: "customer-1",
      description: "Current garment description",
      notes: "Current general note.",
      fabricNotes: "Current fabric note.",
      styleNotes: "Current style note.",
      price: new Prisma.Decimal("125.50") as Prisma.Decimal | null,
      deliveryDate: new Date("2030-01-15T00:00:00.000Z") as Date | null,
      measurementVersionId: "measurement-1" as string | null,
      revision: 4,
      effectiveAgreementVersionId: null as string | null,
    } as {
      id: string;
      orderId: string;
      customerId: string;
      description: string;
      notes: string | null;
      fabricNotes: string | null;
      styleNotes: string | null;
      price: Prisma.Decimal | null;
      deliveryDate: Date | null;
      measurementVersionId: string | null;
      revision: number;
      effectiveAgreementVersionId: string | null;
    } | null,
    assets: [] as AssetRow[],
    measurements: [] as MeasurementRow[],
    pointers: [] as PointerRow[],
    versions: [] as VersionRow[],
    versionImages: [] as VersionImageRow[],
    decisions: [] as DecisionRow[],
    changeRequests: [] as ChangeRequestRow[],
    amendments: [] as AmendmentRow[],
    session: {
      id: "session-1",
      userId: "client-1",
      capability: "CLIENT",
      expiresAt: new Date(Date.now() + 60_000),
    } as { id: string; userId: string; capability: string; expiresAt: Date } | null,
    user: {
      id: "client-1",
      email: "client@example.invalid",
      emailVerified: true,
    } as { id: string; email: string; emailVerified: boolean } | null,
    verifiedEmail: {
      id: "verified-1",
      userId: "client-1",
      email: "client@example.invalid",
    } as { id: string; userId: string; email: string } | null,
    terms: [
      {
        id: "terms-1",
        userId: "client-1",
        termsVersion: CLIENT_TERMS_VERSION,
      },
    ] as Array<{ id: string; userId: string; termsVersion: string }>,
    relationship: {
      id: "relationship-1",
      businessId: "business-1",
      customerId: "customer-1",
      userId: "client-1",
      verifiedEmailId: "verified-1",
      email: "client@example.invalid",
      state: "ACTIVE",
      authorizedAt: STAMP,
    } as {
      id: string;
      businessId: string;
      customerId: string;
      userId: string;
      verifiedEmailId: string;
      email: string;
      state: string;
      authorizedAt: Date;
    } | null,
  };

  state.assets.push(
    {
      id: "asset-fabric",
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "FABRIC",
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 123,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: 45,
    },
    {
      id: "asset-style",
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "STYLE",
      originalFormat: "jpeg",
      originalWidth: 40,
      originalHeight: 30,
      originalBytes: 123,
      previewFormat: "webp",
      previewWidth: 20,
      previewHeight: 15,
      previewBytes: 45,
    },
  );
  state.measurements.push({
    id: "measurement-1",
    businessId: "business-1",
    customerId: "customer-1",
    version: 1,
    unit: "CENTIMETRES",
    note: "Recorded measurement.",
    recordedAt: STAMP,
    entries: [{ name: "Chest", value: "98.50" }],
  });
  state.pointers.push(
    {
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "FABRIC",
      assetId: "asset-fabric",
    },
    {
      businessId: "business-1",
      orderId: "order-1",
      clothingItemId: "item-1",
      kind: "STYLE",
      assetId: "asset-style",
    },
  );

  const scope = {
    businessId: "business-1",
    customerId: "customer-1",
    orderId: "order-1",
    clothingItemId: "item-1",
  };

  function addVersion(
    overrides: Partial<VersionRow> & {
      fabricAssetId?: string;
      styleAssetId?: string;
    } = {},
  ): VersionRow {
    const { fabricAssetId, styleAssetId, ...rowOverrides } = overrides;
    const id = rowOverrides.id ?? `version-${state.nextVersionId}`;
    state.nextVersionId += 1;
    const version = rowOverrides.version ?? state.nextVersionNumber;
    state.nextVersionNumber = Math.max(state.nextVersionNumber, version) + 1;
    const item = state.item!;
    const row: VersionRow = {
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      state: "APPROVED",
      description: item.description!,
      notes: item.notes,
      fabricNotes: item.fabricNotes,
      styleNotes: item.styleNotes,
      price: new Prisma.Decimal(item.price!.toFixed(2)),
      deliveryDate: new Date(item.deliveryDate!),
      measurementVersionId: item.measurementVersionId!,
      sourceRevision: item.revision,
      idempotencyKey: `seed-key-${id}`,
      requestFingerprint: "a".repeat(64),
      submittedAt: STAMP,
      ...rowOverrides,
      id,
      version,
    };
    state.versions.push(row);
    const fabricPointer = state.pointers.find((pointer) => pointer.kind === "FABRIC");
    const stylePointer = state.pointers.find((pointer) => pointer.kind === "STYLE");
    for (const [kind, assetId] of [
      ["FABRIC", fabricAssetId ?? fabricPointer?.assetId ?? "asset-fabric"],
      ["STYLE", styleAssetId ?? stylePointer?.assetId ?? "asset-style"],
    ] as const) {
      state.versionImages.push({
        id: `version-image-${state.nextVersionImageId}`,
        agreementVersionId: id,
        businessId: row.businessId,
        orderId: row.orderId,
        clothingItemId: row.clothingItemId,
        kind,
        assetId,
        createdAt: STAMP,
      });
      state.nextVersionImageId += 1;
    }
    return row;
  }

  function addChangeRequest(
    overrides: Partial<ChangeRequestRow> = {},
  ): ChangeRequestRow {
    const id = overrides.id ?? `request-${state.nextRequestId}`;
    state.nextRequestId += 1;
    const row: ChangeRequestRow = {
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      effectiveAgreementVersionId:
        state.item?.effectiveAgreementVersionId ?? state.versions[0]?.id ?? "version-1",
      message: "Please change the sleeve length.",
      state: "OPEN",
      submittedByUserId: "client-1",
      clientRelationshipId: "relationship-1",
      resolutionReason: null,
      resolvedByUserId: null,
      resolvedAt: null,
      idempotencyKey: `request-key-${id}`,
      requestFingerprint: "b".repeat(64),
      createdAt: STAMP,
      ...overrides,
      id,
    };
    state.changeRequests.push(row);
    return row;
  }

  function addAmendment(overrides: Partial<AmendmentRow> = {}): AmendmentRow {
    const id = overrides.id ?? `amendment-${state.nextAmendmentId}`;
    state.nextAmendmentId += 1;
    const row: AmendmentRow = {
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      agreementVersionId: state.versions[state.versions.length - 1]?.id ?? "version-1",
      baseAgreementVersionId: state.item?.effectiveAgreementVersionId ?? "version-1",
      changeRequestId: null,
      reason: "Tailor adjustment.",
      recordedByUserId: "tailor-1",
      createdAt: STAMP,
      ...overrides,
      id,
    };
    state.amendments.push(row);
    return row;
  }

  function enrichVersion(row: VersionRow) {
    const measurement = state.measurements.find(
      (entry) =>
        entry.id === row.measurementVersionId &&
        entry.businessId === row.businessId &&
        entry.customerId === row.customerId,
    );
    return {
      ...row,
      measurementVersion: measurement
        ? {
            id: measurement.id,
            businessId: measurement.businessId,
            customerId: measurement.customerId,
            version: measurement.version,
            unit: measurement.unit,
            note: measurement.note,
            recordedAt: measurement.recordedAt,
            entries: measurement.entries.map((entry) => ({
              name: entry.name,
              value: new Prisma.Decimal(entry.value),
            })),
          }
        : null,
      clothingItem:
        state.item && state.item.id === row.clothingItemId
          ? {
              id: state.item.id,
              orderId: state.item.orderId,
              customerId: state.item.customerId,
              effectiveAgreementVersionId: state.item.effectiveAgreementVersionId,
            }
          : null,
      decision:
        state.decisions.find(
          (decision) => decision.agreementVersionId === row.id,
        ) ?? null,
      images: state.versionImages
        .filter((image) => image.agreementVersionId === row.id)
        .map((image) => ({
          ...image,
          asset:
            state.assets.find((asset) => asset.id === image.assetId) ?? null,
        })),
      amendment: (() => {
        const amendment = state.amendments.find(
          (entry) => entry.agreementVersionId === row.id,
        );
        if (!amendment) return null;
        const base = state.versions.find(
          (entry) => entry.id === amendment.baseAgreementVersionId,
        );
        return {
          ...amendment,
          baseAgreementVersion: base
            ? {
                id: base.id,
                businessId: base.businessId,
                customerId: base.customerId,
                orderId: base.orderId,
                clothingItemId: base.clothingItemId,
                version: base.version,
                state: base.state,
              }
            : null,
        };
      })(),
    };
  }

  function versionMatches(row: VersionRow, where: Record<string, unknown>) {
    return Object.entries(where).every(([key, value]) => {
      if (key === "clothingItemId_idempotencyKey") {
        const composite = value as {
          clothingItemId: string;
          idempotencyKey: string;
        };
        return (
          row.clothingItemId === composite.clothingItemId &&
          row.idempotencyKey === composite.idempotencyKey
        );
      }
      if (
        value !== null &&
        typeof value === "object" &&
        !(value instanceof Date) &&
        !(value instanceof Prisma.Decimal)
      ) {
        const record = row as unknown as Record<string, unknown>;
        const field = record[key];
        if (field === undefined) return false;
        return matchesWhere(field as object, value as object);
      }
      return (row as unknown as Record<string, unknown>)[key] === value;
    });
  }

  function requestMatches(
    row: ChangeRequestRow,
    where: Record<string, unknown>,
  ) {
    return Object.entries(where).every(([key, value]) => {
      if (key === "clothingItemId_idempotencyKey") {
        const composite = value as {
          clothingItemId: string;
          idempotencyKey: string;
        };
        return (
          row.clothingItemId === composite.clothingItemId &&
          row.idempotencyKey === composite.idempotencyKey
        );
      }
      return (row as unknown as Record<string, unknown>)[key] === value;
    });
  }

  function amendmentMatches(
    row: AmendmentRow,
    where: Record<string, unknown>,
  ) {
    return Object.entries(where).every(([key, value]) => {
      if (key === "agreementVersion") {
        const relation = value as {
          state?: { in?: VersionState[] } | VersionState;
        };
        const version = state.versions.find(
          (entry) => entry.id === row.agreementVersionId,
        );
        if (!version) return false;
        if (typeof relation.state === "object" && relation.state?.in) {
          return relation.state.in.includes(version.state);
        }
        if (typeof relation.state === "string") {
          return version.state === relation.state;
        }
        return true;
      }
      return (row as unknown as Record<string, unknown>)[key] === value;
    });
  }

  function enrichAmendment(row: AmendmentRow) {
    const replacement = state.versions.find(
      (version) => version.id === row.agreementVersionId,
    );
    const base = state.versions.find(
      (version) => version.id === row.baseAgreementVersionId,
    );
    return {
      ...row,
      agreementVersion: replacement
        ? {
            id: replacement.id,
            businessId: replacement.businessId,
            customerId: replacement.customerId,
            orderId: replacement.orderId,
            clothingItemId: replacement.clothingItemId,
            version: replacement.version,
            state: replacement.state,
            clothingItem:
              state.item && state.item.id === replacement.clothingItemId
                ? {
                    id: state.item.id,
                    orderId: state.item.orderId,
                    customerId: state.item.customerId,
                    effectiveAgreementVersionId:
                      state.item.effectiveAgreementVersionId,
                  }
                : null,
          }
        : null,
      baseAgreementVersion: base
        ? {
            id: base.id,
            businessId: base.businessId,
            customerId: base.customerId,
            orderId: base.orderId,
            clothingItemId: base.clothingItemId,
            version: base.version,
            state: base.state,
          }
        : null,
    };
  }

  const transactionClient = {
    business: {
      findUnique: async ({ where }: { where: { ownerId: string } }) => {
        state.calls.push("business.findUnique");
        return state.business && state.business.ownerId === where.ownerId
          ? state.business
          : null;
      },
    },
    order: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("order.findFirst");
        return state.order && matchesWhere(state.order, where)
          ? state.order
          : null;
      },
    },
    clothingItem: {
      findFirst: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
      }) => {
        state.calls.push("clothingItem.findFirst");
        return state.item && matchesWhere(state.item, where)
          ? state.item
          : null;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { effectiveAgreementVersionId: string };
      }) => {
        state.calls.push("clothingItem.updateMany");
        if (options.failPointerUpdate) {
          throw new Error("Synthetic pointer update failure");
        }
        if (!state.item || !matchesWhere(state.item, where)) {
          return { count: 0 };
        }
        state.item.effectiveAgreementVersionId = data.effectiveAgreementVersionId;
        state.writes.push("clothingItem.updateMany");
        return { count: 1 };
      },
    },
    session: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        state.calls.push("session.findUnique");
        return state.session && state.session.id === where.id
          ? state.session
          : null;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        state.calls.push("user.findUnique");
        return state.user && state.user.id === where.id ? state.user : null;
      },
    },
    verifiedEmail: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("verifiedEmail.findFirst");
        return state.verifiedEmail && matchesWhere(state.verifiedEmail, where)
          ? state.verifiedEmail
          : null;
      },
    },
    clientTermsAcceptance: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clientTermsAcceptance.findFirst");
        return state.terms.find((row) => matchesWhere(row, where)) ?? null;
      },
    },
    clientRelationship: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("clientRelationship.findFirst");
        return state.relationship && matchesWhere(state.relationship, where)
          ? state.relationship
          : null;
      },
    },
    measurementVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        state.calls.push("measurementVersion.findFirst");
        const measurement = state.measurements.find((row) =>
          matchesWhere(row, where),
        );
        return measurement
          ? {
              id: measurement.id,
              _count: { entries: measurement.entries.length },
            }
          : null;
      },
    },
    clothingItemImage: {
      findUnique: async ({
        where,
      }: {
        where: {
          clothingItemId_kind: {
            clothingItemId: string;
            kind: ImageKind;
          };
        };
      }) => {
        state.calls.push("clothingItemImage.findUnique");
        const pointer = state.pointers.find(
          (row) =>
            row.clothingItemId === where.clothingItemId_kind.clothingItemId &&
            row.kind === where.clothingItemId_kind.kind,
        );
        if (!pointer) return null;
        const asset = state.assets.find(
          (row) => row.id === pointer.assetId,
        );
        return {
          ...pointer,
          asset: asset
            ? {
                id: asset.id,
                businessId: asset.businessId,
                orderId: asset.orderId,
                clothingItemId: asset.clothingItemId,
                kind: asset.kind,
              }
            : null,
        };
      },
    },
    agreementVersion: {
      findFirst: async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: Record<string, string>;
        select?: unknown;
      }) => {
        state.calls.push("agreementVersion.findFirst");
        let rows = state.versions.filter((row) => versionMatches(row, where));
        if (orderBy?.version === "desc") {
          rows = [...rows].sort((a, b) => b.version - a.version);
        }
        return rows[0] ? enrichVersion(rows[0]) : null;
      },
      findUnique: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
      }) => {
        state.calls.push("agreementVersion.findUnique");
        const row = state.versions.find((entry) =>
          versionMatches(entry, where),
        );
        return row ? { ...row } : null;
      },
      findMany: async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: unknown;
        select?: unknown;
      }) => {
        state.calls.push("agreementVersion.findMany");
        let rows = state.versions.filter((row) => versionMatches(row, where));
        if (Array.isArray(orderBy)) {
          rows = [...rows].sort((a, b) => {
            for (const descriptor of orderBy as Array<Record<string, string>>) {
              const field = Object.keys(descriptor)[0];
              const direction = descriptor[field];
              let comparison = 0;
              if (field === "version" || field === "number") {
                comparison =
                  (a as unknown as Record<string, number>)[field] -
                  (b as unknown as Record<string, number>)[field];
              } else if (field === "submittedAt" || field === "createdAt") {
                comparison =
                  ((a as unknown as Record<string, Date>)[field]).getTime() -
                  ((b as unknown as Record<string, Date>)[field]).getTime();
              } else {
                comparison = String(
                  (a as unknown as Record<string, unknown>)[field],
                ).localeCompare(
                  String((b as unknown as Record<string, unknown>)[field]),
                );
              }
              if (comparison !== 0) {
                return direction === "desc" ? -comparison : comparison;
              }
            }
            return 0;
          });
        }
        return rows.map(enrichVersion);
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.calls.push("agreementVersion.create");
        state.beforeMutation?.("agreementVersion.create");
        if (options.competitorVersion && !state.raceVersionApplied) {
          state.raceVersionApplied = true;
          const raceId = `race-version-${state.nextVersionId++}`;
          const competitor: VersionRow = {
            id: raceId,
            businessId: data.businessId as string,
            customerId: data.customerId as string,
            orderId: data.orderId as string,
            clothingItemId: data.clothingItemId as string,
            version: data.version as number,
            state: "SUBMITTED",
            description: data.description as string,
            notes: data.notes as string | null,
            fabricNotes: data.fabricNotes as string | null,
            styleNotes: data.styleNotes as string | null,
            price: data.price as Prisma.Decimal,
            deliveryDate: data.deliveryDate as Date,
            measurementVersionId: data.measurementVersionId as string,
            sourceRevision: data.sourceRevision as number,
            idempotencyKey: data.idempotencyKey as string,
            requestFingerprint:
              options.competitorVersion === "match"
                ? (data.requestFingerprint as string)
                : "f".repeat(64),
            submittedAt: STAMP,
          };
          state.pendingRaceVersion = competitor;
          throw { code: "P2002" };
        }
        if (
          state.versions.some(
            (row) =>
              row.clothingItemId === data.clothingItemId &&
              row.idempotencyKey === data.idempotencyKey,
          )
        ) {
          throw { code: "P2002" };
        }
        const row: VersionRow = {
          id: `version-${state.nextVersionId++}`,
          businessId: data.businessId as string,
          customerId: data.customerId as string,
          orderId: data.orderId as string,
          clothingItemId: data.clothingItemId as string,
          version: data.version as number,
          state: data.state as VersionState,
          description: data.description as string,
          notes: data.notes as string | null,
          fabricNotes: data.fabricNotes as string | null,
          styleNotes: data.styleNotes as string | null,
          price: data.price as Prisma.Decimal,
          deliveryDate: data.deliveryDate as Date,
          measurementVersionId: data.measurementVersionId as string,
          sourceRevision: data.sourceRevision as number,
          idempotencyKey: data.idempotencyKey as string,
          requestFingerprint: data.requestFingerprint as string,
          submittedAt: STAMP,
        };
        state.versions.push(row);
        state.writes.push("agreementVersion.create");
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { state: VersionState };
      }) => {
        state.calls.push("agreementVersion.updateMany");
        state.beforeMutation?.("agreementVersion.updateMany");
        const matches = state.versions.filter((row) =>
          versionMatches(row, where),
        );
        for (const row of matches) row.state = data.state;
        if (matches.length > 0) state.writes.push("agreementVersion.updateMany");
        return { count: matches.length };
      },
    },
    agreementVersionImage: {
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        state.calls.push("agreementVersionImage.createMany");
        state.beforeMutation?.("agreementVersionImage.createMany");
        if (options.failImageCreate) {
          throw new Error("Synthetic image creation failure");
        }
        for (const entry of data) {
          state.versionImages.push({
            id: `version-image-${state.nextVersionImageId++}`,
            agreementVersionId: entry.agreementVersionId as string,
            businessId: entry.businessId as string,
            orderId: entry.orderId as string,
            clothingItemId: entry.clothingItemId as string,
            kind: entry.kind as ImageKind,
            assetId: entry.assetId as string,
            createdAt: STAMP,
          });
        }
        state.writes.push("agreementVersionImage.createMany");
        return { count: data.length };
      },
    },
    agreementChangeRequest: {
      findUnique: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
      }) => {
        state.calls.push("agreementChangeRequest.findUnique");
        const row = state.changeRequests.find((entry) =>
          requestMatches(entry, where),
        );
        return row ? { ...row } : null;
      },
      findFirst: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
      }) => {
        state.calls.push("agreementChangeRequest.findFirst");
        const row = state.changeRequests.find((entry) =>
          requestMatches(entry, where),
        );
        return row ? { ...row } : null;
      },
      findMany: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
        orderBy?: unknown;
      }) => {
        state.calls.push("agreementChangeRequest.findMany");
        return state.changeRequests
          .filter((entry) => requestMatches(entry, where))
          .map((entry) => ({ ...entry }));
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.calls.push("agreementChangeRequest.create");
        state.beforeMutation?.("agreementChangeRequest.create");
        if (options.competitorChangeRequest && !state.raceRequestApplied) {
          state.raceRequestApplied = true;
          const raceId = `race-request-${state.nextRequestId++}`;
          state.pendingRaceRequest = {
            id: raceId,
            businessId: data.businessId as string,
            customerId: data.customerId as string,
            orderId: data.orderId as string,
            clothingItemId: data.clothingItemId as string,
            effectiveAgreementVersionId:
              data.effectiveAgreementVersionId as string,
            message: data.message as string,
            state: "OPEN",
            submittedByUserId: data.submittedByUserId as string,
            clientRelationshipId: data.clientRelationshipId as string,
            resolutionReason: null,
            resolvedByUserId: null,
            resolvedAt: null,
            idempotencyKey: data.idempotencyKey as string,
            requestFingerprint:
              options.competitorChangeRequest === "match"
                ? (data.requestFingerprint as string)
                : "f".repeat(64),
            createdAt: STAMP,
          };
          throw { code: "P2002" };
        }
        if (
          state.changeRequests.some(
            (row) =>
              row.clothingItemId === data.clothingItemId &&
              row.idempotencyKey === data.idempotencyKey,
          )
        ) {
          throw { code: "P2002" };
        }
        const row: ChangeRequestRow = {
          id: `request-${state.nextRequestId++}`,
          businessId: data.businessId as string,
          customerId: data.customerId as string,
          orderId: data.orderId as string,
          clothingItemId: data.clothingItemId as string,
          effectiveAgreementVersionId:
            data.effectiveAgreementVersionId as string,
          message: data.message as string,
          state: "OPEN",
          submittedByUserId: data.submittedByUserId as string,
          clientRelationshipId: data.clientRelationshipId as string,
          resolutionReason: null,
          resolvedByUserId: null,
          resolvedAt: null,
          idempotencyKey: data.idempotencyKey as string,
          requestFingerprint: data.requestFingerprint as string,
          createdAt: STAMP,
        };
        state.changeRequests.push(row);
        state.writes.push("agreementChangeRequest.create");
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: {
          state: RequestState;
          resolutionReason: string | null;
          resolvedByUserId: string;
          resolvedAt: Date;
        };
      }) => {
        state.calls.push("agreementChangeRequest.updateMany");
        state.beforeMutation?.("agreementChangeRequest.updateMany");
        if (state.rejectNextRequestUpdate) {
          state.rejectNextRequestUpdate = false;
          return { count: 0 };
        }
        const matches = state.changeRequests.filter((row) =>
          requestMatches(row, where),
        );
        for (const row of matches) {
          row.state = data.state;
          row.resolutionReason = data.resolutionReason;
          row.resolvedByUserId = data.resolvedByUserId;
          row.resolvedAt = data.resolvedAt;
        }
        if (matches.length > 0) {
          state.writes.push("agreementChangeRequest.updateMany");
        }
        return { count: matches.length };
      },
    },
    agreementAmendment: {
      findFirst: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
      }) => {
        state.calls.push("agreementAmendment.findFirst");
        const row = state.amendments.find((entry) =>
          amendmentMatches(entry, where),
        );
        return row ? { ...row } : null;
      },
      findMany: async ({
        where,
      }: {
        where: Record<string, unknown>;
        select?: unknown;
        orderBy?: unknown;
      }) => {
        state.calls.push("agreementAmendment.findMany");
        return state.amendments
          .filter((entry) => amendmentMatches(entry, where))
          .map(enrichAmendment);
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.calls.push("agreementAmendment.create");
        state.beforeMutation?.("agreementAmendment.create");
        if (options.failAmendmentCreate) {
          throw new Error("Synthetic amendment creation failure");
        }
        const row: AmendmentRow = {
          id: `amendment-${state.nextAmendmentId++}`,
          businessId: data.businessId as string,
          customerId: data.customerId as string,
          orderId: data.orderId as string,
          clothingItemId: data.clothingItemId as string,
          agreementVersionId: data.agreementVersionId as string,
          baseAgreementVersionId: data.baseAgreementVersionId as string,
          changeRequestId: (data.changeRequestId as string | null) ?? null,
          reason: data.reason as string,
          recordedByUserId: data.recordedByUserId as string,
          createdAt: STAMP,
        };
        state.amendments.push(row);
        state.writes.push("agreementAmendment.create");
        return { ...row };
      },
    },
    agreementDecision: {
      findUnique: async ({
        where,
      }: {
        where: { agreementVersionId: string };
        select?: unknown;
      }) => {
        state.calls.push("agreementDecision.findUnique");
        return (
          state.decisions.find(
            (decision) =>
              decision.agreementVersionId === where.agreementVersionId,
          ) ?? null
        );
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        state.calls.push("agreementDecision.create");
        state.beforeMutation?.("agreementDecision.create");
        if (
          state.decisions.some(
            (decision) =>
              decision.agreementVersionId === data.agreementVersionId,
          )
        ) {
          throw { code: "P2002" };
        }
        const row: DecisionRow = {
          id: `decision-${state.nextDecisionId++}`,
          agreementVersionId: data.agreementVersionId as string,
          businessId: data.businessId as string,
          customerId: data.customerId as string,
          orderId: data.orderId as string,
          clothingItemId: data.clothingItemId as string,
          outcome: data.outcome as DecisionOutcome,
          actorType: data.actorType as ActorType,
          actorUserId: data.actorUserId as string,
          clientRelationshipId:
            (data.clientRelationshipId as string | null) ?? null,
          reason: (data.reason as string | null) ?? null,
          decidedAt: DECIDED_AT,
        };
        state.decisions.push(row);
        state.writes.push("agreementDecision.create");
        return { ...row };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes('FROM "User"')) {
        state.calls.push("lock.user");
        return state.user && state.user.id === values[0] ? [state.user] : [];
      }
      if (sql.includes('FROM "Customer"')) {
        state.calls.push("lock.customer");
        const [customerId, businessId] = values;
        if (
          !state.order ||
          state.order.customerId !== customerId ||
          state.order.businessId !== businessId
        ) {
          throw new RequestError(404, "Customer not found.");
        }
        return [{ id: customerId, email: "client@example.invalid" }];
      }
      if (sql.includes('FROM "ClientRelationship"')) {
        state.calls.push("lock.relationship");
        return state.relationship && state.relationship.id === values[0]
          ? [state.relationship]
          : [];
      }
      if (sql.includes('FROM "ClothingItemImage"')) {
        state.calls.push("lock.images");
        const [itemId, orderId] = values;
        return state.pointers
          .filter(
            (pointer) =>
              pointer.clothingItemId === itemId && pointer.orderId === orderId,
          )
          .map((pointer) => ({ id: `${pointer.clothingItemId}-${pointer.kind}` }));
      }
      if (sql.includes('FROM "ClothingItem"')) {
        state.calls.push("lock.item");
        const [itemId, orderId, customerId] = values;
        const item = state.item;
        const matches =
          item !== null &&
          item.id === itemId &&
          item.orderId === orderId &&
          (customerId === undefined || item.customerId === customerId);
        return matches ? [{ id: itemId }] : [];
      }
      throw new Error("Unexpected raw query in agreement amendments fixture.");
    },
  };

  const database = {
    ...transactionClient,
    $transaction: async <T>(
      run: (client: typeof transactionClient) => Promise<T>,
    ): Promise<T> => {
      state.transactions += 1;
      const versionsBefore = state.versions.map((row) => ({ ...row }));
      const versionImagesBefore = state.versionImages.map((row) => ({ ...row }));
      const amendmentsBefore = state.amendments.map((row) => ({ ...row }));
      const requestsBefore = state.changeRequests.map((row) => ({ ...row }));
      const decisionsBefore = state.decisions.map((row) => ({ ...row }));
      const itemBefore = state.item ? { ...state.item } : null;
      const writesBefore = state.writes.length;
      try {
        return await run(transactionClient);
      } catch (error) {
        state.versions = versionsBefore;
        state.versionImages = versionImagesBefore;
        state.amendments = amendmentsBefore;
        state.changeRequests = requestsBefore;
        state.decisions = decisionsBefore;
        state.item = itemBefore;
        state.writes.length = writesBefore;
        if (
          options.competitorVersion &&
          state.pendingRaceVersion &&
          !versionsBefore.some(
            (row) => row.id === state.pendingRaceVersion?.id,
          )
        ) {
          state.versions.push(state.pendingRaceVersion);
          state.pendingRaceVersion = null;
        }
        if (
          options.competitorChangeRequest &&
          state.pendingRaceRequest &&
          !requestsBefore.some(
            (row) => row.id === state.pendingRaceRequest?.id,
          )
        ) {
          state.changeRequests.push(state.pendingRaceRequest);
          state.pendingRaceRequest = null;
        }
        throw error;
      }
    },
  };

  return {
    state,
    database,
    scope,
    addVersion,
    addChangeRequest,
    addAmendment,
  };
}

export type AgreementAmendmentsFixture = ReturnType<typeof createFixture>;
export type AgreementAmendmentsDatabase = AgreementAmendmentsFixture["database"];
