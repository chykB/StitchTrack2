import {
  Prisma,
  type ClothingItem,
  type MeasurementEntry,
  type MeasurementVersion,
  type PrismaClient,
} from "../../generated/prisma/client.ts";
import { RequestError } from "../../lib/request.ts";
import type { VerifiedSessionInput } from "../auth/identity.ts";
import { requireCustomer, requireOwnedBusiness } from "../customer/authorization.ts";
import { requireOrder, requireOrderItem } from "./authorization.ts";
import { formatCalendarDate, parseCalendarDate } from "./format.ts";
import type {
  ClothingItemDetailProfile,
  ClothingItemProfile,
  MeasurementOption,
  OrderProfile,
} from "./types.ts";
import {
  orderCreateSchema,
  orderItemCreateSchema,
  orderItemUpdateSchema,
  ORDER_ITEMS_MAX,
} from "./validation.ts";

type Database = Pick<
  PrismaClient,
  "business" | "customer" | "measurementVersion" | "order" | "clothingItem" | "$transaction"
>;

type OrderWithRelations = Prisma.OrderGetPayload<{
  include: { customer: true; items: { include: { measurementVersion: true } } };
}>;

type ItemWithMeasurement = ClothingItem & { measurementVersion: MeasurementVersion | null };
type ItemDetail = ClothingItem & {
  measurementVersion: (MeasurementVersion & { entries: MeasurementEntry[] }) | null;
};

const ITEM_INCLUDE = { measurementVersion: true } as const;
const ITEM_ORDER = [{ createdAt: "asc" as const }, { id: "asc" as const }];
const ORDER_INCLUDE = {
  customer: true,
  items: { include: ITEM_INCLUDE, orderBy: ITEM_ORDER },
} as const;
const ITEM_DETAIL_INCLUDE = {
  measurementVersion: { include: { entries: { orderBy: { position: "asc" as const } } } },
} as const;

function hasCode(error: unknown, code: string) {
  return error !== null && typeof error === "object" && "code" in error && error.code === code;
}

function createFields(input: unknown) {
  const result = orderCreateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(400, "Check the customer, clothing descriptions, notes, prices, delivery dates and measurement versions. Only these order fields are accepted.");
  }
  return result.data;
}

function itemCreateFields(input: unknown) {
  const result = orderItemCreateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(400, "Check the clothing description, notes, price, delivery date and measurement version. Only these clothing item fields are accepted.");
  }
  return result.data;
}

function itemUpdateFields(input: unknown) {
  const result = orderItemUpdateSchema.safeParse(input);
  if (!result.success) {
    throw new RequestError(400, "Check the clothing item fields to update, including the current revision.");
  }
  return result.data;
}

async function requireMeasurementIds(
  database: Pick<PrismaClient, "measurementVersion">,
  businessId: string,
  customerId: string,
  ids: Array<string | null | undefined>,
) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!unique.length) return;
  const found = await database.measurementVersion.findMany({
    where: { id: { in: unique }, customerId, businessId },
    select: { id: true },
  });
  if (found.length !== unique.length) {
    throw new RequestError(400, "Choose a measurement version saved for this customer.");
  }
}

function measurementProfile(
  version: Pick<MeasurementVersion, "id" | "version" | "unit" | "recordedAt">,
): MeasurementOption {
  return {
    id: version.id,
    version: version.version,
    unit: version.unit,
    recordedAt: version.recordedAt.toISOString(),
  };
}

