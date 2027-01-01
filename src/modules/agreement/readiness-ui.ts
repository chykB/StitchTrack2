import type {
  AgreementRequirement,
  AgreementRequirementStatus,
} from "./types.ts";

export const AGREEMENT_REQUIREMENT_ORDER: readonly AgreementRequirement[] = [
  "description",
  "measurementVersion",
  "fabricImage",
  "styleImage",
  "price",
  "deliveryDate",
];

export const AGREEMENT_REQUIREMENT_COPY: Record<
  AgreementRequirement,
  { label: string; help: string }
> = {
  description: {
    label: "Description",
    help: "Enter a short description of the garment or alteration.",
  },
  measurementVersion: {
    label: "Measurement version",
    help: "Select a saved measurement version for this customer. To change measurements, record a new version in the customer's measurement history first.",
  },
  fabricImage: {
    label: "Fabric picture",
    help: "Upload the fabric picture and wait until it is saved.",
  },
  styleImage: {
    label: "Style picture",
    help: "Upload the style picture and wait until it is saved.",
  },
  price: {
    label: "Proposed price",
    help: "Enter a positive proposed price in naira, with up to two decimal places.",
  },
  deliveryDate: {
    label: "Proposed delivery date",
    help: "Choose the proposed delivery date as a calendar date.",
  },
};

export function agreementRequirementStatusLabel(
  status: AgreementRequirementStatus,
): string {
  if (status === "SATISFIED") return "Ready";
  if (status === "MISSING") return "Missing";
  return "Invalid";
}
