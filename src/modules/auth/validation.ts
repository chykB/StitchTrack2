import { z } from "zod";
import { PASSWORD_MIN, PASSWORD_MAX } from "./policy.ts";
export const emailSchema = z.email().max(254).transform((value) => value.toLowerCase());
export const passwordSchema = z.string().min(PASSWORD_MIN).max(PASSWORD_MAX);
export const nameSchema = z.string().trim().min(1).max(100);
export const registrationSchema = z.object({
  name: nameSchema, email: emailSchema, password: passwordSchema, termsAccepted: z.literal(true),
}).strict();
export const otpSchema = z.string().regex(/^\d{6}$/);
