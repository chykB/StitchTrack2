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

export type AgreementDraftReadiness = {
  orderId: string;
  clothingItemId: string;
  // The revision of the draft values this advisory result was read from.
  revision: number;
  ready: boolean;
  // Only a current committed pointer with matching scope yields an asset ID.
  fabricAssetId: string | null;
  styleAssetId: string | null;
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

export type AgreementVersionProfile = {
  id: string;
  orderId: string;
  clothingItemId: string;
  version: number;
  state: "SUBMITTED";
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
  submittedAt: string;
};
