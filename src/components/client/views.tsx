"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import { parseInvitationFragment } from "@/modules/client-auth/invite-link";
import { ClientTermsDocument, type ClientTermsContent } from "./terms";
import styles from "./client.module.css";

class ApiError extends Error {
  readonly status: number;
  readonly retryAfter: number | null;

  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function retryAfterSeconds(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.min(600, Math.max(1, Math.ceil(seconds)));
}

async function postJson(
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Connection interrupted. Please try again.");
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (response.ok) {
    return payload && typeof payload === "object"
      ? (payload as Record<string, unknown>)
      : {};
  }

  const message =
    payload &&
    typeof payload === "object" &&
    typeof (payload as { error?: unknown }).error === "string"
      ? (payload as { error: string }).error
      : "";
  if (response.status === 429) {
    throw new ApiError(
      429,
      message || "Too many requests. Please wait before trying again.",
      retryAfterSeconds(response.headers.get("Retry-After")),
    );
  }
  if (response.status === 403) {
    throw new ApiError(
      403,
      message || "Sign out before continuing with a different account.",
    );
  }
  if (response.status >= 500) {
    throw new ApiError(
      response.status,
      "This service is temporarily unavailable. Please try again later.",
    );
  }
  throw new ApiError(
    response.status,
    message || "We could not complete that request. Please try again.",
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : value;
}

function StatusMessage({ message, failed }: { message: string; failed: boolean }) {
  if (!message) return null;
  return (
    <p
      role={failed ? "alert" : "status"}
      className={styles.status + (failed ? " " + styles.error : "")}
    >
      {message}
    </p>
  );
}

function useRevalidateOnVisible() {
  const router = useRouter();
  useEffect(() => {
    function revalidate() {
      router.refresh();
    }
    function onVisibility() {
      if (document.visibilityState === "visible") revalidate();
    }
    function onPageShow(event: PageTransitionEvent) {
      // A protected page restored from the back/forward cache must not show
      // stale client information after logout, revocation or access denial.
      if (event.persisted) revalidate();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [router]);
}

function useCooldown() {
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(
      () => setCooldown((value) => Math.max(0, value - 1)),
      1000,
    );
    return () => window.clearTimeout(timer);
  }, [cooldown]);
  return [cooldown, setCooldown] as const;
}

export function ClientSignOut({
  next = "/client/login",
  label = "Sign out",
}: {
  next?: string;
  label?: string;
}) {
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");

  async function signOut() {
    if (!ready || busy) return;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) {
        throw new Error("Sign out could not be completed. Please try again.");
      }
      // A hard navigation clears cached protected content, the server session
      // cookie and the protected page's history entry.
      window.location.replace(next);
    } catch (error) {
      setFailed(true);
      setMessage(errorMessage(error, "Sign out could not be completed. Please try again."));
      setBusy(false);
    }
  }

  return (
    <div className={styles.actions}>
      <button
        type="button"
        className={styles.secondaryButton}
        onClick={signOut}
        disabled={!ready || busy}
      >
        {busy ? "Signing out..." : label}
      </button>
      <StatusMessage message={message} failed={failed} />
    </div>
  );
}

