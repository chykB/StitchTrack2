"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { type AuthView, TERMS_VERSION, PASSWORD_MIN, PASSWORD_MAX } from "@/modules/auth/policy";
import { useHydrated } from "@/lib/use-hydrated";
import styles from "./auth.module.css";

async function request(path: string, body: Record<string, unknown>) {
  try {
    const response = await fetch("/api/auth/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (response.ok) return;
    if (response.status === 429) throw new Error("Too many requests. Please wait before trying again.");
    if (response.status >= 500) throw new Error("This service is temporarily unavailable. Please try again later.");
    if (response.status === 403) {
      let message = "Sign out before signing in with a different account or capability.";
      try {
        const payload = (await response.json()) as { error?: unknown };
        if (typeof payload?.error === "string") message = payload.error;
      } catch {
        // Keep the fallback session-switch message for an unreadable body.
      }
      throw new Error(message);
    }
    const messages: Record<string, string> = {
      "sign-in/email": "Unable to sign in. Check your email and password, and verify your email if you have not done so.",
      "email-otp/verify-email": "The code is invalid, expired, or has no attempts left. Request a new code.",
      "reset-password": "This reset link is invalid or expired. Request a new link.",
    };
    throw new Error(messages[path] || "We could not complete that request. Check your details and try again.");
  } catch (error) {
    if (error instanceof TypeError) throw new Error("Connection interrupted. Please try again.");
    throw error;
  }
}
function Field({ name, label, type = "text", autoComplete, ...props }: { name: string; label: string; type?: string; autoComplete?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "name">) {
  return <label className={styles.field}>{label}<input name={name} type={type} autoComplete={autoComplete} required {...props} /></label>;
}
function Password({ label = "Password", name = "password", current = false }: { label?: string; name?: string; current?: boolean }) {
  return <Field name={name} label={label} type="password" autoComplete={current ? "current-password" : "new-password"} minLength={current ? undefined : PASSWORD_MIN} maxLength={PASSWORD_MAX} />;
}
function Email() { return <Field name="email" label="Email address" type="email" autoComplete="email" maxLength={254} />; }
function ActionForm({ children, action, label }: { children: ReactNode; action: (data: FormData) => Promise<string | void>; label: string }) {
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!ready || busy) return;
    setBusy(true); setMessage(""); setFailed(false);
    try { setMessage(await action(new FormData(event.currentTarget)) || ""); }
    catch (error) { setFailed(true); setMessage(error instanceof Error ? error.message : "Please try again later."); }
    finally { setBusy(false); }
  }
  return <form method="post" className={styles.form} onSubmit={submit} aria-busy={busy || !ready}>
    {children}<button className={styles.button} disabled={!ready || busy}>{busy ? "Please wait..." : label}</button>
    {message && <p role={failed ? "alert" : "status"} className={styles.status + (failed ? " " + styles.error : "")}>{message}</p>}
  </form>;
}
export function SessionSwitchView({ email, capability }: { email: string | null; capability: string | null }) {
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const account = capability === "TAILOR" ? "a tailor account" : capability === "CLIENT" ? "a client account" : "another account";

  async function signOut() {
    if (!ready || busy) return;
    setBusy(true); setFailed(false); setMessage("");
    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) throw new Error("Sign out could not be completed. Please try again.");
      // A hard navigation clears cached protected content as well as the session cookie.
      window.location.replace("/auth/login");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Sign out could not be completed. Please try again.");
      setBusy(false);
    }
  }

  return <><p className={styles.eyebrow}>Account session</p><h1>Sign out to continue.</h1>
    <p>{email ? "You are signed in as " + email : "You are already signed in"} with {account}. Sign out before signing in with another account or capability. StitchTrack never replaces an active session silently.</p>
    <p className={styles.muted}>Signing out ends this session on this device.</p>
    <div className={styles.form}>
      <button type="button" className={styles.button} onClick={signOut} disabled={!ready || busy}>{busy ? "Signing out..." : "Sign out"}</button>
      {message && <p role={failed ? "alert" : "status"} className={styles.status + (failed ? " " + styles.error : "")}>{message}</p>}
    </div>
    {capability === "CLIENT" ? <p><Link href="/client">Go to your client portal</Link></p>
      : capability === "TAILOR" ? <p><Link href="/workspace">Go to your tailor workspace</Link></p> : null}
    <p className={styles.muted}>Are you a client? <Link href="/client/login">Sign in to your client portal</Link>.</p></>;
}
export function LoginView() {
  const router = useRouter();
  return <><p className={styles.eyebrow}>Welcome back</p><h1>Good to see you.</h1><p>Sign in to your StitchTrack account.</p>
    <ActionForm label="Sign in" action={async (data) => { await request("sign-in/email", { email: data.get("email"), password: data.get("password") }); router.push("/workspace"); router.refresh(); }}><Email /><Password current /></ActionForm>
    <div className={styles.row}><Link href="/auth/forgot-password">Forgot password?</Link><Link href="/auth/verify-email">Verify email</Link></div>
    <p className={styles.muted}>New here? <Link href="/auth/signup">Create an account</Link></p>
    <p className={styles.muted}>Are you a client? <Link href="/client/login">Sign in to your client portal</Link>.</p></>;
}
export function SignupView() {
  const router = useRouter();
  return <><p className={styles.eyebrow}>A thoughtful beginning</p><h1>Create your account.</h1><p>For this portfolio demonstration, use synthetic profile details and an email inbox you control.</p>
    <ActionForm label="Create account" action={async (data) => { await request("sign-up/email", { name: data.get("name"), email: data.get("email"), password: data.get("password"), termsAccepted: data.get("terms") === "on" }); router.push("/auth/verify-email"); }}>
      <Field name="name" label="Your name" autoComplete="name" maxLength={100} /><Email /><Password />
      <p className={styles.muted}>Use between {PASSWORD_MIN} and {PASSWORD_MAX} characters.</p>
      <label className={styles.checkbox}><input type="checkbox" name="terms" required /><span>I accept the <Link href="/auth/terms">demonstration Platform Terms</Link> and have read the <Link href="/auth/privacy">Privacy Notice</Link>.</span></label>
    </ActionForm><p>Already registered? <Link href="/auth/login">Sign in</Link></p></>;
}
export function VerifyView() {
  return <><h1>Check your inbox.</h1><p>If registration was eligible, a six-digit code is on its way. Enter your email and code below. Codes expire after five minutes and three incorrect attempts.</p>
    <ActionForm label="Verify email" action={async (data) => { await request("email-otp/verify-email", { email: data.get("email"), otp: data.get("otp") }); return "Email verified. You can now sign in."; }}><Email /><Field name="otp" label="Six-digit code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} /></ActionForm>
    <ActionForm label="Send a new code" action={async (data) => { await request("email-otp/send-verification-otp", { email: data.get("email"), type: "email-verification" }); return "If your account needs verification, a code has been sent. Wait at least 60 seconds before requesting another."; }}><Email /></ActionForm>
    <Link href="/auth/login">Back to sign in</Link></>;
}
export function ForgotView() {
  return <><h1>A fresh start.</h1><p>Enter your verified account email to request a password reset link.</p>
    <ActionForm label="Send reset link" action={async (data) => { await request("request-password-reset", { email: data.get("email") }); return "If this is an eligible verified account, a reset link has been sent. Check your inbox and spam folder."; }}><Email /></ActionForm><Link href="/auth/login">Back to sign in</Link></>;
}
export function ResetView() {
  const [token, setToken] = useState("");
  const [complete, setComplete] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const value = params.get("token");
    // The fragment is browser-only; capture it once after hydration, then remove it.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (value) setToken(value);
    if (window.location.hash || window.location.search) window.history.replaceState(window.history.state, "", "/auth/reset-password");
  }, []);
  return <><h1>Choose a new password.</h1><p>Resetting your password signs out all existing sessions.</p>
    {complete ? <p role="status">Password updated. Sign in with your new password.</p> : token ? <ActionForm label="Reset password" action={async (data) => {
      if (data.get("password") !== data.get("confirm")) throw new Error("Passwords do not match.");
      await request("reset-password", { token, newPassword: data.get("password") }); setToken(""); setComplete(true); return "Password updated. Sign in with your new password.";
    }}><Password label="New password" /><Password name="confirm" label="Confirm new password" /></ActionForm> : <p role="status">Open the reset link from your email. If you have already reset your password, you can sign in.</p>}
    <div className={styles.row}><Link href="/auth/forgot-password">Request another link</Link><Link href="/auth/login">Sign in</Link></div></>;
}
export function PolicyView({ privacy }: { privacy: boolean }) {
  return <><p className={styles.eyebrow}>Demonstration document</p><h1>{privacy ? "Privacy Notice" : "Platform Terms"}</h1><p className={styles.muted}>Version {TERMS_VERSION}. Simulated policies for a personal, non-commercial portfolio demonstration. These are not approved commercial launch policies.</p>
    {privacy ? <><h2>Information used</h2><p>The demonstration stores your account name, email, password hash, verification status, Terms acceptance, and session information. Temporary verification and recovery records and security rate limits help protect access.</p><h2>Email and hosting</h2><p>Verification and recovery messages are delivered using Gmail SMTP. The application is hosted on Vercel and its staging database on Neon. Passwords are hashed; verification codes are protected at rest and are not logged.</p><h2>Your choices</h2><p>Use synthetic profile information and an inbox you control. You can update your account name, reset your password, and sign out. Do not upload real customer or sensitive business data. A commercial privacy, retention, and deletion process has not been approved for this demonstration.</p></> : <><h2>Purpose and eligibility</h2><p>StitchTrack is a portfolio demonstration, not a commercial tailoring service. Use only synthetic business and customer data and an email inbox you are authorized to use.</p><h2>Responsible use</h2><p>Keep your password private. Do not access another person&apos;s account, attempt to bypass security controls, or use the demonstration for real payments or commercial commitments.</p><h2>Availability and development</h2><p>Features are under development. This demonstration does not promise business continuity, data retention, or suitability for real business operations. Registration records the version of these Terms and the time you accepted them.</p></>}
    <Link href="/auth/signup">Back to registration</Link></>;
}
export function AccountControls({ name }: { name: string }) {
  const router = useRouter();
  return <><ActionForm label="Save name" action={async (data) => { await request("update-user", { name: data.get("name") }); router.refresh(); return "Name updated."; }}><Field name="name" label="Account name" defaultValue={name} maxLength={100} autoComplete="name" /></ActionForm>
    <p><Link href="/auth/forgot-password">Reset your password</Link></p>
    <ActionForm label="Sign out" action={async () => { await request("sign-out", {}); router.push("/auth/login"); router.refresh(); }}><p className={styles.muted}>Sign out of this session.</p></ActionForm></>;
}
export function AuthViewContent({ view }: { view: AuthView }) {
  switch (view) {
    case "login": return <LoginView />;
    case "signup": return <SignupView />;
    case "verify-email": return <VerifyView />;
    case "forgot-password": return <ForgotView />;
    case "reset-password": return <ResetView />;
    case "terms": return <PolicyView privacy={false} />;
    case "privacy": return <PolicyView privacy />;
  }
}
