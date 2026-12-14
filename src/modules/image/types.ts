import type { ImageFormatValue, ImageKindValue, ImageUploadStateValue } from "./constants.ts";

export type ImageFileProfile = {
  format: ImageFormatValue;
  width: number;
  height: number;
  bytes: number;
};

// Deliberately excludes provider public IDs, asset IDs, versions and URLs.
export type ImageAssetProfile = {
  assetId: string;
  kind: ImageKindValue;
  createdAt: string;
  original: ImageFileProfile;
  preview: ImageFileProfile;
};

export type ImageOperationProfile = {
  id: string;
  kind: ImageKindValue;
  state: ImageUploadStateValue;
  attemptCount: number;
  nextCheckAt: string | null;
  resultAssetId: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ItemImageState = {
  images: ImageAssetProfile[];
  operations: ImageOperationProfile[];
};
