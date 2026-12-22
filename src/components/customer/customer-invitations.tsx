"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import {
  deliveryDescription,
  invitationDisplayStatus,
  type InvitationDeliveryState,
  type InvitationState,
} from "@/modules/invitation/display";
import type { CustomerClientAccess } from "@/modules/client-auth/customer-access";
import styles from "@/components/business/workspace.module.css";

export type CustomerInvitationView = {
  id: string;
  email: string;
  state: InvitationState;
  deliveryState: InvitationDeliveryState;
  expiresAt: string;
  createdAt: string;
  deliveryAttemptedAt: string | null;
  acceptedAt: string | null;
  cancelledAt: string | null;
};

type PendingAction =
  | { kind: "cancel"; invitationId: string }
  | { kind: "revoke"; relationshipId: string };

type Action =
  | { kind: "send" }
  | { kind: "reissue" }
  | { kind: "cancel"; invitationId: string }
  | { kind: "revoke"; relationshipId: string };

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : value;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toISOString().replace("T", " ").slice(0, 16) + " UTC"
    : value;
}

function deliveryMessage(
  kind: "send" | "reissue",
  deliveryState: string | null,
): string {
  const prefix = kind === "reissue" ? "A new invitation was created." : "The invitation was created.";
  if (deliveryState === "SENT") {
    return (
      prefix +
      " The email service accepted the message, but this does not confirm it reached the inbox. Ask the client to check their spam folder."
    );
  }
  if (deliveryState === "FAILED") {
    return prefix + " The email service did not accept the message. Reissue the invitation to try again.";
  }
  if (deliveryState === "UNCERTAIN") {
    return (
      prefix +
      " The email result was uncertain, so the message may or may not have been sent. Reissue the invitation if the client did not receive it."
    );
  }
  return prefix + " The email has not been handed to the email service yet.";
}

