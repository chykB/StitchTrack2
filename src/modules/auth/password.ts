import { hash, verify } from "@node-rs/argon2";
export const ARGON2_OPTIONS = {
  algorithm: 2, version: 1, // Argon2id, version 1.3 (the package exports const enums).
  memoryCost: 65_536, timeCost: 3, parallelism: 1, outputLen: 32,
} as const;
export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}
export async function verifyPassword(input: { password: string; hash: string }): Promise<boolean> {
  try { return await verify(input.hash, input.password); } catch { return false; }
}
