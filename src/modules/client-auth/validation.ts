import { z } from "zod";
import { RequestError } from "../../lib/request.ts";
import { CLIENT_TERMS_VERSION } from "./terms.ts";

const identifierSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const normalizedEmailSchema = z
  .string()
  .trim()
  .pipe(z.email().max(254))
  .transform((value) => value.toLowerCase());
const otpSchema = z.string().regex(/^\d{6}$/);
const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const invitationChallengeIssueSchema = z.object({
  email: normalizedEmailSchema,
  invitationToken: invitationTokenSchema,
}).strict();

export const returningLoginChallengeIssueSchema = z.object({
  email: normalizedEmailSchema,
}).strict();

export const returningClientAuthenticationSchema = z.object({
  email: normalizedEmailSchema,
  challengeId: identifierSchema,
  otp: otpSchema,
}).strict();

export const clientInvitationAcceptanceSchema = z.object({
  invitationToken: invitationTokenSchema,
  email: normalizedEmailSchema,
  challengeId: identifierSchema,
  otp: otpSchema,
  termsVersion: z.literal(CLIENT_TERMS_VERSION),
  termsAccepted: z.literal(true),
}).strict();

// Exact-version, explicit acceptance with no client-supplied timestamp or
// other fields. Missing, false and unsupported-version payloads are rejected.
export const clientTermsAcceptanceSchema = z.object({
  termsVersion: z.literal(CLIENT_TERMS_VERSION),
  termsAccepted: z.literal(true),
}).strict();

// A revocation mutation accepts no client-controlled fields.
export const relationshipRevocationRequestSchema = z.object({}).strict();

export const invitationChallengeVerifySchema = z.object({
  challengeId: identifierSchema,
  purpose: z.literal("INVITATION"),
  email: normalizedEmailSchema,
  otp: otpSchema,
  invitationId: identifierSchema,
}).strict();

export const returningLoginChallengeVerifySchema = z.object({
  challengeId: identifierSchema,
  purpose: z.literal("RETURNING_LOGIN"),
  email: normalizedEmailSchema,
  otp: otpSchema,
  userId: identifierSchema,
  verifiedEmailId: identifierSchema,
}).strict();

export const clientChallengeVerificationSchema = z.discriminatedUnion("purpose", [
  invitationChallengeVerifySchema,
  returningLoginChallengeVerifySchema,
]);

export type InvitationChallengeIssueInput = z.output<typeof invitationChallengeIssueSchema>;
export type ReturningLoginChallengeIssueInput = z.output<typeof returningLoginChallengeIssueSchema>;
export type ReturningClientAuthenticationInput = z.output<typeof returningClientAuthenticationSchema>;
export type ClientInvitationAcceptanceInput = z.output<typeof clientInvitationAcceptanceSchema>;
export type ClientTermsAcceptanceInput = z.output<typeof clientTermsAcceptanceSchema>;
export type ClientChallengeVerificationInput = z.output<typeof clientChallengeVerificationSchema>;

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Invalid verification request.");
  return result.data;
}

export function relationshipIdentifier(relationshipId: string): string {
  if (!identifierSchema.safeParse(relationshipId).success) {
    throw new RequestError(404, "Relationship not found.");
  }
  return relationshipId;
}

export function parseInvitationChallengeIssue(input: unknown): InvitationChallengeIssueInput {
  return parseOrThrow(invitationChallengeIssueSchema, input);
}

export function parseReturningLoginChallengeIssue(input: unknown): ReturningLoginChallengeIssueInput {
  return parseOrThrow(returningLoginChallengeIssueSchema, input);
}

export function parseReturningClientAuthentication(
  input: unknown,
): ReturningClientAuthenticationInput {
  const result = returningClientAuthenticationSchema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Invalid client authentication request.");
  return result.data;
}

export function parseClientInvitationAcceptance(input: unknown): ClientInvitationAcceptanceInput {
  const result = clientInvitationAcceptanceSchema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Invalid invitation acceptance request.");
  return result.data;
}

export function parseClientTermsAcceptance(input: unknown): ClientTermsAcceptanceInput {
  const result = clientTermsAcceptanceSchema.safeParse(input);
  if (!result.success) throw new RequestError(400, "Invalid client terms acceptance request.");
  return result.data;
}

export function parseClientChallengeVerification(
  input: unknown,
): ClientChallengeVerificationInput {
  return parseOrThrow(clientChallengeVerificationSchema, input);
}
