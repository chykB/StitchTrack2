import type { Prisma, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import type { ImageKindValue } from "../image/constants.ts";
import { imageFileProfile } from "../image/service.ts";
import { formatCalendarDate } from "../order/format.ts";
import {
  agreementVersionIdentifier,
  requireClientAgreementScope,
  requireTailorAgreementScope,
  type AgreementScope,
  type ClientAgreementDatabase,
  type TailorAgreementDatabase,
} from "./authorization.ts";
import { requireClientRelationship } from "../client-auth/authorization.ts";
import type { AgreementImageDescriptor, AgreementVersionProfile } from "./types.ts";

type TailorReadDatabase = TailorAgreementDatabase & Pick<PrismaClient, "agreementVersion">;
type ClientReadDatabase = ClientAgreementDatabase & Pick<PrismaClient, "agreementVersion">;

// Explicit field allowlist for immutable submitted terms and historical
// references. Draft values, idempotency metadata, request fingerprints, current
// image pointers and provider/storage identifiers are never selected.
const AGREEMENT_VERSION_SELECT = {
  id: true,
  businessId: true,
  customerId: true,
  orderId: true,
  clothingItemId: true,
  version: true,
  state: true,
  description: true,
  notes: true,
  fabricNotes: true,
  styleNotes: true,
  price: true,
  deliveryDate: true,
  measurementVersionId: true,
  submittedAt: true,
  measurementVersion: {
    select: {
      id: true,
      businessId: true,
      customerId: true,
      version: true,
      unit: true,
      note: true,
      recordedAt: true,
      entries: {
        select: { name: true, value: true },
        orderBy: { position: "asc" },
      },
    },
  },
  images: {
    select: {
      agreementVersionId: true,
      businessId: true,
      orderId: true,
      clothingItemId: true,
      kind: true,
      assetId: true,
      asset: {
        select: {
          id: true,
          businessId: true,
          orderId: true,
          clothingItemId: true,
          kind: true,
          originalFormat: true,
          originalWidth: true,
          originalHeight: true,
          originalBytes: true,
          previewFormat: true,
          previewWidth: true,
          previewHeight: true,
          previewBytes: true,
        },
      },
    },
    orderBy: { kind: "asc" },
  },
} as const;

type AgreementVersionRow = Prisma.AgreementVersionGetPayload<{
  select: typeof AGREEMENT_VERSION_SELECT;
}>;

type AgreementImageRow = AgreementVersionRow["images"][number];

function unavailableRecord() {
  return new RequestError(503, "A stored agreement record is unavailable.");
}

function agreementImageDescriptor(
  row: AgreementImageRow,
  scope: AgreementScope,
  agreementVersionId: string,
  expectedKind: ImageKindValue,
): AgreementImageDescriptor {
  const asset = row.asset;
  if (
    row.agreementVersionId !== agreementVersionId ||
    row.businessId !== scope.businessId ||
    row.orderId !== scope.orderId ||
    row.clothingItemId !== scope.clothingItemId ||
    row.kind !== expectedKind ||
    asset.id !== row.assetId ||
    asset.businessId !== scope.businessId ||
    asset.orderId !== scope.orderId ||
    asset.clothingItemId !== scope.clothingItemId ||
    asset.kind !== expectedKind
  ) {
    throw unavailableRecord();
  }

  return {
    kind: expectedKind,
    original: imageFileProfile(
      asset.originalFormat,
      asset.originalWidth,
      asset.originalHeight,
      asset.originalBytes,
    ),
    preview: imageFileProfile(
      asset.previewFormat,
      asset.previewWidth,
      asset.previewHeight,
      asset.previewBytes,
    ),
  };
}

function agreementVersionProfile(
  version: AgreementVersionRow,
  scope: AgreementScope,
): AgreementVersionProfile {
  if (
    version.businessId !== scope.businessId ||
    version.customerId !== scope.customerId ||
    version.orderId !== scope.orderId ||
    version.clothingItemId !== scope.clothingItemId ||
    version.state !== "SUBMITTED"
  ) {
    throw new RequestError(404, "Agreement version not found.");
  }

  const measurement = version.measurementVersion;
  if (
    !measurement ||
    measurement.id !== version.measurementVersionId ||
    measurement.businessId !== scope.businessId ||
    measurement.customerId !== scope.customerId
  ) {
    throw unavailableRecord();
  }

  const fabricRows = version.images.filter((row) => row.kind === "FABRIC");
  const styleRows = version.images.filter((row) => row.kind === "STYLE");
  if (fabricRows.length !== 1 || styleRows.length !== 1 || version.images.length !== 2) {
    throw unavailableRecord();
  }
  const fabric = agreementImageDescriptor(fabricRows[0], scope, version.id, "FABRIC");
  const style = agreementImageDescriptor(styleRows[0], scope, version.id, "STYLE");

  return {
    id: version.id,
    orderId: version.orderId,
    clothingItemId: version.clothingItemId,
    version: version.version,
    state: "SUBMITTED",
    description: version.description,
    notes: version.notes,
    fabricNotes: version.fabricNotes,
    styleNotes: version.styleNotes,
    price: version.price.toFixed(2),
    deliveryDate: formatCalendarDate(version.deliveryDate),
    measurement: {
      id: measurement.id,
      version: measurement.version,
      unit: measurement.unit,
      note: measurement.note,
      recordedAt: measurement.recordedAt.toISOString(),
      entries: measurement.entries.map((entry) => ({
        name: entry.name,
        value: entry.value.toFixed(2),
      })),
    },
    images: { fabric, style },
    submittedAt: version.submittedAt.toISOString(),
  };
}

function scopedVersionWhere(scope: AgreementScope) {
  return {
    businessId: scope.businessId,
    customerId: scope.customerId,
    orderId: scope.orderId,
    clothingItemId: scope.clothingItemId,
  };
}

async function listScopedAgreementVersions(
  database: Pick<PrismaClient, "agreementVersion">,
  scope: AgreementScope,
): Promise<AgreementVersionProfile[]> {
  const versions = await database.agreementVersion.findMany({
    where: scopedVersionWhere(scope),
    orderBy: [{ version: "desc" }, { id: "desc" }],
    select: AGREEMENT_VERSION_SELECT,
  });
  return versions.map((version) => agreementVersionProfile(version, scope));
}

async function readScopedAgreementVersion(
  database: Pick<PrismaClient, "agreementVersion">,
  scope: AgreementScope,
  versionId: string,
): Promise<AgreementVersionProfile> {
  const authorizedVersionId = agreementVersionIdentifier(versionId);
  const version = await database.agreementVersion.findFirst({
    where: { id: authorizedVersionId, ...scopedVersionWhere(scope) },
    select: AGREEMENT_VERSION_SELECT,
  });
  if (!version) throw new RequestError(404, "Agreement version not found.");
  return agreementVersionProfile(version, scope);
}

export async function listItemAgreementVersions(
  database: TailorReadDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
): Promise<AgreementVersionProfile[]> {
  const scope = await requireTailorAgreementScope(database, session, orderId, itemId);
  return listScopedAgreementVersions(database, scope);
}

export async function getItemAgreementVersion(
  database: TailorReadDatabase,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  versionId: string,
): Promise<AgreementVersionProfile> {
  const scope = await requireTailorAgreementScope(database, session, orderId, itemId);
  return readScopedAgreementVersion(database, scope, versionId);
}

export async function listClientAgreementVersions(
  database: ClientReadDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  orderId: string,
  itemId: string,
): Promise<AgreementVersionProfile[]> {
  const scope = await requireClientAgreementScope(
    database,
    session,
    relationshipId,
    orderId,
    itemId,
  );
  return listScopedAgreementVersions(database, scope);
}

export async function getClientAgreementVersion(
  database: ClientReadDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  orderId: string,
  itemId: string,
  versionId: string,
): Promise<AgreementVersionProfile> {
  const scope = await requireClientAgreementScope(
    database,
    session,
    relationshipId,
    orderId,
    itemId,
  );
  return readScopedAgreementVersion(database, scope, versionId);
}

// Lists every submitted agreement version belonging to one authorized active
// client relationship. The query is constrained by the relationship's exact
// business and customer scope; no relationship, order or item identifier from
// another client or business can enter the result set.
export async function listClientRelationshipAgreementVersions(
  database: ClientReadDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
): Promise<AgreementVersionProfile[]> {
  const { relationship } = await requireClientRelationship(database, session, relationshipId);
  const versions = await database.agreementVersion.findMany({
    where: {
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      state: "SUBMITTED",
    },
    orderBy: [{ submittedAt: "desc" }, { version: "desc" }, { id: "desc" }],
    select: AGREEMENT_VERSION_SELECT,
  });
  return versions.map((version) =>
    agreementVersionProfile(version, {
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      orderId: version.orderId,
      clothingItemId: version.clothingItemId,
    }),
  );
}

// Retrieves one submitted agreement version inside an authorized relationship
// without requiring the caller to supply order and item identifiers. The
// version is first resolved under the relationship's exact business/customer
// scope, then re-read through the existing item-scoped retrieval boundary.
export async function getClientRelationshipAgreementVersion(
  database: ClientReadDatabase,
  session: VerifiedSessionInput,
  relationshipId: string,
  versionId: string,
): Promise<AgreementVersionProfile> {
  const { relationship } = await requireClientRelationship(database, session, relationshipId);
  const authorizedVersionId = agreementVersionIdentifier(versionId);
  const target = await database.agreementVersion.findFirst({
    where: {
      id: authorizedVersionId,
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      state: "SUBMITTED",
    },
    select: { orderId: true, clothingItemId: true },
  });
  if (!target) throw new RequestError(404, "Agreement version not found.");
  return getClientAgreementVersion(
    database,
    session,
    relationshipId,
    target.orderId,
    target.clothingItemId,
    authorizedVersionId,
  );
}
