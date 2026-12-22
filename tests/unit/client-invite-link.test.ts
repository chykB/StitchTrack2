import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInvitationFragment } from "../../src/modules/client-auth/invite-link.ts";

const TOKEN = "Abcdefghijklmnopqrstuvwxyz0123456789_-ABCDE".slice(0, 43);

test("a valid invitation fragment yields only its in-memory token", () => {
  assert.equal(TOKEN.length, 43);
  const parsed = parseInvitationFragment("#token=" + TOKEN);
  assert.deepEqual(parsed, { token: TOKEN });
  assert.deepEqual(Object.keys(parsed), ["token"]);

  assert.deepEqual(parseInvitationFragment("token=" + TOKEN), { token: TOKEN });
  assert.deepEqual(parseInvitationFragment("#other=1&token=" + TOKEN), {
    token: TOKEN,
  });
  assert.deepEqual(parseInvitationFragment("#token=" + TOKEN + "&other=1"), {
    token: TOKEN,
  });
});

test("missing fragments are reported without accepting an empty token", () => {
  assert.deepEqual(parseInvitationFragment(""), { error: "missing" });
  assert.deepEqual(parseInvitationFragment("#"), { error: "missing" });
  assert.deepEqual(parseInvitationFragment("#other=1"), { error: "missing" });
  assert.deepEqual(parseInvitationFragment("#token="), { error: "missing" });
  assert.deepEqual(parseInvitationFragment(null), { error: "missing" });
  assert.deepEqual(parseInvitationFragment(undefined), { error: "missing" });
});

test("malformed or incorrectly sized tokens are rejected as invalid", () => {
  assert.deepEqual(parseInvitationFragment("#token=" + TOKEN.slice(0, 42)), {
    error: "invalid",
  });
  assert.deepEqual(parseInvitationFragment("#token=" + TOKEN + "x"), {
    error: "invalid",
  });
  assert.deepEqual(parseInvitationFragment("#token=" + TOKEN.slice(0, 42) + "!"), {
    error: "invalid",
  });
  assert.deepEqual(parseInvitationFragment("#token=" + TOKEN.slice(0, 42) + "+"), {
    error: "invalid",
  });
  assert.deepEqual(parseInvitationFragment("#token=short"), { error: "invalid" });
});
