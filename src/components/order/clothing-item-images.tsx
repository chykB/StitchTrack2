"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useHydrated } from "@/lib/use-hydrated";
import {
  IMAGE_INPUT_MAX_BYTES,
  type ImageKindValue,
} from "@/modules/image/constants";
import { isOperationDue } from "@/modules/image/recovery";
import type {
  ImageAssetProfile,
  ImageOperationProfile,
  ItemImageState,
} from "@/modules/image/types";
import workspace from "@/components/business/workspace.module.css";
import styles from "./order.module.css";

const KIND_LABELS: Record<ImageKindValue, string> = {
  FABRIC: "Fabric",
  STYLE: "Style",
};

const PENDING_STATES = new Set<ImageOperationProfile["state"]>([
  "PENDING",
  "UPLOADING",
  "RECONCILING",
  "UPLOADED",
  "UNCERTAIN",
]);

function newIdempotencyKey() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  // randomUUID is available in the secure localhost context used by the app.
  // This fallback only keeps the form functional in an unexpected environment.
  return (
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2) +
    Math.random().toString(36).slice(2)
  );
}

function operationMessage(operation: ImageOperationProfile) {
  if (operation.state === "FAILED") {
    return "The private picture service rejected this picture. Choose the file again to retry with a new upload key, or try a different picture.";
  }
  if (operation.state === "UNCERTAIN") {
    return "We could not yet confirm whether the picture was stored. Check the status after the recovery time shown below before choosing the file again.";
  }
  return "The picture is still being confirmed. Use Check status when it is eligible.";
}

