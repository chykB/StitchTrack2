import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RequestError } from "../../src/lib/request.ts";
import {
  requireClientCapability,
  requireTailorCapability,
  type SessionCapability,
  type VerifiedSessionInput,
} from "../../src/modules/auth/identity.ts";
import { requireBusinessOwner } from "../../src/modules/business/authorization.ts";
import { handleBusinessRequest } from "../../src/modules/business/handler.ts";
import { handleCustomerRequest, handleCustomerSearchRequest } from "../../src/modules/customer/handler.ts";
import { handleMeasurementRequest } from "../../src/modules/measurement/handler.ts";
import {
  handleOrderItemRequest,
  handleOrderItemsRequest,
  handleOrderRequest,
  handleOrdersRequest,
} from "../../src/modules/order/handler.ts";
import {
  handleItemImageDeliveryRequest,
  handleItemImageOperationRequest,
  handleItemImageReconcileRequest,
  handleItemImagesRequest,
} from "../../src/modules/image/handler.ts";
import {
  handleInvitationCancelRequest,
  handleInvitationReissueRequest,
  handleInvitationRequest,
} from "../../src/modules/invitation/handler.ts";
import { handleRelationshipRevokeRequest } from "../../src/modules/client-auth/revocation-handler.ts";
import {
  handleItemAgreementImageRequest,
  handleItemAgreementReadinessRequest,
  handleItemAgreementRequest,
  handleItemAgreementsRequest,
} from "../../src/modules/agreement/handler.ts";

const ORIGIN = "http://localhost:3000";
const identity = (capability?: SessionCapability): VerifiedSessionInput => ({
  user: { id: "owner", emailVerified: true },
  session: { expiresAt: new Date(Date.now() + 60_000), capability },
});
const request = (method: string) => new Request(ORIGIN + "/api/synthetic", {
  method,
  headers: method === "GET" ? {} : { origin: ORIGIN, "content-type": "application/json" },
  body: method === "GET" ? undefined : "{}",
});
// A tailor surface that reaches either dependency has already failed authorization.
const database = () => { throw new Error("database must not be reached"); };
const storage = () => { throw new Error("storage must not be reached"); };
const dependencies = (capability: SessionCapability) => ({
  session: async () => identity(capability),
  database,
  storage,
  origin: ORIGIN,
  baseUrl: ORIGIN,
  secret: "synthetic-test-secret-with-at-least-32-characters",
  sendEmail: async () => { throw new Error("SMTP must not be reached"); },
});
type Dependencies = ReturnType<typeof dependencies>;

const surfaces: Array<[string, (dependencies: Dependencies) => Promise<Response>]> = [
  ["business collection", (d) => handleBusinessRequest(request("GET"), d)],
  ["business identifier", (d) => handleBusinessRequest(request("GET"), d, "business-1")],
  ["customer collection", (d) => handleCustomerRequest(request("GET"), d)],
  ["customer create", (d) => handleCustomerRequest(request("POST"), d)],
  ["customer identifier", (d) => handleCustomerRequest(request("GET"), d, "customer-1")],
  ["customer search", (d) => handleCustomerSearchRequest(request("POST"), d)],
  ["order collection", (d) => handleOrdersRequest(request("GET"), d)],
  ["order create", (d) => handleOrdersRequest(request("POST"), d)],
  ["order identifier", (d) => handleOrderRequest(request("GET"), d, "order-1")],
  ["order items", (d) => handleOrderItemsRequest(request("POST"), d, "order-1")],
  ["order item detail", (d) => handleOrderItemRequest(request("GET"), d, "order-1", "item-1")],
  ["order item update", (d) => handleOrderItemRequest(request("PATCH"), d, "order-1", "item-1")],
  ["measurement history", (d) => handleMeasurementRequest(request("GET"), d, "customer-1")],
  ["measurement create", (d) => handleMeasurementRequest(request("POST"), d, "customer-1")],
  ["item image state", (d) => handleItemImagesRequest(request("GET"), d, "order-1", "item-1")],
  ["item image operation", (d) => handleItemImageOperationRequest(request("GET"), d, "order-1", "item-1", "operation-1")],
  ["item image reconcile", (d) => handleItemImageReconcileRequest(request("POST"), d, "order-1", "item-1", "operation-1")],
  ["item image delivery", (d) => handleItemImageDeliveryRequest(request("GET"), d, "order-1", "item-1", "fabric", "original")],
  ["invitation status", (d) => handleInvitationRequest(request("GET"), d, "customer-1")],
  ["invitation issue", (d) => handleInvitationRequest(request("POST"), d, "customer-1")],
  ["invitation reissue", (d) => handleInvitationReissueRequest(request("POST"), d, "customer-1")],
  ["invitation cancel", (d) => handleInvitationCancelRequest(request("POST"), d, "customer-1", "invitation-1")],
  ["relationship revocation", (d) => handleRelationshipRevokeRequest(request("POST"), d, "customer-1", "relationship-1")],
  ["agreement readiness", (d) => handleItemAgreementReadinessRequest(request("GET"), d, "order-1", "item-1")],
  ["agreement collection", (d) => handleItemAgreementsRequest(request("GET"), d, "order-1", "item-1")],
  ["agreement submission", (d) => handleItemAgreementsRequest(request("POST"), d, "order-1", "item-1")],
  ["agreement detail", (d) => handleItemAgreementRequest(request("GET"), d, "order-1", "item-1", "agreement-1")],
  ["agreement historical image", (d) => handleItemAgreementImageRequest(request("GET"), d, "order-1", "item-1", "agreement-1", "fabric", "original")],
];

