# StitchTrack Product Requirements Document

**Version:** 2.1
**Status:** V1 working specification, pending approval
**Platform:** Mobile-first web application
**Target market:** Nigeria
**Target users:** Independent tailors, small fashion studios, and their clients
**Product stage:** Complete, deployable MVP

## 1. Product Overview

StitchTrack helps tailoring businesses manage customers, measurements, clothing orders, fabric and style references, agreements, payments, and delivery commitments.

Tailors can organize their work in one place. Clients can securely access their own dashboards without creating passwords to review orders, approve agreements, request changes, and track delivery progress.

StitchTrack addresses operational problems such as missed delivery dates, forgotten measurements, lost design references, and disagreements about what was originally agreed.

An initial interview with a fashion studio worker identified managing multiple delivery dates as a significant challenge. Further user research is needed to validate the other identified problems.

StitchTrack operates as a subscription-based software product. Tailoring businesses pay StitchTrack for access to its services.

Payments between clients and tailors happen outside StitchTrack and are recorded manually.

StitchTrack is not a fashion marketplace, clothing design application, inventory management system, or accounting platform.

### 1.1 V1 Objective

Deliver a complete application that allows a tailoring business to:

1. Register, verify its email, and establish a business account.
2. Subscribe to StitchTrack.
3. Add and manage customers.
4. Record and reuse measurements.
5. Create orders containing multiple clothing items.
6. Upload fabric and style pictures.
7. Prepare agreements for client approval.
8. Manage changes, fittings, and adjustments.
9. Record payments received directly from clients.
10. Track clothing production and delivery.
11. Receive delivery reminders.
12. Manage subscription billing.
13. Use a mobile-friendly dashboard.

Clients must be able to receive invitations, securely access their dashboards, review and approve agreements, request changes, and monitor orders.

V1 is complete only when the core workflows operate together in a deployed application.

## 2. Users and Access

StitchTrack has two primary V1 user types: **Tailor** and **Client**.

### 2.1 Tailor

A tailor creates an account using an email address and password.

The tailor can:

- Create and manage a tailoring business profile.
- Manage their StitchTrack subscription.
- Create and update customer records.
- Record customer measurements.
- Create orders and clothing items.
- Upload fabric and style pictures.
- Prepare agreements and amendments.
- Record fittings and adjustments.
- Record customer payments received outside StitchTrack.
- Manage production and delivery progress.
- Receive reminders and notifications.
- Review historical agreements and changes.

V1 supports one primary owner per tailoring business. Additional staff roles and advanced permissions are excluded.

### 2.2 Client

Clients do not create passwords or complete traditional registration forms.

They access StitchTrack through verified invitations and email verification.

An authorized client can:

- View orders from securely linked tailoring businesses.
- Review measurements and clothing details included in agreements.
- View fabric and style pictures.
- Approve or reject agreements.
- Request changes.
- Track production and delivery progress.
- View recorded payments and outstanding balances.
- Review previous agreements and approved changes.

Clients cannot edit tailor-owned payment records, delivery events, or submitted agreements.

### 2.3 Business and Client Isolation

Each tailoring business owns its customer and order records.

A tailor cannot access another business's private records.

A client may be associated with multiple tailoring businesses, but each relationship requires separate authorization.

Matching email addresses, names, or phone numbers must never automatically grant access to a business relationship.

Access restrictions must be enforced on the server.

Record identifiers alone must not establish authorization.

## 3. Authentication and Account Management

### FR-01: Tailor Registration

A new tailor must be able to:

1. Enter their name, email address, and password.
2. Accept the current approved Platform Terms.
3. Submit valid registration details.
4. Receive a six-digit email verification code.
5. Verify ownership of the email address.
6. Create or complete their business profile.
7. Continue to subscription setup.

The system must securely protect passwords using a modern, approved password-hashing algorithm.

Plaintext passwords and reversible password storage are prohibited.

Unverified accounts cannot access protected business features.

Email verification does not grant access to an existing tailoring business without authorization.

### FR-02: Email Verification

Verification requirements:

| Setting | Requirement |
|---|---|
| Verification code | 6 digits |
| Code validity | 5 minutes |
| Invalid attempts | Maximum 3 per code |
| Resend cooldown | 60 seconds |
| Rate limiting | Per account/email and IP |
| Code handling | Preserve leading zeros |

Verification codes must be protected against guessing, replay, and unauthorized reuse.