export function ClientSessionConflict({
  email,
  capability,
  mode,
}: {
  email: string | null;
  capability: string | null;
  mode: "login" | "invite" | "portal";
}) {
  useEffect(() => {
    if (mode !== "invite") return;
    // An invitation fragment must not linger in the URL or history while a
    // signed-in visitor is asked to sign out before reopening the email link.
    if (window.location.hash || window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, [mode]);
  const account =
    capability === "TAILOR"
      ? "a tailor account"
      : capability === "CLIENT"
        ? "a client account"
        : "another account";
  const explanation =
    mode === "invite"
      ? "Sign out before opening a client invitation. For your security, the invitation link is not stored after sign out; reopen the link from your email afterward."
      : mode === "login"
        ? "Sign out before signing in as a client. StitchTrack never replaces an active session silently."
        : "This client area is only available to client sessions. Sign out before continuing.";

  return (
    <section className={styles.card} aria-labelledby="client-conflict-heading">
      <h1 id="client-conflict-heading">Sign out to continue</h1>
      <p>
        {email ? "You are signed in as " + email : "You are already signed in"} with{" "}
        {account}. {explanation}
      </p>
      <p className={styles.muted}>Signing out ends this session on this device.</p>
      <ClientSignOut next={mode === "invite" ? "/client/invite" : "/client/login"} />
      {capability === "CLIENT" ? (
        <p>
          <Link href="/client">Return to your client portal</Link>
        </p>
      ) : capability === "TAILOR" ? (
        <p>
          <Link href="/workspace">Go to your tailor workspace</Link>
        </p>
      ) : null}
    </section>
  );
}

export function ClientNoAccess() {
  return (
    <section className={styles.card} aria-labelledby="client-no-access-heading">
      <h1 id="client-no-access-heading">No client access</h1>
      <p>
        Your account does not currently have an active client relationship. Ask
        the business to send you a new invitation, then open the invitation link
        from your email.
      </p>
      <p className={styles.muted}>
        Access is granted only after you verify the invitation email and accept
        the current client terms.
      </p>
      <div className={styles.actions}>
        <Link className={styles.button} href="/client/login">
          Client sign in
        </Link>
      </div>
      <ClientSignOut />
    </section>
  );
}

export function ClientPortalUnavailable() {
  return (
    <section className={styles.card} aria-labelledby="client-unavailable-heading">
      <h1 id="client-unavailable-heading">Client area unavailable</h1>
      <p>
        The client area is temporarily unavailable. Please try again in a
        moment.
      </p>
      <ClientSignOut />
    </section>
  );
}

export function ClientTermsGate({ terms }: { terms: ClientTermsContent }) {
  const router = useRouter();
  const ready = useHydrated();
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    if (!accepted) {
      setFailed(true);
      setMessage("Accept the current client terms to continue.");
      return;
    }
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const data = await postJson("/api/client/terms", {
        termsVersion: terms.version,
        termsAccepted: true,
      });
      if (data.termsVersion !== terms.version) {
        throw new ApiError(
          0,
          "Terms acceptance could not be confirmed. Please try again.",
        );
      }
      setMessage("Terms accepted. Loading your client relationships...");
      window.location.replace("/client");
    } catch (error) {
      setFailed(true);
      setMessage(errorMessage(error, "Terms acceptance could not be completed. Please try again."));
      // Revoked access or a changed session requires fresh server-side state.
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        router.refresh();
      }
      setBusy(false);
    }
  }

  return (
    <>
      <p className={styles.eyebrow}>Client portal</p>
      <h1>Review the client terms</h1>
      <p>
        Accept the current demonstration client terms to view your authorized
        client relationships. Your acceptance is recorded with a server-generated
        timestamp.
      </p>
      <ClientTermsDocument terms={terms} />
      <form
        method="post"
        className={styles.form}
        onSubmit={submit}
        aria-busy={busy || !ready}
      >
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={accepted}
            onChange={(event) => setAccepted(event.target.checked)}
            required
          />
          <span>
            I have read and accept the {terms.title}, version {terms.version}.
          </span>
        </label>
        <button
          className={styles.button}
          disabled={!ready || busy || !accepted}
        >
          {busy ? "Saving..." : "Accept and continue"}
        </button>
        <StatusMessage message={message} failed={failed} />
      </form>
      <ClientSignOut />
    </>
  );
}

