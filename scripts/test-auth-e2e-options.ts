export const AUTH_E2E_CONFIG = "playwright.auth.config.ts";
export const AUTH_E2E_AGREEMENTS_SPEC = "tests/auth-e2e/agreements.spec.ts";

export function parseAuthE2eArgs(args: readonly string[]) {
  let agreementsOnly = false;
  const databaseArgs: string[] = [];
  for (const arg of args) {
    if (arg === "--agreements-only") {
      agreementsOnly = true;
    } else {
      databaseArgs.push(arg);
    }
  }
  return { agreementsOnly, databaseArgs };
}

export function authE2ePlaywrightArgs(agreementsOnly: boolean): string[] {
  return [
    "test",
    "--config",
    AUTH_E2E_CONFIG,
    ...(agreementsOnly ? [AUTH_E2E_AGREEMENTS_SPEC] : []),
  ];
}