Codes and authentication secrets must not appear in logs or API responses.

Invalid or expired codes must produce safe error messages.

### FR-03: Tailor Login and Recovery

Tailors sign in using email and password.

V1 must support:

- Secure login.
- Logout.
- Password recovery through verified email.
- Password reset.
- Session expiration.
- Session revocation.
- Protection against repeated unauthorized login attempts.

Tailor sessions have a fixed seven-day absolute lifetime without automatic extension.

Logout revokes the current session.

Password reset revokes existing sessions.

Account deletion requests must revoke access according to the approved deletion process.

Authentication sessions must be protected from unauthorized access and misuse.

### FR-04: Client Invitations and Passwordless Access

Clients access StitchTrack without passwords.

The process is:

1. The tailor creates a customer record.
2. The tailor confirms the intended client's contact email.
3. The tailor sends a private invitation.
4. The client opens the invitation and enters their email.
5. The client receives a six-digit verification code.
6. The client verifies their email.
7. StitchTrack establishes the authorized client-to-business relationship.
8. The client enters their dashboard.

Invitation requirements:

- Single-use.
- Expires after 72 hours.
- Bound to the intended customer and tailoring business.
- Cannot authorize another business relationship.
- Cannot be reused after successful acceptance.

The invitation must be delivered through a channel the tailor has confirmed with the intended client.

Email verification proves control of the address. The invitation separately authorizes access to the business relationship.

Client sessions have a fixed seven-day absolute lifetime.

Expired sessions require renewed authentication.

Incorrect email addresses require correction through a new verification process.

A customer record may exist without an email address, but the customer cannot access the client portal or digitally approve an agreement until secure access is established.

### FR-05: Client Identity

One verified client identity may be linked to multiple tailoring businesses.

However:

- Each business relationship requires a separate verified invitation.
- Matching customer contact information does not automatically merge records.
- Phone number matches cannot authenticate clients.
- A client cannot access another client's records.
- A tailor cannot approve agreements on a client's behalf.
- A client cannot gain access to an unrelated business through a guessed identifier.

The system must protect client identity and access throughout account recovery and invitation correction.

## 4. Business and Customer Management

### FR-06: Business Profile

A verified tailor can create and maintain a business profile.

The profile includes:

- Business name.
- Contact email.
- Optional phone number.
- Business timezone.
- Optional logo.

V1 permits exactly one primary owner per business. A tailor account can own a maximum
of one business. Multiple business ownership is outside V1 and may be reconsidered
in a future version if validated user demand exists.

Business logo upload and editing are deferred from Task 05 to Task 09, when secure
Cloudinary storage and logo-specific visibility and validation requirements are
approved. Business creation must work without a logo. Task 05 does not accept logo
URLs or other logo fields in profile requests.

A business defaults to the Africa/Lagos timezone.

The configured timezone controls delivery reminder scheduling.

### FR-07: Customer Records

A tailor can create, view, and update customer records.

Each customer record includes:

- Full name, required.
- Phone number, optional.
- Email address, optional.
- Notes, optional.

A customer record belongs to one tailoring business.

Customers with the same contact details must not automatically be merged.

Customer records with existing orders, payment history, or agreements cannot be silently deleted.

A valid email address is required before issuing a client portal invitation.

## 5. Orders, Measurements, and Images

### FR-08: Orders and Clothing Items

A tailor can create orders for existing customers.

An order may contain multiple individual clothing items.

Each clothing item includes:

- Clothing description.
- Fabric reference.
- Style reference.
- Measurement version.
- Agreement history.
- Price.
- Delivery date.
- Production status.

Each clothing item maintains its own approved terms and delivery progress.

An order can contain items at different stages.

The application must distinguish draft values from approved values.

An incomplete or unapproved order total must not be presented as the final payable amount.

### FR-09: Measurement History

Tailors can record measurements in centimetres or inches.

Measurements belong to a customer and can be reused for later orders.

Each measurement-taking event creates a new version.

Previous measurement versions cannot be overwritten.

Submitted agreements must reference the exact measurement version used.

Later measurement updates must not alter existing approved agreements.

### FR-10: Fabric and Style Pictures

Each clothing item requires:

- One fabric picture showing the selected fabric.
- One style picture showing the intended clothing design.

Both pictures are mandatory before submitting an agreement for approval.

The tailor may add descriptive notes for the fabric and style.

