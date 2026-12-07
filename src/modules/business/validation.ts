import { z } from "zod";
const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
export const timezoneSchema = text(100).refine(value => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}, "Choose a valid timezone.");
const fields = {
  name: text(120),
  contactEmail: z.string().trim().pipe(z.email().max(254)).transform(value => value.toLowerCase()),
  phone: z.preprocess(value => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value, text(50).nullable()),
  timezone: timezoneSchema,
};
export const createBusinessSchema = z.object({ ...fields, timezone: timezoneSchema.default("Africa/Lagos") }).strict();
export const updateBusinessSchema = z.object(fields).strict();
export type BusinessProfile = z.output<typeof updateBusinessSchema>;
