# Technical Requirements

## 1. Scope

- **SCOPE-1** Web app (browser frontend, HTTP API, relational DB) used by ~2 trusted users.
- **SCOPE-2** Single shared dataset. No multitenancy, no per-user data isolation. All allowlisted users have equal access (no roles).
- **SCOPE-3** MVP is deployed with Docker Compose. Design for it; do not build for scale beyond it.
- **SCOPE-4** Out of scope: mobile apps, public signup, i18n, multi-region, HA.

## 2. Repository

- **REPO-1** One repo (monorepo) containing frontend, backend, shared types, infra/Compose files, docs.
- **REPO-2** Layout `[TBD, proposed]`: `apps/web`, `apps/api`, `packages/shared`, `deploy/`, `docs/adr/`. Workspaces via pnpm.
- **REPO-3** The GitHub repo is PUBLIC. Therefore:
  - No secrets, real env files, allowlisted emails, hostnames of private infra, or personal data in the repo, its history, CI logs or images. `.env.example` uses placeholders only. Secret scanning + push protection enabled.
  - Config values that identify users or infrastructure (allowlist, tunnel token, OAuth client secret, `SCHEDULER_TOKEN`) live only on the host.
  - Forked-PR workflows MUST NOT have access to secrets; avoid `pull_request_target` with untrusted checkout. Workflow `GITHUB_TOKEN` permissions default to read-only, elevated per job.
  - `main` is protected (PR + CI required, no force-push, restricted who can update) before production use. All maintainers use 2FA. Write access to the repo may be equivalent to code execution on production, so keep it minimal.
  - Container images are published to GHCR as public packages and MUST contain no secrets.

## 3. Stack

| Layer        | Choice                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript (strict), Node LTS, everywhere                                                                  |
| Backend      | Fastify                                                                                                    |
| Frontend     | React + Vite                                                                                               |
| Database     | SQLite (WAL mode) via `better-sqlite3`; Kysely typed query builder and migrations |
| API contract | REST; OpenAPI 3 is source of truth; generated types shared with frontend                                   |
| Auth         | Google OIDC ("Sign in with Google") + allowlist                                                            |
| Ingress/TLS  | Cloudflare Tunnel (`cloudflared`); TLS terminates at Cloudflare, not the app                               |

- **STACK-1** `any` banned without justified suppression. Lockfile committed; Node and dependency versions pinned.
- **STACK-2** New dependencies MUST be maintained and permissively licensed; justify in PR. Prefer fewer.
- **STACK-3** SQLite requires a single `api` process as sole writer (no horizontal scaling). Revisit (ADR) only if multiple writers or hosts are needed.
- **STACK-4** No Redis, message broker or queue until a concrete need exists (ADR required).

## 4. Authentication & Authorization

- **AUTH-1** Login only via Google OIDC: authorization code flow + PKCE; verify ID token signature, `iss`, `aud`, `exp`, `nonce`. App stores no passwords.
- **AUTH-2** Allowlist of permitted emails in config (env/file, not DB). Login succeeds only if `email_verified` is true and email is on the list. Not on list → 403, no account created.
- **AUTH-3** On first login, pin the Google `sub` to the user; later logins MUST match `sub`.
- **AUTH-4** Sessions: server-side or signed, in HttpOnly + Secure + SameSite=Lax cookies; seven days idle expiry; logout invalidates. CSRF protection on state-changing requests.
- **AUTH-5** Every API route except health, auth callbacks and internal job routes (AUTH-6) MUST require a valid session, enforced in one central place.
- **AUTH-6** Internal job routes (`/internal/jobs/*`) MUST require a bearer token (`SCHEDULER_TOKEN`, compared in constant time) instead of a session, and MUST NOT be reachable via the tunnel (see JOB-2).

## 5. Deployment (Docker Compose)

- **DEP-1** `docker compose up` MUST work locally and in deployment from the same files; differences only via env/override file (`compose.override.yml` for dev).
- **DEP-2** Service: `api` (serves built frontend; SQLite file on a named volume). The existing server schedules backup operations externally (see §6). Deployment uses the existing externally managed `cloudflared` container on the external Docker network `cloudflare`. No DB or proxy container in the application stack.
- **DEP-3** Local: `http://localhost`, Google OAuth client with localhost redirect URI or explicitly enabled synthetic OIDC provider for development/testing. Deployed: public hostname routed by Cloudflare Tunnel, HTTPS (Google requires it), separate OAuth client per environment.
- **DEP-3a** Behind the tunnel the app sees plain HTTP. It MUST use a configured HTTPS `PUBLIC_URL` for OAuth redirect URIs and set `Secure` cookies when deployed. The application does not trust forwarded proxy headers. Tunnel token is a secret.
- **DEP-4** One API image built once in CI, tagged by git SHA; same image runs everywhere. Config via env (12-factor). Secrets via env/file outside git; `.env.example` committed, `.env` ignored.
- **DEP-5** Containers: non-root, minimal base image, healthchecks, `restart: unless-stopped`. No ports are published to the host in deployment; the app is reachable only through the tunnel (locally, `api` publishes one port on localhost).
- **DEP-6** Migrations run automatically and idempotently on `api` start, before serving traffic; versioned, forward-only. Take a SQLite backup before applying pending migrations in deployment.
- **DEP-7** Deploy target host is an existing single server. Its deployment orchestration is managed outside this repository.

### Deployment orchestration

