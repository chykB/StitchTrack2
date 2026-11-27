import { getStagingDatabaseUrls, isStagingEnvironment } from "./staging-database-config.ts";
import { parseArgs } from "node:util";

type Environment = Readonly<Record<string, string | undefined>>;

function parseDatabaseUrl(value: string | undefined, variable: string): URL {
  try {
    if (!value) throw new Error();
    const url = new URL(value);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname || !url.username || !url.pathname.slice(1) ||
      url.hash || url.pathname.slice(1).includes("/")
    ) throw new Error();
    // Decode now so malformed escaping cannot reach a driver.
    decodeURIComponent(url.pathname.slice(1));
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    return url;
  } catch {
    throw new Error(variable + " must be a valid PostgreSQL URL with a host, role, and database.");
  }
}

export function getDatabaseUrl(environment: Environment = process.env): string {
  if (environment.NODE_ENV === "test") {
    throw new Error("Application database access is disabled in tests; use the guarded test database command.");
  }
  if (isStagingEnvironment(environment)) return getStagingDatabaseUrls(environment).pooled;
  parseDatabaseUrl(environment.DATABASE_URL, "DATABASE_URL");
  return environment.DATABASE_URL!;
}

export function getApprovedTestDatabase(
  environment: Environment,
  args: string[],
): { connectionString: string; database: string; role: string } {
  let approval;
  try {
    approval = parseArgs({
      args,
      options: {
        "allow-write": { type: "boolean", default: false },
        database: { type: "string" },
      },
      allowPositionals: false,
      strict: true,
    }).values;
  } catch {
    throw new Error("Database command refused: use --allow-write --database <approved_name_test> after authorization.");
  }

  if (environment.NODE_ENV === "production") {
    throw new Error("Database test commands are forbidden in production.");
  }
  if (!approval["allow-write"] || !approval.database || !/^[a-z][a-z0-9_]*_test$/.test(approval.database)) {
    throw new Error("Database command refused: explicitly approve writes with --allow-write --database <approved_name_test>.");
  }

  const development = parseDatabaseUrl(environment.DATABASE_URL, "DATABASE_URL");
  const test = parseDatabaseUrl(environment.TEST_DATABASE_URL, "TEST_DATABASE_URL");
  for (const url of [development, test]) {
    // pg accepts query parameters that can override the URL's target.
    // These local test commands only support the public schema and explicit ports.
    if (!url.port || [...url.searchParams].some(([key, value]) => key !== "schema" || value !== "public")) {
      throw new Error("Database test commands require explicit ports and no URL options except schema=public.");
    }
  }
  if (!["localhost", "127.0.0.1", "[::1]"].includes(test.hostname)) {
    throw new Error("TEST_DATABASE_URL must target a local loopback host.");
  }

  const database = decodeURIComponent(test.pathname.slice(1));
  const role = decodeURIComponent(test.username);
  if (database !== approval.database) {
    throw new Error("The approved test database name does not match TEST_DATABASE_URL.");
  }
  if (database === decodeURIComponent(development.pathname.slice(1))) {
    throw new Error("Development and test database names must differ, even across host aliases or ports.");
  }
  if (role === decodeURIComponent(development.username)) {
    throw new Error("Development and test databases must use separate roles.");
  }
  return { connectionString: environment.TEST_DATABASE_URL!, database, role };
}
