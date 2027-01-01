import "server-only";
import { getDatabase } from "../../lib/db";
import { getRequestSession } from "../auth/session";
import { getImageStorageConfig } from "../image/config";
import { createImageProvider } from "../image/provider";
import {
  handleClientAgreementDecisionRequest,
  handleClientAgreementImageRequest,
  handleClientAgreementRequest,
  handleClientAgreementsRequest,
  handleClientChangeRequestWithdrawalRequest,
  handleClientChangeRequestsRequest,
  handleItemAgreementImageRequest,
  handleItemAgreementReadinessRequest,
  handleItemAgreementRequest,
  handleItemAgreementsRequest,
  handleItemAgreementWithdrawalRequest,
  handleItemAmendmentsRequest,
  handleItemChangeRequestDeclineRequest,
  handleItemChangeRequestsRequest,
  type AgreementHttpDependencies,
} from "./handler.ts";

function dependencies(): AgreementHttpDependencies {
  return {
    session: getRequestSession,
    database: getDatabase,
    storage: () => {
      const config = getImageStorageConfig();
      return {
        provider: createImageProvider(config),
        environment: config.environment,
      };
    },
    origin: new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin,
  };
}

function configured(): AgreementHttpDependencies | null {
  try {
    return dependencies();
  } catch {
    return null;
  }
}

const unavailable = () =>
  Response.json(
    { error: "Agreement configuration is unavailable." },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );

export function itemAgreementReadinessRequest(
  request: Request,
  orderId: string,
  itemId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemAgreementReadinessRequest(request, resolved, orderId, itemId)
    : unavailable();
}

export function itemAgreementsRequest(request: Request, orderId: string, itemId: string) {
  const resolved = configured();
  return resolved
    ? handleItemAgreementsRequest(request, resolved, orderId, itemId)
    : unavailable();
}

export function itemAgreementRequest(
  request: Request,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemAgreementRequest(request, resolved, orderId, itemId, agreementVersionId)
    : unavailable();
}

export function itemAgreementWithdrawalRequest(
  request: Request,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemAgreementWithdrawalRequest(
        request,
        resolved,
        orderId,
        itemId,
        agreementVersionId,
      )
    : unavailable();
}

export function itemAgreementImageRequest(
  request: Request,
  orderId: string,
  itemId: string,
  agreementVersionId: string,
  kind: string,
  variant: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemAgreementImageRequest(
        request,
        resolved,
        orderId,
        itemId,
        agreementVersionId,
        kind,
        variant,
      )
    : unavailable();
}

export function clientAgreementsRequest(request: Request, relationshipId: string) {
  const resolved = configured();
  return resolved
    ? handleClientAgreementsRequest(request, resolved, relationshipId)
    : unavailable();
}

export function clientAgreementRequest(
  request: Request,
  relationshipId: string,
  agreementVersionId: string,
) {
  const resolved = configured();
  return resolved
    ? handleClientAgreementRequest(request, resolved, relationshipId, agreementVersionId)
    : unavailable();
}

export function clientAgreementDecisionRequest(
  request: Request,
  relationshipId: string,
  agreementVersionId: string,
) {
  const resolved = configured();
  return resolved
    ? handleClientAgreementDecisionRequest(
        request,
        resolved,
        relationshipId,
        agreementVersionId,
      )
    : unavailable();
}

export function clientAgreementImageRequest(
  request: Request,
  relationshipId: string,
  agreementVersionId: string,
  kind: string,
  variant: string,
) {
  const resolved = configured();
  return resolved
    ? handleClientAgreementImageRequest(
        request,
        resolved,
        relationshipId,
        agreementVersionId,
        kind,
        variant,
      )
    : unavailable();
}

export function itemChangeRequestsRequest(
  request: Request,
  orderId: string,
  itemId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemChangeRequestsRequest(request, resolved, orderId, itemId)
    : unavailable();
}

export function itemChangeRequestDeclineRequest(
  request: Request,
  orderId: string,
  itemId: string,
  requestId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemChangeRequestDeclineRequest(
        request,
        resolved,
        orderId,
        itemId,
        requestId,
      )
    : unavailable();
}

export function itemAmendmentsRequest(
  request: Request,
  orderId: string,
  itemId: string,
) {
  const resolved = configured();
  return resolved
    ? handleItemAmendmentsRequest(request, resolved, orderId, itemId)
    : unavailable();
}

export function clientChangeRequestsRequest(
  request: Request,
  relationshipId: string,
) {
  const resolved = configured();
  return resolved
    ? handleClientChangeRequestsRequest(request, resolved, relationshipId)
    : unavailable();
}

export function clientChangeRequestWithdrawalRequest(
  request: Request,
  relationshipId: string,
  requestId: string,
) {
  const resolved = configured();
  return resolved
    ? handleClientChangeRequestWithdrawalRequest(
        request,
        resolved,
        relationshipId,
        requestId,
      )
    : unavailable();
}