The tailor and client must be able to view both pictures on the order details screen and during agreement review.

Submitted agreements must preserve the exact fabric and style picture references presented to the client.

If either picture changes after approval, a new agreement version and client approval are required.

Later agreement versions may reuse unchanged pictures.

## 6. Agreements and Changes

### FR-11: Agreements

The tailor prepares an agreement for each clothing item.

An agreement contains:

- Clothing description.
- Fabric picture.
- Style picture.
- Measurement version.
- Price.
- Delivery date.
- Relevant notes.

Draft agreements may be edited before submission.

Submitted agreement versions are immutable.

Each submitted version can have only one final resolution:

- Approved.
- Rejected.
- Withdrawn.

Only the securely authenticated and linked client may approve or reject an agreement.

The tailor cannot approve on the client's behalf.

The approved version becomes the effective agreement for the clothing item.

Earlier versions remain accessible.

Concurrent decisions must not create contradictory effective agreements.

### FR-12: Changes and Amendments

Clients can request changes to clothing items.

The tailor reviews the request and proposes an amendment when approved terms would change.

Changes requiring client approval include:

- Fabric.
- Style.
- Measurements.
- Price.
- Delivery date.

Approval establishes a new effective agreement version.

Rejection preserves the existing approved agreement.

Previous versions and decisions remain available.

### FR-13: Fittings and Adjustments

Tailors can record:

- Fitting date.
- Fitting notes.
- Adjustments made.
- Relevant observations.

Simple adjustments that do not change approved terms do not require another agreement.

Adjustments affecting approved terms must follow the amendment process.

Fitting and adjustment history must remain associated with the relevant clothing item.

## 7. Manual Customer Payments

### FR-14: Payment Records

Clients pay tailoring businesses directly through cash, bank transfer, POS, or another agreed method.

StitchTrack does not collect or process these payments.

The tailor records:

- Amount received.
- Payment date.
- Payment method.
- Optional reference.
- Optional note.

StitchTrack calculates total recorded payments and outstanding balances.

For a multi-item order, the approved total is the sum of the effective approved prices.

If some items lack approved prices, the system must show that the total is incomplete.

Clients must see:

**"Payment recorded by tailor. Not independently verified by StitchTrack."**

Payment records cannot be silently overwritten or deleted.

Corrections must use reversing entries with a reason and recorded actor.

Refunds occur outside StitchTrack and are recorded separately.

Overpayments appear as credits requiring review.

Duplicate requests must not create duplicate payment records.

All monetary calculations must preserve exact decimal values.

## 8. Delivery Management

### FR-15: Delivery Tracking

Each clothing item has an individual delivery status.

V1 states:

- `NOT_STARTED`
- `IN_PROGRESS`
- `READY`
- `DELIVERED`
- `CANCELLED`

Tailors update production progress.

Delivery confirmation records the actor and actual delivery time.

Before agreement approval, a tailor may cancel an item with a recorded reason.

After approval, cancellation requires explicit client agreement and documentation of payment consequences.

Only approved amendments may change the effective delivery date.

Delivered and cancelled items must not generate future delivery reminders.

### FR-16: Delivery Reminders

Tailors receive reminders through:

- In-app notifications.
- Email.

Default schedule:

| Reminder | Time |
|---|---|
| Upcoming delivery | 9 AM, one calendar day before the approved delivery date |
| Overdue delivery | 9 AM, one calendar day after the approved delivery date, if still undelivered |

Times use the business's configured timezone.

The system must:

- Generate reminders using the effective approved delivery date.
- Avoid duplicate logical reminders.
- Suppress obsolete reminders after approved date changes.
- Stop future reminders after delivery or cancellation.
- Preserve in-app notifications.
- Record email delivery attempts and failures.
- Retry eligible failed deliveries.
- Continue processing orders when email delivery fails.

Reminders must operate even when the tailor is not using StitchTrack.

## 9. Dashboards

### FR-17: Tailor Dashboard

The tailor dashboard displays:

- Upcoming deliveries.
- Overdue clothing items.
- Orders in progress.
- Pending client approvals.
- Recorded outstanding balances.
- Unread notifications.
- Subscription status.

Opening an order shows:

- Customer information.
- Clothing items.
- Fabric and style pictures.
- Measurements.
- Effective agreement.
- Agreement history.
- Payment history.
- Delivery progress.
- Changes and approvals.

