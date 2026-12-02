import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { after, before, test } from "node:test";

const port = process.env.PORT ?? "3000";
const baseURL = "http://localhost:" + port;

let server;
let output = "";

before(async () => {
  server = spawn(process.execPath, [
    "node_modules/next/dist/bin/next", "start",
    "--hostname", "localhost", "--port", port,
  ], { stdio: ["ignore", "pipe", "pipe"] });

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Server did not start within 30 seconds.\n" + output));
    }, 30_000);
    const finish = (error) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    server.on("error", finish);
    server.on("exit", (code) => finish(new Error("Server exited: " + code + "\n" + output)));
    server.stderr.on("data", (chunk) => { output += chunk; });
    server.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("Ready in")) finish();
    });
  });
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, "exit");
    server.kill();
    await exited;
  }
});

test("production landing page is served over local HTTP", async () => {
  const response = await fetch(baseURL);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  assert.match(html, /<html[^>]*lang="en"/);
  assert.match(html, /<title>StitchTrack \| Every detail, beautifully together<\/title>/);
  assert.match(html, /<main[^>]*id="main"/);
  assert.match(html, /aria-label="Main navigation"/);
  assert.match(html, /order management is not available yet/);
});

test("unknown routes return 404", async () => {
  const response = await fetch(baseURL + "/not-a-page");
  assert.equal(response.status, 404);
});


test("health reports only liveness with no cache or sensitive diagnostics", async () => {
  const response = await fetch(baseURL + "/api/health");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/json/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { status: "ok" });
  const unsupported = await fetch(baseURL + "/api/health", { method: "POST" });
  assert.equal(unsupported.status, 405);
});
