# Coding and delivery agreements

Read `TECHNICAL_SPEC.md` for authoritative engineering requirements and `docs/product-summary.md` for product context. Work in small, tested increments and demonstrate each through the normal application workflow. Discuss consequential technical decisions with the technical stakeholder and record them in `docs/adr/`.

## Stack and commands

- Node 26 LTS, pinned pnpm, strict TypeScript, Fastify, React, Vite and better-sqlite3. REST contracts use OpenAPI 3 with generated shared types.
- Workspace layout: `apps/web`, `apps/api`, `packages/shared`, `deploy/`, `docs/adr/`.
- See `README.md` for installation and local development. Run `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build`. Run browser smoke tests with `pnpm test:e2e` when applicable. Report checks that are blocked or unavailable.
- Use unit tests for logic, integration tests against real SQLite and a login-gated browser smoke test. Add regression tests for bug fixes.

## Delivery workflow

For each complete work item, the coordinating agent:

1. Assigns one implementation agent the agreed scope, acceptance criteria and relevant requirements. The implementation agent makes the changes, performs relevant checks and reports the result.
2. Assigns two separate review agents the proposed change. The code reviewer examines correctness, maintainability, security, regressions and test coverage. The requirements reviewer independently checks the change against the acceptance criteria, `TECHNICAL_SPEC.md` and relevant product decisions. Both reviewers report findings with evidence and identify any unverified requirements. Review agents do not edit the implementation.
3. Resolves findings with the implementation agent, verifies the resulting changes with both reviewers and reruns the applicable checks before marking the item complete.
4. Inspects the exact changes to be committed for private data, secrets and unrelated work. Commits the completed item to `main` using a Conventional Commit. Pushes to `main` once an authorised remote has been configured. Only the coordinating agent commits or pushes.

Agreed work items are committed and pushed directly to `main`. **A push to `main` reaches the server about 5 minutes after CI passes, with no further review**, and a change to `compose.yml` is deployed even if CI fails. Complete the review above and run the checks before pushing. Whether `main` should require pull requests in production is an open decision in `TECHNICAL_SPEC.md`. See `docs/adr/0004-agent-review-workflow.md` and `docs/adr/0009-homelab-hosting.md`.

## Boundaries

- The repository and its container image are public. Keep the private handover, personal data, credentials, real environment files and private infrastructure details out of source control, logs and images. Use synthetic test users and tasks.
- Use a single API process as the SQLite writer. Enable WAL, foreign keys and busy timeout. Use transactions and constraints to preserve shared-data integrity.
- Verify the Cloudflare Access token centrally on every API request, and never trust the plain email header. Protect state-changing requests and WebSocket upgrades with the origin check. Local automated testing uses an explicitly environment-gated stand-in that signs real tokens. Never introduce an auth bypass.
- `compose.yml` is the production file. Do not add ports, networks, a container name, a build or test settings to it, and do not add a `compose.override.yml`. Local settings go in `compose.dev.yml`.
- Keep dependencies minimal, maintained, permissively licensed and pinned. Lock the dependency graph. Ask before installing tools, escalating permissions, accessing credentials or personal files, publishing repositories or deploying.
- Use the delivery workflow above and Conventional Commits. Keep `main` deployable.
- The server that hosts the application backs up its database. Do not add backup or scheduled-job code to the application without an ADR. See `docs/adr/0009-homelab-hosting.md`.
- Explain choices, commands and verification in accessible UK English. Refine only the next increment with the product owner.
