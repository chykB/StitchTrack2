import Link from "next/link";
import { notFound } from "next/navigation";
import { getDatabase } from "@/lib/db";
import { RequestError } from "@/lib/request";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { customerProfile, getCustomer } from "@/modules/customer/service";
import { listCustomerOrders } from "@/modules/order/service";
import { formatOrderTimestamp } from "@/modules/order/format";
import { DraftTotal } from "@/components/order/order-summary";
import workspace from "@/components/business/workspace.module.css";
import styles from "@/components/order/order.module.css";

export const dynamic = "force-dynamic";

export default async function CustomerOrders({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { session, business } = await requireWorkspaceBusiness();
  const database = getDatabase();
  const customer = await getCustomer(database, session, id).catch((error: unknown) => {
    if (error instanceof RequestError && error.status === 404) notFound();
    throw error;
  });
  const profile = customerProfile(customer);
  const orders = await listCustomerOrders(database, session, id);

  return (
    <>
      <p>
        <Link href={"/workspace/customers/" + encodeURIComponent(profile.id)}>Back to customer</Link>
      </p>
      <h1>Orders for {profile.fullName}</h1>
      <p>Create a draft order for this customer and manage its clothing items independently.</p>
      <p>
        <Link
          className={workspace.button}
          href={"/workspace/customers/" + encodeURIComponent(profile.id) + "/orders/new"}
        >
          Create draft order
        </Link>
      </p>

      {orders.length === 0 ? (
        <p className={workspace.status}>No orders have been created for this customer yet.</p>
      ) : (
        <ol className={styles.list}>
          {orders.map((order) => (
            <li className={styles.listItem} key={order.id}>
              <h2>
                <Link href={"/workspace/orders/" + encodeURIComponent(order.id)}>
                  Draft order created {formatOrderTimestamp(order.createdAt, business.timezone)}
                </Link>
              </h2>
              <p className={styles.meta}>
                <span>
                  {order.itemCount} clothing {order.itemCount === 1 ? "item" : "items"}
                </span>
                <span>Created {formatOrderTimestamp(order.createdAt, business.timezone)}</span>
                <span className={styles.badge}>Draft</span>
              </p>
              <DraftTotal order={order} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