export function clothingItemProfile(item: ItemWithMeasurement): ClothingItemProfile {
  return {
    id: item.id,
    description: item.description,
    notes: item.notes,
    fabricNotes: item.fabricNotes,
    styleNotes: item.styleNotes,
    proposedPrice: item.price !== null ? item.price.toFixed(2) : null,
    proposedDeliveryDate: item.deliveryDate ? formatCalendarDate(item.deliveryDate) : null,
    measurementVersion: item.measurementVersion ? measurementProfile(item.measurementVersion) : null,
    revision: item.revision,
    draft: true as const,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function clothingItemDetailProfile(item: ItemDetail): ClothingItemDetailProfile {
  return {
    ...clothingItemProfile(item),
    measurementEntries: item.measurementVersion?.entries.map((entry) => ({
      name: entry.name,
      value: entry.value.toFixed(2),
    })) ?? [],
  };
}

export function orderProfile(order: OrderWithRelations): OrderProfile {
  const priced = order.items.filter((item) => item.price !== null);
  const total = priced.reduce((sum, item) => sum.add(item.price!), new Prisma.Decimal(0));
  return {
    id: order.id,
    customer: { id: order.customer.id, fullName: order.customer.fullName },
    items: order.items.map(clothingItemProfile),
    itemCount: order.items.length,
    pricedItemCount: priced.length,
    draftTotal: priced.length ? total.toFixed(2) : null,
    draftTotalComplete: priced.length === order.items.length,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

export async function listOrders(database: Database, session: VerifiedSessionInput) {
  const business = await requireOwnedBusiness(database, session);
  const orders = await database.order.findMany({
    where: { businessId: business.id },
    orderBy: { createdAt: "desc" },
    include: ORDER_INCLUDE,
  });
  return orders.map(orderProfile);
}

export async function listCustomerOrders(database: Database, session: VerifiedSessionInput, customerId: string) {
  const { business, customer } = await requireCustomer(database, session, customerId);
  const orders = await database.order.findMany({
    where: { businessId: business.id, customerId: customer.id },
    orderBy: { createdAt: "desc" },
    include: ORDER_INCLUDE,
  });
  return orders.map(orderProfile);
}

export async function getOrder(database: Database, session: VerifiedSessionInput, orderId: string) {
  const { business, order } = await requireOrder(database, session, orderId);
  return database.order.findFirstOrThrow({
    where: { id: order.id, businessId: business.id },
    include: ORDER_INCLUDE,
  });
}

export async function getOrderItem(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
) {
  const { order, item } = await requireOrderItem(database, session, orderId, itemId);
  return database.clothingItem.findFirstOrThrow({
    where: { id: item.id, orderId: order.id },
    include: ITEM_DETAIL_INCLUDE,
  });
}

export async function listMeasurementOptions(
  database: Database,
  session: VerifiedSessionInput,
  customerId: string,
): Promise<MeasurementOption[]> {
  const { business, customer } = await requireCustomer(database, session, customerId);
  const versions = await database.measurementVersion.findMany({
    where: { businessId: business.id, customerId: customer.id },
    orderBy: { version: "desc" },
    select: { id: true, version: true, unit: true, recordedAt: true },
  });
  return versions.map(measurementProfile);
}

export async function createOrder(database: Database, session: VerifiedSessionInput, input: unknown) {
  const data = createFields(input);
  const { business, customer } = await requireCustomer(database, session, data.customerId);
  await requireMeasurementIds(
    database,
    business.id,
    customer.id,
    data.items.map((item) => item.measurementVersionId),
  );

  return database.$transaction(async (tx) => {
    const order = await tx.order.create({
      data: { businessId: business.id, customerId: customer.id },
    });
    await tx.clothingItem.createMany({
      data: data.items.map((item) => ({
        orderId: order.id,
        customerId: customer.id,
        description: item.description,
        notes: item.notes,
        price: item.price,
        deliveryDate: item.deliveryDate ? parseCalendarDate(item.deliveryDate) : null,
        measurementVersionId: item.measurementVersionId,
      })),
    });
    return tx.order.findFirstOrThrow({
      where: { id: order.id, businessId: business.id },
      include: ORDER_INCLUDE,
    });
  });
}

export async function addClothingItem(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  input: unknown,
) {
  const data = itemCreateFields(input);
  const { business, order } = await requireOrder(database, session, orderId);
  await requireMeasurementIds(database, business.id, order.customerId, [data.measurementVersionId]);

  return database.$transaction(async (tx) => {
    // Lock the parent order before counting so simultaneous additions cannot
    // both pass the 20-item limit.
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${order.id} AND "businessId" = ${business.id} FOR UPDATE`;
    const count = await tx.clothingItem.count({ where: { orderId: order.id } });
    if (count >= ORDER_ITEMS_MAX) {
      throw new RequestError(409, "This order already has the maximum of 20 clothing items.");
    }
    await tx.clothingItem.create({
      data: {
        orderId: order.id,
        customerId: order.customerId,
        description: data.description,
        notes: data.notes,
        price: data.price,
        deliveryDate: data.deliveryDate ? parseCalendarDate(data.deliveryDate) : null,
        measurementVersionId: data.measurementVersionId,
      },
    });
    return tx.order.findFirstOrThrow({
      where: { id: order.id, businessId: business.id },
      include: ORDER_INCLUDE,
    });
  });
}

export async function updateClothingItem(
  database: Database,
  session: VerifiedSessionInput,
  orderId: string,
  itemId: string,
  input: unknown,
) {
  const data = itemUpdateFields(input);
  const { business, order, item } = await requireOrderItem(database, session, orderId, itemId);
  if (item.revision >= 2147483647) {
    // PostgreSQL INTEGER cannot represent the next revision. Reject the update
    // before it reaches the database so the record stays unchanged.
    throw new RequestError(409, "This clothing item cannot be edited further because it reached its revision limit. Create a new clothing item instead.");
  }
  if (data.measurementVersionId !== undefined) {
    await requireMeasurementIds(database, business.id, order.customerId, [data.measurementVersionId]);
  }

  const changes: Prisma.ClothingItemUncheckedUpdateManyInput = {
    revision: { increment: 1 },
  };
  if (data.description !== undefined) changes.description = data.description;
  if (data.notes !== undefined) changes.notes = data.notes;
  if (data.fabricNotes !== undefined) changes.fabricNotes = data.fabricNotes;
  if (data.styleNotes !== undefined) changes.styleNotes = data.styleNotes;
  if (data.price !== undefined) changes.price = data.price;
  if (data.deliveryDate !== undefined) {
    changes.deliveryDate = data.deliveryDate ? parseCalendarDate(data.deliveryDate) : null;
  }
  if (data.measurementVersionId !== undefined) changes.measurementVersionId = data.measurementVersionId;

  try {
    const result = await database.clothingItem.updateMany({
      where: { id: item.id, orderId: order.id, revision: data.revision },
      data: changes,
    });
    if (result.count === 0) {
      const current = await database.clothingItem.findFirst({
        where: { id: item.id, orderId: order.id },
        select: { id: true },
      });
      if (!current) throw new RequestError(404, "Clothing item not found.");
      throw new RequestError(409, "This clothing item changed while you were editing. Reload and try again.");
    }
    return database.clothingItem.findFirstOrThrow({
      where: { id: item.id, orderId: order.id },
      include: ITEM_INCLUDE,
    });
  } catch (error) {
    if (hasCode(error, "P2025")) throw new RequestError(404, "Clothing item not found.");
    throw error;
  }
}
