import { createHash } from "node:crypto";
import sharp, { type Sharp } from "sharp";
import { RequestError } from "../../lib/request.ts";
import {
  IMAGE_CONTENT_TYPES,
  IMAGE_FORMAT_BY_CONTENT_TYPE,
  IMAGE_MAX_DECODED_PIXELS,
  IMAGE_MAX_INPUT_SIDE,
  IMAGE_ORIGINAL_LONG_EDGE,
  IMAGE_ORIGINAL_MAX_BYTES,
  IMAGE_PREVIEW_LONG_EDGE,
  IMAGE_PREVIEW_MAX_BYTES,
  IMAGE_PROCESSING_TIMEOUT_MS,
  type ImageFormatValue,
} from "./constants.ts";
import { assertRecognisedExtensionMatches } from "./multipart.ts";

const INPUT_OPTIONS = {
  failOn: "warning" as const,
  limitInputPixels: IMAGE_MAX_DECODED_PIXELS,
  limitInputChannels: 4,
  sequentialRead: true,
  animated: false,
  unlimited: false,
};

export type ProcessedFile = {
  bytes: Uint8Array;
  format: ImageFormatValue;
  contentType: string;
  width: number;
  height: number;
  sha256: string;
};

export type ProcessedUpload = {
  rawSha256: string;
  original: ProcessedFile;
  preview: ProcessedFile;
};

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function timeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const rejected = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new RequestError(400, message)), milliseconds);
  });
  // Sharp cannot be cancelled, so a late completion must not become an unhandled rejection.
  promise.catch(() => undefined);
  return Promise.race([promise, rejected]).finally(() => {
    if (handle) clearTimeout(handle);
  });
}

async function inspectInput(bytes: Uint8Array, declaredContentType: string, filename: string) {
  let metadata: Awaited<ReturnType<Sharp["metadata"]>>;
  try {
    metadata = await sharp(bytes, INPUT_OPTIONS).metadata();
  } catch {
    throw new RequestError(400, "The picture is malformed, truncated or not a supported image.");
  }

  const detected = metadata.format;
  if (detected !== "jpeg" && detected !== "png" && detected !== "webp") {
    throw new RequestError(400, "Upload a JPEG, PNG or WebP picture.");
  }
  const declared = IMAGE_FORMAT_BY_CONTENT_TYPE[declaredContentType];
  if (!declared) throw new RequestError(400, "Upload a JPEG, PNG or WebP picture.");
  if (declared !== detected) throw new RequestError(400, "The picture content does not match its declared type.");
  assertRecognisedExtensionMatches(filename, detected);

  if ((metadata.pages ?? 1) > 1) {
    throw new RequestError(400, "Animated or multipage pictures are not supported.");
  }
  const width = metadata.width;
  const height = metadata.height;
  if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new RequestError(400, "The picture dimensions could not be read.");
  }
  if (width > IMAGE_MAX_INPUT_SIDE || height > IMAGE_MAX_INPUT_SIDE) {
    throw new RequestError(400, "The picture is wider or taller than the 8192 pixel limit.");
  }
  if (width * height > IMAGE_MAX_DECODED_PIXELS) {
    throw new RequestError(400, "The picture has more than 25 million pixels.");
  }

  return { format: detected, width, height, hasAlpha: metadata.hasAlpha ?? false };
}

function outputPipeline(input: Uint8Array, longEdge: number) {
  return sharp(input, INPUT_OPTIONS)
    .autoOrient()
    .resize({ width: longEdge, height: longEdge, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .withIccProfile("srgb");
}

async function renderOriginal(input: Uint8Array, format: ImageFormatValue) {
  const pipeline = outputPipeline(input, IMAGE_ORIGINAL_LONG_EDGE);
  let encoded: Sharp;
  if (format === "jpeg") {
    encoded = pipeline.jpeg({ quality: 90, chromaSubsampling: "4:4:4" });
  } else if (format === "png") {
    encoded = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true, palette: false });
  } else {
    encoded = pipeline.webp({ quality: 90, alphaQuality: 100, effort: 4 });
  }
  try {
    return await encoded.toBuffer({ resolveWithObject: true });
  } catch {
    throw new RequestError(400, "The picture could not be decoded safely.");
  }
}

async function renderPreview(input: Uint8Array) {
  try {
    return await outputPipeline(input, IMAGE_PREVIEW_LONG_EDGE)
      .webp({ quality: 85, alphaQuality: 100, effort: 4 })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new RequestError(400, "The picture preview could not be created.");
  }
}

function checkedFile(
  data: Buffer,
  info: { format?: string; width?: number; height?: number },
  expectedFormat: ImageFormatValue,
  maxBytes: number,
  maxSide: number,
  label: string,
): ProcessedFile {
  const width = info.width;
  const height = info.height;
  if (info.format !== expectedFormat || !width || !height) {
    throw new RequestError(400, "The picture output could not be verified.");
  }
  if (width > maxSide || height > maxSide || width <= 0 || height <= 0) {
    throw new RequestError(400, "The picture output dimensions are not within the approved limits.");
  }
  if (data.length === 0 || data.length > maxBytes) {
    throw new RequestError(413, "The " + label + " is larger than the approved limit. Choose a smaller or simpler picture.");
  }
  return {
    bytes: new Uint8Array(data),
    format: expectedFormat,
    contentType: IMAGE_CONTENT_TYPES[expectedFormat],
    width,
    height,
    sha256: sha256(data),
  };
}

async function processUploadedImageUnbounded(
  bytes: Uint8Array,
  declaredContentType: string,
  filename: string,
): Promise<ProcessedUpload> {
  const input = await inspectInput(bytes, declaredContentType, filename);

  const original = await renderOriginal(bytes, input.format);
  const originalFile = checkedFile(
    original.data,
    original.info,
    input.format,
    IMAGE_ORIGINAL_MAX_BYTES,
    IMAGE_ORIGINAL_LONG_EDGE,
    "normalized picture",
  );

  const preview = await renderPreview(originalFile.bytes);
  const previewFile = checkedFile(
    preview.data,
    preview.info,
    "webp",
    IMAGE_PREVIEW_MAX_BYTES,
    IMAGE_PREVIEW_LONG_EDGE,
    "picture preview",
  );

  return { rawSha256: sha256(bytes), original: originalFile, preview: previewFile };
}

export function processUploadedImage(
  bytes: Uint8Array,
  declaredContentType: string,
  filename: string,
): Promise<ProcessedUpload> {
  return timeout(
    processUploadedImageUnbounded(bytes, declaredContentType, filename),
    IMAGE_PROCESSING_TIMEOUT_MS,
    "The picture took too long to process. Choose a smaller picture.",
  );
}

// Recovery regenerates only the preview from an already-normalized, verified
// original. The original itself is never re-encoded or overwritten.
export async function regeneratePreview(originalBytes: Uint8Array): Promise<ProcessedFile> {
  const rendered = await timeout(
    renderPreview(originalBytes),
    IMAGE_PROCESSING_TIMEOUT_MS,
    "The picture preview took too long to create.",
  );
  return checkedFile(
    rendered.data,
    rendered.info,
    "webp",
    IMAGE_PREVIEW_MAX_BYTES,
    IMAGE_PREVIEW_LONG_EDGE,
    "picture preview",
  );
}
