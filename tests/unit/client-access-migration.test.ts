import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertClientAccessMigration, withoutClientAccessStatements } from "../../scripts/check-client-access-migration.mjs";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const baseline = readFileSync("prisma/baselines/task09.prisma", "utf8");
const migration = readFileSync("prisma/migrations/20261215000000_client_access/migration.sql", "utf8");

const model = (name: string) => {
  const body = schema.match(new RegExp("model " + name + " \\{([\\s\\S]*?)\\n\\}"))?.[1];
  assert.ok(body, name + " model must exist");
  return body;
};

test("Task 10 keeps one identity model with session capability and explicit tailor enrollment evidence", () => {
  const user = model("User");
  assert.doesNotMatch(schema, /accountKind/i);
  assert.doesNotMatch(schema, /enum AccountKind/);
  assert.match(user, /tailorEnrollment\s+TailorEnrollment\?/);
  assert.match(user, /verifiedEmails\s+VerifiedEmail\[\]/);
  assert.match(user, /acceptedInvitations\s+ClientInvitation\[\]/);
  assert.match(user, /clientRelationships\s+ClientRelationship\[\]/);
  assert.match(user, /clientTermsAcceptances\s+ClientTermsAcceptance\[\]/);
  assert.doesNotMatch(user, /clientChallenges/);
  assert.doesNotMatch(user, /@@unique\(\[id, email\]\)/);

  const session = model("Session");
  assert.match(session, /capability\s+SessionCapability\s+@default\(NONE\)/);

  const capability = schema.match(/enum SessionCapability \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(capability);
  assert.deepEqual(capability.trim().split(/\s+/), ["NONE", "TAILOR", "CLIENT"]);

  const enrollment = model("TailorEnrollment");
  assert.match(enrollment, /userId\s+String\s+@unique/);
  assert.match(enrollment, /enrolledAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.match(enrollment, /@relation\(fields: \[userId\], references: \[id\], onDelete: Restrict, onUpdate: Restrict\)/);
});

test("Task 10 binds invitations, snapshots, challenges and relationships through exact composite keys", () => {
  const verified = model("VerifiedEmail");
  assert.match(verified, /@@unique\(\[id, userId, email\]\)/);
  assert.match(verified, /@@unique\(\[userId, email\]\)/);
  assert.match(verified, /challenges\s+ClientChallenge\[\]/);

  const invitation = model("ClientInvitation");
  assert.match(invitation, /tokenHash\s+String\s+@unique/);
  assert.match(invitation, /smtpAcceptedAt\s+DateTime\?/);
  assert.doesNotMatch(invitation, /deliveredAt/);
  assert.match(invitation, /customer\s+Customer\s+@relation\(fields: \[customerId, businessId\], references: \[id, businessId\]/);
  assert.match(invitation, /acceptedEmail\s+VerifiedEmail\?\s+@relation\(fields: \[acceptedEmailId, acceptedByUserId, email\], references: \[id, userId, email\]/);
  assert.match(invitation, /@@unique\(\[id, email\]\)/);
  assert.match(invitation, /@@unique\(\[id, businessId, customerId, email, acceptedByUserId\]\)/);

  const delivery = schema.match(/enum InvitationDeliveryState \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(delivery);
  assert.deepEqual(delivery.trim().split(/\s+/), ["PENDING", "SENT", "FAILED", "UNCERTAIN"]);

  const challenge = model("ClientChallenge");
  assert.match(challenge, /verifiedEmailId\s+String\?/);
  assert.match(challenge, /invitation\s+ClientInvitation\?\s+@relation\(fields: \[invitationId, email\], references: \[id, email\]/);
  assert.match(challenge, /verifiedEmail\s+VerifiedEmail\?\s+@relation\(fields: \[verifiedEmailId, userId, email\], references: \[id, userId, email\]/);
  assert.doesNotMatch(challenge, /user\s+User\?/);
  assert.match(challenge, /codeHash\s+String/);
  assert.match(challenge, /attempts\s+Int\s+@default\(0\)/);

  const relationship = model("ClientRelationship");
  assert.match(relationship, /invitationId\s+String\s+@unique/);
  assert.match(relationship, /customer\s+Customer\s+@relation\(fields: \[customerId, businessId\], references: \[id, businessId\]/);
  assert.match(relationship, /invitation\s+ClientInvitation\s+@relation\(fields: \[invitationId, businessId, customerId, email, userId\], references: \[id, businessId, customerId, email, acceptedByUserId\]/);
  assert.match(relationship, /verifiedEmail\s+VerifiedEmail\s+@relation\(fields: \[verifiedEmailId, userId, email\], references: \[id, userId, email\]/);

  const acceptance = model("ClientTermsAcceptance");
  assert.match(acceptance, /termsVersion\s+String/);
  assert.match(acceptance, /acceptedAt\s+DateTime\s+@default\(now\(\)\)/);
  assert.match(acceptance, /@@unique\(\[userId, termsVersion\]\)/);
});

test("the frozen Task 09 baseline predates client access and preserves the deployed private-image model", () => {
  assert.doesNotMatch(baseline, /SessionCapability|TailorEnrollment|VerifiedEmail|ClientInvitation|ClientChallenge|ClientRelationship|ClientTermsAcceptance/);
  assert.match(baseline, /model ImageAsset/);
  assert.match(baseline, /model Order/);
  assert.match(schema, /capability\s+SessionCapability/);
});

test("the prepared client-access migration is one additive verified migration", () => {
  assertClientAccessMigration(migration);
  assert.doesNotMatch(withoutClientAccessStatements(migration), /ADD CONSTRAINT "[^"]+_check" CHECK/);
  assert.match(migration, /"ClientInvitation_expiry_check" CHECK/);
  assert.match(migration, /"ClientChallenge_expiry_check" CHECK/);
  assert.match(migration, /"InvitationDeliveryState" AS ENUM \('PENDING', 'SENT', 'FAILED', 'UNCERTAIN'\)/);
  assert.match(migration, /"smtpAcceptedAt" TIMESTAMP\(3\),/);
  assert.doesNotMatch(migration, /\bdeliveredAt\b/);
  assert.doesNotMatch(migration, /CREATE UNIQUE INDEX "User_id_email_key"/);
  assert.doesNotMatch(migration, /REFERENCES "User"\("id", "email"\)/);
  assert.match(migration, /"ClientChallenge_verifiedEmailId_userId_email_fkey" FOREIGN KEY \("verifiedEmailId", "userId", "email"\) REFERENCES "VerifiedEmail"\("id", "userId", "email"\)/);
  for (const table of ["VerifiedEmail", "ClientInvitation", "ClientChallenge", "ClientRelationship"]) {
    assert.match(migration, new RegExp(`"${table}_email_normalized_check" CHECK \\("email" = lower\\("email"\\)\\)`));
  }
  assert.match(migration, /"ClientInvitation_one_pending_per_customer_key"/);
  assert.match(migration, /"ClientRelationship_one_active_per_customer_key"/);
  assert.match(migration, /"ClientChallenge_one_pending_per_email_key"/);
  assert.match(migration, /UPDATE "Session"[\s\S]*"expiresAt" = LEAST\("expiresAt", CURRENT_TIMESTAMP\)/);
  assert.match(migration, /INSERT INTO "TailorEnrollment"/);
  assert.doesNotMatch(migration, /[ \t]+$/m);
});

for (const [name, sql] of [
  ["a destructive statement", migration + '\nDROP TABLE "ClientInvitation";'],
  ["a deletion of historical invitations", migration + '\nDELETE FROM "ClientInvitation";'],
  ["cascading deletion", migration.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
  ["a database trigger", migration + '\nCREATE TRIGGER "ClientInvitation_lock" BEFORE UPDATE ON "ClientInvitation" FOR EACH ROW EXECUTE FUNCTION lock_invitation();'],
  ["a mutated Better Auth verification identifier", migration + '\nUPDATE "Verification" SET "identifier" = \'changed\';'],
  ["a mutually exclusive account kind", migration + '\nALTER TABLE "User" ADD COLUMN "accountKind" TEXT;'],
  ["a missing composite invitation customer foreign key", migration.replace(/ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_customerId_businessId_fkey"[^\n]+\n?/, "")],
  ["a missing accepted-email snapshot foreign key", migration.replace(/ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey"[^\n]+\n?/, "")],
  ["a missing composite relationship invitation foreign key", migration.replace(/ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_invitationId_businessId_customerId_emai_fkey"[^\n]+\n?/, "")],
  ["a missing snapshot ownership foreign key", migration.replace(/ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_verifiedEmailId_userId_email_fkey"[^\n]+\n?/, "")],
  ["a missing partial invitation index", migration.replace(/CREATE UNIQUE INDEX "ClientInvitation_one_pending_per_customer_key"[^\n]+\n?/, "")],
  ["a missing partial relationship index", migration.replace(/CREATE UNIQUE INDEX "ClientRelationship_one_active_per_customer_key"[^\n]+\n?/, "")],
  ["a missing partial challenge index", migration.replace(/CREATE UNIQUE INDEX "ClientChallenge_one_pending_per_email_key"[^\n]+\n?/, "")],
  ["an invitation validity other than 72 hours", migration.replaceAll("INTERVAL '72 hours'", "INTERVAL '24 hours'")],
  ["an OTP validity other than five minutes", migration.replaceAll("INTERVAL '5 minutes'", "INTERVAL '10 minutes'")],
  ["an unbounded OTP attempt count", migration.replace('CHECK ("attempts" BETWEEN 0 AND 3)', 'CHECK ("attempts" >= 0)')],
  ["plaintext OTP storage accepted", migration.replace(`CHECK ("codeHash" ~ '^[0-9a-f]{64}$')`, `CHECK (char_length("codeHash") > 0)`)],
  ["an invitation acceptance at the expiry boundary", migration.replace('"acceptedAt" >= "createdAt" AND "acceptedAt" < "expiresAt"', '"acceptedAt" >= "createdAt" AND "acceptedAt" <= "expiresAt"')],
  ["a challenge consumption at the expiry boundary", migration.replace('"consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt"', '"consumedAt" >= "createdAt" AND "consumedAt" <= "expiresAt"')],
  ["a delivery state other than PENDING, SENT, FAILED and UNCERTAIN", migration.replace("'PENDING', 'SENT', 'FAILED', 'UNCERTAIN'", "'PENDING', 'SENT', 'FAILED'")],
  ["a delivery state check that omits UNCERTAIN", migration.replace(/    OR \("deliveryState" = 'UNCERTAIN'[\s\S]*?\n  \);/, "\n  );")],
  ["SMTP acceptance mislabeled as deliveredAt", migration.replaceAll("smtpAcceptedAt", "deliveredAt")],
  ["a missing challenge purpose binding", migration.replace(/ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_purpose_binding_check" CHECK \([\s\S]*?\n  \);\n?/, "")],
  ["a missing invitation lifecycle check", migration.replace(/ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_state_timestamps_check" CHECK \([\s\S]*?\n  \);\n?/, "")],
  ["a missing delivery evidence check", migration.replace(/ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_delivery_timestamps_check" CHECK \([\s\S]*?\n  \);\n?/, "")],
  ["a missing relationship revocation check", migration.replace(/ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_state_timestamps_check" CHECK \([\s\S]*?\n  \);\n?/, "")],
  ["a relationship authorized before creation", migration.replace('"authorizedAt" >= "createdAt" AND "revokedAt" >= "authorizedAt"', '"authorizedAt" < "createdAt" AND "revokedAt" >= "authorizedAt"')],
  ["a missing email normalization check", migration.replace(/ALTER TABLE "VerifiedEmail" ADD CONSTRAINT "VerifiedEmail_email_normalized_check"[^\n]+\n?/, "")],
  ["an uppercase email accepted in a challenge", migration.replace(`ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_email_normalized_check" CHECK ("email" = lower("email"));`, `ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_email_normalized_check" CHECK (char_length("email") > 0);`)],
  ["a returning-login challenge bound to mutable User email", migration.replace(/ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_verifiedEmailId_userId_email_fkey"[^\n]+\n?/, 'ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_userId_email_fkey" FOREIGN KEY ("userId", "email") REFERENCES "User"("id", "email") ON DELETE RESTRICT ON UPDATE RESTRICT;\n')],
  ["a mutable User email composite unique index", migration.replace('CREATE INDEX "ClientChallenge_verifiedEmailId_idx"', 'CREATE UNIQUE INDEX "User_id_email_key" ON "User"("id", "email");\nCREATE INDEX "ClientChallenge_verifiedEmailId_idx"')],
  ["a missing session invalidation", migration.replace(/UPDATE "Session"[\s\S]*?"capability" = 'NONE';/, "")],
  ["a session invalidation that extends expired sessions", migration.replace('LEAST("expiresAt", CURRENT_TIMESTAMP)', '"expiresAt"')],
  ["a missing tailor enrollment backfill", migration.replace(/INSERT INTO "TailorEnrollment"[\s\S]*?;/, "")],
  ["enrollment backfilled without credential account evidence", migration.replace(/AND EXISTS \([\s\S]*?\n  \);/, ";")],
  ["enrollment backfilled for a non-credential account", migration.replace("a.\"providerId\" = 'credential'", "a.\"providerId\" = 'email-otp'")],
  ["enrollment backfilled for an empty stored password", migration.replace(`AND a."password" IS NOT NULL\n      AND btrim(a."password") <> ''`, `AND a."password" IS NOT NULL`)],
  ["enrollment requiring email verification", migration.replace(`WHERE u."termsVersion" IS NOT NULL`, `WHERE u."emailVerified" = true\n  AND u."termsVersion" IS NOT NULL`)],
  ["enrollment inferred from business ownership", migration.replace("AND EXISTS (", "AND EXISTS (SELECT 1 FROM \"Business\" WHERE \"Business\".\"ownerId\" = u.\"id\")\n  AND EXISTS (")],
  ["unreviewed extra custom statement", migration + '\nUPDATE "User" SET "name" = "name";'],
]) {
  test("independent client-access-migration check rejects " + name, () => {
    // Fixture strings only; never mutate migrations or connect to PostgreSQL.
    assert.throws(() => assertClientAccessMigration(sql));
  });
}
