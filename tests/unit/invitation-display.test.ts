import assert from "node:assert/strict";
import { test } from "node:test";
import {
  deliveryDescription,
  invitationDisplayStatus,
} from "../../src/modules/invitation/display.ts";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);

test("pending invitations are pending until expiry and then shown as expired", () => {
  assert.equal(
    invitationDisplayStatus(
      { state: "PENDING", expiresAt: new Date(NOW + 60_000).toISOString() },
      NOW,
    ),
    "Pending",
  );
  assert.equal(
    invitationDisplayStatus(
      { state: "PENDING", expiresAt: new Date(NOW).toISOString() },
      NOW,
    ),
    "Expired",
  );
  assert.equal(
    invitationDisplayStatus(
      { state: "PENDING", expiresAt: new Date(NOW - 1).toISOString() },
      NOW,
    ),
    "Expired",
  );
  assert.equal(
    invitationDisplayStatus(
      { state: "PENDING", expiresAt: new Date(NOW + 60_000) },
      NOW,
    ),
    "Pending",
  );
});

test("historical invitation outcomes survive their original expiry", () => {
  const past = new Date(NOW - 86_400_000);
  assert.equal(
    invitationDisplayStatus({ state: "ACCEPTED", expiresAt: past }, NOW),
    "Accepted",
  );
  assert.equal(
    invitationDisplayStatus({ state: "CANCELLED", expiresAt: past }, NOW),
    "Cancelled",
  );
});

test("a malformed expiry never presents an invitation as expired or usable", () => {
  assert.equal(
    invitationDisplayStatus({ state: "PENDING", expiresAt: "not-a-date" }, NOW),
    "Pending",
  );
});

test("delivery wording never claims inbox delivery", () => {
  const sent = deliveryDescription("SENT");
  assert.equal(sent.label, "Sent");
  assert.match(sent.detail, /does not confirm/i);
  assert.match(sent.detail, /spam/i);
  assert.doesNotMatch(sent.detail, /delivered to (the )?inbox/i);

  const pending = deliveryDescription("PENDING");
  assert.equal(pending.label, "Not yet sent");

  const failed = deliveryDescription("FAILED");
  assert.equal(failed.label, "Not sent");
  assert.match(failed.detail, /Reissue/i);

  const uncertain = deliveryDescription("UNCERTAIN");
  assert.equal(uncertain.label, "Delivery uncertain");
  assert.match(uncertain.detail, /may or may not/i);
  assert.match(uncertain.detail, /Reissue/i);
});