function formatDue(operation: ImageOperationProfile) {
  if (operation.state !== "UNCERTAIN" || !operation.nextCheckAt) return null;
  const due = Date.parse(operation.nextCheckAt);
  if (!Number.isFinite(due)) return null;
  return new Date(due).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function ImagePanel({
  kind,
  image,
  busy,
  ready,
  blocked,
  waiting,
  baseUrl,
  onUpload,
}: {
  kind: ImageKindValue;
  image: ImageAssetProfile | undefined;
  busy: boolean;
  ready: boolean;
  blocked: boolean;
  waiting: boolean;
  baseUrl: string;
  onUpload: (kind: ImageKindValue, file: File, expectedAssetId: string | null) => Promise<boolean>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const label = KIND_LABELS[kind];
  const inputId = "item-" + kind.toLowerCase() + "-picture";
  const hintId = inputId + "-hint";
  const [selected, setSelected] = useState<string>("");
  const inert = !ready || busy || blocked || waiting;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inert) return;
    const file = fileInput.current?.files?.[0];
    if (!file) {
      setSelected("Choose a picture before uploading.");
      return;
    }
    setSelected("");
    const started = await onUpload(kind, file, image?.assetId ?? null);
    if (started && fileInput.current) fileInput.current.value = "";
  }

  return (
    <div className={styles.imagePanel}>
      <h3>{label} picture</h3>
      {image ? (
        <div className={styles.imagePreview}>
          {/* The authenticated proxy must receive the session cookie, so the
              Next.js image optimizer cannot be used for these private files. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={image.assetId}
            className={styles.image}
            src={baseUrl + "/" + kind.toLowerCase() + "/preview"}
            alt={label + " picture for this clothing item"}
          />
          <p className={workspace.muted}>
            {image.original.width} × {image.original.height} pixels.{" "}
            <a href={baseUrl + "/" + kind.toLowerCase() + "/original"} target="_blank" rel="noreferrer">
              View the full-quality original
            </a>
          </p>
        </div>
      ) : (
        <p className={workspace.muted}>No {label.toLowerCase()} picture yet.</p>
      )}

      {blocked && (
        <p className={workspace.muted} role="status">
          Resolve the pending {label.toLowerCase()} upload below before choosing another picture. This
          prevents an unsafe retry while the provider outcome is unknown.
        </p>
      )}

      <form method="post" onSubmit={submit} aria-busy={inert}>
        <div className={workspace.field}>
          <label htmlFor={inputId}>{image ? "Replace " + label.toLowerCase() + " picture" : "Choose " + label.toLowerCase() + " picture"}</label>
          <input
            ref={fileInput}
            id={inputId}
            name="picture"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={inert}
            aria-describedby={hintId}
          />
          <span className={workspace.muted} id={hintId}>
            JPEG, PNG or WebP up to 3 MB. The picture is stored privately and only shown to signed-in
            tailor accounts.
          </span>
        </div>
        {selected && (
          <p role="alert" className={workspace.errorText}>
            {selected}
          </p>
        )}
        <button className={workspace.button} disabled={inert}>
          {busy ? "Uploading..." : image ? "Replace picture" : "Upload picture"}
        </button>
      </form>
    </div>
  );
}

export function ClothingItemImages({
  orderId,
  itemId,
  initialState,
  maxInputBytes = IMAGE_INPUT_MAX_BYTES,
}: {
  orderId: string;
  itemId: string;
  initialState: ItemImageState;
  maxInputBytes?: number;
}) {
  const router = useRouter();
  const ready = useHydrated();
  const [state, setState] = useState<ItemImageState>(initialState);
  const [busyKind, setBusyKind] = useState<ImageKindValue | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [clock, setClock] = useState(0);
  const attempts = useRef<
    Partial<Record<ImageKindValue, { signature: string; expectedAssetId: string | null; key: string }>>
  >({});

  useEffect(() => {
    if (!ready) return;
    const handle = setInterval(() => setClock(Date.now()), 1_000);
    return () => clearInterval(handle);
  }, [ready]);

  const baseUrl =
    "/api/orders/" +
    encodeURIComponent(orderId) +
    "/items/" +
    encodeURIComponent(itemId) +
    "/images";

  function resetMessage() {
    setMessage("");
    setFailed(false);
  }

  async function loadState() {
    const response = await fetch(baseUrl, { headers: { accept: "application/json" } });
    if (response.status === 401) {
      router.push("/auth/login");
      router.refresh();
      return;
    }
    if (!response.ok) throw new Error("The current pictures could not be loaded. Reload the page.");
    const body = (await response.json()) as ItemImageState;
    setState({ images: body.images ?? [], operations: body.operations ?? [] });
  }

  // Explicit reconciliation only. There is no automatic retry loop; the server
  // enforces the recovery time and returns the unchanged operation otherwise.
  async function reconcile(operation: ImageOperationProfile) {
    let response: Response;
    try {
      response = await fetch(baseUrl + "/operations/" + encodeURIComponent(operation.id) + "/reconcile", {
        method: "POST",
      });
    } catch {
      setFailed(true);
      setMessage(
        "The connection was interrupted, so we could not confirm the picture. Check the status again before uploading.",
      );
      return;
    }
    const body = (await response.json().catch(() => null)) as
      | { operation?: ImageOperationProfile; error?: string }
      | null;
    const updated = body?.operation;
    if (response.status === 401) {
      router.push("/auth/login");
      router.refresh();
      return;
    }
    if (updated?.state === "ATTACHED") {
      setFailed(false);
      setMessage(KIND_LABELS[updated.kind] + " picture saved.");
      await loadState();
      router.refresh();
      return;
    }
    if (updated?.state === "SUPERSEDED") {
      setFailed(false);
      setMessage("Another change replaced this picture first. The current picture is shown.");
      await loadState();
      router.refresh();
      return;
    }
    if (updated?.state === "FAILED") {
      setFailed(true);
      setMessage(operationMessage(updated));
      await loadState().catch(() => undefined);
      return;
    }
    if (response.status === 202 || updated) {
      setFailed(false);
      setMessage(
        updated
          ? operationMessage(updated)
          : "The picture is still being confirmed. Check the status again after the recovery time.",
      );
      await loadState().catch(() => undefined);
      return;
    }
    setFailed(true);
    setMessage(body?.error || "The picture upload could not be confirmed. Try again.");
  }

  async function upload(kind: ImageKindValue, file: File, expectedAssetId: string | null): Promise<boolean> {
    if (!ready || busyKind) return false;
    resetMessage();
    if (file.size === 0) {
      setFailed(true);
      setMessage("Choose a picture that is not empty.");
      return false;
    }
    if (file.size > maxInputBytes) {
      setFailed(true);
      setMessage("The picture is larger than the 3 MB limit. Choose a smaller picture.");
      return false;
    }

    const signature = [file.name, file.size, file.lastModified].join(":");
    let attempt = attempts.current[kind];
    if (!attempt || attempt.signature !== signature || attempt.expectedAssetId !== expectedAssetId) {
      attempt = { signature, expectedAssetId, key: newIdempotencyKey() };
      attempts.current[kind] = attempt;
    }

    const form = new FormData();
    form.append("file", file);
    form.append("kind", kind);
    form.append("expectedAssetId", expectedAssetId ?? "");
    form.append("idempotencyKey", attempt.key);

    setBusyKind(kind);
    try {
      const response = await fetch(baseUrl, { method: "POST", body: form });
      const body = (await response.json().catch(() => null)) as
        | { operation?: ImageOperationProfile; error?: string }
        | null;
      const operation = body?.operation;

      if (response.status === 401) {
        router.push("/auth/login");
        router.refresh();
        return true;
      }
      if (response.status === 403) {
        setFailed(true);
        setMessage("This request is not permitted. Verify your email and try again.");
        return true;
      }
      if (response.status === 404) {
        setFailed(true);
        setMessage("This order or clothing item is no longer available.");
        return true;
      }
      if (response.status === 409) {
        setFailed(true);
        setMessage(body?.error || "This picture changed while you were uploading. Reload and try again.");
        await loadState().catch(() => undefined);
        return true;
      }
      if (response.status === 400 || response.status === 413) {
        setFailed(true);
        setMessage(body?.error || "Check the picture format and size, then try again.");
        return true;
      }
      if (response.status === 502) {
        delete attempts.current[kind];
        setFailed(true);
        setMessage(operation ? operationMessage(operation) : "The private picture service could not store the picture.");
        await loadState().catch(() => undefined);
        return true;
      }
      if (!operation) {
        setFailed(true);
        setMessage("The picture upload did not return a confirmation. Check the status before uploading again.");
        return true;
      }

      if (operation.state === "ATTACHED") {
        delete attempts.current[kind];
        setFailed(false);
        setMessage(KIND_LABELS[kind] + " picture saved.");
        await loadState();
        router.refresh();
        return true;
      }
      if (operation.state === "SUPERSEDED") {
        delete attempts.current[kind];
        setFailed(false);
        setMessage("Another change replaced this picture first. The current picture is shown.");
        await loadState();
        router.refresh();
        return true;
      }
      if (operation.state === "FAILED") {
        // A definitive rejection is safe to retry with a fresh upload key.
        delete attempts.current[kind];
        setFailed(true);
        setMessage(operationMessage(operation));
        await loadState().catch(() => undefined);
        return true;
      }

      // Durable work remains. Keep the idempotency key and let the user perform
      // an explicit status check once the server marks it eligible.
      setFailed(false);
      setMessage(operationMessage(operation));
      await loadState().catch(() => undefined);
    } catch (error) {
      setFailed(true);
      setMessage(
        error instanceof TypeError
          ? "The connection was interrupted, so we could not confirm the picture. Try Check status before uploading again."
          : "The picture could not be uploaded. Try again.",
      );
    } finally {
      setBusyKind(null);
    }
    return true;
  }

  async function checkStatus(operation: ImageOperationProfile) {
    if (busyKind || clock === 0 || !isOperationDue(operation, clock)) return;
    resetMessage();
    setBusyKind(operation.kind);
    try {
      await reconcile(operation);
    } finally {
      setBusyKind(null);
    }
  }

  const fabric = state.images.find((image) => image.kind === "FABRIC");
  const style = state.images.find((image) => image.kind === "STYLE");
  const inFlight = state.operations.filter((operation) => PENDING_STATES.has(operation.state));
  const pendingKinds = new Set(inFlight.map((operation) => operation.kind));
  const failedOperations = state.operations
    .filter((operation) => {
      if (operation.state !== "FAILED") return false;
      const current = state.images.find((image) => image.kind === operation.kind);
      return !current || Date.parse(operation.createdAt) > Date.parse(current.createdAt);
    })
    .slice(0, 5);

  return (
    <div className={styles.imageSection}>
      <p>
        Fabric and style pictures are stored privately. Only signed-in accounts for this business can view
        them, and replacing a picture never overwrites the previous file.
      </p>

      <div className={styles.imageGrid}>
        <ImagePanel
          kind="FABRIC"
          image={fabric}
          busy={busyKind === "FABRIC"}
          ready={ready}
          blocked={pendingKinds.has("FABRIC") && busyKind !== "FABRIC"}
          waiting={busyKind !== null && busyKind !== "FABRIC"}
          baseUrl={baseUrl}
          onUpload={upload}
        />
        <ImagePanel
          kind="STYLE"
          image={style}
          busy={busyKind === "STYLE"}
          ready={ready}
          blocked={pendingKinds.has("STYLE") && busyKind !== "STYLE"}
          waiting={busyKind !== null && busyKind !== "STYLE"}
          baseUrl={baseUrl}
          onUpload={upload}
        />
      </div>

      {inFlight.length > 0 && (
        <div className={styles.operationList} role="status" aria-live="polite">
          <h3>Picture uploads awaiting confirmation</h3>
          <ul>
            {inFlight.map((operation) => {
              const due = clock > 0 && isOperationDue(operation, clock);
              const dueTime = formatDue(operation);
              return (
                <li key={operation.id}>
                  <span>
                    {KIND_LABELS[operation.kind]} picture: {operation.state.toLowerCase()}.
                    {operation.state === "UNCERTAIN" && dueTime && !due
                      ? " A recovery check is available at " + dueTime + "."
                      : ""}
                  </span>{" "}
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => checkStatus(operation)}
                    disabled={Boolean(busyKind) || !due}
                    title={due ? undefined : "The server will accept a check after the recovery time."}
                  >
                    {due ? "Check status" : "Recovery not yet due"}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {failedOperations.length > 0 && (
        <div className={styles.operationList} role="status" aria-live="polite">
          <h3>Recent failed picture uploads</h3>
          <ul>
            {failedOperations.map((operation) => (
              <li key={operation.id}>
                <span>
                  {KIND_LABELS[operation.kind]} picture failed. Choose the file again to retry with a new
                  upload key, or choose a different picture.
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {message && (
        <p role={failed ? "alert" : "status"} className={failed ? workspace.errorText : workspace.status}>
          {message}
        </p>
      )}
    </div>
  );
}