export function ClientLoginView() {
  const router = useRouter();
  const ready = useHydrated();
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [cooldown, setCooldown] = useCooldown();

  async function requestCode(targetEmail: string) {
    if (!ready || busy) return;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const data = await postJson("/api/client/returning-login/challenge", {
        email: targetEmail,
      });
      const id = typeof data.challengeId === "string" ? data.challengeId : "";
      if (!id) throw new ApiError(0, "We could not start verification. Please try again.");
      setEmail(targetEmail.trim().toLowerCase());
      setChallengeId(id);
      setStep("code");
      setOtp("");
      setCooldown(60);
      setMessage(
        "If this email has active client access, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, this email may not have active client access.",
      );
    } catch (error) {
      setFailed(true);
      if (error instanceof ApiError && error.status === 429) {
        setCooldown(error.retryAfter ?? 60);
      }
      setMessage(errorMessage(error, "We could not start verification. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!ready || busy) return;
    if (!/^\d{6}$/.test(otp)) {
      setFailed(true);
      setMessage("Enter the six-digit code from your email.");
      return;
    }
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const data = await postJson("/api/client/returning-login/authenticate", {
        email,
        challengeId,
        otp,
      });
      if (data.success !== true) {
        throw new ApiError(0, "We could not sign you in. Please try again.");
      }
      window.location.replace("/client");
    } catch (error) {
      setFailed(true);
      if (error instanceof ApiError && error.status === 400) {
        setMessage(
          "The code is invalid, expired, or has no attempts left. Request a new code.",
        );
      } else {
        setMessage(errorMessage(error, "We could not sign you in. Please try again."));
        // If a conflicting session appeared after this page loaded, refresh so
        // the server-rendered session-switch notice offers explicit sign-out.
        if (error instanceof ApiError && error.status === 403) router.refresh();
      }
      setBusy(false);
    }
  }

  function differentEmail() {
    setStep("email");
    setChallengeId("");
    setOtp("");
    setCooldown(0);
    setMessage("");
    setFailed(false);
  }

  return (
    <>
      <p className={styles.eyebrow}>Client sign in</p>
      <h1>Welcome back.</h1>
      <p>
        Clients sign in with a six-digit email code. If this email has active
        client access, a code will be sent to it. There is no client password and
        no public client registration; access starts from a business invitation.
      </p>
      {step === "email" ? (
        <form
          method="post"
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            requestCode(email);
          }}
          aria-busy={busy || !ready}
        >
          <label className={styles.field}>
            Email address
            <input
              name="email"
              type="email"
              autoComplete="email"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <button className={styles.button} disabled={!ready || busy}>
            {busy ? "Sending..." : "Send verification code"}
          </button>
          <StatusMessage message={message} failed={failed} />
        </form>
      ) : (
        <form
          method="post"
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            verify();
          }}
          aria-busy={busy || !ready}
        >
          <p>
            Enter the six-digit code for <strong>{email}</strong>. Check your
            inbox and spam folder. If no code arrives, this email may not have
            active client access.
          </p>
          <label className={styles.field}>
            Six-digit code
            <input
              name="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={otp}
              onChange={(event) =>
                setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))
              }
              required
            />
          </label>
          <button className={styles.button} disabled={!ready || busy}>
            {busy ? "Verifying..." : "Sign in"}
          </button>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => requestCode(email)}
              disabled={!ready || busy || cooldown > 0}
            >
              {cooldown > 0 ? "Send a new code in " + cooldown + "s" : "Send a new code"}
            </button>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={differentEmail}
              disabled={!ready || busy}
            >
              Use a different email
            </button>
          </div>
          <StatusMessage message={message} failed={failed} />
        </form>
      )}
      <p className={styles.muted}>
        Are you a tailor? <Link href="/auth/login">Sign in to your tailor account</Link>.
      </p>
    </>
  );
}

