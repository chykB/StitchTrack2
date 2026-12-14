import { createHash } from "node:crypto";
import type {
  ImageProvider,
  ProviderAsset,
  ProviderDownload,
  ProviderDownloadInput,
  ProviderInspection,
  ProviderUploadInput,
  ProviderUploadResult,
} from "./provider-types.ts";

type StoredAsset = {
  asset: ProviderAsset;
  bytes: Uint8Array;
  contentType: string;
};

function digest(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

// Controlled test double. It never contacts a provider and is refused by the
// production configuration. Tests can inject failures to exercise recovery.
export class FakeImageProvider implements ImageProvider {
  readonly environment: string;
  readonly assets = new Map<string, StoredAsset>();
  failNextUpload: "rejected" | "uncertain" | null = null;
  // Simulates a partial provider success where the original is stored but the
  // preview upload outcome is ambiguous.
  failNextPreviewUpload = false;
  failNextInspect: "error" | null = null;
  failNextDownload: "error" | null = null;

  constructor(environment = "fake:test") {
    this.environment = environment;
  }

  private lookup(publicId: string) {
    return this.assets.get(publicId);
  }

  async upload(input: ProviderUploadInput): Promise<ProviderUploadResult> {
    if (this.failNextUpload) {
      const failure = this.failNextUpload;
      this.failNextUpload = null;
      return failure === "uncertain" ? { status: "uncertain" } : { status: "rejected" };
    }
    if (this.failNextPreviewUpload && input.publicId.endsWith("/preview")) {
      this.failNextPreviewUpload = false;
      return { status: "uncertain" };
    }
    if (this.lookup(input.publicId)) return { status: "exists" };
    const asset: ProviderAsset = {
      publicId: input.publicId,
      assetId: "fake-" + digest(input.publicId).slice(0, 24),
      version: 1,
      format: input.format,
      width: input.width,
      height: input.height,
      bytes: input.bytes.length,
      resourceType: "image",
      deliveryType: "authenticated",
    };
    this.assets.set(input.publicId, {
      asset,
      bytes: new Uint8Array(input.bytes),
      contentType: input.contentType,
    });
    return { status: "uploaded", asset };
  }

  async inspect(publicId: string): Promise<ProviderInspection> {
    if (this.failNextInspect) {
      this.failNextInspect = null;
      return { status: "error" };
    }
    const stored = this.lookup(publicId);
    return stored ? { status: "found", asset: stored.asset } : { status: "not_found" };
  }

  async download(input: ProviderDownloadInput): Promise<ProviderDownload> {
    if (this.failNextDownload) {
      this.failNextDownload = null;
      return { status: "error" };
    }
    const stored = this.lookup(input.publicId);
    if (!stored) return { status: "not_found" };
    if (stored.asset.format !== input.format) return { status: "error" };
    if (stored.bytes.length !== input.expectedBytes) return { status: "error" };
    if (digest(stored.bytes) !== input.expectedSha256) return { status: "error" };
    return { status: "found", bytes: stored.bytes, contentType: stored.contentType };
  }

  // Test-only helper for partial-provider-success and orphaned-asset scenarios.
  seed(input: {
    publicId: string;
    bytes: Uint8Array;
    format: ProviderAsset["format"];
    width: number;
    height: number;
    contentType: string;
    version?: number;
  }) {
    this.assets.set(input.publicId, {
      asset: {
        publicId: input.publicId,
        assetId: "fake-" + digest(input.publicId).slice(0, 24),
        version: input.version ?? 1,
        format: input.format,
        width: input.width,
        height: input.height,
        bytes: input.bytes.length,
        resourceType: "image",
        deliveryType: "authenticated",
      },
      bytes: new Uint8Array(input.bytes),
      contentType: input.contentType,
    });
  }

  clear() {
    this.assets.clear();
    this.failNextUpload = null;
    this.failNextPreviewUpload = false;
    this.failNextInspect = null;
    this.failNextDownload = null;
  }
}
