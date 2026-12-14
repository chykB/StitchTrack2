import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_JSON_BODY_LIMIT } from "../../src/lib/request.ts";
import { MEASUREMENT_JSON_BODY_LIMIT } from "../../src/modules/measurement/handler.ts";
import {
  ORDER_CREATE_JSON_BODY_LIMIT,
  ORDER_ITEM_JSON_BODY_LIMIT,
  ORDER_ITEM_UPDATE_JSON_BODY_LIMIT,
} from "../../src/modules/order/handler.ts";
import {
  orderCreateSchema,
  orderItemCreateSchema,
  orderItemUpdateSchema,
  ORDER_DESCRIPTION_MAX,
  ORDER_FABRIC_NOTES_MAX,
  ORDER_ITEMS_MAX,
  ORDER_NOTES_MAX,
  ORDER_STYLE_NOTES_MAX,
} from "../../src/modules/order/validation.ts";

// Prepare a request body whose every string character and object key uses the
// six-byte JSON \uXXXX escape. This is valid JSON that decodes to the same
// values, and it is the largest wire representation of a valid payload.
function maximalJson(value: unknown): string {
  if (typeof value === "string") {
    return (
      '"' +
      Array.from({ length: value.length }, (_, index) =>
        "\\u" + value.charCodeAt(index).toString(16).padStart(4, "0"),
      ).join("") +
      '"'
    );
  }
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return "[" + value.map(maximalJson).join(",") + "]";
  return (
    "{" +
    Object.entries(value as Record<string, unknown>)
      .map(([key, entry]) => maximalJson(key) + ":" + maximalJson(entry))
      .join(",") +
    "}"
  );
}

const bytes = (value: string) => Buffer.byteLength(value, "utf8");
// Three-byte characters maximize valid text length in UTF-16 units without
// exceeding the character limits, which Zod counts in UTF-16 code units.
const text = (length: number) => "測".repeat(length);

const item = () => ({
  description: text(ORDER_DESCRIPTION_MAX),
  notes: text(ORDER_NOTES_MAX),
  price: "9999999999.99",
  deliveryDate: "9999-12-31",
  measurementVersionId: "a".repeat(128),
});

const maximumCreate = {
  customerId: "a".repeat(128),
  items: Array.from({ length: ORDER_ITEMS_MAX }, item),
};
const maximumAdd = item();
const maximumUpdate = {
  ...item(),
  fabricNotes: text(ORDER_FABRIC_NOTES_MAX),
  styleNotes: text(ORDER_STYLE_NOTES_MAX),
  revision: 2147483647,
};

test("the maximum escaped order creation payload fits the 320 KiB create limit", () => {
  const normal = bytes(JSON.stringify(maximumCreate));
  const escaped = bytes(maximalJson(maximumCreate));
  assert.ok(orderCreateSchema.safeParse(JSON.parse(maximalJson(maximumCreate))).success);
  assert.ok(normal > DEFAULT_JSON_BODY_LIMIT);
  assert.ok(escaped > normal);
  assert.equal(escaped, 325_990);
  assert.equal(ORDER_CREATE_JSON_BODY_LIMIT, 320 * 1024);
  assert.ok(escaped <= ORDER_CREATE_JSON_BODY_LIMIT);
});

test("the maximum escaped single-item payloads fit their approved limits", () => {
  const addNormal = bytes(JSON.stringify(maximumAdd));
  const addEscaped = bytes(maximalJson(maximumAdd));
  const updateEscaped = bytes(maximalJson(maximumUpdate));
  assert.ok(orderItemCreateSchema.safeParse(JSON.parse(maximalJson(maximumAdd))).success);
  assert.ok(orderItemUpdateSchema.safeParse(JSON.parse(maximalJson(maximumUpdate))).success);
  assert.ok(addNormal < DEFAULT_JSON_BODY_LIMIT);
  assert.ok(addEscaped > DEFAULT_JSON_BODY_LIMIT);
  assert.equal(addEscaped, 16_255);
  assert.equal(updateEscaped, 28_455);
  assert.equal(ORDER_ITEM_JSON_BODY_LIMIT, 20 * 1024);
  assert.ok(addEscaped <= ORDER_ITEM_JSON_BODY_LIMIT);
  // Persisted items add two 1,000-character notes and need the larger 32 KiB
  // boundary; the add-item limit deliberately remains unchanged.
  assert.ok(updateEscaped > ORDER_ITEM_JSON_BODY_LIMIT);
  assert.ok(updateEscaped <= ORDER_ITEM_UPDATE_JSON_BODY_LIMIT);
});

test("existing global and measurement body limits remain unchanged", () => {
  assert.equal(DEFAULT_JSON_BODY_LIMIT, 8192);
  assert.equal(MEASUREMENT_JSON_BODY_LIMIT, 24 * 1024);
});
