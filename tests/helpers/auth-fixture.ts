import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, type ClientChallengeAuthConfig, type TailorEnrollmentStore } from "../../src/modules/auth/auth.ts";
import { handleAuthRequest } from "../../src/modules/auth/handler.ts";
import type { AuthEmail, SendEmail } from "../../src/modules/auth/email.ts";
export const TEST_PASSWORD = "Synthetic-only-password-123";
export const TEST_ORIGIN = "http://localhost:3000";
export function memoryEnrollmentStore() {
  const enrollments = new Set<string>();
  const store: TailorEnrollmentStore = {
    has: async (userId) => enrollments.has(userId),
    ensure: async (userId) => { enrollments.add(userId); },
  };
  return { enrollments, store };
}
export function authFixture(options: {
  enrollment?: TailorEnrollmentStore;
  clientChallenges?: ClientChallengeAuthConfig;
  sendEmail?: SendEmail;
  records?: Record<string, Record<string, unknown>[]>;
} = {}) {
  const records: Record<string, Record<string, unknown>[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    rateLimit: [],
    ...options.records,
  };
  const messages: AuthEmail[] = [];
  const tasks: (() => Promise<void>)[] = [];
  const local = memoryEnrollmentStore();
  const enrollment = options.enrollment ?? local.store;
  const sendEmail: SendEmail = options.sendEmail ?? (async message => { messages.push(message); });
  const auth = createAuth({ database: memoryAdapter(records), enrollment, env: { BETTER_AUTH_SECRET: "synthetic-test-secret-at-least-32-characters", BETTER_AUTH_URL: TEST_ORIGIN },
    sendEmail, schedule: task => { tasks.push(task); },
    ...(options.clientChallenges ? { clientChallenges: options.clientChallenges } : {}) });
  const post = async (path: string, body: unknown, cookie = "", extraHeaders: Record<string, string> = {}) => {
    const result = await handleAuthRequest(new Request(TEST_ORIGIN + "/api/auth/" + path, { method: "POST", headers: { origin: TEST_ORIGIN, "content-type": "application/json", cookie, ...extraHeaders }, body: JSON.stringify(body) }), () => auth, TEST_ORIGIN);
    for (const task of tasks.splice(0)) await task();
    return result;
  };
  const register = (email = "tailor@example.invalid") => post("sign-up/email", { name: "Synthetic Tailor", email, password: TEST_PASSWORD, termsAccepted: true });
  const code = () => messages.at(-1)!.text.match(/\b(\d{6})\b/)![1];
  const verify = (email = "tailor@example.invalid") => post("email-otp/verify-email", { email, otp: code() });
  const login = (email = "tailor@example.invalid", password = TEST_PASSWORD) => post("sign-in/email", { email, password });
  const session = (cookie: string) => auth.api.getSession({ headers: new Headers({ cookie }) });
  return { auth, records, messages, tasks, enrollments: local.enrollments, enrollment, post, register, code, verify, login, session };
}
export function cookies(response: Response) { return response.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; "); }
