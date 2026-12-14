type Environment = Readonly<Record<string, string | undefined>>;

export const IMAGE_STORAGE_ENVIRONMENTS = ["development", "test", "staging", "production"] as const;
export type ImageStorageEnvironment = (typeof IMAGE_STORAGE_ENVIRONMENTS)[number];

export const IMAGE_STORAGE_DRIVERS = ["cloudinary", "fake"] as const;
export type ImageStorageDriver = (typeof IMAGE_STORAGE_DRIVERS)[number];

export type ImageStorageConfig = {
  driver: ImageStorageDriver;
  environment: ImageStorageEnvironment;
  providerEnvironment: string;
  cloudName: string | null;
  apiKey: string | null;
  apiSecret: string | null;
};

export class ImageConfigurationError extends Error {}

const CLOUD_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function required(value: string | undefined, name: string) {
  if (!value || value.trim() === "") throw new ImageConfigurationError(name + " is required for image storage.");
  return value;
}

// Configuration is validated only when an image route actually needs storage,
// so unrelated builds and routes remain usable without provider credentials.
export function getImageStorageConfig(environment: Environment = process.env): ImageStorageConfig {
  const driverValue = required(environment.IMAGE_STORAGE_DRIVER, "IMAGE_STORAGE_DRIVER");
  if (!IMAGE_STORAGE_DRIVERS.includes(driverValue as ImageStorageDriver)) {
    throw new ImageConfigurationError("IMAGE_STORAGE_DRIVER must be cloudinary or fake.");
  }
  const driver = driverValue as ImageStorageDriver;

  const storageValue = required(environment.IMAGE_STORAGE_ENV, "IMAGE_STORAGE_ENV");
  if (!IMAGE_STORAGE_ENVIRONMENTS.includes(storageValue as ImageStorageEnvironment)) {
    throw new ImageConfigurationError("IMAGE_STORAGE_ENV must be development, test, staging or production.");
  }
  const storageEnvironment = storageValue as ImageStorageEnvironment;

  const deployed = Boolean(environment.VERCEL) || Boolean(environment.STAGING_DATABASE_HOST) || environment.NODE_ENV === "production";
  if (driver === "fake" && (deployed || storageEnvironment === "staging" || storageEnvironment === "production")) {
    throw new ImageConfigurationError("The fake image provider is only allowed in local development and tests.");
  }
  if (environment.NODE_ENV === "test" && driver === "cloudinary") {
    throw new ImageConfigurationError("Automated tests must use the controlled fake image provider.");
  }

  if (driver === "fake") {
    return {
      driver,
      environment: storageEnvironment,
      providerEnvironment: "fake:" + storageEnvironment,
      cloudName: null,
      apiKey: null,
      apiSecret: null,
    };
  }

  const cloudName = required(environment.CLOUDINARY_CLOUD_NAME, "CLOUDINARY_CLOUD_NAME").trim();
  if (!CLOUD_NAME.test(cloudName)) throw new ImageConfigurationError("CLOUDINARY_CLOUD_NAME is not valid.");
  const apiKey = required(environment.CLOUDINARY_API_KEY, "CLOUDINARY_API_KEY").trim();
  const apiSecret = required(environment.CLOUDINARY_API_SECRET, "CLOUDINARY_API_SECRET").trim();

  return {
    driver,
    environment: storageEnvironment,
    providerEnvironment: "cloudinary:" + storageEnvironment + ":" + cloudName,
    cloudName,
    apiKey,
    apiSecret,
  };
}

// The rebuild namespace contains no business, customer or personal identifiers.
export function imageProviderPublicId(
  environment: ImageStorageEnvironment,
  operationId: string,
  kind: "FABRIC" | "STYLE",
  file: "original" | "preview",
) {
  return "stitchtrack/images/" + environment + "/" + kind.toLowerCase() + "/" + operationId + "/" + file;
}