export function CustomerInvitations({
  customerId,
  customerEmail,
  invitations,
  access,
  now,
}: {
  customerId: string;
  customerEmail: string | null;
  invitations: CustomerInvitationView[];
  access: CustomerClientAccess;
  now: number;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingAction | null>(null);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState("");

  const pending = invitations.find((invitation) => invitation.state === "PENDING") ?? null;
  const pendingStatus = pending ? invitationDisplayStatus(pending, now) : null;
  const pendingExpired = pendingStatus === "Expired";

  function actionKey(action: Action): string {
    if (action.kind === "cancel") return "cancel:" + action.invitationId;
    if (action.kind === "revoke") return "revoke:" + action.relationshipId;
    return action.kind;
  }

  async function run(action: Action) {
    if (!ready || busy !== null) return;
    setBusy(actionKey(action));
    setFailed(false);
    setMessage("");
    try {
      let path: string;
      if (action.kind === "send") {
        path = "/api/customers/" + encodeURIComponent(customerId) + "/invitations";
      } else if (action.kind === "reissue") {
        path = "/api/customers/" + encodeURIComponent(customerId) + "/invitations/reissue";
      } else if (action.kind === "cancel") {
        path =
          "/api/customers/" +
          encodeURIComponent(customerId) +
          "/invitations/" +
          encodeURIComponent(action.invitationId) +
          "/cancel";
      } else {
        path =
          "/api/customers/" +
          encodeURIComponent(customerId) +
          "/relationships/" +
          encodeURIComponent(action.relationshipId) +
          "/revoke";
      }

      let response: Response;
      try {
        response = await fetch(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      } catch {
        throw new Error("Connection interrupted. Please try again.");
      }

      let payload: unknown = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      const errorText =
        payload &&
        typeof payload === "object" &&
        typeof (payload as { error?: unknown }).error === "string"
          ? (payload as { error: string }).error
          : "";

      if (!response.ok) {
        if (response.status === 429) {
          throw new Error(errorText || "Too many requests. Please wait before trying again.");
        }
        throw new Error(errorText || "The request could not be completed. Please try again.");
      }

      if (action.kind === "cancel") {
        setMessage("Invitation cancelled.");
      } else if (action.kind === "revoke") {
        setMessage("Client access revoked. You can send a new invitation.");
      } else {
        const invitation =
          payload && typeof payload === "object"
            ? (payload as { invitation?: { deliveryState?: unknown } }).invitation
            : null;
        const deliveryState =
          invitation && typeof invitation.deliveryState === "string"
            ? invitation.deliveryState
            : null;
        setMessage(deliveryMessage(action.kind, deliveryState));
      }
      setConfirm(null);
      router.refresh();
    } catch (error) {
      setFailed(true);
      setMessage(
        error instanceof Error && error.message
          ? error.message
          : "The request could not be completed. Please try again.",
      );
    } finally {
      setBusy(null);
    }
  }

  const disabled = !ready || busy !== null;
  const statusMessage = message ? (
    <p
      role={failed ? "alert" : "status"}
      className={styles.status + (failed ? " " + styles.errorText : "")}
    >
      {message}
    </p>
  ) : null;

  return (
    <>
      {statusMessage}
      <section
        className={styles.card}
        aria-labelledby="client-access-heading"
        aria-busy={busy !== null}
      >
        <h2 id="client-access-heading">Client access</h2>
        {access.active ? (
          <div>
            <p>
              <strong>Client access is active.</strong> Authorized{" "}
              {formatDate(access.active.authorizedAt)}.
            </p>
            {confirm?.kind === "revoke" ? (
              <div role="group" aria-label="Confirm relationship revocation">
                <p>
                  Revoke this client&apos;s access? They will lose access
                  immediately. You can send a new invitation afterward.
                </p>
                <div className={styles.links}>
                  <button
                    type="button"
                    className={styles.button}
                    onClick={() => run(confirm)}
                    disabled={disabled}
                  >
                    Yes, revoke access
                  </button>
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={() => setConfirm(null)}
                    disabled={busy !== null}
                  >
                    Keep access
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() =>
                  setConfirm({ kind: "revoke", relationshipId: access.active!.id })
                }
                disabled={disabled}
              >
                Revoke access
              </button>
            )}
            <p className={styles.muted}>
              Revoke access before sending a new invitation to this customer.
            </p>
          </div>
        ) : (
          <p>No active client access.</p>
        )}

        {access.revoked.length > 0 ? (
          <div>
            <h3>Previous access</h3>
            <ul className={styles.customerList}>
              {access.revoked.map((relationship) => (
                <li key={relationship.id} className={styles.customerItem}>
                  Revoked {formatDate(relationship.revokedAt ?? relationship.authorizedAt)}{" "}
                  (authorized {formatDate(relationship.authorizedAt)}).
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!access.active ? (
          customerEmail ? (
            pending ? (
              <p className={styles.muted}>
                {pendingExpired
                  ? "The current invitation has expired and cannot be used. Reissue it to send a new link."
                  : "An invitation is pending. Reissue it to replace the current link, or cancel it."}
              </p>
            ) : (
              <button
                type="button"
                className={styles.button}
                onClick={() => run({ kind: "send" })}
                disabled={disabled}
              >
                Send invitation
              </button>
            )
          ) : (
            <p className={styles.errorText}>
              Add a valid email address to this customer before sending an
              invitation.
            </p>
          )
        ) : null}
      </section>

      <section className={styles.card} aria-labelledby="invitation-history-heading">
        <h2 id="invitation-history-heading">Invitation history</h2>
        {invitations.length === 0 ? (
          <p>No invitations have been sent for this customer.</p>
        ) : (
          <ol className={styles.customerList}>
            {invitations.map((invitation) => {
              const status = invitationDisplayStatus(invitation, now);
              const delivery = deliveryDescription(invitation.deliveryState);
              const isPending = invitation.state === "PENDING";
              return (
                <li key={invitation.id} className={styles.customerItem}>
                  <p>
                    <strong>{status}</strong>{" "}
                    <span className={styles.muted}>
                      Created {formatDateTime(invitation.createdAt)}
                    </span>
                  </p>
                  <dl className={styles.details}>
                    <dt>Email</dt>
                    <dd>{invitation.email}</dd>
                    <dt>Expires</dt>
                    <dd>{formatDateTime(invitation.expiresAt)}</dd>
                    <dt>Delivery</dt>
                    <dd>
                      <strong>{delivery.label}.</strong> {delivery.detail}
                    </dd>
                    {invitation.acceptedAt ? (
                      <>
                        <dt>Accepted</dt>
                        <dd>{formatDateTime(invitation.acceptedAt)}</dd>
                      </>
                    ) : null}
                    {invitation.cancelledAt ? (
                      <>
                        <dt>Cancelled</dt>
                        <dd>{formatDateTime(invitation.cancelledAt)}</dd>
                      </>
                    ) : null}
                  </dl>
                  {isPending ? (
                    confirm?.kind === "cancel" &&
                    confirm.invitationId === invitation.id ? (
                      <div role="group" aria-label="Confirm invitation cancellation">
                        <p>
                          Cancel this invitation? The client will not be able to
                          use it.
                        </p>
                        <div className={styles.links}>
                          <button
                            type="button"
                            className={styles.button}
                            onClick={() => run(confirm)}
                            disabled={disabled}
                          >
                            Yes, cancel invitation
                          </button>
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            onClick={() => setConfirm(null)}
                            disabled={busy !== null}
                          >
                            Keep invitation
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className={styles.links}>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() => run({ kind: "reissue" })}
                          disabled={disabled}
                        >
                          {status === "Expired" ? "Send new invitation" : "Reissue invitation"}
                        </button>
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          onClick={() =>
                            setConfirm({ kind: "cancel", invitationId: invitation.id })
                          }
                          disabled={disabled}
                        >
                          Cancel invitation
                        </button>
                      </div>
                    )
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}
