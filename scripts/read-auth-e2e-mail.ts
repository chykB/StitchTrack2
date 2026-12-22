import { createDecipheriv } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
if (!directory) {
  console.error("Usage: node scripts/read-auth-e2e-mail.ts <mailbox-directory>");
  process.exit(1);
}

let session: { key?: unknown };
try {
  session = JSON.parse(readFileSync(join(directory, ".session"), "utf8"));
} catch {
  console.error("No active interactive test mailbox was found at that path.");
  process.exit(1);
}
if (typeof session.key !== "string" || !/^[a-f0-9]{64}$/.test(session.key)) {
  console.error("The interactive test mailbox session is invalid.");
  process.exit(1);
}

type CapturedMessage = {
  to?: unknown;
  subject?: unknown;
  text?: unknown;
  html?: unknown;
};
const key = Buffer.from(session.key, "hex");
const deliveries: Array<{ mtime: number; message: CapturedMessage }> = [];

for (const name of readdirSync(directory)) {
  if (!name.endsWith(".json")) continue;
  const path = join(directory, name);
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as {
      iv?: unknown;
      tag?: unknown;
      ciphertext?: unknown;
    };
    if (
      typeof stored.iv !== "string" ||
      typeof stored.tag !== "string" ||
      typeof stored.ciphertext !== "string"
    ) {
      throw new Error();
    }
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(stored.iv, "hex"));
    decipher.setAuthTag(Buffer.from(stored.tag, "hex"));
    const message = JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(stored.ciphertext, "hex")),
        decipher.final(),
      ]).toString("utf8"),
    ) as CapturedMessage;
    deliveries.push({ mtime: statSync(path).mtimeMs, message });
  } catch {
    console.error(`Skipping unreadable synthetic message ${name}.`);
  }
}

deliveries.sort((left, right) => left.mtime - right.mtime);
if (deliveries.length === 0) {
  console.log("No synthetic messages have been captured yet.");
  process.exit(0);
}

for (const [index, { mtime, message }] of deliveries.entries()) {
  const to = Array.isArray(message.to)
    ? message.to.join(", ")
    : String(message.to ?? "");
  const subject = String(message.subject ?? "");
  const body =
    typeof message.text === "string"
      ? message.text
      : typeof message.html === "string"
        ? message.html
        : "";
  console.log(
    `\n[${index + 1}] ${new Date(mtime).toISOString()}\nTo: ${to}\nSubject: ${subject}\n\n${body}\n${"-".repeat(64)}`,
  );
}
