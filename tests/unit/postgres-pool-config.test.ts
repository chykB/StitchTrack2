import assert from "node:assert/strict";
import { Socket } from "node:net";
import tls from "node:tls";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { Client, Pool } from "pg";
import { getPostgresPoolConfig } from "../../src/lib/postgres-pool-config.ts";

const config = Object.freeze({
  connectionString: "postgresql://synthetic:secret@ep-synthetic.eu-central-1.aws.neon.tech/stitchtrack_staging?sslmode=verify-full&channel_binding=require",
  max: 3, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 10_000,
});

test("default pools retain their limits and TLS URL, enable negotiation, and do not force IPv4 on Vercel", () => {
  for (const environment of [{}, { VERCEL: "1" }, { STITCHTRACK_DB_IPV4: "0" }, { STITCHTRACK_DB_IPV4: "true" }]) {
    const actual = getPostgresPoolConfig(config, environment);
    assert.equal(actual.stream, undefined);
    assert.deepEqual(actual, { ...config, enableChannelBinding: true });
  }
  const local = { connectionString: "postgresql://local:secret@[::1]:5432/local_dev", max: 1 };
  assert.deepEqual(getPostgresPoolConfig(local, {}), { ...local, enableChannelBinding: true });
});

test("the explicit flag supplies a fresh IPv4 socket per client without global changes", (context) => {
  const calls: unknown[][] = [];
  context.mock.method(Socket.prototype, "connect", function (this: Socket, ...args: unknown[]) {
    calls.push(args);
    return this;
  });
  const poolConfig = getPostgresPoolConfig(config, { STITCHTRACK_DB_IPV4: "1" });
  const first = poolConfig.stream!() as Socket;
  const second = poolConfig.stream!() as Socket;
  assert.notEqual(first, second);
  first.connect(5432, "ep-synthetic.eu-central-1.aws.neon.tech");
  second.connect(5432, "another-approved-host.neon.tech");
  assert.deepEqual(calls, [
    [{ port: 5432, host: "ep-synthetic.eu-central-1.aws.neon.tech", family: 4, autoSelectFamily: false }],
    [{ port: 5432, host: "another-approved-host.neon.tech", family: 4, autoSelectFamily: false }],
  ]);
  assert.equal(poolConfig.connectionString, config.connectionString);
  assert.equal(poolConfig.max, 3);
  first.destroy();
  second.destroy();
});

test("pg wraps the opted-in socket with verified TLS using the original hostname", (context) => {
  context.mock.method(Socket.prototype, "connect", function (this: Socket) { return this; });
  let tlsOptions: tls.ConnectionOptions | undefined;
  const secureStream = new PassThrough();
  context.mock.method(tls, "connect", (options: tls.ConnectionOptions) => {
    tlsOptions = options;
    return secureStream as unknown as tls.TLSSocket;
  });
  const client = new Client(getPostgresPoolConfig(config, { STITCHTRACK_DB_IPV4: "1" }));
  // Inspect the pinned driver's handshake without making any network connection.
  const internal = client as unknown as {
    enableChannelBinding: boolean;
    connection: { stream: Socket; connect(port: number, host: string): void };
  };
  const host = new URL(config.connectionString).hostname;
  internal.connection.connect(5432, host);
  const tcp = internal.connection.stream;
  tcp.emit("data", Buffer.from("S"));
  assert.ok(tlsOptions);
  assert.equal(tlsOptions.socket, tcp);
  assert.equal(tlsOptions.servername, host);
  assert.notEqual(tlsOptions.rejectUnauthorized, false);
  assert.equal(tlsOptions.checkServerIdentity, undefined);
  assert.equal(internal.enableChannelBinding, true);
  tcp.destroy();
  secureStream.destroy();
});

test("staging checks retain their single-connection pool and timeout", async () => {
  const pool = new Pool(getPostgresPoolConfig({ ...config, max: 1 }, {}));
  assert.equal(pool.options.max, 1);
  assert.equal(pool.options.connectionTimeoutMillis, 10_000);
  await pool.end();
});