test("NONE and CLIENT sessions are denied on every tailor API surface before data access", async () => {
  for (const capability of ["NONE", "CLIENT"] as const) {
    for (const [name, call] of surfaces) {
      const response = await call(dependencies(capability));
      assert.equal(response.status, 403, name + " must deny " + capability);
      assert.deepEqual(await response.json(), { error: "Tailor access required." }, name);
    }
  }
});

test("owning a business never substitutes for TAILOR capability", async () => {
  let queried = false;
  const owned = {
    business: {
      findFirst: async () => {
        queried = true;
        return { id: "owned-business", ownerId: "owner", name: "Synthetic studio" };
      },
    },
  } as unknown as Parameters<typeof requireBusinessOwner>[0];
  for (const capability of ["NONE", "CLIENT"] as const) {
    await assert.rejects(
      () => requireBusinessOwner(owned, identity(capability), "owned-business"),
      (error: unknown) => error instanceof RequestError && error.status === 403,
    );
  }
  assert.equal(queried, false);
});

test("capability checks still reject expired, unverified and missing sessions", () => {
  const status = (code: number) => (error: unknown) => error instanceof RequestError && error.status === code;
  for (const check of [requireTailorCapability, requireClientCapability]) {
    assert.throws(() => check(null), status(401));
    assert.throws(() => check({ ...identity("TAILOR")!, session: { expiresAt: new Date(Date.now() - 1), capability: "TAILOR" } }), status(401));
    assert.throws(() => check({ ...identity("TAILOR")!, user: { id: "owner", emailVerified: false } }), status(403));
  }
  assert.throws(() => requireTailorCapability(identity(undefined)), status(403));
  assert.throws(() => requireTailorCapability(identity("CLIENT")), status(403));
  assert.throws(() => requireClientCapability(identity(undefined)), status(403));
  assert.throws(() => requireClientCapability(identity("TAILOR")), status(403));
  assert.throws(() => requireClientCapability({ ...identity("CLIENT")!, user: { id: "client", emailVerified: false } }), status(403));
  assert.throws(() => requireClientCapability({ ...identity("CLIENT")!, session: { expiresAt: new Date(Date.now() - 1), capability: "CLIENT" } }), status(401));
  assert.equal(requireTailorCapability(identity("TAILOR")), "owner");
  assert.equal(requireClientCapability(identity("CLIENT")), "owner");
});

test("workspace pages and session guards route through the tailor capability check", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const guard = readFileSync(join(root, "src/modules/auth/session.ts"), "utf8");
  assert.match(guard, /requireTailorCapability\(session\)/);
  const workspace = readFileSync(join(root, "src/modules/business/server.ts"), "utf8");
  assert.match(workspace, /requireVerifiedTailor\(\)/);
  const pages = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name === "page.tsx" || entry.name === "layout.tsx" ? [path] : [];
  });
  const files = pages(join(root, "src/app/workspace"));
  assert.ok(files.length >= 15, "every workspace route keeps a guarded page or layout");
  for (const file of files) {
    assert.match(readFileSync(file, "utf8"), /getWorkspace|requireWorkspaceBusiness/, file);
  }
});
