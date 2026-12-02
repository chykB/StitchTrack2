import { defineConfig, devices } from "@playwright/test";
import { getApprovedTestDatabase } from "./src/lib/database-config.ts";
if (!process.env.STITCHTRACK_E2E_MAIL_KEY || !process.env.STITCHTRACK_AUTH_E2E_DATABASE || process.env.VERCEL) throw new Error("Run npm run test:auth:e2e with explicit test-database approval.");
getApprovedTestDatabase({ ...process.env, DATABASE_URL: process.env.STITCHTRACK_E2E_DEVELOPMENT_URL }, ["--allow-write", "--database", process.env.STITCHTRACK_AUTH_E2E_DATABASE]);
export default defineConfig({
  testDir: "./tests/auth-e2e", workers: 1, retries: 0, forbidOnly: true, reporter: "list",
  use: { baseURL: "http://localhost:3000", trace: "off", screenshot: "off", video: "off" },
  projects: [{ name: "auth-desktop", use: { ...devices["Desktop Chrome"] } }, { name: "auth-mobile", use: { ...devices["Pixel 7"] } }],
  webServer: { command: "node node_modules/next/dist/bin/next dev --hostname localhost --port 3000", url: "http://localhost:3000", reuseExistingServer: false, timeout: 120000,
    env: { NODE_ENV: "development", NODE_OPTIONS: (process.env.NODE_OPTIONS || "") + " --import=./tests/helpers/mock-smtp.mjs" } },
});