The interface must clearly distinguish pending, completed, overdue, and unavailable information.

### FR-18: Client Dashboard

A client can access orders across securely linked tailoring businesses.

For each clothing item, display:

- Tailoring business.
- Clothing description.
- Fabric picture.
- Style picture.
- Approved price.
- Approved delivery date.
- Current production progress.
- Recorded payments.
- Outstanding balance.
- Agreement approval status.

Clients can open complete agreement history, approve pending proposals, or request changes.

Clients cannot modify approved agreements or tailor-owned payment and delivery records.

## 10. StitchTrack Subscription Billing

### FR-19: Subscription Plans and Checkout

StitchTrack charges tailoring businesses for access to the platform.

V1 supports:

- One monthly subscription plan.
- Nigerian naira billing.
- One active subscription per tailoring business.
- Secure hosted payment checkout.
- Recurring payment consent.
- Subscription and payment history.

**Paystack is the selected V1 payment provider.**

The proposed monthly price is ₦15,000, subject to approval before live billing.

The checkout interface must disclose:

- Subscription amount.
- Billing interval.
- Recurring payment terms.
- Cancellation terms.
- Relevant policies.

Tailors must explicitly agree to recurring billing before subscribing.

StitchTrack must not collect or store payment card details directly.

### FR-20: Subscription Verification

A checkout initialization or browser redirect does not prove successful payment.

Before activating a subscription, StitchTrack must independently verify:

- Payment provider environment.
- Transaction reference.
- Payment status.
- Expected amount.
- Currency.
- Subscription plan.
- Business attribution.
- Relevant subscription identity.

The system must protect against duplicate processing and contradictory subscription states.

Unverified payments must not grant paid access.

### FR-21: Subscription Lifecycle

V1 must support:

- Initial subscription.
- Pending payment.
- Active subscription.
- Renewal.
- Failed renewal.
- Cancellation request.
- Cancellation confirmation.
- Subscription expiry or termination.
- Billing history.
- Payment under review.

A failed or pending transaction must not be treated as successful.

Confirmed cancellation must stop future renewals without incorrectly removing already-paid access.

Subscription history must remain available to the authorized business owner.

### FR-22: Subscription Access

A registered tailor must be able to access the account sufficiently to:

- Complete business setup.
- Subscribe.
- Review billing status.
- Manage subscription cancellation.
- Resolve billing problems.
- Access relevant account and support information.

Access to paid business features depends on the approved subscription policy.

The product must define consistent behavior for:

- New accounts without subscriptions.
- Pending checkout.
- Active subscriptions.
- Failed renewals.
- Cancelled subscriptions.
- Expired subscriptions.
- Payments under review.

An expired or cancelled subscription must not automatically delete customers, orders, agreements, pictures, or financial records.

Trial availability, grace periods, read-only access, and reactivation rules require explicit approval.

### FR-23: Subscription Reliability and Recovery

The application must:

- Verify payment notifications from the provider.
- Reject unauthenticated notifications.
- Process duplicate notifications safely.
- Handle notifications arriving out of order.
- Preserve financial history.
- Reconcile uncertain payments.
- Avoid duplicate charges.
- Handle interrupted or abandoned checkouts.
- Prevent contradictory subscription states.
- Provide a controlled recovery path when provider outcomes are uncertain.

A failed or abandoned transaction status must not automatically be treated as proof that the transaction can never complete.

When transaction finality cannot be established, the operation must remain under review.

Uncertain operations must not be automatically retried in a manner that could create duplicate charges.

A closure or recovery process must account for late successful payments.

Where automatic resolution is unsafe, StitchTrack must provide an operational review procedure.

## 11. Image Storage and Retention

### FR-24: Image Storage

Fabric and style pictures must be stored securely.

Requirements:

- Private or access-controlled access.
- Authorization before viewing.
- JPEG, PNG, and WebP support.
- Maximum file size of 3 MB per picture.
- Safe file validation.
- Efficient display on mobile devices.

Image optimization must not materially distort fabric colours or conceal important design details.

### FR-25: Image Retention

Proposed image lifecycle:

1. Pictures remain accessible during active orders.
2. Orders are archived 30 days after confirmed delivery.
3. Archived history remains accessible.
4. Tailors receive advance notice of eligible picture deletion.
5. Eligible picture files are deleted 12 months after delivery unless a valid preservation requirement applies.
6. Minimum necessary non-image agreement history remains after deletion.

