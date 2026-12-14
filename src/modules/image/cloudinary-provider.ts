import { v2 as cloudinary } from "cloudinary";
import {
  IMAGE_PROVIDER_INSPECT_TIMEOUT_MS,
  IMAGE_PROVIDER_UPLOAD_TIMEOUT_MS,
  IMAGE_SIGNED_URL_EXPIRY_SECONDS,
  type ImageFormatValue,
} from "./constants.ts";
import {
  cloudinaryDownloadFormat,
  fetchCloudinaryDownload,
  validateCloudinaryDownloadUrl,
} from "./cloudinary-url.ts";
import type {
  ImageProvider,
  ProviderAsset,
  ProviderDownload,
  ProviderDownloadInput,
  ProviderInspection,
  ProviderUploadInput,
  ProviderUploadResult,
} from "./provider-types.ts";

type CloudinaryProviderConfig = {
  providerEnvironment: string;
  cloudName: string;
  apiKey: string;
  apiSecret: string;
};

function normalizeFormat(value: unknown): ImageFormatValue | null {
  if (value === "jpg" || value === "jpeg") return "jpeg";
  if (value === "png") return "png";
  if (value === "webp") return "webp";
  return null;
}

function normalizeAsset(value: Record<string, unknown>): ProviderAsset | null {
  const format = normalizeFormat(value.format);
  const publicId = typeof value.public_id === "string" ? value.public_id : null;
  const assetId = typeof value.asset_id === "string" && value.asset_id !== "" ? value.asset_id : null;
  const version = Number(value.version);
  const width = Number(value.width);
  const height = Number(value.height);
  const bytes = Number(value.bytes);
  if (
    !format ||
    !publicId ||
    !Number.isInteger(version) ||
    version <= 0 ||
    !Number.isInteger(width) ||
    width <= 0 ||
    !Number.isInteger(height) ||
    height <= 0 ||
    !Number.isInteger(bytes) ||
    bytes <= 0 ||
    value.resource_type !== "image" ||
    value.type !== "authenticated"
  ) {
    return null;
  }
  return {
    publicId,
    assetId,
    version,
    format,
    width,
    height,
    bytes,
    resourceType: "image",
    deliveryType: "authenticated",
  };
}

function errorHttpCode(error: unknown) {
  if (typeof error !== "object" || error === null) return undefined;
  const value = (error as { http_code?: unknown }).http_code;
  return typeof value === "number" ? value : undefined;
}

function errorMessage(error: unknown) {
  if (typeof error !== "object" || error === null) return "";
  const value = (error as { message?: unknown }).message;
  return typeof value === "string" ? value : "";
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T | "timeout"> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const timed = new Promise<"timeout">((resolve) => {
    handle = setTimeout(() => resolve("timeout"), milliseconds);
  });
  promise.catch(() => undefined);
  return Promise.race([promise, timed]).finally(() => {
    if (handle) clearTimeout(handle);
  });
}

// A successful HTTP response with missing or inconsistent fields is not a
// definitive rejection: the provider may still have stored the asset. Only a
// clear provider error is treated as a rejection by the caller.
export function classifyCloudinaryUploadResult(
  value: unknown,
  input: { publicId: string; format: ImageFormatValue },
): ProviderUploadResult {
  if (typeof value !== "object" || value === null) return { status: "uncertain" };
  const asset = normalizeAsset(value as Record<string, unknown>);
  if (!asset) return { status: "uncertain" };
  if (asset.publicId !== input.publicId || asset.format !== input.format) {
    return { status: "uncertain" };
  }
  return { status: "uploaded", asset };
}

export class CloudinaryImageProvider implements ImageProvider {
  readonly environment: string;
  private readonly cloudName: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly configured: typeof cloudinary;

  constructor(config: CloudinaryProviderConfig) {
    this.environment = config.providerEnvironment;
    this.cloudName = config.cloudName;
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.configured = cloudinary;
    this.configured.config({
      cloud_name: config.cloudName,
      api_key: config.apiKey,
      api_secret: config.apiSecret,
      secure: true,
    });
  }

  async upload(input: ProviderUploadInput): Promise<ProviderUploadResult> {
    const options = {
      public_id: input.publicId,
      resource_type: "image" as const,
      type: "authenticated" as const,
      format: input.format,
      overwrite: false,
      unique_filename: false,
      use_filename: false,
      invalidate: false,
      timeout: IMAGE_PROVIDER_UPLOAD_TIMEOUT_MS,
    };
    let result: unknown;
    try {
      result = await withTimeout(
        new Promise<unknown>((resolve, reject) => {
          const stream = this.configured.uploader.upload_stream(options, (error, uploaded) => {
            if (error) reject(error);
            else resolve(uploaded);
          });
          stream.end(Buffer.from(input.bytes));
        }),
        IMAGE_PROVIDER_UPLOAD_TIMEOUT_MS + 5_000,
      );
    } catch (error) {
      const httpCode = errorHttpCode(error);
      const message = errorMessage(error);
      if (httpCode === 409 || /already exists/i.test(message)) return { status: "exists" };
      if (httpCode !== undefined && httpCode >= 400 && httpCode < 500) return { status: "rejected" };
      return { status: "uncertain" };
    }
    if (result === "timeout") return { status: "uncertain" };
    return classifyCloudinaryUploadResult(result, input);
  }

  async inspect(publicId: string): Promise<ProviderInspection> {
    let result: unknown;
    try {
      result = await withTimeout(
        this.configured.api.resource(publicId, {
          resource_type: "image",
          type: "authenticated",
        }),
        IMAGE_PROVIDER_INSPECT_TIMEOUT_MS,
      );
    } catch (error) {
      if (errorHttpCode(error) === 404) return { status: "not_found" };
      return { status: "error" };
    }
    if (result === "timeout" || typeof result !== "object" || result === null) {
      return { status: "error" };
    }
    const asset = normalizeAsset(result as Record<string, unknown>);
    return asset ? { status: "found", asset } : { status: "error" };
  }

  async download(input: ProviderDownloadInput): Promise<ProviderDownload> {
    let value: string;
    try {
      value = this.configured.utils.private_download_url(input.publicId, cloudinaryDownloadFormat(input.format), {
        type: "authenticated",
        resource_type: "image",
        expires_at: Math.floor(Date.now() / 1000) + IMAGE_SIGNED_URL_EXPIRY_SECONDS,
        attachment: false,
      });
    } catch {
      return { status: "error" };
    }

    let url: URL;
    try {
      url = validateCloudinaryDownloadUrl(value, {
        cloudName: this.cloudName,
        apiKey: this.apiKey,
        publicId: input.publicId,
        format: input.format,
        expectedBytes: input.expectedBytes,
        expectedSha256: input.expectedSha256,
        expectedContentType: input.expectedContentType,
      });
    } catch {
      return { status: "error" };
    }
    return fetchCloudinaryDownload(url, {
      cloudName: this.cloudName,
      apiKey: this.apiKey,
      publicId: input.publicId,
      format: input.format,
      expectedBytes: input.expectedBytes,
      expectedSha256: input.expectedSha256,
      expectedContentType: input.expectedContentType,
    });
  }
}
