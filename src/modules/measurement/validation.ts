import { z } from "zod";

export const MEASUREMENT_UNITS = ["CENTIMETRES", "INCHES"] as const;
export const MEASUREMENT_ENTRIES_MIN = 1;
export const MEASUREMENT_ENTRIES_MAX = 40;
export const MEASUREMENT_NAME_MAX = 60;
export const MEASUREMENT_NOTE_MAX = 500;
export const MEASUREMENT_VALUE_MAX = "9999.99";

export const MEASUREMENT_SUGGESTIONS = [
  "Neck",
  "Shoulder",
  "Chest",
  "Bust",
  "Waist",
  "Hips",
  "Sleeve length",
  "Inseam",
  "Trouser length",
  "Thigh",
  "Knee",
  "Ankle",
  "Wrist",
  "Back length",
] as const;

export const MEASUREMENT_UNIT_LABELS: Record<
  (typeof MEASUREMENT_UNITS)[number],
  { name: string; abbreviation: string }
> = {
  CENTIMETRES: { name: "Centimetres", abbreviation: "cm" },
  INCHES: { name: "Inches", abbreviation: "in" },
};

export type MeasurementUnitValue = (typeof MEASUREMENT_UNITS)[number];

const withoutControls = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const withoutUnsupportedControls = (value: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

// Names are single-line: reject control characters before trimming so leading
// or trailing control whitespace cannot be silently removed, then collapse
// internal whitespace and enforce the approved length after normalization.
const measurementName = z.string()
  .refine(withoutControls, "Remove control characters.")
  .trim()
  .transform((value) => value.replace(/\s+/g, " "))
  .pipe(z.string().min(1, "Enter a measurement name.").max(MEASUREMENT_NAME_MAX, "Use 60 characters or fewer."));

// Values arrive as strings so exact decimals never pass through a binary float.
// Only plain positive decimal values with at most two places are accepted.
const measurementValue = z.string()
  .trim()
  .regex(/^\d{1,4}(?:\.\d{1,2})?$/, "Enter a positive value with up to two decimal places.")
  .refine((value) => Number(value) > 0, "Enter a value greater than zero.");

const measurementNote = z.preprocess(
  (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
  z.string().trim().min(1).max(MEASUREMENT_NOTE_MAX)
    .refine(withoutUnsupportedControls, "Remove unsupported characters.")
    .nullable(),
);

const measurementEntry = z.object({
  name: measurementName,
  value: measurementValue,
}).strict();

export const measurementCreateSchema = z.object({
  unit: z.enum(MEASUREMENT_UNITS),
  note: measurementNote,
  entries: z.array(measurementEntry).min(MEASUREMENT_ENTRIES_MIN).max(MEASUREMENT_ENTRIES_MAX),
}).strict().superRefine((value, context) => {
  const names = new Set<string>();
  for (const [index, entry] of value.entries.entries()) {
    const key = entry.name.toLowerCase();
    if (names.has(key)) {
      context.addIssue({
        code: "custom",
        path: ["entries", index, "name"],
        message: "Use each measurement name only once.",
      });
    }
    names.add(key);
  }
});

export type MeasurementFields = z.output<typeof measurementCreateSchema>;
export type MeasurementEntryProfile = { name: string; value: string };
export type MeasurementVersionProfile = {
  id: string;
  version: number;
  unit: MeasurementUnitValue;
  note: string | null;
  recordedAt: string;
  entries: MeasurementEntryProfile[];
};
