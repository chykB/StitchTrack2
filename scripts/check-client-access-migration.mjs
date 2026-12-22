import assert from "node:assert/strict";

const MARKER = "-- Task 10 custom integrity constraints, data migrations and session invalidation.";

const CHECK_CONSTRAINTS = [
  "VerifiedEmail_email_normalized_check",
  "ClientInvitation_email_normalized_check",
  "ClientChallenge_email_normalized_check",
  "ClientRelationship_email_normalized_check",
  "ClientInvitation_expiry_check",
  "ClientInvitation_token_hash_check",
  "ClientInvitation_state_timestamps_check",
  "ClientInvitation_delivery_timestamps_check",
  "ClientChallenge_expiry_check",
  "ClientChallenge_attempts_check",
  "ClientChallenge_code_hash_check",
  "ClientChallenge_purpose_binding_check",
  "ClientChallenge_state_timestamps_check",
  "ClientRelationship_state_timestamps_check",
];

const GENERATED_INDEXES = [
  'CREATE UNIQUE INDEX "TailorEnrollment_userId_key" ON "TailorEnrollment"("userId");',
  'CREATE INDEX "VerifiedEmail_email_idx" ON "VerifiedEmail"("email");',
  'CREATE UNIQUE INDEX "VerifiedEmail_id_userId_email_key" ON "VerifiedEmail"("id", "userId", "email");',
  'CREATE UNIQUE INDEX "VerifiedEmail_userId_email_key" ON "VerifiedEmail"("userId", "email");',
  'CREATE UNIQUE INDEX "ClientInvitation_tokenHash_key" ON "ClientInvitation"("tokenHash");',
  'CREATE INDEX "ClientInvitation_businessId_customerId_idx" ON "ClientInvitation"("businessId", "customerId");',
  'CREATE INDEX "ClientInvitation_state_expiresAt_idx" ON "ClientInvitation"("state", "expiresAt");',
  'CREATE INDEX "ClientInvitation_acceptedEmailId_idx" ON "ClientInvitation"("acceptedEmailId");',
  'CREATE UNIQUE INDEX "ClientInvitation_id_email_key" ON "ClientInvitation"("id", "email");',
  'CREATE UNIQUE INDEX "ClientInvitation_id_businessId_customerId_email_acceptedByU_key" ON "ClientInvitation"("id", "businessId", "customerId", "email", "acceptedByUserId");',
  'CREATE INDEX "ClientChallenge_state_expiresAt_idx" ON "ClientChallenge"("state", "expiresAt");',
  'CREATE INDEX "ClientChallenge_userId_idx" ON "ClientChallenge"("userId");',
  'CREATE INDEX "ClientChallenge_invitationId_idx" ON "ClientChallenge"("invitationId");',
  'CREATE INDEX "ClientChallenge_verifiedEmailId_idx" ON "ClientChallenge"("verifiedEmailId");',
  'CREATE UNIQUE INDEX "ClientRelationship_invitationId_key" ON "ClientRelationship"("invitationId");',
  'CREATE INDEX "ClientRelationship_userId_state_idx" ON "ClientRelationship"("userId", "state");',
  'CREATE INDEX "ClientRelationship_businessId_state_idx" ON "ClientRelationship"("businessId", "state");',
  'CREATE INDEX "ClientRelationship_verifiedEmailId_idx" ON "ClientRelationship"("verifiedEmailId");',
  'CREATE INDEX "ClientTermsAcceptance_userId_acceptedAt_idx" ON "ClientTermsAcceptance"("userId", "acceptedAt");',
  'CREATE UNIQUE INDEX "ClientTermsAcceptance_userId_termsVersion_key" ON "ClientTermsAcceptance"("userId", "termsVersion");',
];

const PARTIAL_INDEXES = [
  `CREATE UNIQUE INDEX "ClientInvitation_one_pending_per_customer_key" ON "ClientInvitation"("customerId") WHERE "state" = 'PENDING';`,
  `CREATE UNIQUE INDEX "ClientRelationship_one_active_per_customer_key" ON "ClientRelationship"("customerId") WHERE "state" = 'ACTIVE';`,
  `CREATE UNIQUE INDEX "ClientChallenge_one_pending_per_email_key" ON "ClientChallenge"("email") WHERE "state" = 'PENDING';`,
];

