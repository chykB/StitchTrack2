import type { ImageStorageConfig } from "./config.ts";
import { CloudinaryImageProvider } from "./cloudinary-provider.ts";
import { FakeImageProvider } from "./fake-provider.ts";
import type { ImageProvider } from "./provider-types.ts";

// The controlled fake provider keeps uploaded bytes in memory. Reusing one
// instance per validated provider environment lets upload, delivery and
// reconciliation work across separate HTTP requests in local development and
// tests without any external persistence. Direct `new FakeImageProvider`
// instances remain isolated for focused tests.
const fakeProviders = new Map<string, FakeImageProvider>();

export function createImageProvider(config: ImageStorageConfig): ImageProvider {
  if (config.driver === "fake") {
    let provider = fakeProviders.get(config.providerEnvironment);
    if (!provider) {
      provider = new FakeImageProvider(config.providerEnvironment);
      fakeProviders.set(config.providerEnvironment, provider);
    }
    return provider;
  }
  if (!config.cloudName || !config.apiKey || !config.apiSecret) {
    throw new Error("Cloudinary image storage configuration is incomplete.");
  }
  return new CloudinaryImageProvider({
    providerEnvironment: config.providerEnvironment,
    cloudName: config.cloudName,
    apiKey: config.apiKey,
    apiSecret: config.apiSecret,
  });
}

// Test-only helper so a process-wide fake provider cannot leak state between
// unrelated test cases that deliberately share an environment.
export function clearFakeImageProvidersForTests() {
  fakeProviders.clear();
}
