// The invitation token travels only in the browser URL fragment so it is never
// sent to a server, logged in a request line, or placed in a query string. This
// parser is intentionally pure and returns only a validated token or a coarse
// error kind; callers must keep the token in memory and must not persist it.
const INVITATION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type InvitationFragment =
  | { token: string }
  | { error: "missing" | "invalid" };

export function parseInvitationFragment(hash: string | null | undefined): InvitationFragment {
  if (!hash) return { error: "missing" };
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return { error: "missing" };

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return { error: "invalid" };
  }

  const token = params.get("token");
  if (!token) return { error: "missing" };
  if (!INVITATION_TOKEN.test(token)) return { error: "invalid" };
  return { token };
}