export function ClientInviteView({
  terms,
  activeClientEmail,
}: {
  terms: ClientTermsContent;
  activeClientEmail: string | null;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const captured = useRef(false);
  const invitationRevision = useRef(0);
  const [linkState, setLinkState] = useState<"loading" | "ready" | "missing" | "invalid">(
    "loading",
  );
  const [conflict, setConflict] = useState(false);
  const [token, setToken] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [otp, setOtp] = useState("");
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");
  const [cooldown, setCooldown] = useCooldown();

  useEffect(() => {
    if (captured.current) return;
    captured.current = true;
    const parsed = parseInvitationFragment(window.location.hash);
    // The fragment is browser-only. Remove it from the visible URL and from the
    // current history entry before retaining the validated token in memory.
    if (window.location.hash || window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
    if ("token" in parsed) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setToken(parsed.token);
      setLinkState("ready");
    } else {
      setLinkState(parsed.error);
    }
  }, []);

  useEffect(() => {
    function adoptChangedFragment() {
      // A reopened email link can move only the fragment while this component
      // stays mounted. Capture and strip the new fragment without retaining it.
      if (!window.location.hash) return;
      const parsed = parseInvitationFragment(window.location.hash);
      invitationRevision.current += 1;
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setConflict(false);
      setStep("email");
      setEmail("");
      setChallengeId("");
      setOtp("");
      setTermsAccepted(false);
      setBusy(false);
      setFailed(false);
      setMessage("");
      setCooldown(0);
      if ("token" in parsed) {
        setToken(parsed.token);
        setLinkState("ready");
      } else {
        setToken("");
        setLinkState(parsed.error);
      }
    }
    window.addEventListener("hashchange", adoptChangedFragment);
    return () => window.removeEventListener("hashchange", adoptChangedFragment);
  }, [setCooldown]);

  async function requestCode(targetEmail: string) {
    if (!ready || busy || !token) return;
    if (
      activeClientEmail &&
      targetEmail.trim().toLowerCase() !== activeClientEmail
    ) {
      // Signing in as a different email would replace this session. Keep the
      // invitation token out of storage and ask for explicit sign-out instead.
      setConflict(true);
      return;
    }
    const revision = invitationRevision.current;
    const requestToken = token;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const data = await postJson("/api/client/invitations/challenge", {
        email: targetEmail,
        invitationToken: requestToken,
      });
      if (invitationRevision.current !== revision) return;
      const id = typeof data.challengeId === "string" ? data.challengeId : "";
      if (!id) throw new ApiError(0, "We could not start verification. Please try again.");
      setEmail(targetEmail.trim().toLowerCase());
      setChallengeId(id);
      setStep("code");
      setOtp("");
      setCooldown(60);
      setMessage(
        "If this invitation matches this email, a six-digit code will be sent to it. It expires after five minutes. Check your inbox and spam folder. If no code arrives, the invitation may have expired or been replaced; ask the business to reissue it and reopen the new link from your email.",
      );
    } catch (error) {
      if (invitationRevision.current !== revision) return;
      setFailed(true);
      if (error instanceof ApiError && error.status === 429) {
        setCooldown(error.retryAfter ?? 60);
      }
      setMessage(errorMessage(error, "We could not start verification. Please try again."));
    } finally {
      if (invitationRevision.current === revision) setBusy(false);
    }
  }

  async function accept() {
    if (!ready || busy || !token) return;
    if (!/^\d{6}$/.test(otp)) {
      setFailed(true);
      setMessage("Enter the six-digit code from your email.");
      return;
    }
    if (!termsAccepted) {
      setFailed(true);
      setMessage("Accept the current client terms to continue.");
      return;
    }
    const revision = invitationRevision.current;
    const requestToken = token;
    const requestEmail = email;
    const requestChallengeId = challengeId;
    const requestOtp = otp;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const data = await postJson("/api/client/invitations/accept", {
        invitationToken: requestToken,
        email: requestEmail,
        challengeId: requestChallengeId,
        otp: requestOtp,
        termsVersion: terms.version,
        termsAccepted: true,
      });
      if (invitationRevision.current !== revision) return;
      if (data.success !== true) {
        throw new ApiError(0, "We could not accept this invitation. Please try again.");
      }
      window.location.replace("/client");
    } catch (error) {
      if (invitationRevision.current !== revision) return;
      setFailed(true);
      if (error instanceof ApiError && error.status === 400) {
        setMessage(
          "The code is invalid, expired, or has no attempts left, or the invitation is no longer valid. Request a new code. If the invitation itself has expired or was already used, ask the business to reissue it and reopen the new link from your email.",
        );
      } else {
        setMessage(errorMessage(error, "We could not accept this invitation. Please try again."));
        // A conflicting session blocks acceptance server-side; show the
        // session-switch notice and refresh server session classification.
        if (error instanceof ApiError && error.status === 403) {
          setConflict(true);
          router.refresh();
        }
      }
      setBusy(false);
    }
  }

  function differentEmail() {
    setStep("email");
    setChallengeId("");
    setOtp("");
    setCooldown(0);
    setMessage("");
    setFailed(false);
  }

  if (linkState === "loading") {
    return (
      <section className={styles.card} aria-labelledby="client-invite-loading-heading">
        <h1 id="client-invite-loading-heading">Checking your invitation link</h1>
        <p role="status">Checking your invitation link...</p>
      </section>
    );
  }

  if (linkState === "missing" || linkState === "invalid") {
    return (
      <section className={styles.card} aria-labelledby="client-invite-recovery-heading">
        <h1 id="client-invite-recovery-heading">Open your invitation link</h1>
        <p>
          {linkState === "invalid"
            ? "This invitation link is not valid. "
            : "This page needs the full invitation link from your email. "}
          Open the complete link from your invitation email. If the link has
          expired, was already used, or is still not working, ask the business to
          reissue the invitation.
        </p>
        <p className={styles.muted}>
          For your security, the invitation code is kept only in this page and is
          never stored in your browser.
        </p>
        <div className={styles.actions}>
          <Link className={styles.button} href="/client/login">
            Client sign in
          </Link>
        </div>
      </section>
    );
  }

  if (conflict) {
    return (
      <ClientSessionConflict
        email={activeClientEmail}
        capability="CLIENT"
        mode="invite"
      />
    );
  }

  return (
    <>
      <p className={styles.eyebrow}>Client invitation</p>
      <h1>Accept your invitation.</h1>
      <p>
        Enter the email address that received the invitation. If this invitation
        matches the email, we will send a six-digit code to confirm it is yours.
      </p>
      {step === "email" ? (
        <form
          method="post"
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            requestCode(email);
          }}
          aria-busy={busy || !ready}
        >
          <label className={styles.field}>
            Email address
            <input
              name="email"
              type="email"
              autoComplete="email"
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <button className={styles.button} disabled={!ready || busy}>
            {busy ? "Sending..." : "Send verification code"}
          </button>
          <StatusMessage message={message} failed={failed} />
        </form>
      ) : (
        <>
          <form
            method="post"
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              accept();
            }}
            aria-busy={busy || !ready}
          >
            <p>
              Enter the six-digit code for <strong>{email}</strong>, review the
              terms, and accept the invitation. If no code arrives, the
              invitation may have expired or been replaced; ask the business to
              reissue it and reopen the new link from your email.
            </p>
            <label className={styles.field}>
              Six-digit code
              <input
                name="otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={otp}
                onChange={(event) =>
                  setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))
                }
                required
              />
            </label>
            <ClientTermsDocument terms={terms} />
            <label className={styles.checkbox}>
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(event) => setTermsAccepted(event.target.checked)}
                required
              />
              <span>
                I have read and accept the {terms.title}, version {terms.version}.
              </span>
            </label>
            <button
              className={styles.button}
              disabled={!ready || busy || !termsAccepted}
            >
              {busy ? "Accepting..." : "Accept invitation"}
            </button>
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => requestCode(email)}
                disabled={!ready || busy || cooldown > 0}
              >
                {cooldown > 0
                  ? "Send a new code in " + cooldown + "s"
                  : "Send a new code"}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={differentEmail}
                disabled={!ready || busy}
              >
                Use a different email
              </button>
            </div>
            <StatusMessage message={message} failed={failed} />
          </form>
        </>
      )}
      <p className={styles.muted}>
        Already have client access? <Link href="/client/login">Sign in</Link>.
      </p>
    </>
  );
}

