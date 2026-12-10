import Link from "next/link";
import { formatNaira, formatOrderTimestamp } from "@/modules/order/format";
import type { OrderProfile } from "@/modules/order/types";
import { MEASUREMENT_UNIT_LABELS } from "@/modules/measurement/validation";
import { formatMeasurementDate } from "@/modules/measurement/format";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

export function DraftTotal({ order }: { order: OrderProfile }) {
  if (order.pricedItemCount === 0) {
    return (
      <div className={styles.total}>
        <strong>Draft total unavailable</strong>
        <p className={workspace.muted}>
          No clothing item has a proposed price yet. Add a proposed price when one is known.
        </p>
        <p className={workspace.muted}>
          Draft amounts are proposed only. They are not approved prices, final payable amounts or
          outstanding balances.
        </p>
      </div>
    );
  }

  return (
    <div className={styles.total}>
      <strong>
        {order.draftTotalComplete ? "Complete draft total" : "Incomplete draft subtotal"}
        {": "}
        <span className={styles.totalValue}>{formatNaira(order.draftTotal ?? "0.00")}</span>
      </strong>
      <p className={workspace.muted}>
        {order.draftTotalComplete
          ? "All " + order.itemCount + " clothing items have proposed prices."
          : "Based on " + order.pricedItemCount + " of " + order.itemCount + " clothing items with proposed prices. This subtotal is not a complete total."}
      </p>
      <p className={workspace.muted}>
        Draft amounts are proposed only. They are not approved prices, final payable amounts or
        outstanding balances.
      </p>
    </div>
  );
}

export function OrderItemList({ order, timezone }: { order: OrderProfile; timezone: string }) {
  if (order.items.length === 0) {
    return <p className={workspace.status}>This draft order has no clothing items.</p>;
  }

  return (
    <ol className={styles.list}>
      {order.items.map((item, index) => (
        <li className={styles.listItem} key={item.id}>
          <h3>
            Clothing item {index + 1}: {item.description}
          </h3>
          <p className={styles.meta}>
            <span>{item.proposedPrice ? "Proposed price " + formatNaira(item.proposedPrice) : "Proposed price not set"}</span>
            <span>
              {item.proposedDeliveryDate
                ? "Proposed delivery " + item.proposedDeliveryDate
                : "Proposed delivery date not set"}
            </span>
          </p>
          <p className={styles.meta}>
            <span>
              {item.measurementVersion
                ? "Measurement version " +
                  item.measurementVersion.version +
                  " · " +
                  formatMeasurementDate(item.measurementVersion.recordedAt, timezone) +
                  " · " +
                  MEASUREMENT_UNIT_LABELS[item.measurementVersion.unit].name
                : "No measurement version selected"}
            </span>
            <span className={styles.badge}>Draft</span>
          </p>
          {item.notes && <p className={workspace.muted}>Notes: {item.notes}</p>}
          <p>
            <Link href={"/workspace/orders/" + encodeURIComponent(order.id) + "/items/" + encodeURIComponent(item.id)}>
              Open clothing item {index + 1}
            </Link>
          </p>
        </li>
      ))}
    </ol>
  );
}

export function OrderOverview({ order, timezone }: { order: OrderProfile; timezone: string }) {
  return (
    <section className={workspace.card} aria-labelledby="order-summary-heading">
      <h2 id="order-summary-heading">Draft order summary</h2>
      <dl className={workspace.details}>
        <dt>Customer</dt>
        <dd>
          <Link href={"/workspace/customers/" + encodeURIComponent(order.customer.id)}>{order.customer.fullName}</Link>
        </dd>
        <dt>Clothing items</dt>
        <dd>{order.itemCount} of 20</dd>
        <dt>Created</dt>
        <dd>{formatOrderTimestamp(order.createdAt, timezone)}</dd>
        <dt>Last updated</dt>
        <dd>{formatOrderTimestamp(order.updatedAt, timezone)}</dd>
      </dl>
      <DraftTotal order={order} />
    </section>
  );
}
