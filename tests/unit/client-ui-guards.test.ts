import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CLIENT_TERMS_DOCUMENT,
  CLIENT_TERMS_VERSION,
} from "../../src/modules/client-auth/terms.ts";

function source(path: string): string {
  return readFileSync(new URL("../../" + path, import.meta.url), "utf8");
}

const clientFiles = [
  "src/components/client/views.tsx",
  "src/components/client/terms.tsx",
  "src/app/client/layout.tsx",
  "src/app/client/page.tsx",
  "src/app/client/login/page.tsx",
  "src/app/client/invite/page.tsx",
  "src/app/client/terms/page.tsx",
  "src/components/client/agreements.tsx",
  "src/components/client/agreement-decision.tsx",
  "src/components/client/change-request.tsx",
  "src/app/client/relationships/[relationshipId]/page.tsx",
  "src/app/client/relationships/[relationshipId]/agreements/[agreementId]/page.tsx",
  "src/components/customer/customer-invitations.tsx",
  "src/components/agreement/agreement-withdrawal.tsx",
  "src/components/agreement/agreement-change-requests.tsx",
  "src/components/agreement/change-request-decline.tsx",
  "src/components/order/agreement-amendment.tsx",
];

test("client UI files never persist sensitive values or inject raw HTML", () => {
  for (const path of clientFiles) {
    const content = source(path);
    assert.doesNotMatch(content, /localStorage|sessionStorage|document\.cookie|indexedDB/);
    assert.doesNotMatch(content, /dangerouslySetInnerHTML/);
  }
});

