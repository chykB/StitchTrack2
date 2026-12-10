import Link from "next/link";
import { getDatabase } from "@/lib/db";
import { requireWorkspaceBusiness } from "@/modules/business/server";
import { listOrders } from "@/modules/order/service";
import { formatOrderTimestamp } from "@/modules/order/format";
import { DraftTotal } from "@/components/order/order-summary";
import workspace from "@/components/business/workspace.module.css";
import styles from "@/components/order/order.module.css";

export const dynamic = "force-dynamic";

export default async function Orders() {
  const { session, business } = await requireWorkspaceBusiness();
  const orders = await listOrders(getDatabase(), session);

  return (
    <>
      <h1>Orders</h1>
      <p>Review draft orders across your customers, or open a customer to create a new draft order.</p>
      {orders.length === 0 ? (
        <p className={workspace.status}>
          No orders yet. Open a customer to create a draft order with clothing items.
        </p>
      ) : (
        <ol className={styles.list}>
          {orders.map((order) => (
            <li className={styles.listItem} key={order.id}>
              <h2>
                <Link href={"/workspace/orders/" + encodeURIComponent(order.id)}>
                  Draft order for {order.customer.fullName}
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
              <p>
                <Link href={"/workspace/customers/" + encodeURIComponent(order.customer.id) + "/orders"}>
                  All orders for {order.customer.fullName}
                </Link>
              </p>
            </li>
          ))}
        </ol>
      )}
      <p className={workspace.muted}>
        Draft orders are not approved orders. Proposed prices and delivery dates remain editable while
        drafting and are not final payable amounts.
      </p>
    </>
  );
}
