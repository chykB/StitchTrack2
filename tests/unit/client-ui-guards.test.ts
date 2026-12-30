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
  "src/app/client/relationships/[relationshipId]/page.tsx",
  "src/app/client/relationships/[relationshipId]/agreements/[agreementId]/page.tsx",
  "src/components/customer/customer-invitations.tsx",
  "src/components/agreement/agreement-withdrawal.tsx",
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
  assert.match(relationshipPage, /listClientRelationshipAgreementVersions/);
  assert.match(relationshipPage, /<ClientTermsGate terms=\{state\.terms\} \/>/);
  assert.match(relationshipPage, /<ClientAgreementUnavailable \/>/);
  assert.match(detailPage, /loadClientPortal\(database, session\)/);
  assert.match(detailPage, /getClientRelationshipAgreementVersion/);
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
  assert.match(tailorPage, /canTailorWithdraw\(agreement\) \?/);
  assert.match(tailorPage, /submissionBlock=\{submissionBlock\}/);
  assert.match(tailorPage, /Editable draft/);

  // Resubmission after rejection/withdrawal is allowed, while approval blocks
  // resubmission with explicit Task 13 amendment guidance.
  assert.match(ui, /export function agreementSubmissionBlock/);
  assert.match(ui, /return "approved"/);
  assert.match(ui, /return "pending"/);
  assert.match(
    submission,
    /This clothing item has an approved agreement and cannot be resubmitted until amendments are available\./,
  );
  assert.match(
    submission,
    /Approved terms are locked\. Further revisions to an approved agreement require an\s+amendment, which is not available yet\./,
  );
  assert.match(
    submission,
    /This clothing item already has a submitted agreement version awaiting a decision and cannot be submitted again\./,
  );
  assert.match(submission, /Submission blocked after approval/);
  assert.match(submission, /effectiveBlock === "approved"/);
});
