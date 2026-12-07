# AGENTS.md — StitchTrack

## 1. Project Instructions

StitchTrack is a mobile-first tailoring management application built as a complete, deployable MVP.

Follow these authoritative documents:

- `docs/PRD.md` — Product requirements and business rules.
- `docs/technical-design.md` — Architecture and technical decisions.
- `docs/implementation-tasks.md` — Implementation sequence, scope, and acceptance criteria.

Read the relevant sections before starting a task.

Do not modify these documents without developer approval. Report contradictions or missing material decisions instead of making assumptions.

Implement only the assigned task and its necessary dependencies.

## 2. Architecture

Follow the approved modular-monolith design:

- One Next.js application with frontend and backend API Route Handlers.
- TypeScript, PostgreSQL, Prisma, and Zod.
- Better Auth with Argon2id password hashing.
- Better Auth Email OTP for passwordless client access.
- Nodemailer for email delivery.
- Cloudinary for private images.
- Paystack for subscription billing.
- CSS Modules and the StitchTrack design system.

Keep API handlers small and place business rules in appropriate domain modules.

Reuse supported library functionality instead of implementing duplicate authentication, session, security, or integration mechanisms.

Do not introduce additional frameworks, infrastructure, significant dependencies, or abstractions without a demonstrated requirement and developer approval.

Do not add a separate backend server, authentication gateway, microservices, Redis, message brokers, or custom workflow engines.

## 3. Development Environment

Local development uses:

- `http://localhost:3000`
- One private `.env` file and a committed, secret-free `.env.example`.
- Separate development and test PostgreSQL databases.

Do not introduce local HTTPS, self-signed certificates, custom proxies, or overlapping environment files.

The new project must remain independent of the previous StitchTrack project.

The previous repository may be inspected **read-only when explicitly authorized**. Never modify its files, databases, credentials, or services.

Do not copy old configuration, migrations, or infrastructure into the new project without review and approval.

## 4. Implementation Workflow

For each assigned task:

1. Review relevant requirements, dependencies, and existing code.
2. Identify blocking ambiguities before implementation.
3. Implement the smallest complete solution within scope.
4. Include UI, API, persistence, and tests where applicable.
5. Enforce authorization, validation, and data integrity.
6. Handle relevant loading, empty, success, and error states.
7. Reuse existing functionality and avoid duplication.
8. Run relevant checks and tests.
9. Verify acceptance criteria and report results.

Do not create speculative features, unused modules, excessive abstractions, or unnecessary defensive code.

Do not remove necessary security or reliability protections to simplify implementation.

Do not report placeholder or partially implemented functionality as complete.

## 5. Security and Data Integrity

Use the approved authentication and authorization mechanisms.

Essential requirements:

- Enforce business and client access boundaries on the server.
- Never grant client access based on matching contact details alone.
- Protect passwords, OTPs, sessions, invitations, private images, and measurements.
- Use Argon2id for tailor password hashing.
- Preserve submitted agreements and historical decisions.
- Prevent contradictory concurrent approvals.
- Use exact decimal arithmetic for money.
- Make financial operations idempotent.
- Verify Paystack payments and webhook signatures.
- Preserve original payment references and handle uncertain outcomes safely.
- Use database transactions and constraints where necessary.
- Never expose credentials, tokens, or sensitive information in logs.
- Forms containing credentials, tokens, personal information, or other sensitive values must declare explicit non-GET submission semantics, remain inert until their client submit handler is hydrated, and have JavaScript-disabled, blocked, and delayed regression coverage.

Use existing libraries for supported safeguards. Add custom protections only where required behavior is not adequately provided.

Manual customer payments and Paystack subscriptions must remain separate.

Do not invent billing policies, payment finality, grace periods, or retention rules.

## 6. Database and External Operations

Coding agents may:

- Inspect schema definitions and source code.
- Prepare Prisma schema and migration changes.
- Run read-only validation.
- Run tests against an explicitly approved, isolated test environment.
- Propose commands for developer-controlled operations.

**Without explicit task-specific authorization, agents must not:**

- Apply migrations to development, staging, or production databases.
- Execute migration-generation commands that also modify a database.
- Reset, truncate, delete, or alter persistent records.
- Run tests that modify a non-approved database.
- Execute live financial transactions.
- Modify provider accounts or credentials.
- Delete external assets.
- Deploy applications.
- Perform destructive filesystem operations.

Before database-writing tests, verify that the target is the approved test database and that the test operation is permitted.

Never bypass a failed safety check to make a task pass.

## 7. Decisions and Change Control

Agents may decide routine implementation details within the approved task scope.

Developer approval is required for material changes involving:

- Product requirements or business policies.
- Architecture or infrastructure.
- Authentication and authorization behavior.
- Financial calculations or subscription behavior.
- Retention and deletion rules.
- Significant new dependencies.
- Changes affecting established data integrity requirements.

When approval is required, explain the issue, impact, and smallest recommended solution.

Do not implement the affected change before approval.

Do not repeatedly reopen already approved decisions without new evidence.

## 8. Completion and Verification

A task is complete when:

- Its required functionality is implemented.
- Applicable acceptance criteria are verified.
- Relevant tests pass.
- The intended UI or API workflow operates.
- Required security and data integrity checks pass.
- No implementation blocker remains.

If an acceptance criterion cannot be verified, identify the task as partially verified rather than complete.

Production credentials, legal approvals, and other launch dependencies must be tracked separately when they do not prevent local or staging implementation.

Never claim provider verification, deployment success, or production readiness without actual evidence.

## 9. Implementation Report

After every task, report concisely:

**Implemented**
- Changes and files affected.

**Verification**
- Tests run, results, and acceptance criteria checked.

**Outstanding**
- Blockers, unverified criteria, and developer actions. State `None` if applicable.

**Assumptions**
- List assumptions made, or state `None`.

Material assumptions require approval before implementation, not merely disclosure afterward.

Avoid lengthy narratives and repeated summaries of the task specification.

## 10. Engineering Standard

Build the smallest cohesive, maintainable implementation that fully satisfies the assigned requirements.

Prioritize correctness, security, reliability, and straightforward development and deployment.

Do not overengineer or underengineer.

The goal is a working StitchTrack product, not an elaborate assessment implementation.