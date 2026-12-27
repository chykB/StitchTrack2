import type { ImageAsset, PrismaClient } from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import type { ImageKindValue } from "../image/constants.ts";
import {
  readVerifiedAssetImage,
  requireImageKind,
  requireImageVariant,
  type ImageStorage,
  type ImageVariant,
  type ItemImageBytes,
} from "../image/service.ts";
import {
  AGREEMENT_VERSION_IDENTIFIER,
  requireClientAgreementScope,
  requireTailorAgreementScope,
  type AgreementScope,
  type ClientAgreementDatabase,
  type TailorAgreementDatabase,
} from "./authorization.ts";
import { requireClientRelationship } from "../client-auth/authorization.ts";

type TailorImageDatabase = TailorAgreementDatabase &
  Pick<PrismaClient, "agreementVersion" | "agreementVersionImage">;
type ClientImageDatabase = ClientAgreementDatabase &
  Pick<PrismaClient, "agreementVersion" | "agreementVersionImage">;

type ResolvedHistoricalImage = {
  asset: ImageAsset;
};

function pictureNotFound() {
  return new RequestError(404, "Picture not found.");
}

// Resolves the exact immutable asset referenced by AgreementVersionImage. It
// never reads ClothingItemImage current pointers and rejects any reference whose
// version, business, order, item, kind or asset scope does not match exactly.
async function resolveHistoricalImage(
  database: Pick<PrismaClient, "agreementVersion" | "agreementVersionImage">,
  scope: AgreementScope,
  agreementVersionId: string,
  kind: ImageKindValue,
): Promise<ResolvedHistoricalImage> {
  if (
    typeof agreementVersionId !== "string" ||
    !AGREEMENT_VERSION_IDENTIFIER.test(agreementVersionId)
  ) {
    throw pictureNotFound();
  }

  const version = await database.agreementVersion.findFirst({
    where: {
      id: agreementVersionId,
      businessId: scope.businessId,
      customerId: scope.customerId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
    },
    select: {
      id: true,
      businessId: true,
      customerId: true,
      orderId: true,
      clothingItemId: true,
      state: true,
    },
  });
  if (
    !version ||
    version.id !== agreementVersionId ||
    version.businessId !== scope.businessId ||
    version.customerId !== scope.customerId ||
    version.orderId !== scope.orderId ||
    version.clothingItemId !== scope.clothingItemId ||
    version.state !== "SUBMITTED"
  ) {
    throw pictureNotFound();
  }

  const image = await database.agreementVersionImage.findFirst({
    where: {
      agreementVersionId: version.id,
      businessId: scope.businessId,
      orderId: scope.orderId,
      clothingItemId: scope.clothingItemId,
      kind,
    },
    include: { asset: true },
  });
  if (!image) throw pictureNotFound();

  const asset = image.asset;
  if (
    image.agreementVersionId !== version.id ||
    image.businessId !== scope.businessId ||
    image.orderId !== scope.orderId ||
    image.clothingItemId !== scope.clothingItemId ||
    image.kind !== kind ||
    !asset ||
    image.assetId !== asset.id ||
    asset.businessId !== scope.businessId ||
    asset.orderId !== scope.orderId ||
    asset.clothingItemId !== scope.clothingItemId ||
    asset.kind !== kind
  ) {
    throw pictureNotFound();
  }

  return { asset };
}

function sameHistoricalAsset(left: ImageAsset, right: ImageAsset) {
  return (
    left.id === right.id &&
    left.businessId === right.businessId &&
    left.orderId === right.orderId &&
    left.clothingItemId === right.clothingItemId &&
    left.kind === right.kind &&
    left.providerEnvironment === right.providerEnvironment &&
    left.originalProviderPublicId === right.originalProviderPublicId &&
    left.originalProviderAssetId === right.originalProviderAssetId &&
    left.originalProviderVersion === right.originalProviderVersion &&
    left.originalFormat === right.originalFormat &&
    left.originalWidth === right.originalWidth &&
    left.originalHeight === right.originalHeight &&
    left.originalBytes === right.originalBytes &&
    left.originalSha256 === right.originalSha256 &&
    left.previewProviderPublicId === right.previewProviderPublicId &&
    left.previewProviderAssetId === right.previewProviderAssetId &&
    left.previewProviderVersion === right.previewProviderVersion &&
    left.previewFormat === right.previewFormat &&
    left.previewWidth === right.previewWidth &&
    left.previewHeight === right.previewHeight &&
    left.previewBytes === right.previewBytes &&
    left.previewSha256 === right.previewSha256
  );
}

