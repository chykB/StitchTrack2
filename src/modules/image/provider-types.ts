import type { ImageFormatValue } from "./constants.ts";

export type ProviderAsset = {
  publicId: string;
  assetId: string | null;
  version: number;
  format: ImageFormatValue;
  width: number;
  height: number;
  bytes: number;
  resourceType: "image";
  deliveryType: "authenticated";
};

export type ProviderUploadInput = {
  publicId: string;
  bytes: Uint8Array;
  format: ImageFormatValue;
  contentType: string;
  width: number;
  height: number;
};

export type ProviderUploadResult =
  | { status: "uploaded"; asset: ProviderAsset }
  | { status: "exists" }
  | { status: "rejected" }
  | { status: "uncertain" };

export type ProviderInspection =
  | { status: "found"; asset: ProviderAsset }
  | { status: "not_found" }
  | { status: "error" };

export type ProviderDownloadInput = {
  publicId: string;
  format: ImageFormatValue;
  expectedBytes: number;
  expectedSha256: string;
  expectedContentType: string;
};

export type ProviderDownload =
  | { status: "found"; bytes: Uint8Array; contentType: string }
  | { status: "not_found" }
  | { status: "error" };

export interface ImageProvider {
  readonly environment: string;
  upload(input: ProviderUploadInput): Promise<ProviderUploadResult>;
  inspect(publicId: string): Promise<ProviderInspection>;
  download(input: ProviderDownloadInput): Promise<ProviderDownload>;
}
