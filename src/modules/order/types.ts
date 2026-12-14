import type { MeasurementUnitValue } from "../measurement/validation.ts";

export type MeasurementOption = {
  id: string;
  version: number;
  unit: MeasurementUnitValue;
  recordedAt: string;
};

export type ClothingItemProfile = {
  id: string;
  description: string;
  notes: string | null;
  fabricNotes: string | null;
  styleNotes: string | null;
  proposedPrice: string | null;
  proposedDeliveryDate: string | null;
  measurementVersion: {
    id: string;
    version: number;
    unit: MeasurementUnitValue;
    recordedAt: string;
  } | null;
  revision: number;
  draft: true;
  createdAt: string;
  updatedAt: string;
};

export type ClothingItemDetailProfile = ClothingItemProfile & {
  measurementEntries: Array<{ name: string; value: string }>;
};

export type OrderProfile = {
  id: string;
  customer: { id: string; fullName: string };
  items: ClothingItemProfile[];
  itemCount: number;
  pricedItemCount: number;
  draftTotal: string | null;
  draftTotalComplete: boolean;
  createdAt: string;
  updatedAt: string;
};