- **CD-1** The existing server manages deployment orchestration outside this repository. No application-specific deployment agent, moving Git tag or polling service is required.
- **CD-2** CI runs the required tests and builds each public container image once, with immutable Git SHA tags. Images and their contents MUST contain no secrets.
- **CD-3** Before replacing a production version, the deployment infrastructure MUST take a consistent backup and verify the new version using `/healthz`. Keep image and Compose configuration versions aligned and migrations backward-compatible with the previous version; otherwise recovery requires the pre-deploy backup.
- **CD-4** Deployment and recovery operation outcomes MUST be visible to the agreed monitoring destination. The existing server's deployment and monitoring integration is to be confirmed before production.

## 6. Scheduled Jobs

- **JOB-1** The existing server schedules jobs outside this repository. It invokes an authenticated backup trigger with `docker compose exec -T api`; the trigger sends one HTTP request to the API job listener inside the container. Scheduling contains no business logic and MUST NOT directly access the SQLite file.
- **JOB-2** Job endpoints are `POST /internal/jobs/<name>` served on a separate listener bound only to `127.0.0.1:3001` inside the API container; this port MUST NOT be published to the host or targeted by the tunnel. Auth per AUTH-6.
- **JOB-3** The host scheduler MUST run the backup job nightly with an explicit timezone. The scheduling configuration is maintained by the existing server, outside this repository.
- **JOB-4** Jobs run inside the `api` process (it is the sole SQLite writer, STACK-3) and MUST be: idempotent, safe to run late or twice, single-flight (overlapping runs rejected with 409), and time-limited. Missed runs (e.g. downtime) are NOT replayed.
- **JOB-5** The one-shot backup trigger MUST fail loudly: non-2xx or timeout → non-zero exit and a log line. Each job logs start/end/outcome as structured JSON in the `api`.
- **JOB-6** Initial job: `backup` (NFR-3). New jobs follow the same pattern and are listed in `AGENTS.md`.
- **JOB-7** Job endpoints MUST also be runnable by hand using the same one-shot trigger inside the API container for testing, and have integration tests.

## 7. Development Practices

- **DEV-1** Trunk-based: short-lived branches, PRs to `main`, `main` always deployable.
- **DEV-2** CI on every PR: format, lint, type-check, tests, dependency + secret scan, image build. Failing CI blocks merge. Agent-authored changes held to the same bar.
- **DEV-3** Testing: unit tests for logic; integration tests against real SQLite (temp file or in-memory, same pragmas as prod); one E2E smoke test for login-gated happy path. Bug fixes include a regression test.
- **DEV-4** Conventional Commits. Significant decisions recorded as short ADRs in `docs/adr/`.
- **DEV-5** Formatting/lint automated (Prettier, ESLint).
- **DEV-6** Repo MUST include `README.md` (run locally in ≤5 commands) and `AGENTS.md` (commands, conventions, boundaries for coding agents).
- **DEV-7** Local dev: hot reload for api and web; seeded or empty SQLite file via one command; auth bypass is NOT allowed (use a test-only OIDC stub gated by environment variable).

## 8. Non-Functional Requirements

Sized for 2 users; avoid over-engineering.

- **NFR-1 Performance** Typical API response p95 <250 ms; initial page load <2 s.
- **NFR-2 Availability** Best effort; planned downtime acceptable. Target recovery from host failure ≤1 day.
- **NFR-3 Backup/Recovery** Nightly (triggered by the `backup` job, JOB-6) consistent snapshot using SQLite's online backup API or `VACUUM INTO` (never copy the live file/WAL by hand), encrypted, copied off-host (Litestream continuous replication is an option `[TBD]`); keep ≥14 days. RPO ≤24 h. Restore MUST be documented and tested before launch and then quarterly.
- **NFR-4 Concurrency** Users edit shared data: handle concurrent edits (optimistic concurrency/version column or last-write-wins, decided per entity). Use DB transactions and constraints for integrity. Enable `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout`; keep write transactions short.
- **NFR-5 Security** Validate all input at the boundary; parameterised queries only; TLS for all external traffic (provided by Cloudflare; Cloudflare SSL mode MUST NOT be "Flexible"; tunnel is the only path to the origin); security headers (CSP, HSTS, etc.) set by the app; secrets never logged; dependencies scanned in CI, critical vulns patched ≤7 days.
- **NFR-6 Privacy** Store minimum personal data (email, `sub`, name). No PII in logs.
- **NFR-7 Observability** Structured JSON logs to stdout with request IDs (use `docker compose logs`); `/healthz` endpoint; uptime check from an external free monitor `[TBD]`. Metrics/tracing stacks not required.
- **NFR-8 Audit** Record who changed what and when on shared data (`created_by`, `updated_by`, timestamps at minimum). Log login successes/denials.
- **NFR-9 Accessibility/Browsers** WCAG 2.2 AA where practical; latest Chrome, Firefox, Safari, Edge; responsive ≥360 px.
- **NFR-10 Maintainability** Modular monolith: one API process, clear module boundaries. Config via env.

## 9. Open Decisions

1. Existing server deployment integration and domain name (hostname must be on a Cloudflare-managed zone).
2. Future editable task definitions and occurrences use optimistic version checks; remaining entities have decisions as needed (NFR-4).
3. Session lifetime: seven days idle (AUTH-4).
4. SQLite access library and migration tool: Kysely.
5. Domain model / functional requirements (not covered here).