// Tailor historical image delivery: authorize the owned item scope, resolve
// only the agreement version's immutable image reference, retrieve verified
// bytes with no open transaction, then revalidate ownership and the exact
// reference before releasing bytes.
export async function readItemAgreementImage(
  database: TailorImageDatabase,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
  requestedKind: unknown,
  requestedVariant: unknown,
): Promise<ItemImageBytes> {
  const scope = await requireTailorAgreementScope(database, session, orderId, itemId);
  const kind = requireImageKind(requestedKind);
  const variant: ImageVariant = requireImageVariant(requestedVariant);
  const original = await resolveHistoricalImage(database, scope, agreementVersionId, kind);
  const image = await readVerifiedAssetImage(storage, original.asset, kind, variant);

  // Revalidate after the provider call. A revoked relationship, changed
  // ownership, expired session or replaced reference must not release bytes.
  const revalidatedScope = await requireTailorAgreementScope(
    database,
    session,
    orderId,
    itemId,
  );
  if (
    revalidatedScope.businessId !== scope.businessId ||
    revalidatedScope.customerId !== scope.customerId ||
    revalidatedScope.orderId !== scope.orderId ||
    revalidatedScope.clothingItemId !== scope.clothingItemId
  ) {
    throw pictureNotFound();
  }
  const current = await resolveHistoricalImage(
    database,
    revalidatedScope,
    agreementVersionId,
    kind,
  );
  if (!sameHistoricalAsset(original.asset, current.asset)) throw pictureNotFound();
  return image;
}

// Client historical image delivery: uses the exact authorized relationship and
// revalidates the persisted session, verified identity, Terms acceptance and
// ACTIVE relationship after provider retrieval before bytes are released.
export async function readClientAgreementImage(
  database: ClientImageDatabase,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  relationshipId: string,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
  requestedKind: unknown,
  requestedVariant: unknown,
): Promise<ItemImageBytes> {
  const scope = await requireClientAgreementScope(
    database,
    session,
    relationshipId,
    orderId,
    itemId,
  );
  const kind = requireImageKind(requestedKind);
  const variant: ImageVariant = requireImageVariant(requestedVariant);
  const original = await resolveHistoricalImage(database, scope, agreementVersionId, kind);
  const image = await readVerifiedAssetImage(storage, original.asset, kind, variant);

  // Revalidate after the provider call, including persisted session expiry and
  // relationship revocation that may have occurred while bytes were fetched.
  const revalidatedScope = await requireClientAgreementScope(
    database,
    session,
    relationshipId,
    orderId,
    itemId,
  );
  if (
    revalidatedScope.businessId !== scope.businessId ||
    revalidatedScope.customerId !== scope.customerId ||
    revalidatedScope.orderId !== scope.orderId ||
    revalidatedScope.clothingItemId !== scope.clothingItemId
  ) {
    throw pictureNotFound();
  }
  const current = await resolveHistoricalImage(
    database,
    revalidatedScope,
    agreementVersionId,
    kind,
  );
  if (!sameHistoricalAsset(original.asset, current.asset)) throw pictureNotFound();
  return image;
}

// Relationship-scoped historical image delivery. The version is resolved only
// inside the authorized relationship's business/customer scope, then the
// existing item-scoped delivery performs provider-byte verification and
// post-provider authorization/reference revalidation.
export async function readClientRelationshipAgreementImage(
  database: ClientImageDatabase,
  storage: ImageStorage,
  session: VerifiedSessionInput,
  relationshipId: string,
  agreementVersionId: string,
  requestedKind: unknown,
  requestedVariant: unknown,
): Promise<ItemImageBytes> {
  const { relationship } = await requireClientRelationship(database, session, relationshipId);
  if (
    typeof agreementVersionId !== "string" ||
    !AGREEMENT_VERSION_IDENTIFIER.test(agreementVersionId)
  ) {
    throw pictureNotFound();
  }
  const target = await database.agreementVersion.findFirst({
    where: {
      id: agreementVersionId,
      businessId: relationship.businessId,
      customerId: relationship.customerId,
      state: "SUBMITTED",
    },
    select: { orderId: true, clothingItemId: true },
  });
  if (!target) throw pictureNotFound();
  return readClientAgreementImage(
    database,
    storage,
    session,
    relationshipId,
    target.orderId,
    target.clothingItemId,
    agreementVersionId,
    requestedKind,
    requestedVariant,
  );
}
