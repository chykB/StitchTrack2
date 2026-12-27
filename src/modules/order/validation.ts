import { z } from "zod";
import { isCalendarDate } from "./format.ts";

export const ORDER_ITEMS_MIN = 1;
export const ORDER_ITEMS_MAX = 20;
export const ORDER_DESCRIPTION_MAX = 500;
export const ORDER_NOTES_MAX = 2000;
export const ORDER_FABRIC_NOTES_MAX = 1000;
export const ORDER_STYLE_NOTES_MAX = 1000;
export const ORDER_PRICE_MAX = "9999999999.99";

const IDENTIFIER = /^[a-zA-Z0-9_-]{1,128}$/;
// Descriptions and notes may contain line breaks and tabs, but not other control characters.
const withoutUnsupportedControls = (value: string) =>
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

const identifier = z.string().regex(IDENTIFIER, "Check the selected record.");

// Shared with agreement readiness so stored draft values are judged by exactly
// the same limits and character rules used when the draft was created or edited.
export const clothingItemDescriptionSchema = z
  .string()
  .trim()
  .min(1)
  .max(ORDER_DESCRIPTION_MAX)
  .refine(withoutUnsupportedControls, "Remove unsupported characters.");

// Values arrive as strings so exact decimals never pass through a binary float.
// Leading zeroes are accepted but the value must be positive and finite.
export const clothingItemPriceSchema = z
  .string()
  .trim()
  .regex(/^(?!0+(?:\.0{1,2})?$)\d{1,10}(?:\.\d{1,2})?$/, "Enter a positive naira amount with up to two decimal places.");

export const clothingItemDeliveryDateSchema = z
  .string()
  .trim()
  .refine(isCalendarDate, "Enter a real calendar date.");

export const clothingItemRevisionSchema = z.number().int().min(0).max(2147483647);

const trimmedOptionalText = (max: number) =>
  z.string().trim().min(1).max(max).refine(withoutUnsupportedControls, "Remove unsupported characters.");

// Shared with agreement submission so stored draft notes are checked by exactly
// the same limits and character rules used when the draft was edited.
export const clothingItemNotesSchema = trimmedOptionalText(ORDER_NOTES_MAX).nullable();
export const clothingItemFabricNotesSchema = trimmedOptionalText(ORDER_FABRIC_NOTES_MAX).nullable();
export const clothingItemStyleNotesSchema = trimmedOptionalText(ORDER_STYLE_NOTES_MAX).nullable();

const createOptionalText = (max: number) =>
  z.preprocess(
    (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
    trimmedOptionalText(max).nullable(),
  );

const updateOptionalText = (max: number) =>
  z.preprocess(
    (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
    trimmedOptionalText(max).nullable().optional(),
  );

const createOptionalPrice = z.preprocess(
  (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
  clothingItemPriceSchema.nullable(),
);

const updateOptionalPrice = z.preprocess(
  (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
  clothingItemPriceSchema.nullable().optional(),
);

const createOptionalCalendarDate = z.preprocess(
  (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
  clothingItemDeliveryDateSchema.nullable(),
);

const updateOptionalCalendarDate = z.preprocess(
  (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
  clothingItemDeliveryDateSchema.nullable().optional(),
);

const createOptionalIdentifier = z.preprocess(
  (value) => value === undefined || (typeof value === "string" && value.trim() === "") ? null : value,
  identifier.nullable(),
);

const updateOptionalIdentifier = z.preprocess(
  (value) => value === undefined ? undefined : value === null || (typeof value === "string" && value.trim() === "") ? null : value,
  identifier.nullable().optional(),
);

const itemCreateFields = {
  description: clothingItemDescriptionSchema,
  notes: createOptionalText(ORDER_NOTES_MAX),
  price: createOptionalPrice,
  deliveryDate: createOptionalCalendarDate,
  measurementVersionId: createOptionalIdentifier,
};

export const orderItemCreateSchema = z.object(itemCreateFields).strict();

export const orderCreateSchema = z.object({
  customerId: identifier,
  items: z.array(orderItemCreateSchema).min(ORDER_ITEMS_MIN).max(ORDER_ITEMS_MAX),
}).strict();

const itemUpdateFields = {
  description: clothingItemDescriptionSchema.optional(),
  notes: updateOptionalText(ORDER_NOTES_MAX),
  fabricNotes: updateOptionalText(ORDER_FABRIC_NOTES_MAX),
  styleNotes: updateOptionalText(ORDER_STYLE_NOTES_MAX),
  price: updateOptionalPrice,
  deliveryDate: updateOptionalCalendarDate,
  measurementVersionId: updateOptionalIdentifier,
  revision: clothingItemRevisionSchema,
};

export const orderItemUpdateSchema = z.object(itemUpdateFields).strict().superRefine((value, context) => {
  const editable = ["description", "notes", "fabricNotes", "styleNotes", "price", "deliveryDate", "measurementVersionId"];
  if (!editable.some((field) => value[field as keyof typeof value] !== undefined)) {
    context.addIssue({ code: "custom", path: [], message: "Supply at least one clothing item field to update." });
  }
});

export type OrderItemInput = z.output<typeof orderItemCreateSchema>;
export type OrderCreateInput = z.output<typeof orderCreateSchema>;
export type OrderItemUpdateInput = z.output<typeof orderItemUpdateSchema>;
