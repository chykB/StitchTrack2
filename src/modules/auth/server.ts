import "server-only";
import { after } from "next/server";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { getDatabase } from "@/lib/db";
import { createAuth } from "./auth";
import { createEmailSender } from "./email";
let auth: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  return auth ??= createAuth({ database: prismaAdapter(getDatabase(), { provider: "postgresql", transaction: true }), sendEmail: createEmailSender(), schedule: (task) => after(task) });
}
