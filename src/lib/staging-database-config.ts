type Environment = Readonly<Record<string, string | undefined>>;

export function isStagingEnvironment(environment: Environment): boolean {
  return environment.VERCEL === "1" || environment.STAGING_DATABASE_HOST !== undefined;
}

// A dedicated new Neon endpoint and fixed database name prevent local/legacy fallback.
// The operator must confirm this endpoint belongs to the new staging project.
export function getStagingDatabaseUrls(environment: Environment): {
  pooled: string; direct: string; host: string;
} {
  try {
    const host = environment.STAGING_DATABASE_HOST ?? "";
    if (!/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(host) || host.split(".")[0].endsWith("-pooler")) {
      throw new Error();
    }
    const pooledHost = host.replace(".", "-pooler.");
    const urls = [environment.DATABASE_URL, environment.DATABASE_URL_UNPOOLED].map((value, index) => {
      if (!value) throw new Error();
      const url = new URL(value);
      if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
          url.hostname !== (index === 0 ? pooledHost : host) ||
          (url.port && url.port !== "5432") || url.hash ||
          decodeURIComponent(url.pathname) !== "/stitchtrack_staging" ||
          !url.username || !url.password) throw new Error();
      decodeURIComponent(url.username);
      decodeURIComponent(url.password);
      const options = [...url.searchParams];
      if (new Set(options.map(([key]) => key)).size !== options.length ||
          url.searchParams.get("sslmode") !== "verify-full" ||
          options.some(([key, value]) => !(
            (key === "sslmode" && value === "verify-full") ||
            (key === "channel_binding" && value === "require") ||
            (key === "schema" && value === "public")
          ))) throw new Error();
      return url;
    });
    if (decodeURIComponent(urls[0].username) !== decodeURIComponent(urls[1].username)) throw new Error();
    return { pooled: environment.DATABASE_URL!, direct: environment.DATABASE_URL_UNPOOLED!, host };
  } catch {
    // Never include URLs, passwords, parser errors, or provider diagnostics.
    throw new Error("Staging database configuration refused: use the approved new Neon host, matching pooled/direct URLs, stitchtrack_staging, and sslmode=verify-full.");
  }
}

export function getPrismaDatabaseUrl(environment: Environment = process.env): string {
  if (!isStagingEnvironment(environment)) return environment.DATABASE_URL ?? "";
  // Validate the original targets first. Native Prisma and pg use different TLS options.
  const url = new URL(getStagingDatabaseUrls(environment).direct);
  url.searchParams.set("sslmode", "require");
  url.searchParams.set("sslaccept", "strict");
  url.searchParams.set("channel_binding", "require");
  url.searchParams.set("connect_timeout", "30");
  return url.href;
}