test("invitation tokens stay in the fragment and are removed from history", () => {
  const views = source("src/components/client/views.tsx");
  const delivery = source("src/modules/invitation/delivery.ts");

  assert.match(delivery, /\/client\/invite#token=/);
  assert.doesNotMatch(delivery, /\/client\/invite\?token=/);
  assert.match(views, /parseInvitationFragment\(window\.location\.hash\)/);
  assert.match(
    views,
    /window\.history\.replaceState\(window\.history\.state, "", window\.location\.pathname\)/,
  );
  assert.doesNotMatch(views, /[?&]token=/);
  // The token is held only in component state, never placed in a form field.
  assert.doesNotMatch(views, /name="(?:token|invitationToken)"/);
  assert.match(views, /setToken\(parsed\.token\)/);
});

test("reopened invitation links ignore stale challenge and acceptance responses", () => {
  const views = source("src/components/client/views.tsx");
  const inviteStart = views.indexOf("export function ClientInviteView");
  const inviteEnd = views.indexOf("export type ClientRelationshipView", inviteStart);
  assert.ok(inviteStart >= 0 && inviteEnd > inviteStart);
  const invite = views.slice(inviteStart, inviteEnd);
  const adoptStart = invite.indexOf("function adoptChangedFragment()");
  const requestStart = invite.indexOf("async function requestCode(");
  const acceptStart = invite.indexOf("async function accept()");
  const resetStart = invite.indexOf("function differentEmail()", acceptStart);
  assert.ok(
    adoptStart >= 0 &&
      requestStart > adoptStart &&
      acceptStart > requestStart &&
      resetStart > acceptStart,
  );
  const adopt = invite.slice(adoptStart, requestStart);
  const requestCode = invite.slice(requestStart, acceptStart);
  const accept = invite.slice(acceptStart, resetStart);

  assert.match(invite, /const invitationRevision = useRef\(0\);/);
  assert.match(
    adopt,
    /invitationRevision\.current \+= 1;[\s\S]*setToken\(parsed\.token\)/,
  );

  assert.match(
    requestCode,
    /const revision = invitationRevision\.current;\s*const requestToken = token;/,
  );
  assert.match(requestCode, /invitationToken: requestToken/);
  assert.match(
    requestCode,
    /await postJson\("\/api\/client\/invitations\/challenge"[\s\S]*if \(invitationRevision\.current !== revision\) return;[\s\S]*setChallengeId\(id\);/,
  );
  assert.match(
    requestCode,
    /catch \(error\) \{\s*if \(invitationRevision\.current !== revision\) return;/,
  );
  assert.match(
    requestCode,
    /finally \{\s*if \(invitationRevision\.current === revision\) setBusy\(false\);/,
  );

  assert.match(
    accept,
    /const revision = invitationRevision\.current;\s*const requestToken = token;\s*const requestEmail = email;\s*const requestChallengeId = challengeId;\s*const requestOtp = otp;/,
  );
  assert.match(
    accept,
    /invitationToken: requestToken,[\s\S]*email: requestEmail,[\s\S]*challengeId: requestChallengeId,[\s\S]*otp: requestOtp,/,
  );
  assert.match(
    accept,
    /await postJson\("\/api\/client\/invitations\/accept"[\s\S]*if \(invitationRevision\.current !== revision\) return;[\s\S]*window\.location\.replace\("\/client"\);/,
  );
  assert.match(
    accept,
    /catch \(error\) \{\s*if \(invitationRevision\.current !== revision\) return;/,
  );
});

test("client forms use POST, remain inert until hydration and never accept passwords", () => {
  const views = source("src/components/client/views.tsx");
  const forms = views.match(/<form\b/g) ?? [];
  const posts = views.match(/method="post"/g) ?? [];
  const busyAttrs = views.match(/aria-busy=\{busy \|\| !ready\}/g) ?? [];
  const prevents = views.match(/event\.preventDefault\(\)/g) ?? [];
  const hydrated = views.match(/useHydrated\(\)/g) ?? [];

  assert.equal(forms.length, 5);
  assert.equal(posts.length, forms.length);
  assert.equal(busyAttrs.length, forms.length);
  assert.equal(prevents.length, forms.length);
  assert.ok(hydrated.length >= 4);
  assert.doesNotMatch(views, /type="password"/);
  assert.doesNotMatch(views, /\/api\/auth\/sign-up/);
  // Every primary submit control is disabled until hydrated and idle.
  assert.match(views, /disabled=\{!ready \|\| busy \|\| !accepted\}/);
  assert.match(views, /disabled=\{!ready \|\| busy \|\| !termsAccepted\}/);
  assert.match(views, /disabled=\{!ready \|\| busy\}/);
});

test("client responses require confirmed success and use hard navigation safely", () => {
  const views = source("src/components/client/views.tsx");

  assert.ok((views.match(/data\.success !== true/g) ?? []).length >= 2);
  assert.match(views, /data\.termsVersion !== terms\.version/);
  assert.ok((views.match(/window\.location\.replace\("\/client"\)/g) ?? []).length >= 3);
  assert.match(views, /window\.location\.replace\(next\)/);
  assert.doesNotMatch(views, /window\.location\.assign/);
  assert.match(views, /pageshow/);
  assert.match(views, /event\.persisted/);
  assert.match(views, /Retry-After/);
  assert.match(views, /error\.retryAfter \?\? 60/);
  assert.match(views, /error\.status === 403\) router\.refresh\(\)/);

  const tailors = source("src/components/customer/customer-invitations.tsx");
  assert.match(tailors, /method: "POST"/);
  assert.doesNotMatch(tailors, /method:\s*"GET"/);
  const buttons = tailors.match(/<button\b[^>]*>/g) ?? [];
  assert.ok(buttons.length >= 7);
  for (const button of buttons) {
    assert.match(button, /type="button"/);
  }
});

test("client copy avoids delivery and eligibility claims while explaining recovery", () => {
  const views = source("src/components/client/views.tsx");

  assert.doesNotMatch(views, /has been sent/i);
  assert.doesNotMatch(views, /Code sent to/i);
  assert.match(views, /If this email has active client access, a six-digit code will be sent/);
  assert.match(views, /If this invitation matches this email, a six-digit code will be sent/);
  assert.match(views, /ask the business to reissue it and reopen the new link from your email/);
  assert.match(views, /Customer record:/);
});

test("client routes enforce server-side session classification and privacy metadata", () => {
  const layout = source("src/app/client/layout.tsx");
  const home = source("src/app/client/page.tsx");
  const login = source("src/app/client/login/page.tsx");
  const invite = source("src/app/client/invite/page.tsx");

  assert.match(layout, /robots: \{ index: false, follow: false \}/);
  assert.match(layout, /referrer: "no-referrer"/);
  assert.match(layout, /<noscript>/);
  assert.match(home, /loadClientPortal\(getDatabase\(\), session\)/);
  assert.match(login, /activeSessionSummary\(session\)/);
  assert.match(login, /<ClientSessionConflict/);
  assert.match(invite, /classifyClientInviteSession\(session\)/);
  assert.match(
    invite,
    /access\.state === "conflict"[\s\S]*<ClientSessionConflict/,
  );
  assert.match(
    invite,
    /activeClientEmail=\{access\.state === "client" \? access\.email : null\}/,
  );
});

test("authenticated clients can accept additional invitations for the same email without signing out", () => {
  const views = source("src/components/client/views.tsx");
  const inviteStart = views.indexOf("export function ClientInviteView");
  const inviteEnd = views.indexOf("export type ClientRelationshipView", inviteStart);
  assert.ok(inviteStart >= 0 && inviteEnd > inviteStart);
  const invite = views.slice(inviteStart, inviteEnd);

  assert.match(invite, /activeClientEmail: string \| null/);
  assert.match(
    invite,
    /activeClientEmail &&\s*targetEmail\.trim\(\)\.toLowerCase\(\) !== activeClientEmail/,
  );
  assert.match(invite, /setConflict\(true\)/);
  assert.match(invite, /setConflict\(false\)/);
  assert.match(
    invite,
    /if \(conflict\) \{[\s\S]*<ClientSessionConflict[\s\S]*mode="invite"/,
  );
  assert.match(invite, /error\.status === 403\) \{\s*setConflict\(true\);/);
  assert.match(
    views,
    /For your security, the invitation link is not stored after sign out; reopen the link from your email afterward\./,
  );
});

test("the canonical demonstration Terms document is rendered from server data", () => {
  assert.equal(CLIENT_TERMS_VERSION, "client-demo-2026-12-14");
  assert.equal(CLIENT_TERMS_DOCUMENT.version, CLIENT_TERMS_VERSION);

  const renderer = source("src/components/client/terms.tsx");
  const termsPage = source("src/app/client/terms/page.tsx");
  const invitePage = source("src/app/client/invite/page.tsx");
  const views = source("src/components/client/views.tsx");

  assert.match(renderer, /\{terms\.title\}/);
  assert.match(renderer, /\{terms\.version\}/);
  assert.match(renderer, /terms\.sections\.map/);
  assert.doesNotMatch(renderer, /Independently authorized customer relationships/);
  assert.match(termsPage, /CLIENT_TERMS_DOCUMENT/);
  assert.match(termsPage, /<ClientTermsDocument terms=\{CLIENT_TERMS_DOCUMENT\} \/>/);
  assert.match(
    invitePage,
    /<ClientInviteView[\s\S]*terms=\{CLIENT_TERMS_DOCUMENT\}[\s\S]*activeClientEmail=\{access\.state === "client" \? access\.email : null\}/,
  );
  assert.match(views, /termsVersion: terms\.version/);
  assert.match(views, /termsAccepted: true/);
});

test("client agreement views stay relationship-scoped, immutable and free of internal metadata", () => {
  const views = source("src/components/client/views.tsx");
  const agreements = source("src/components/client/agreements.tsx");
  const relationshipPage = source(
    "src/app/client/relationships/[relationshipId]/page.tsx",
  );
  const detailPage = source(
    "src/app/client/relationships/[relationshipId]/agreements/[agreementId]/page.tsx",
  );

  assert.match(
    views,
    /"\/client\/relationships\/" \+\s*encodeURIComponent\(relationship\.relationshipId\)/,
  );
  assert.match(relationshipPage, /loadClientPortal\(database, session\)/);
  assert.match(relationshipPage, /getClientRelationshipAgreementHistory/);
  assert.match(relationshipPage, /<ClientTermsGate terms=\{state\.terms\} \/>/);
  assert.match(relationshipPage, /<ClientAgreementUnavailable \/>/);
  assert.match(detailPage, /loadClientPortal\(database, session\)/);
  assert.match(detailPage, /getClientRelationshipAgreementVersion/);
  assert.match(detailPage, /getClientAgreementHistory/);
  assert.match(detailPage, /<ClientTermsGate terms=\{state\.terms\} \/>/);
  assert.match(detailPage, /<ClientAgreementUnavailable \/>/);
  assert.match(agreements, /<AgreementVersionDetails/);
  assert.match(
    agreements,
    /\/api\/client\/relationships\/[\s\S]*\/images/,
  );
  for (const forbidden of [
    "idempotencyKey",
    "requestFingerprint",
    "sourceRevision",
    "providerEnvironment",
    "providerPublicId",
    "providerAssetId",
    "draft",
  ]) {
    if (forbidden === "draft") {
      // Draft wording is allowed only in a negative privacy explanation.
      assert.doesNotMatch(agreements, /agreement\.(draft|sourceRevision)/);
    } else {
      assert.doesNotMatch(agreements, new RegExp(forbidden));
    }
  }
});

test("agreement decision and withdrawal forms stay inert before hydration and submit only POST requests", () => {
  const decision = source("src/components/client/agreement-decision.tsx");
  const withdrawal = source("src/components/agreement/agreement-withdrawal.tsx");

  for (const component of [decision, withdrawal]) {
    assert.match(component, /useHydrated\(\)/);
    assert.match(component, /event\.preventDefault\(\)/);
    assert.match(component, /method="post"/);
    assert.match(component, /aria-busy=\{/);
    assert.match(component, /method: "POST"/);
    assert.doesNotMatch(component, /method:\s*"GET"/);
    assert.doesNotMatch(component, /dangerouslySetInnerHTML|localStorage|sessionStorage/);
    assert.doesNotMatch(component, /\bactorUserId\b|\bclientRelationshipId\b/);
    // Every interactive control is disabled until hydration and while busy.
    assert.match(component, /const disabled = !ready \|\|/);
  }

  const decisionForms = decision.match(/<form\b/g) ?? [];
  assert.equal(decisionForms.length, 2);
  assert.equal(decision.match(/method="post"/g)?.length, 2);
  assert.equal(decision.match(/aria-busy=\{!ready \|\| busy !== null\}/g)?.length, 2);
  assert.match(decision, /\/api\/client\/relationships\//);
  assert.match(decision, /\/decision"/);
  assert.match(decision, /clientDecisionPayload\(decision, reason\)/);
  assert.match(decision, /decision === "APPROVED" && !approvalConfirmed/);
  assert.match(decision, /type="checkbox"/);
  assert.match(decision, /required/);
  assert.match(decision, /name="reason"/);
  assert.match(decision, /maxLength=\{AGREEMENT_DECISION_REASON_MAX\}/);
  assert.match(decision, /validateDecisionReason\(reason, false\)/);
  assert.match(decision, /disabled=\{disabled \|\| !approvalConfirmed\}/);
  assert.match(decision, /disabled=\{disabled\}/);
  assert.match(decision, /submitting\.current/);
  assert.match(decision, /response\.status === 401[\s\S]*\/client\/login/);
  assert.match(decision, /response\.status === 403[\s\S]*router\.refresh\(\)/);
  assert.match(decision, /response\.status === 404[\s\S]*router\.refresh\(\)/);
  assert.match(decision, /response\.status === 409[\s\S]*router\.refresh\(\)/);
  assert.match(decision, /Retry safely/);
  assert.match(decision, /router\.refresh\(\)/);

  const withdrawalForms = withdrawal.match(/<form\b/g) ?? [];
  assert.equal(withdrawalForms.length, 1);
  assert.match(withdrawal, /\/withdraw"/);
  assert.match(withdrawal, /withdrawalPayload\(reason\)/);
  assert.match(withdrawal, /validateDecisionReason\(reason, true\)/);
  assert.match(withdrawal, /name="reason"/);
  assert.match(withdrawal, /maxLength=\{AGREEMENT_DECISION_REASON_MAX\}/);
  assert.match(withdrawal, /disabled=\{disabled \|\| !confirmed \|\| reason\.trim\(\)\.length === 0\}/);
  assert.match(withdrawal, /type="checkbox"/);
  assert.match(withdrawal, /response\.status === 401[\s\S]*\/auth\/login/);
  assert.match(withdrawal, /response\.status === 409[\s\S]*router\.refresh\(\)/);
  assert.match(withdrawal, /Retry safely/);
  assert.match(withdrawal, /router\.refresh\(\)/);
});

test("agreement UI distinguishes drafts, pending versions, terminal decisions and effective agreements", () => {
  const details = source("src/components/agreement/agreement-version-details.tsx");
  const summary = source("src/components/agreement/agreement-status-summary.tsx");
  const agreements = source("src/components/client/agreements.tsx");
  const tailorPage = source(
    "src/app/workspace/orders/[id]/items/[itemId]/page.tsx",
  );
  const submission = source("src/components/order/agreement-submission.tsx");
  const ui = source("src/modules/agreement/decision-ui.ts");

  // Decided versions remain read-only; the client decision form is rendered
  // only for an undecided pending version in the detail page.
  assert.match(agreements, /canClientDecide\(agreement\) \?/);
  assert.match(agreements, /<ClientAgreementDecision/);
  assert.match(agreements, /headingLevel="h2"/);
  assert.match(details, /agreementStateLabel\(agreement\.state\)/);
  assert.match(details, /agreement\.effective/);
  assert.match(details, /Effective agreement/);
  assert.match(details, /Decision record/);
  assert.match(details, /Rejection reason/);
  assert.match(details, /Withdrawal reason/);
  assert.match(details, /agreementActorLabel\(decision\.actorType\)/);

  // Shared status summary reports state, effective version, decision date and
  // the latest visible reason without exposing internal identifiers.
  assert.match(summary, /agreementStatusLabel\(summary\.status\)/);
  assert.match(summary, /Current effective version/);
  assert.match(summary, /Latest decision date/);
  assert.match(summary, /summary\.latestDecision/);
  assert.match(summary, /decision\.reason/);
  for (const file of [summary, details, ui]) {
    assert.doesNotMatch(file, /actorUserId|clientRelationshipId/);
  }

  // Tailor workspace shows status, allows withdrawal only while pending, and
  // keeps decided versions read-only.
  assert.match(tailorPage, /agreementSubmissionBlock\(agreementVersions\)/);
  assert.match(tailorPage, /<AgreementStatusSummary/);
  assert.match(tailorPage, /<TailorAgreementWithdrawal/);
  assert.match(tailorPage, /canTailorWithdraw\(pending\) \?/);
  assert.match(tailorPage, /submissionBlock=\{submissionBlock\}/);
  assert.match(tailorPage, /Editable draft/);

  // Resubmission after rejection/withdrawal is allowed, while approval blocks
  // resubmission with explicit Task 13 amendment guidance.
  assert.match(ui, /export function agreementSubmissionBlock/);
  assert.match(ui, /return "approved"/);
  assert.match(ui, /return "pending"/);
  assert.match(
    submission,
    /This clothing item has an approved agreement and cannot be resubmitted as an initial submission\. Use the amendment section to propose changes to the effective agreement\./,
  );
  assert.match(
    submission,
    /Further revisions to an approved agreement require an\s+amendment submitted from the amendment section below\./,
  );
  assert.match(
    submission,
    /This clothing item already has a submitted agreement version awaiting a decision and cannot be submitted again\./,
  );
  assert.match(submission, /Submission blocked after approval/);
  assert.match(submission, /effectiveBlock === "approved"/);
});

test("Task 13E agreement amendment and change request forms stay inert before hydration and submit only POST requests", () => {
  const clientRequests = source("src/components/client/change-request.tsx");
  const decline = source("src/components/agreement/change-request-decline.tsx");
  const amendment = source("src/components/order/agreement-amendment.tsx");

  for (const component of [clientRequests, decline, amendment]) {
    assert.match(component, /"use client"/);
    assert.match(component, /useHydrated\(\)/);
    assert.match(component, /event\.preventDefault\(\)/);
    assert.match(component, /method="post"/);
    assert.match(component, /aria-busy=\{/);
    assert.match(component, /method: "POST"/);
    assert.doesNotMatch(component, /method:\s*"GET"/);
    assert.doesNotMatch(component, /dangerouslySetInnerHTML|localStorage|sessionStorage/);
    assert.match(component, /submitting\.current/);
    assert.match(component, /Retry safely/);
    assert.match(component, /router\.refresh\(\)/);
  }

  const createForms = clientRequests.match(/<form\b/g) ?? [];
  assert.equal(createForms.length, 2);
  assert.equal(clientRequests.match(/method="post"/g)?.length, 2);
  assert.equal(clientRequests.match(/aria-busy=\{!ready \|\| busy\}/g)?.length, 2);
  assert.match(clientRequests, /\/api\/client\/relationships\//);
  assert.match(clientRequests, /\/change-requests"/);
  assert.match(clientRequests, /\/withdraw"/);
  assert.match(clientRequests, /maxLength=\{AGREEMENT_CHANGE_TEXT_MAX\}/);
  assert.match(clientRequests, /validateChangeRequestMessage\(message\)/);
  assert.match(clientRequests, /changeRequestCreatePayload\(message, idempotencyKey\)/);
  assert.match(clientRequests, /changeRequestWithdrawalPayload\(\)/);
  assert.match(clientRequests, /const disabled = !ready \|\| busy \|\| finished;/);
  assert.match(clientRequests, /response\.status === 401[\s\S]*\/client\/login/);
  assert.match(clientRequests, /response\.status === 403[\s\S]*router\.refresh\(\)/);
  assert.match(clientRequests, /response\.status === 409[\s\S]*router\.refresh\(\)/);
  assert.match(clientRequests, /type="checkbox"/);
  assert.match(clientRequests, /required/);
  assert.match(clientRequests, /idempotencyKey/);
  assert.match(clientRequests, /same request will not create a duplicate/);

  const declineForms = decline.match(/<form\b/g) ?? [];
  assert.equal(declineForms.length, 1);
  assert.equal(decline.match(/method="post"/g)?.length, 1);
  assert.match(decline, /\/change-requests\//);
  assert.match(decline, /\/decline"/);
  assert.match(decline, /changeRequestDeclinePayload\(reason\)/);
  assert.match(decline, /validateChangeRequestDeclineReason\(reason\)/);
  assert.match(decline, /maxLength=\{AGREEMENT_CHANGE_TEXT_MAX\}/);
  assert.match(decline, /name="reason"/);
  assert.match(decline, /const disabled = !ready \|\| busy \|\| finished;/);
  assert.match(decline, /response\.status === 401[\s\S]*\/auth\/login/);
  assert.match(decline, /response\.status === 409[\s\S]*router\.refresh\(\)/);

  const amendmentForms = amendment.match(/<form\b/g) ?? [];
  assert.equal(amendmentForms.length, 1);
  assert.equal(amendment.match(/method="post"/g)?.length, 1);
  assert.match(amendment, /\/api\/orders\//);
  assert.match(amendment, /\/amendments"/);
  assert.match(amendment, /maxLength=\{AGREEMENT_CHANGE_TEXT_MAX\}/);
  assert.match(amendment, /validateAmendmentReason\(reason\)/);
  assert.match(amendment, /amendmentSubmissionPayload\(\{/);
  assert.match(amendment, /expectedRevision: readiness\.revision/);
  assert.match(amendment, /expectedFabricAssetId: readiness\.fabricAssetId/);
  assert.match(amendment, /expectedStyleAssetId: readiness\.styleAssetId/);
  assert.match(amendment, /expectedEffectiveAgreementVersionId: effective\.id/);
  assert.match(amendment, /changeRequestId: linkedRequestId/);
  assert.match(amendment, /changedAgreementTerms\(/);
  assert.match(amendment, /changedTerms\.length === 0/);
  assert.match(amendment, /readiness\.effectivePictureChanges/);
  const amendmentUi = source("src/modules/agreement/amendment-ui.ts");
  assert.match(amendmentUi, /pictureChanges\.fabric/);
  assert.match(amendmentUi, /pictureChanges\.style/);
  assert.doesNotMatch(amendmentUi, /sameImageFile|left\.bytes === right\.bytes/);
  assert.match(amendment, /name="reason"/);
  assert.match(amendment, /name="changeRequestId"/);
  assert.match(amendment, /type="checkbox"/);
  assert.match(amendment, /const disabled = !ready \|\| busy \|\| effectiveBlock !== null;/);
  assert.match(amendment, /response\.status === 401[\s\S]*\/auth\/login/);
  assert.match(amendment, /response\.status === 409[\s\S]*router\.refresh\(\)/);
  assert.match(amendment, /idempotencyKey/);
  assert.match(amendment, /same request will not create a duplicate/);
});

test("Task 13E tailor and client views load allowlisted history and keep drafts private", () => {
  const clientRelationshipPage = source(
    "src/app/client/relationships/[relationshipId]/page.tsx",
  );
  const clientDetailPage = source(
    "src/app/client/relationships/[relationshipId]/agreements/[agreementId]/page.tsx",
  );
  const agreements = source("src/components/client/agreements.tsx");
  const tailorPage = source(
    "src/app/workspace/orders/[id]/items/[itemId]/page.tsx",
  );
  const changeRequests = source(
    "src/components/agreement/agreement-change-requests.tsx",
  );
  const summary = source("src/components/agreement/agreement-status-summary.tsx");
  const details = source("src/components/agreement/agreement-version-details.tsx");

  assert.match(clientRelationshipPage, /getClientRelationshipAgreementHistory\(/);
  assert.match(clientDetailPage, /getClientAgreementHistory\(/);
  assert.doesNotMatch(clientRelationshipPage, /getClientRelationshipAgreementHistory[\s\S]*draft/i);
  assert.match(agreements, /effectiveAgreement\(group\.versions\)/);
  assert.match(agreements, /pendingAgreement\(group\.versions\)/);
  assert.match(agreements, /Effective agreement/);
  assert.match(agreements, /Pending amendment/);
  assert.match(agreements, /Historical agreement versions/);
  assert.match(agreements, /<ClientChangeRequestForm/);
  assert.match(agreements, /<ClientChangeRequestWithdrawal/);
  assert.match(agreements, /canClientWithdrawChangeRequest\(request, group\.amendments\)/);
  assert.match(agreements, /canClientRequestChanges\(group\.versions\)/);
  assert.match(agreements, /<AgreementChangeRequestList/);

  assert.match(tailorPage, /getItemAgreementHistory\(/);
  assert.match(tailorPage, /effectiveAgreement\(agreementVersions\)/);
  assert.match(tailorPage, /pendingAgreement\(agreementVersions\)/);
  assert.match(tailorPage, /agreementAmendmentBlock\(agreementVersions\)/);
  assert.match(tailorPage, /eligibleChangeRequestsForAmendment\(/);
  assert.match(tailorPage, /<AgreementAmendment/);
  assert.match(tailorPage, /<AgreementChangeRequestList/);
  assert.match(tailorPage, /<ChangeRequestDecline/);
  assert.match(tailorPage, /canTailorDeclineChangeRequest\(request, amendments\)/);
  assert.match(tailorPage, /Effective agreement/);
  assert.match(tailorPage, /Pending amendment proposal/);
  assert.match(tailorPage, /Historical agreement versions/);
  assert.match(tailorPage, /changeRequests=\{changeRequests\}/);
  assert.match(tailorPage, /amendments=\{amendments\}/);

  assert.match(changeRequests, /changeRequestStatusLabel\(request\.status\)/);
  assert.match(changeRequests, /amendmentStatusLabel\(amendment\.status\)/);
  assert.match(changeRequests, /Decline reason/);
  assert.match(changeRequests, /resolutionReason/);
  assert.match(changeRequests, /Linked amendment attempts/);
  assert.match(summary, /summarizeChangeRequestStatuses\(changeRequests\)/);
  assert.match(summary, /Pending amendment reason/);
  assert.match(details, /Amendment reason/);
  assert.match(details, /Base version replaced/);
  assert.match(details, /agreement\.amendment\.baseVersion/);

  for (const file of [agreements, changeRequests, summary, details]) {
    assert.doesNotMatch(
      file,
      /actorUserId|requestFingerprint|submittedByUserId|recordedByUserId|resolvedByUserId/,
    );
  }
});

test("Task 13E amendment preparation links guide the tailor through the existing draft editor", () => {
  const tailorPage = source(
    "src/app/workspace/orders/[id]/items/[itemId]/page.tsx",
  );
  const amendment = source("src/components/order/agreement-amendment.tsx");
  const form = source("src/components/order/clothing-item-form.tsx");
  const orderStyles = source("src/components/order/order.module.css");
  const amendmentUi = source("src/modules/agreement/amendment-ui.ts");

  // Eligible open requests link directly to the existing draft section while
  // keeping the selected request in the URL, and no second editor is created.
  assert.match(tailorPage, /searchParams/);
  assert.match(tailorPage, /selectedChangeRequestForAmendment\(/);
  assert.match(tailorPage, /initialSelectedRequestId=\{initialSelectedRequestId\}/);
  assert.match(tailorPage, /amendmentPreparationHref\(profile\.id, detail\.id, request\.id\)/);
  assert.match(tailorPage, /canPrepareAmendmentForRequest\(request, amendments, amendmentBlock\)/);
  assert.match(tailorPage, /Prepare amendment/);
  assert.match(tailorPage, /Update the draft, save your changes, then review and submit the amendment\./);
  assert.match(tailorPage, /id="edit-item-heading"/);
  assert.match(amendmentUi, /#edit-item-heading/);
  assert.match(tailorPage, /Record a new measurement version/);
  assert.match(tailorPage, /measurementHistoryHref/);
  assert.match(tailorPage, /Review and submit amendment/);
  assert.match(tailorPage, /effective approved agreement/);
  assert.equal(tailorPage.match(/<ClothingItemForm\b/g)?.length, 1);
  assert.equal(tailorPage.match(/<AgreementAmendment\b/g)?.length, 1);
  assert.match(orderStyles, /\.requestActions\s*\{/);
  assert.match(orderStyles, /\.amendmentGuide\s*\{/);
  assert.match(orderStyles, /\.nextStep\s*\{/);

  // Existing draft editor explains each editable draft term and how to record
  // new measurements without implying saved versions can be edited.
  assert.match(form, /Choose a saved measurement version for this customer\./);
  assert.match(form, /record a new version in the customer&apos;s measurement\s+history first/);
  assert.match(form, /Choose the proposed delivery date\./);
  assert.match(form, /This is a draft proposed\s+price only\./);

  // The amendment form keeps the initial selection in sync with the URL and
  // preserves manual selections across refreshes with unchanged query input.
  assert.match(amendment, /initialSelectedRequestId\?: string \| null/);
  assert.match(amendment, /const incomingSelection = initialSelectedRequestId \?\? "";/);
  assert.match(amendment, /if \(selection\.incoming !== incomingSelection\)/);
  assert.match(amendment, /value=\{linkedRequestId \?\? ""\}/);
  assert.match(amendment, /stays selected when you save draft changes or replace pictures/);
  assert.match(amendment, /tailor-initiated amendment/);
  assert.match(amendment, /Edit draft terms or replace pictures/);
  assert.match(amendment, /#edit-item-heading/);
  assert.match(amendment, /Review and submit the amendment/);
  assert.match(amendment, /Effective agreement version \{effective\.version\} remains in force/);
  assert.match(amendment, /Changes from effective agreement version \{effective\.version\}/);
});
