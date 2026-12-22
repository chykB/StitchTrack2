import "server-only";
import { after } from "next/server";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { getDatabase } from "@/lib/db";
import { createAuth, type TailorEnrollmentStore } from "./auth";
import { createEmailSender } from "./email";

function tailorEnrollmentStore(): TailorEnrollmentStore {
  const database = getDatabase();
  return {
    has: async (userId) => Boolean(await database.tailorEnrollment.findUnique({ where: { userId }, select: { id: true } })),
    // Idempotent repair for a registration that committed before enrollment persisted.
    ensure: async (userId) => { await database.tailorEnrollment.upsert({ where: { userId }, create: { userId }, update: {} }); },
  };
}

let auth: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  return auth ??= createAuth({
    database: prismaAdapter(getDatabase(), { provider: "postgresql", transaction: true }),
    enrollment: tailorEnrollmentStore(),
    sendEmail: createEmailSender(),
    schedule: (task) => after(task),
    clientChallenges: { database: getDatabase },
  });
}