// The Prisma schema cannot express partial unique indexes, CHECK constraints,
// generated enrollment ids, or session invalidation. The offline diff
// comparison removes only this independently verified custom block.
export function withoutClientAccessStatements(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  const markerIndex = normalized.indexOf(MARKER);
  return markerIndex === -1 ? normalized : normalized.slice(0, markerIndex);
}

// Independent invariants for the prepared Task 10 migration. The complete
// Prisma diff comparison still runs separately; this never connects to PostgreSQL.
export function assertClientAccessMigration(sql) {
  const normalized = sql.replaceAll("\r\n", "\n");
  assert.equal(
    normalized.indexOf(MARKER),
    normalized.lastIndexOf(MARKER),
    "Task 10 custom SQL must appear in one marked block.",
  );
  const markerIndex = normalized.indexOf(MARKER);
  assert.notEqual(markerIndex, -1, "Task 10 custom SQL marker is required.");
  const generatedSql = normalized.slice(0, markerIndex);
  const customSql = normalized.slice(markerIndex);

  const statements = normalized.replace(/--[^\n]*/g, "");
  const compact = statements
    .replace(/\s+/g, " ")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();

  assert.doesNotMatch(
    statements,
    /\b(?:DELETE\s+FROM|TRUNCATE|DROP\s+(?:TABLE|COLUMN|INDEX|CONSTRAINT|TYPE|SCHEMA))\b/i,
    "Task 10 must be additive and must preserve existing business, identity and invitation history.",
  );
  assert.doesNotMatch(statements, /ON DELETE (?:CASCADE|SET NULL|SET DEFAULT)/i, "New foreign keys must be restrictive.");
  assert.doesNotMatch(statements, /CREATE\s+TRIGGER/i, "Task 10 must not introduce database triggers.");
  assert.doesNotMatch(statements, /"Verification"/, "Existing Better Auth verification identifiers must remain unchanged.");
  assert.doesNotMatch(normalized, /accountKind/i, "Tailors and clients must share one identity model.");

  const generatedStatements = generatedSql.replace(/--[^\n]*/g, "");
  assert.doesNotMatch(
    generatedStatements,
    /\b(?:INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|UPDATE\s+")/i,
    "Only the verified custom block may migrate data.",
  );

  assert.equal((statements.match(/CREATE TYPE /g) || []).length, 6, "Task 10 must add only its six enums.");
  assert.match(statements, /CREATE TYPE "SessionCapability" AS ENUM \('NONE', 'TAILOR', 'CLIENT'\)/);
  assert.match(statements, /CREATE TYPE "InvitationState" AS ENUM \('PENDING', 'ACCEPTED', 'CANCELLED'\)/);
  assert.match(statements, /CREATE TYPE "InvitationDeliveryState" AS ENUM \('PENDING', 'SENT', 'FAILED', 'UNCERTAIN'\)/);
  assert.match(statements, /CREATE TYPE "ClientChallengePurpose" AS ENUM \('INVITATION', 'RETURNING_LOGIN'\)/);
  assert.match(statements, /CREATE TYPE "ClientChallengeState" AS ENUM \('PENDING', 'CONSUMED', 'SUPERSEDED'\)/);
  assert.match(statements, /CREATE TYPE "ClientRelationshipState" AS ENUM \('ACTIVE', 'REVOKED'\)/);
  assert.match(
    statements,
    /ALTER TABLE "Session" ADD COLUMN\s+"capability" "SessionCapability" NOT NULL DEFAULT 'NONE';/,
    "Every new session must default to NONE capability.",
  );

  assert.equal((statements.match(/CREATE TABLE /g) || []).length, 6, "Task 10 must add only its six tables.");
  const table = (name) => {
    const body = statements.split('CREATE TABLE "' + name + '" (')[1]?.split("\n);")[0];
    assert.ok(body, name + " table must be created.");
    return body;
  };

  const enrollment = table("TailorEnrollment");
  for (const field of ["id", "userId", "enrolledAt"]) {
    assert.match(enrollment, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'), "TailorEnrollment." + field + " must be required.");
  }
  assert.match(enrollment, /"enrolledAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(enrollment, /CONSTRAINT "TailorEnrollment_pkey" PRIMARY KEY \("id"\)/);

  const verified = table("VerifiedEmail");
  for (const field of ["id", "userId", "email", "verifiedAt"]) {
    assert.match(verified, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'), "VerifiedEmail." + field + " must be required.");
  }
  assert.match(verified, /"verifiedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(verified, /CONSTRAINT "VerifiedEmail_pkey" PRIMARY KEY \("id"\)/);

  const invitation = table("ClientInvitation");
  for (const field of ["id", "businessId", "customerId", "email", "tokenHash", "state", "deliveryState", "expiresAt", "createdAt", "updatedAt"]) {
    assert.match(invitation, new RegExp('"' + field + '" (?:TEXT|"InvitationState"|"InvitationDeliveryState"|TIMESTAMP\\(3\\)) NOT NULL'), "ClientInvitation." + field + " must be required.");
  }
  for (const field of ["deliveryAttemptedAt", "smtpAcceptedAt", "acceptedAt", "acceptedByUserId", "acceptedEmailId", "cancelledAt"]) {
    assert.match(invitation, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)),'), "ClientInvitation." + field + " must be optional.");
  }
  assert.doesNotMatch(invitation, /\bdeliveredAt\b/, "SMTP acceptance must be represented by smtpAcceptedAt, not deliveredAt.");
  assert.match(invitation, /"state" "InvitationState" NOT NULL DEFAULT 'PENDING'/);
  assert.match(invitation, /"deliveryState" "InvitationDeliveryState" NOT NULL DEFAULT 'PENDING'/);
  assert.match(invitation, /CONSTRAINT "ClientInvitation_pkey" PRIMARY KEY \("id"\)/);

  const challenge = table("ClientChallenge");
  for (const field of ["id", "purpose", "state", "email", "codeHash", "attempts", "expiresAt", "createdAt"]) {
    assert.match(challenge, new RegExp('"' + field + '" (?:TEXT|INTEGER|"ClientChallengePurpose"|"ClientChallengeState"|TIMESTAMP\\(3\\)) NOT NULL'), "ClientChallenge." + field + " must be required.");
  }
  for (const field of ["invitationId", "userId", "verifiedEmailId", "consumedAt", "supersededAt"]) {
    assert.match(challenge, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)),'), "ClientChallenge." + field + " must be optional.");
  }
  assert.match(challenge, /"state" "ClientChallengeState" NOT NULL DEFAULT 'PENDING'/);
  assert.match(challenge, /"attempts" INTEGER NOT NULL DEFAULT 0/);
  assert.match(challenge, /CONSTRAINT "ClientChallenge_pkey" PRIMARY KEY \("id"\)/);

  const relationship = table("ClientRelationship");
  for (const field of ["id", "businessId", "customerId", "userId", "invitationId", "verifiedEmailId", "email", "state", "authorizedAt", "createdAt", "updatedAt"]) {
    assert.match(relationship, new RegExp('"' + field + '" (?:TEXT|"ClientRelationshipState"|TIMESTAMP\\(3\\)) NOT NULL'), "ClientRelationship." + field + " must be required.");
  }
  assert.match(relationship, /"revokedAt" TIMESTAMP\(3\),/);
  assert.match(relationship, /"state" "ClientRelationshipState" NOT NULL DEFAULT 'ACTIVE'/);
  assert.match(relationship, /CONSTRAINT "ClientRelationship_pkey" PRIMARY KEY \("id"\)/);

  const acceptance = table("ClientTermsAcceptance");
  for (const field of ["id", "userId", "termsVersion", "acceptedAt"]) {
    assert.match(acceptance, new RegExp('"' + field + '" (?:TEXT|TIMESTAMP\\(3\\)) NOT NULL'), "ClientTermsAcceptance." + field + " must be required.");
  }
  assert.match(acceptance, /"acceptedAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(acceptance, /CONSTRAINT "ClientTermsAcceptance_pkey" PRIMARY KEY \("id"\)/);

  for (const index of GENERATED_INDEXES) assert.ok(statements.includes(index), "Missing reviewed index: " + index);
  for (const index of PARTIAL_INDEXES) assert.ok(statements.includes(index), "Missing partial unique index: " + index);
  assert.equal((statements.match(/CREATE (?:UNIQUE )?INDEX /g) || []).length, 23, "Task 10 must create only the reviewed 23 indexes.");
  assert.equal(
    (statements.match(/CREATE UNIQUE INDEX [^\n]+ WHERE [^\n]+/g) || []).length,
    3,
    "Task 10 must create exactly the three partial unique indexes.",
  );
  assert.doesNotMatch(statements, /CREATE UNIQUE INDEX "User_id_email_key"/, "The mutable User(id, email) composite target must not be added.");
  assert.doesNotMatch(statements, /REFERENCES "User"\("id", "email"\)/, "Historical client records must not reference mutable User.email.");

  assert.equal((statements.match(/ADD CONSTRAINT "[^"]+" FOREIGN KEY/g) || []).length, 12, "Task 10 must add only the twelve reviewed foreign keys.");
  assert.equal((statements.match(/ON DELETE RESTRICT ON UPDATE RESTRICT/g) || []).length, 12, "Every new foreign key must be restrictive in both directions.");
  const expectedForeignKeys = [
    /ALTER TABLE "TailorEnrollment" ADD CONSTRAINT "TailorEnrollment_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "VerifiedEmail" ADD CONSTRAINT "VerifiedEmail_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_customerId_businessId_fkey" FOREIGN KEY \("customerId", "businessId"\) REFERENCES "Customer"\("id", "businessId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_acceptedByUserId_fkey" FOREIGN KEY \("acceptedByUserId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_acceptedEmailId_acceptedByUserId_email_fkey" FOREIGN KEY \("acceptedEmailId", "acceptedByUserId", "email"\) REFERENCES "VerifiedEmail"\("id", "userId", "email"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_invitationId_email_fkey" FOREIGN KEY \("invitationId", "email"\) REFERENCES "ClientInvitation"\("id", "email"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientChallenge" ADD CONSTRAINT "ClientChallenge_verifiedEmailId_userId_email_fkey" FOREIGN KEY \("verifiedEmailId", "userId", "email"\) REFERENCES "VerifiedEmail"\("id", "userId", "email"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_customerId_businessId_fkey" FOREIGN KEY \("customerId", "businessId"\) REFERENCES "Customer"\("id", "businessId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_invitationId_businessId_customerId_emai_fkey" FOREIGN KEY \("invitationId", "businessId", "customerId", "email", "userId"\) REFERENCES "ClientInvitation"\("id", "businessId", "customerId", "email", "acceptedByUserId"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientRelationship" ADD CONSTRAINT "ClientRelationship_verifiedEmailId_userId_email_fkey" FOREIGN KEY \("verifiedEmailId", "userId", "email"\) REFERENCES "VerifiedEmail"\("id", "userId", "email"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
    /ALTER TABLE "ClientTermsAcceptance" ADD CONSTRAINT "ClientTermsAcceptance_userId_fkey" FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE RESTRICT ON UPDATE RESTRICT;/,
  ];
  for (const pattern of expectedForeignKeys) assert.match(statements, pattern);

  for (const name of CHECK_CONSTRAINTS) {
    assert.match(statements, new RegExp('ADD CONSTRAINT "' + name + '" CHECK'), name + " must be present.");
  }
  const assertCheck = (name, body) => {
    assert.ok(
      compact.includes('ADD CONSTRAINT "' + name + '" CHECK (' + body + ')'),
      name + " must enforce: " + body,
    );
  };
  for (const table of ["VerifiedEmail", "ClientInvitation", "ClientChallenge", "ClientRelationship"]) {
    assertCheck(table + "_email_normalized_check", `"email" = lower("email")`);
  }
  assertCheck("ClientInvitation_expiry_check", `"expiresAt" = "createdAt" + INTERVAL '72 hours'`);
  assertCheck("ClientInvitation_token_hash_check", `"tokenHash" ~ '^[0-9a-f]{64}$'`);
  assertCheck(
    "ClientInvitation_state_timestamps_check",
    `("state" = 'PENDING' AND "acceptedAt" IS NULL AND "acceptedByUserId" IS NULL AND "acceptedEmailId" IS NULL AND "cancelledAt" IS NULL) OR ("state" = 'ACCEPTED' AND "acceptedAt" IS NOT NULL AND "acceptedByUserId" IS NOT NULL AND "acceptedEmailId" IS NOT NULL AND "cancelledAt" IS NULL AND "acceptedAt" >= "createdAt" AND "acceptedAt" < "expiresAt") OR ("state" = 'CANCELLED' AND "cancelledAt" IS NOT NULL AND "acceptedAt" IS NULL AND "acceptedByUserId" IS NULL AND "acceptedEmailId" IS NULL AND "cancelledAt" >= "createdAt")`,
  );
  assertCheck(
    "ClientInvitation_delivery_timestamps_check",
    `("deliveryState" = 'PENDING' AND "deliveryAttemptedAt" IS NULL AND "smtpAcceptedAt" IS NULL) OR ("deliveryState" = 'SENT' AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NOT NULL AND "deliveryAttemptedAt" >= "createdAt" AND "smtpAcceptedAt" >= "deliveryAttemptedAt") OR ("deliveryState" = 'FAILED' AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NULL AND "deliveryAttemptedAt" >= "createdAt") OR ("deliveryState" = 'UNCERTAIN' AND "deliveryAttemptedAt" IS NOT NULL AND "smtpAcceptedAt" IS NULL AND "deliveryAttemptedAt" >= "createdAt")`,
  );
  assertCheck("ClientChallenge_expiry_check", `"expiresAt" = "createdAt" + INTERVAL '5 minutes'`);
  assertCheck("ClientChallenge_attempts_check", `"attempts" BETWEEN 0 AND 3`);
  assertCheck("ClientChallenge_code_hash_check", `"codeHash" ~ '^[0-9a-f]{64}$'`);
  assertCheck(
    "ClientChallenge_purpose_binding_check",
    `("purpose" = 'INVITATION' AND "invitationId" IS NOT NULL AND "verifiedEmailId" IS NULL AND "userId" IS NULL) OR ("purpose" = 'RETURNING_LOGIN' AND "invitationId" IS NULL AND "verifiedEmailId" IS NOT NULL AND "userId" IS NOT NULL)`,
  );
  assertCheck(
    "ClientChallenge_state_timestamps_check",
    `("state" = 'PENDING' AND "consumedAt" IS NULL AND "supersededAt" IS NULL) OR ("state" = 'CONSUMED' AND "consumedAt" IS NOT NULL AND "supersededAt" IS NULL AND "attempts" < 3 AND "consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt") OR ("state" = 'SUPERSEDED' AND "supersededAt" IS NOT NULL AND "consumedAt" IS NULL AND "supersededAt" >= "createdAt")`,
  );
  assertCheck(
    "ClientRelationship_state_timestamps_check",
    `("state" = 'ACTIVE' AND "revokedAt" IS NULL AND "authorizedAt" >= "createdAt") OR ("state" = 'REVOKED' AND "revokedAt" IS NOT NULL AND "authorizedAt" >= "createdAt" AND "revokedAt" >= "authorizedAt")`,
  );

  const customStatements = customSql.replace(/--[^\n]*/g, "");
  assert.equal((customStatements.match(/;/g) || []).length, 19, "Custom block may contain only the 19 reviewed statements.");

  assert.equal((statements.match(/\bINSERT\s+INTO\b/g) || []).length, 1, "Task 10 must contain exactly one reviewed data insert.");
  assert.doesNotMatch(statements, /\bINSERT\s+INTO\s+"(?!TailorEnrollment")/);
  const insert = statements.match(/INSERT INTO "TailorEnrollment"[\s\S]*?;/)?.[0];
  assert.ok(insert, "Tailor enrollment backfill must exist.");
  assert.equal(
    insert.replace(/\s+/g, " ").trim(),
    `INSERT INTO "TailorEnrollment" ("id", "userId", "enrolledAt") SELECT 'tailor_enrollment_' || u."id", u."id", u."termsAcceptedAt" FROM "User" u WHERE u."termsVersion" IS NOT NULL AND u."termsAcceptedAt" IS NOT NULL AND EXISTS ( SELECT 1 FROM "Account" a WHERE a."userId" = u."id" AND a."providerId" = 'credential' AND a."password" IS NOT NULL AND btrim(a."password") <> '' );`,
    "Tailor enrollment backfill must require credential account evidence with a stored password and valid registration Terms evidence.",
  );
  assert.doesNotMatch(insert, /emailVerified/i, "Registered but unverified tailors must retain enrollment evidence.");
  assert.doesNotMatch(insert, /Business/i, "Business ownership alone must never be treated as tailor enrollment evidence.");

  assert.equal((statements.match(/\bUPDATE\s+"/g) || []).length, 1, "Task 10 must contain exactly one reviewed data update.");
  assert.match(statements, /UPDATE "Session"[\s\S]*?;/);
  assert.doesNotMatch(statements, /\bUPDATE\s+"(?!Session")/);
  assert.ok(
    compact.includes(`UPDATE "Session" SET "expiresAt" = LEAST("expiresAt", CURRENT_TIMESTAMP), "updatedAt" = CURRENT_TIMESTAMP, "capability" = 'NONE';`),
    "Existing sessions must be expired and reset to NONE capability without deleting history.",
  );
}
