export function getAuthConfig(env: Record<string, string | undefined> = process.env) {
  const secret = env.BETTER_AUTH_SECRET;
  const raw = env.BETTER_AUTH_URL;
  if (!secret || secret.length < 32 || !raw) throw new Error("Authentication configuration is incomplete.");
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("Authentication origin is invalid."); }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      (env.VERCEL === "1" ? url.protocol !== "https:" :
        !(url.protocol === "https:" || url.origin === "http://localhost:3000"))) {
    throw new Error("Authentication requires an HTTPS origin or local HTTP on localhost:3000.");
  }
  return { secret, baseURL: url.origin, hosted: env.VERCEL === "1" };
}
