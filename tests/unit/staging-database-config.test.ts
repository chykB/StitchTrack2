import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { getDatabaseUrl } from "../../src/lib/database-config.ts";
import { getPrismaDatabaseUrl, getStagingDatabaseUrls } from "../../src/lib/staging-database-config.ts";

const host = "ep-new-staging-123.eu-central-1.aws.neon.tech";
const environment = {
  VERCEL: "1",
  STAGING_DATABASE_HOST: host,
  DATABASE_URL: "postgresql://staging_role:synthetic-secret@" + host.replace(".", "-pooler.") + "/stitchtrack_staging?sslmode=verify-full",
  DATABASE_URL_UNPOOLED: "postgresql://staging_role:synthetic-secret@" + host + "/stitchtrack_staging?sslmode=verify-full",
};

test("Vercel runtime uses the pooler and Prisma CLI uses the matching direct endpoint", () => {
  assert.equal(getDatabaseUrl(environment), environment.DATABASE_URL);
  const native = new URL(getPrismaDatabaseUrl(environment));
  const original = new URL(environment.DATABASE_URL_UNPOOLED);
  assert.equal(native.hostname, original.hostname);
  assert.equal(native.pathname, original.pathname);
  assert.equal(native.username, original.username);
  assert.equal(native.password, original.password);
  assert.deepEqual(Object.fromEntries(native.searchParams), {
    sslmode: "require", sslaccept: "strict", channel_binding: "require", connect_timeout: "30",
  });
  assert.equal(original.searchParams.get("sslmode"), "verify-full");
  assert.equal(getStagingDatabaseUrls(environment).direct, environment.DATABASE_URL_UNPOOLED);
  assert.equal(getStagingDatabaseUrls(environment).host, host);
});

test("local configuration keeps DATABASE_URL and does not adopt a hosted direct URL", () => {
  const local = { DATABASE_URL: "postgresql://local:secret@localhost:5432/new_dev", DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED };
  assert.equal(getDatabaseUrl(local), local.DATABASE_URL);
  assert.equal(getPrismaDatabaseUrl(local), local.DATABASE_URL);
  assert.equal(getPrismaDatabaseUrl({}), "");
});

const rejected = [
  { name: "missing approved host", patch: { STAGING_DATABASE_HOST: undefined } },
  { name: "local approved host", patch: { STAGING_DATABASE_HOST: "localhost" } },
  { name: "domain suffix spoof", patch: { STAGING_DATABASE_HOST: host + ".example.org" } },
  { name: "pooler as approved direct host", patch: { STAGING_DATABASE_HOST: host.replace(".", "-pooler.") } },
  { name: "missing pool URL", patch: { DATABASE_URL: undefined } },
  { name: "missing direct URL", patch: { DATABASE_URL_UNPOOLED: undefined } },
  { name: "local runtime", patch: { DATABASE_URL: "postgresql://local:secret@localhost:5432/stitchtrack_staging?sslmode=verify-full" } },
  { name: "local migration", patch: { DATABASE_URL_UNPOOLED: "postgresql://local:secret@localhost:5432/stitchtrack_staging?sslmode=verify-full" } },
  { name: "different Neon project", patch: { DATABASE_URL: environment.DATABASE_URL.replace("new-staging", "old-project") } },
  { name: "previous database name", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED.replace("/stitchtrack_staging", "/stitchtrack") } },
  { name: "wrong protocol", patch: { DATABASE_URL: environment.DATABASE_URL.replace("postgresql:", "mysql:") } },
  { name: "direct URL used at runtime", patch: { DATABASE_URL: environment.DATABASE_URL_UNPOOLED } },
  { name: "pooler used for migrations", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL } },
  { name: "different role", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED.replace("staging_role", "other_role") } },
  { name: "missing password", patch: { DATABASE_URL: environment.DATABASE_URL.replace(":synthetic-secret", "") } },
  { name: "invalid encoding", patch: { DATABASE_URL: environment.DATABASE_URL.replace("staging_role", "%zz") } },
  { name: "nonstandard port", patch: { DATABASE_URL: environment.DATABASE_URL.replace("/stitchtrack_staging", ":5433/stitchtrack_staging") } },
  { name: "disabled TLS", patch: { DATABASE_URL: environment.DATABASE_URL.replace("verify-full", "disable") } },
  { name: "query host override", patch: { DATABASE_URL: environment.DATABASE_URL + "&host=localhost" } },
  { name: "query database override", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED + "&dbname=stitchtrack" } },
  { name: "query role override", patch: { DATABASE_URL: environment.DATABASE_URL + "&user=other" } },
  { name: "duplicate TLS option", patch: { DATABASE_URL: environment.DATABASE_URL + "&sslmode=disable" } },
  { name: "caller-supplied native TLS override", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED + "&sslaccept=accept_invalid_certs" } },
  { name: "caller-supplied timeout override", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED + "&connect_timeout=0" } },
  { name: "unenforced native TLS input", patch: { DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED.replace("verify-full", "require") } },
  { name: "private schema", patch: { DATABASE_URL: environment.DATABASE_URL + "&schema=private" } },
];
for (const { name, patch } of rejected) {
  test("staging rejects " + name + " without leaking credentials", () => {
    for (const read of [getDatabaseUrl, getPrismaDatabaseUrl]) {
      assert.throws(() => read({ ...environment, ...patch }), (error: unknown) =>
        error instanceof Error && error.message.includes("configuration refused") &&
        !error.message.includes("synthetic-secret"));
    }
  });
}

test("staging shell validation applies even outside Vercel", () => {
  assert.equal(getPrismaDatabaseUrl({ ...environment, VERCEL: undefined }), getPrismaDatabaseUrl(environment));
  assert.throws(() => getPrismaDatabaseUrl({ STAGING_DATABASE_HOST: host, DATABASE_URL: "postgresql://local:secret@localhost:5432/dev" }));
});

test("explicit public schema, standard port and channel binding are accepted", () => {
  const target = getStagingDatabaseUrls({ ...environment,
    DATABASE_URL: environment.DATABASE_URL.replace("/stitchtrack_staging", ":5432/stitchtrack_staging") + "&schema=public&channel_binding=require",
  });
  assert.equal(target.direct, environment.DATABASE_URL_UNPOOLED);
});

for (const args of [[], ["--allow-write"], ["--allow-write", "--host", "ep-wrong.example.neon.tech"]]) {
  test("staging migration refuses incomplete/mismatched approval: " + args.join(" "), () => {
    const result = spawnSync(process.execPath, ["scripts/migrate-staging.ts", ...args], {
      env: { ...process.env, ...environment, NODE_ENV: "development" }, encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Staging migration refused/);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-secret|ECONNREFUSED|ENOTFOUND/);
  });
}


test("native conversion preserves public schema and leaves supplied environment unchanged", () => {
  const input = Object.freeze({ ...environment,
    DATABASE_URL_UNPOOLED: environment.DATABASE_URL_UNPOOLED + "&channel_binding=require&schema=public",
  });
  const before = JSON.stringify(input);
  const native = new URL(getPrismaDatabaseUrl(input));
  assert.equal(native.searchParams.get("schema"), "public");
  assert.equal(native.searchParams.getAll("channel_binding").length, 1);
  assert.equal(native.searchParams.get("connect_timeout"), "30");
  assert.equal(JSON.stringify(input), before);
});
