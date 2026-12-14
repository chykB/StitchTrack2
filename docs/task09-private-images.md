# Task 09 — Private Fabric and Style Images

These notes record the implemented design and the handoff to later tasks. They do
not change the authoritative requirements in `PRD.md`, `technical-design.md`, or
`implementation-tasks.md`.

## Storage and ownership

- Pictures live in Cloudinary as `type: authenticated` assets. Public IDs are
  deterministic: `stitchtrack/images/{environment}/{kind}/{operationId}/{original|preview}`.
- `ImageAsset` is immutable. Replacing a picture creates a new asset and updates
  the single current pointer in `ClothingItemImage`; the previous asset is
  retained.
- Composite foreign keys prove that an asset and a pointer always agree on
  business, order, clothing item, and kind. Deletion is restrictive.
- Provider identities are unique per storage environment. Assets store provider
  public IDs, versions, formats, dimensions, byte sizes, and SHA-256 digests so
  delivery can verify exact bytes.

## Upload lifecycle

- `ImageUploadOperation` is durable from before the first provider call.
- States: `PENDING`, `UPLOADING`, `RECONCILING`, `UPLOADED`, `ATTACHED`,
  `SUPERSEDED`, `UNCERTAIN`, `FAILED`. `ATTACHED`, `SUPERSEDED`, and `FAILED`
  are terminal.
- Idempotency uses a canonical fingerprint of business, order, item, kind,
  expected current asset, and the raw upload SHA-256. Reusing a key with a
  different fingerprint returns `409`.
- Leases are bounded. A stale claimant cannot write state or finalize an
  operation.
- The claimed provider execution budget is 55 seconds, safely inside the
  120-second lease including settlement. Inspect, upload, download, and
  reconciliation work are bounded. A timed-out provider operation with an
  unknown outcome is `UNCERTAIN`; local cancellation is never treated as proof
  of provider failure.
- A malformed or inconsistent successful provider response is `UNCERTAIN`.
  Terminal `FAILED` is reserved for a definitive provider rejection.
- The immutable asset row, the current pointer, and the terminal operation state
  commit together under a clothing-item row lock after both provider files have
  been confirmed. A losing replacement becomes `SUPERSEDED` and changes no
  pointer.
- Failed or uncertain provider outcomes never create a current asset or pointer.

## Reconciliation

- Reconciliation trusts only exact stored provider identities. Previously
  recorded provider asset IDs must still match and must not be missing; recorded
  versions must not change.
- Stored original and preview bytes are downloaded and verified against their
  exact SHA-256 digests before a recovered file is confirmed.
- Identity or integrity mismatches are unresolved conflicts (`UNCERTAIN`), never
  successful reconciliation or terminal failure.
- `UNCERTAIN` operations carry `nextCheckAt`. The server enforces that backoff
  atomically when claiming an operation, so recovery cannot be attempted early.
  The interface shows eligibility and offers an explicit status check only when
  due; there is no automatic browser retry loop.
- A single not-found response is not proof that an upload did not happen.
- If the original is verified but the preview is missing, the server downloads
  the exact stored original, regenerates the preview from those bytes, uploads
  it to the deterministic preview identity, and verifies it. The browser's
  bytes are never reused.
- There is no scheduler, worker, queue, Redis, or automatic deletion.

## Processing

- Inputs: JPEG, PNG, or WebP, at most 3,000,000 bytes, 8192 px per side, and
  25,000,000 decoded pixels.
- Malformed or truncated files, animation, multipage files, and format
  mismatches are rejected.
- Orientation is applied safely. EXIF/GPS metadata is stripped, output is sRGB,
  aspect ratio and transparency are preserved, and no crop, upscale, sharpen, or
  colour enhancement is applied.
- Normalized original: at most 3,000,000 bytes and 4096 px on the long edge.
- Preview: WebP, at most 1,000,000 bytes and 1600 px on the long edge.

## Delivery

- Private pictures are served only through the authenticated application proxy.
- Every request is authorized, and the current pointer is resolved server-side.
- Cloudinary signed download URLs are short-lived (60 seconds) and validated for
  HTTPS, account host, cloud name, authenticated delivery type, image resource
  type, public ID, format, and expiry.
- Redirects are refused. Downloads are bounded in time and bytes, and the
  content type, size, and SHA-256 are verified before bytes are returned.
- Delivery responses set `Cache-Control: private, no-store, max-age=0`,
  `CDN-Cache-Control: no-store`, `Cross-Origin-Resource-Policy: same-origin`,
  `X-Content-Type-Options: nosniff`, exact `Content-Type` and `Content-Length`,
  and a safe inline `Content-Disposition`. A sandboxing CSP and `no-referrer`
  are preserved. No public optimization or shared cache is involved.

## Configuration

- `IMAGE_STORAGE_DRIVER` is explicitly `cloudinary` or `fake`.
- `IMAGE_STORAGE_ENV` is `development`, `test`, `staging`, or `production`.
- Cloudinary requires `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
  `CLOUDINARY_API_SECRET`.
- Configuration is validated lazily when an image route needs storage.
- The fake provider is refused in deployed environments and under
  `NODE_ENV=test` Cloudinary is refused in favour of the fake provider.
- Tests use the fake driver by default and never contact Cloudinary.

## Task 11 dependency

Task 11 submission requires fabric and style pictures for the item. It must:

- Read the current `ClothingItemImage` pointer for `FABRIC` and `STYLE` in the
  same transaction that snapshots the agreement's item values.
- Snapshot the immutable `ImageAsset.id` values, fabric and style notes, price,
  delivery date, and measurement version.
- Treat image concurrency as independent of `ClothingItem.revision`. Updating
  notes or prices does not attach or replace pictures, and image replacement
  does not increment the clothing-item revision.
- Refuse submission when either kind is missing, rather than accepting a
  partially effective agreement.

## Real-provider smoke test (developer-authorized only)

Automated tests never call Cloudinary. When real-provider verification is
approved:

1. Configure a dedicated Cloudinary account and staging or development
   environment values in the host's private environment settings.
2. Confirm `IMAGE_STORAGE_DRIVER=cloudinary` and the matching
   `IMAGE_STORAGE_ENV`.
3. Upload one JPEG, one PNG, and one WebP through a real authenticated session and
   confirm delivery of both variants.
4. Replace a picture and confirm the previous asset remains in the account and
   the pointer changes.
5. Remove only the preview asset from a controlled test item and confirm
   reconciliation regenerates it from the verified original.
6. Delete the synthetic account assets manually. The application has no
   automatic deletion path and the automated suite must not delete external
   assets.
