import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { getOrder, listMeasurementOptions, orderProfile } from "@/modules/order/service";
import { ORDER_ITEMS_MAX } from "@/modules/order/validation";
import { OrderItemList, OrderOverview } from "@/components/order/order-summary";
import { ClothingItemForm } from "@/components/order/clothing-item-form";
import workspace from "@/components/business/workspace.module.css";

export const dynamic = "force-dynamic";

export default async function OrderDetails({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, business } = await requireWorkspaceBusiness();
  const database = getDatabase();
  const order = await getOrder(database, session, id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const profile = orderProfile(order);
  const measurementOptions = await listMeasurementOptions(database, session, profile.customer.id);

  return (
    <>
      <p>
        <Link href={"/workspace/customers/" + encodeURIComponent(profile.customer.id) + "/orders"}>
          Back to orders for {profile.customer.fullName}
        </Link>
      </p>
      <h1>Draft order for {profile.customer.fullName}</h1>
      <p>
        Manage each clothing item independently. Draft values remain editable and are not approved
        order terms.
      </p>

      <OrderOverview order={profile} timezone={business.timezone} />

      <section className={workspace.card} aria-labelledby="clothing-items-heading">
        <h2 id="clothing-items-heading">Clothing items</h2>
        <OrderItemList order={profile} timezone={business.timezone} />
      </section>

      <section className={workspace.card} aria-labelledby="add-clothing-item-heading">
        <h2 id="add-clothing-item-heading">Add a clothing item</h2>
        {profile.itemCount >= ORDER_ITEMS_MAX ? (
          <p className={workspace.status}>
            This order already has the maximum of {ORDER_ITEMS_MAX} clothing items.
          </p>
        ) : (
          <>
            <p>
              {profile.itemCount} of {ORDER_ITEMS_MAX} clothing items. Add another item with its own
              description, notes, proposed price, proposed delivery date and measurement version.
            </p>
            <ClothingItemForm
              orderId={profile.id}
              measurementOptions={measurementOptions}
              timezone={business.timezone}
            />
          </>
        )}
      </section>
    </>
  );
}
