# Coding and delivery agreements

Read `TECHNICAL_SPEC.md` for authoritative engineering requirements and `docs/product-summary.md` for product context. Work in small, tested increments and demonstrate each through the normal application workflow. Discuss consequential technical decisions with the technical stakeholder and record them in `docs/adr/`.

## Stack and commands

- Node 24 LTS, pinned pnpm, strict TypeScript, Fastify, React, Vite and better-sqlite3. REST contracts use OpenAPI 3 with generated shared types.
- Workspace layout: `apps/web`, `apps/api`, `packages/shared`, `deploy/`, `docs/adr/`.
- See `README.md` for installation and local development. Run `corepack pnpm format:check`, `corepack pnpm lint`, `corepack pnpm typecheck`, `corepack pnpm test` and `corepack pnpm build`. Run browser smoke tests with `corepack pnpm test:e2e` when applicable. Report checks that are blocked or unavailable.
- Use unit tests for logic, integration tests against real SQLite and a login-gated browser smoke test. Add regression tests for bug fixes.

## Delivery workflow

For each complete work item, the coordinating agent:

1. Assigns one implementation agent the agreed scope, acceptance criteria and relevant requirements. The implementation agent makes the changes, performs relevant checks and reports the result.
2. Assigns two separate review agents the proposed change. The code reviewer examines correctness, maintainability, security, regressions and test coverage. The requirements reviewer independently checks the change against the acceptance criteria, `TECHNICAL_SPEC.md` and relevant product decisions. Both reviewers report findings with evidence and identify any unverified requirements. Review agents do not edit the implementation.
3. Resolves findings with the implementation agent, verifies the resulting changes with both reviewers and reruns the applicable checks before marking the item complete.
4. Inspects the exact changes to be committed for private data, secrets and unrelated work. Commits the completed item to `main` using a Conventional Commit. Pushes to `main` once an authorised remote has been configured. Only the coordinating agent commits or pushes.

During the pre-deployment development phase, direct commits and pushes to `main`, including an authorised public remote, are agreed temporary exceptions to the branch and PR requirements in DEV-1 and REPO-3. Keep `main` deployable and retain all other testing, review and security requirements. Before public publication, verify that the repository and its history contain no private information and configure the other public-repository security controls in REPO-3. Before enabling external deployment automation or production use, configure the protected branch, PR and CI workflow required by REPO-3, DEV-1 and DEV-2. See `docs/adr/0004-agent-review-workflow.md`.

## Boundaries

- The repository will be public. Keep the private handover, personal data, credentials, real environment files and private infrastructure details out of source control, logs and images. Use synthetic test users and tasks.
- Use a single API process as the SQLite writer. Enable WAL, foreign keys and busy timeout. Use transactions and constraints to preserve shared-data integrity.
- Enforce sessions centrally, verify Google OIDC identity and allowlisted verified emails, pin the subject, and protect state-changing requests against CSRF. Local automated testing uses an explicitly environment-gated test OIDC stub. Never introduce an auth bypass.
- Keep dependencies minimal, maintained, permissively licensed and pinned. Lock the dependency graph. Ask before installing tools, escalating permissions, accessing credentials or personal files, publishing repositories or deploying.
- Use the delivery workflow above and Conventional Commits. Keep `main` deployable.
- Expose the `backup` job through an authenticated loopback-only endpoint and one-shot trigger run by the existing server. See the technical spec for external scheduling, deployment and recovery requirements.
- Explain choices, commands and verification in accessible UK English. Refine only the next increment with the product owner.