export type ClientRelationshipView = {
  relationshipId: string;
  businessName: string;
  customerName: string;
  authorizedAt: string;
};

export function ClientRelationships({
  email,
  expiresAt,
  termsVersion,
  relationships,
}: {
  email: string;
  expiresAt: string;
  termsVersion: string;
  relationships: ClientRelationshipView[];
}) {
  useRevalidateOnVisible();
  return (
    <>
      <p className={styles.eyebrow}>Client portal</p>
      <h1>Your client access</h1>
      <p>
        Signed in as {email}. This session expires on {formatDate(expiresAt)} and
        does not renew automatically.
      </p>
      <section className={styles.card} aria-labelledby="client-relationships-heading">
        <h2 id="client-relationships-heading">Authorized relationships</h2>
        {relationships.length === 0 ? (
          <p>No active client relationships are available.</p>
        ) : (
          <ul className={styles.relationshipList}>
            {relationships.map((relationship) => (
              <li key={relationship.relationshipId} className={styles.relationshipItem}>
                <h3>{relationship.businessName}</h3>
                <p>
                  <span className={styles.muted}>Customer record:</span>{" "}
                  {relationship.customerName}
                </p>
                <p className={styles.muted}>
                  Business relationship authorized{" "}
                  {formatDate(relationship.authorizedAt)}
                </p>
                <p>
                  <Link
                    className={styles.button}
                    href={
                      "/client/relationships/" +
                      encodeURIComponent(relationship.relationshipId)
                    }
                  >
                    Open submitted agreements for {relationship.businessName}
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={styles.card} aria-labelledby="client-coming-heading">
        <h2 id="client-coming-heading">Submitted agreements and upcoming features</h2>
        <p>
          Open an authorized relationship to review its submitted agreement versions, historical
          measurements and fabric and style pictures. Editable drafts, change requests, payments
          and messaging are not available in the client portal yet.
        </p>
      </section>
      <p className={styles.muted}>Client terms version {termsVersion} accepted.</p>
      <ClientSignOut />
    </>
  );
}
