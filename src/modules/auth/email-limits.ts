import { createHmac } from "node:crypto";
import type { DBAdapter } from "better-auth/types";
// Better Auth's RateLimit table is also used for the extra per-email requirements.
// Conditional increments make the decision atomic across server instances.
export async function consumeEmailLimit(adapter: Pick<DBAdapter, "findOne" | "create" | "incrementOne">, secret: string, email: string, scope: string, window: number, max: number, now = Date.now()): Promise<boolean> {
  const key = "email:" + createHmac("sha256", secret).update(scope + ":" + email.toLowerCase()).digest("hex");
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await adapter.findOne<{ key: string; count: number; lastRequest: number }>({ model: "rateLimit", where: [{ field: "key", value: key }] });
    if (!row) {
      try {
        await adapter.create({ model: "rateLimit", data: { key, count: 1, lastRequest: now } });
        return true;
      } catch (error) {
        if (!await adapter.findOne({ model: "rateLimit", where: [{ field: "key", value: key }] })) throw error;
        continue;
      }
    }
    const expired = now - Number(row.lastRequest) >= window * 1000;
    if (!expired && row.count >= max) return false;
    const updated = await adapter.incrementOne({ model: "rateLimit", where: [
      { field: "key", value: key }, { field: "lastRequest", value: row.lastRequest }, { field: "count", value: row.count },
    ], increment: expired ? {} : { count: 1 }, set: expired ? { count: 1, lastRequest: now } : {} });
    if (updated) return true;
  }
  return false; // Contention fails closed; a later request can retry.
}
