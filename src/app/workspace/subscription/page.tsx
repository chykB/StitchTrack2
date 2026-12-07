import Link from "next/link";
import { getWorkspace } from "@/modules/business/server";
export default async function SubscriptionSetup() {
  const { business } = await getWorkspace();
  return <><h1>Subscription setup</h1>
    {business ? <p>Business: {business.name}</p> : <p><Link href="/workspace/setup">Complete your business profile</Link> before subscription checkout becomes available.</p>}
    <p>Checkout and subscription status are not available in this demonstration yet. No subscription is activated and no payment is collected on this page.</p>
    <p>You can access business setup, business settings and account settings without an active subscription. Paid business features are not enabled here.</p>
    <Link href="/workspace">Back to workspace</Link></>;
}
