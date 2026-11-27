import { stripVTControlCharacters } from "node:util";

// Return only fixed categories and allowlisted codes, never provider text or Error objects.
export function summarizePrismaFailure(result: {
  stdout?: string | null;
  stderr?: string | null;
  error?: unknown;
  signal?: string | null;
}): { codes: string[]; categories: string[] } {
  const output = stripVTControlCharacters((result.stdout ?? "") + "\n" + (result.stderr ?? ""));
  const codeCategories: Record<string, string> = {
    P1000: "authentication", P1001: "connection", P1002: "connection_timeout",
    P1003: "database_missing", P1008: "operation_timeout", P1009: "database_exists",
    P1010: "database_access", P1011: "tls", P1012: "schema_validation",
    P1013: "connection_configuration", P1014: "database_structure", P1015: "database_version",
    P1016: "query_parameters", P1017: "connection_closed",
    P3000: "database_creation", P3005: "database_not_empty", P3009: "failed_migrations",
    P3018: "migration_application", P3019: "migration_provider", P3021: "foreign_keys",
  };
  const codes = Object.keys(codeCategories).filter(code => new RegExp("\\b" + code + "\\b").test(output));
  const categories = new Set(codes.map(code => codeCategories[code]));
  const patterns: Array<[string, RegExp]> = [
    ["configuration", /Failed to load config|Failed to parse syntax of config|Config file not found|Cannot resolve environment variable/i],
    ["module_loading", /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find module|Cannot find package/i],
    ["connection", /ETIMEDOUT|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|connection (?:refused|timed out)/i],
    ["tls", /certificate verify failed|unable to verify|unknown issuer|self.signed certificate|TLS handshake|SSL error/i],
    ["channel_binding", /channel binding.*(?:failed|unsupported|not supported|required but)/i],
    ["engine", /Schema engine error|schema engine.*(?:failed|exited)|panicked at|RustPanic/i],
  ];
  for (const [category, pattern] of patterns) if (pattern.test(output)) categories.add(category);
  if (result.error) {
    const timedOut = typeof result.error === "object" && "code" in result.error && result.error.code === "ETIMEDOUT";
    categories.add(timedOut ? "process_timeout" : "process_execution");
  }
  if (result.signal) categories.add("process_terminated");
  if (categories.size === 0) categories.add("unclassified_failure");
  return { codes, categories: [...categories] };
}
