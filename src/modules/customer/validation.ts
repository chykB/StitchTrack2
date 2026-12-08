import { z } from "zod";

const withoutControls = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
// Notes may contain line breaks and tabs, but not other control characters.
const withoutUnsupportedControls = (value: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

const text = (max: number) => z.string().trim().min(1).max(max).refine(withoutControls, "Remove control characters.");
const optionalText = (max: number, refine: (value: string) => boolean = withoutControls) =>
  z.preprocess(
    (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
    z.string().trim().min(1).max(max).refine(refine, "Remove unsupported characters.").nullable(),
  );

// Partial update: omitted fields stay untouched, while explicit null or blank
// optional values clear the stored value.
const updateOptionalText = (max: number, refine: (value: string) => boolean = withoutControls) =>
  z.preprocess(
    (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
    z.string().trim().min(1).max(max).refine(refine, "Remove unsupported characters.").nullable().optional(),
  );

const updateEmail = z.preprocess(
  (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
  z.string().trim().pipe(z.email().max(254)).transform((value) => value.toLowerCase()).nullable().optional(),
);

export const customerSchema = z.object({
  fullName: text(120),
  email: z.preprocess(
    (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
    z.string().trim().pipe(z.email().max(254)).transform((value) => value.toLowerCase()).nullable(),
  ),
  phone: optionalText(50),
  notes: optionalText(2000, withoutUnsupportedControls),
}).strict();

export const customerUpdateSchema = z.object({
  fullName: text(120).optional(),
  email: updateEmail,
  phone: updateOptionalText(50),
  notes: updateOptionalText(2000, withoutUnsupportedControls),
}).strict().refine((value) => Object.keys(value).length > 0, "Supply at least one customer field.");

export const customerSearchSchema = z.string().trim().max(120).refine(withoutControls, "Remove control characters.");

// Search terms travel in a JSON body so they never reach request URLs or logs.
export const customerSearchRequestSchema = z.object({
  query: z.string().trim().max(120).refine(withoutControls, "Remove control characters."),
}).strict();

export type CustomerFields = z.output<typeof customerSchema>;
export type CustomerChanges = z.output<typeof customerUpdateSchema>;
export type CustomerProfile = CustomerFields & { id: string; createdAt: string; updatedAt: string };