Deletion notice must be provided approximately 30 days in advance.

Disputes, outstanding orders, and legitimate preservation requirements may prevent deletion.

Deletion must not proceed when eligibility or required cleanup verification is uncertain.

The policy must pass privacy and legal review before processing real customer information.

### FR-26: Account Deletion and Data Protection

Users must be able to request account deletion.

The approved deletion process must:

- Restrict account access when appropriate.
- Revoke relevant sessions.
- Protect unrelated businesses and other users.
- Consider outstanding orders and disputes.
- Preserve legally required records.
- Avoid irreversible deletion when retention obligations are unresolved.
- Verify external file cleanup before claiming completion.

The application must provide appropriate privacy notices and data-handling information.

## 12. Non-Functional Requirements

### 12.1 Security

StitchTrack must:

- Authenticate users securely.
- Authorize access on the server.
- Protect passwords using an approved password-hashing approach.
- Protect authentication sessions.
- Rate-limit sensitive authentication operations.
- Prevent unauthorized cross-business and cross-client access.
- Protect private images and measurements.
- Preserve agreement history.
- Validate submitted data.
- Protect payment notifications and financial records.
- Avoid exposing credentials or personal information in logs.
- Use secure connections for production access.
- Protect against common web vulnerabilities.

### 12.2 Reliability and Data Integrity

StitchTrack must:

- Preserve important business records.
- Prevent conflicting agreement approvals.
- Avoid duplicate manual payment records.
- Avoid duplicate subscription charges.
- Preserve financial audit history.
- Recover safely from interrupted operations.
- Avoid duplicate logical reminders.
- Record important failures for investigation.
- Support database backups and recovery.

### 12.3 Performance and Usability

The application must:

- Be mobile-first.
- Work reasonably on slower networks.
- Provide responsive interfaces.
- Display useful loading, error, and empty states.
- Keep core workflows understandable for nontechnical users.
- Minimize unnecessary steps.
- Make subscription status, delivery commitments, and pending approvals easy to understand.

### 12.4 Accessibility

Interfaces must provide:

- Clear labels.
- Keyboard-accessible controls.
- Visible focus states.
- Readable text and adequate contrast.
- Clear validation messages.
- Accessible navigation and form feedback.

### 12.5 Operational Requirements

The application must support:

- Development and testing environments separate from production.
- Reliable deployment.
- Secure configuration and credentials.
- Scheduled delivery reminders.
- Transactional email delivery.
- Private image storage.
- Subscription payment notifications.
- Database backups.
- Basic monitoring and operational troubleshooting.

The technical design will specify how these requirements are implemented.

## 13. V1 Scope Exclusions

The following are excluded from V1:

- Fashion marketplace.
- Fabric inventory.
- Clothing design tools.
- Advanced accounting.
- Staff management and advanced staff permissions.
- WhatsApp and SMS automation.
- AI-generated responses.
- Vector search or RAG.
- Payment gateway processing between clients and tailors.
- Offline synchronization.
- Multiple subscription providers.
- Multiple pricing tiers.
- Coupons and referral systems.
- Native mobile applications.

Features outside this scope require explicit product approval.

## 14. Success Metrics

The initial launch should measure:

1. Percentage of active clothing items with approved delivery dates.
2. Percentage of eligible reminders processed on time.
3. Percentage of approved changes with complete preserved history.
4. Percentage of sampled manual payment balances matching external evidence.
5. Percentage of businesses continuing to record orders after four weeks.
6. Percentage of successful client invitation and verification journeys.
7. Percentage of subscription payment events reconciled correctly.
8. Subscription checkout completion and renewal success rates.
9. Frequency of manual intervention required for billing failures.

Targets must be established during launch planning.

## 15. Risks

| Risk | Mitigation |
|---|---|
| Unauthorized client or business access | Verified invitations and server-side authorization |
| Lost agreement evidence | Immutable agreement versions and controlled image retention |
| Incorrect payment balances | Exact calculations and preserved correction history |
| Missed or repeated reminders | Persistent reminder state and controlled retries |
| Low client adoption | Passwordless access and mobile-first design |
| Email delivery failures | Retry handling and in-app notification fallback |
| Subscription disputes | Verified transactions, billing records and explicit consent |
| Duplicate subscription charges | Idempotency and controlled reconciliation |
| Payment provider downtime | Safe pending states and recovery procedures |
| Data loss | Backups and verified recovery |
| Excessive implementation complexity | Focused scope and architectural review |

