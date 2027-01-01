import type { ImageKindValue } from "../image/constants.ts";
import type { ImageFileProfile } from "../image/types.ts";
import type {
  MeasurementEntryProfile,
  MeasurementUnitValue,
} from "../measurement/validation.ts";

// The advisory checks a tailor needs to satisfy before submitting a draft.
// Readiness never replaces the independent revalidation that the future
// submission transaction must perform under the clothing-item lock.
export const AGREEMENT_REQUIREMENTS = [
  "description",
  "measurementVersion",
  "fabricImage",
  "styleImage",
  "price",
  "deliveryDate",
] as const;

export type AgreementRequirement = (typeof AGREEMENT_REQUIREMENTS)[number];

export type AgreementRequirementStatus = "SATISFIED" | "MISSING" | "INVALID";

// Server-computed exact asset-identity comparison between the current draft
// pictures and the effective approved agreement's immutable picture references.
// Only change flags cross the boundary; internal asset IDs remain server-side.
export type AgreementEffectivePictureChanges = {
  fabric: boolean;
  style: boolean;
};

export type AgreementDraftReadiness = {
  orderId: string;
  clothingItemId: string;
  // The revision of the draft values this advisory result was read from.
  revision: number;
  ready: boolean;
  // Only a current committed pointer with matching scope yields an asset ID.
  fabricAssetId: string | null;
  styleAssetId: string | null;
  // Null when no effective approved agreement exists yet.
  effectivePictureChanges: AgreementEffectivePictureChanges | null;
  requirements: Record<AgreementRequirement, AgreementRequirementStatus>;
};

// A descriptor for one historical agreement picture. It intentionally excludes
// database asset IDs, provider public IDs, provider asset IDs and URLs.
export type AgreementImageDescriptor = {
  kind: ImageKindValue;
  original: ImageFileProfile;
  preview: ImageFileProfile;
};

// The exact immutable measurement version referenced by a submitted agreement.
export type AgreementMeasurementSnapshot = {
  id: string;
  version: number;
  unit: MeasurementUnitValue;
  note: string | null;
  recordedAt: string;
  entries: MeasurementEntryProfile[];
};

export type AgreementVersionStateValue =
  | "SUBMITTED"
  | "APPROVED"
  | "REJECTED"
  | "WITHDRAWN";

export type AgreementDecisionOutcomeValue = "APPROVED" | "REJECTED" | "WITHDRAWN";

export type AgreementDecisionActorTypeValue = "CLIENT" | "TAILOR";

// Shared across HTTP validation and browser forms so the 500-character reason
// contract is enforced consistently before and after submission.
export const AGREEMENT_DECISION_REASON_MAX = 500;
export const AGREEMENT_CHANGE_TEXT_MAX = 500;

// Explicit allowlist for historical decision metadata. Actor user IDs, client
// relationship IDs and authorization evidence are never part of this profile.
export type AgreementDecisionProfile = {
  outcome: AgreementDecisionOutcomeValue;
  actorType: AgreementDecisionActorTypeValue;
  reason: string | null;
  decidedAt: string;
};

// Returned by decision domain operations. The decision service never returns
// raw rows containing actor or relationship identifiers.
export type AgreementDecisionResult = AgreementDecisionProfile & {
  agreementVersionId: string;
};

// Allowlisted summary included only on amendment replacement versions. Internal
// recorder/actor identities and idempotency evidence are never included.
export type AgreementAmendmentSummary = {
  reason: string;
  baseVersion: number;
  changeRequestId: string | null;
};

export type AgreementVersionProfile = {
  id: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: AgreementVersionStateValue;
  // True only when this version is the clothing item's effective agreement.
  effective: boolean;
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  price: string;
  deliveryDate: string;
  measurement: AgreementMeasurementSnapshot;
  images: {
    fabric: AgreementImageDescriptor;
    style: AgreementImageDescriptor;
  };
  decision: AgreementDecisionProfile | null;
  amendment?: AgreementAmendmentSummary;
  submittedAt: string;
};

export type AgreementChangeRequestStateValue = "OPEN" | "DECLINED" | "WITHDRAWN";

// Derived for display from the stored request state and its immutable linked
// amendment versions. No duplicate status is persisted.
export type AgreementChangeRequestStatus =
  | "OPEN"
  | "PROPOSED"
  | "RESOLVED"
  | "DECLINED"
  | "WITHDRAWN";

export type AgreementAmendmentStatus =
  | "PROPOSED"
  | "EFFECTIVE"
  | "SUPERSEDED"
  | "REJECTED"
  | "WITHDRAWN";

// Immutable creation result returned by change-request submission. It excludes
// actor, relationship, fingerprint and later mutable resolution metadata so an
// identical retry still returns the original result after later changes.
export type AgreementChangeRequestResult = {
  id: string;
  orderId: string;
  clothingItemId: string;
  effectiveAgreementVersionId: string;
  message: string;
  createdAt: string;
};

export type AgreementChangeRequestResolutionResult = {
  id: string;
  orderId: string;
  clothingItemId: string;
  state: "DECLINED" | "WITHDRAWN";
  resolutionReason: string | null;
  resolvedAt: string;
};

// Explicit allowlist for change-request history. Actor, relationship,
// idempotency and fingerprint evidence are never part of this profile.
export type AgreementChangeRequestProfile = {
  id: string;
  orderId: string;
  clothingItemId: string;
  effectiveAgreementVersionId: string;
  message: string;
  state: AgreementChangeRequestStateValue;
  status: AgreementChangeRequestStatus;
  resolutionReason: string | null;
  resolvedAt: string | null;
  createdAt: string;
};

// Explicit allowlist for amendment history and derived replacement state.
// Internal recorder, actor, idempotency and fingerprint evidence is excluded.
export type AgreementAmendmentProfile = {
  id: string;
  orderId: string;
  clothingItemId: string;
  agreementVersionId: string;
  version: number;
  baseAgreementVersionId: string;
  baseVersion: number;
  changeRequestId: string | null;
  reason: string;
  status: AgreementAmendmentStatus;
  effective: boolean;
  createdAt: string;
};

export type AgreementHistoryProfile = {
  versions: AgreementVersionProfile[];
  changeRequests: AgreementChangeRequestProfile[];
  amendments: AgreementAmendmentProfile[];
};