## 16. Decisions Required Before Launch

The following decisions must be approved before their related capabilities become available to real customers.

### 16.1 Commercial Decisions

- Final monthly subscription price.
- Free-trial policy, if any.
- Subscription grace period.
- Failed-renewal access policy.
- Cancellation effective-date rules.
- Refund and dispute policy.
- Read-only access after subscription expiry.
- Subscription reactivation rules.
- Applicable fees and tax treatment.

No free trial or grace period may be introduced without approval.

### 16.2 Legal and Privacy Decisions

- Final Platform Terms.
- Privacy Notice.
- Subscription terms and recurring billing disclosures.
- Cancellation policy.
- Image retention and deletion policy.
- Account deletion procedures.
- Data export procedures.
- Business operator identity and contact details.

The initial operator is an individual. The application must not assume an incorporated business or invent registration details.

### 16.3 Operational Decisions

- Production hosting.
- Email delivery service.
- Private image storage service.
- Database backup and recovery arrangements.
- Reminder scheduling.
- Payment provider production configuration.
- Monitoring and incident response.
- Customer support process.

### 16.4 Product Decisions

- Initial pilot group.
- Final reminder delivery times.
- Onboarding guidance.
- Initial success targets.

Unresolved decisions must be tracked in the implementation plan. They must not be silently invented during coding.

## 17. Definition of a Complete V1

StitchTrack V1 is complete when the following workflows operate successfully in the deployed application.

### 17.1 Tailor Journey

A new tailor can:

1. Register and verify email ownership.
2. Create a business profile.
3. Subscribe to StitchTrack.
4. Sign in and access the dashboard.
5. Create a customer.
6. Record customer measurements.
7. Upload fabric and style pictures.
8. Create a multi-item clothing order.
9. Submit an agreement.
10. Review the client's approval or change request.
11. Record payments received outside StitchTrack.
12. Update production and delivery progress.
13. Receive the appropriate reminders.
14. Review subscription status and billing history.
15. Request subscription cancellation.

### 17.2 Client Journey

A client can:

1. Receive a private invitation.
2. Verify email ownership.
3. Access the correct business relationship.
4. Review their orders and clothing items.
5. View fabric and style pictures.
6. Approve, reject, or request changes to an agreement.
7. Review previous agreement versions.
8. Track delivery progress.
9. Review payments recorded by the tailor.

### 17.3 Subscription Journey

The application must:

1. Initialize a secure subscription checkout.
2. Independently verify the payment result.
3. Associate confirmed payment with the correct business.
4. Activate access only according to verified payment evidence.
5. Process renewals safely.
6. Record failed or pending payments.
7. Support cancellation.
8. Preserve subscription and payment history.
9. Handle uncertain transactions without duplicate billing.
10. Provide an operational recovery procedure for unresolved transactions.

### 17.4 Security and Reliability

The application must demonstrate that:

- Unauthorized business access is rejected.
- Unauthorized client access is rejected.
- Historical agreements remain unchanged.
- Concurrent approvals cannot create conflicting effective agreements.
- Duplicate payment submissions do not create duplicate records.
- Subscription notifications do not create contradictory financial records.
- Failed email delivery does not block order operations.
- Data retention and deletion follow approved policies.

### 17.5 Deployment and Operations

The application must:

- Be accessible through a secure production connection.
- Support required email delivery.
- Support private image access.
- Receive verified subscription payment notifications.
- Run delivery reminders independently of user sessions.
- Have working database backup and recovery procedures.
- Provide basic monitoring and operational documentation.

V1 is not complete if only the backend works, only the interface works, or automated tests pass while real user workflows fail.

## 18. Core Product Principle

**StitchTrack must preserve what the tailor and client agreed.**

Every clothing item must retain its measurements, fabric picture, style picture, approved terms, and change history, subject to the approved retention policy.

Clients must be able to securely review those records without creating passwords.

Tailors must be able to track delivery commitments, record payments received directly from clients, and manage their StitchTrack subscriptions.

The application must remain simple enough for small tailoring businesses to use and reliable enough to operate as a deployed product.

The technical design will determine the architecture, technology stack, database implementation, integration approach, deployment strategy, and operational mechanisms needed to satisfy these requirements.