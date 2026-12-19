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
  - `main` and the deploy ref are protected (PR + CI required, no force-push, restricted who can update). All maintainers use 2FA. Write access to the repo is equivalent to code execution on prod (CD-1), so keep it minimal.
  - Container images are published to GHCR as public packages and MUST contain no secrets.

## 3. Stack

| Layer        | Choice                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript (strict), Node LTS, everywhere                                                                  |
| Backend      | Fastify                                                                                                    |
| Frontend     | React + Vite                                                                                               |
| Database     | SQLite (WAL mode) via `better-sqlite3`; typed query builder/migrations tool `[TBD]` (e.g. Kysely, Drizzle) |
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
- **AUTH-4** Sessions: server-side or signed, in HttpOnly + Secure + SameSite=Lax cookies; expiry ≤30 days idle `[TBD]`; logout invalidates. CSRF protection on state-changing requests.
- **AUTH-5** Every API route except health, auth callbacks and internal job routes (AUTH-6) MUST require a valid session, enforced in one central place.
- **AUTH-6** Internal job routes (`/internal/jobs/*`) MUST require a bearer token (`SCHEDULER_TOKEN`, compared in constant time) instead of a session, and MUST NOT be reachable via the tunnel (see JOB-2).

## 5. Deployment (Docker Compose)

- **DEP-1** `docker compose up` MUST work locally and in deployment from the same files; differences only via env/override file (`compose.override.yml` for dev).
- **DEP-2** Services: `api` (also serves built frontend; SQLite file on a named volume) `scheduler` (lightweight cron container, see §6), and `tunnel` (`cloudflared`; deployed only, via Compose profile). No DB or proxy container. `[TBD]` split web into own container if needed.
- **DEP-3** Local: `http://localhost`, Google OAuth client with localhost redirect URI. Deployed: public hostname routed by Cloudflare Tunnel, HTTPS (Google requires it), separate OAuth client per environment.
- **DEP-3a** Behind the tunnel the app sees plain HTTP. It MUST trust proxy headers only from the tunnel (Fastify `trustProxy`), derive the external scheme/host from them (or a configured `PUBLIC_URL`) for OAuth redirect URIs, and set `Secure` cookies when deployed. Tunnel token is a secret.
- **DEP-4** One image per service, built once in CI, tagged by git SHA; same image runs everywhere. Config via env (12-factor). Secrets via env/file outside git; `.env.example` committed, `.env` ignored.
- **DEP-5** Containers: non-root, minimal base image, healthchecks, `restart: unless-stopped`. No ports are published to the host in deployment; the app is reachable only through the tunnel (locally, `api` publishes one port on localhost).
- **DEP-6** Migrations run automatically and idempotently on `api` start, before serving traffic; versioned, forward-only. Take a SQLite backup before applying pending migrations in deployment.
- **DEP-7** Deploy target host is single VM/home server, reachable by no inbound path from CI (outbound-only network).

### Continuous deployment (pull-based)

- **CD-1** CI never connects to the host. The host pulls: a host-level deploy agent (systemd timer, outside Compose, no access from containers) polls the repo for the desired version and converges the stack to it. Deploy ref = a moving git tag `prod`, pointing at the commit to run. Only CI (via a ruleset-allowed identity) may create/move it; the agent fetches it with forced tag updates. Rolling back = moving `prod` to an earlier commit.
- **CD-2** Because the repo and GHCR images are public, the host needs no credentials to read them: anonymous HTTPS `git fetch` and `docker pull`. No deploy key, registry token or CI-to-host secret exists.
- **CD-3** CI on merge to `main`: run checks, build images once, push to GHCR tagged by git SHA (never `latest` for deploys), then move the `prod` tag to that commit (only after images are pushed). Every merge deploys automatically; no manual approval gate.
- **CD-4** The agent MUST deploy only commits reachable from protected `main`, and MUST pin images by SHA/digest from the checked-out compose files, so config and image versions move together.
- **CD-5** Per deploy, the agent: (1) skips if the desired SHA is already running; (2) takes a backup (DEP-6/NFR-3); (3) `docker compose pull && up -d` at the new SHA; (4) waits for `/healthz` (bounded timeout); (5) on failure, redeploys the previous SHA and records the failure.
- **CD-6** Rollback re-runs the previous SHA only. Migrations are forward-only, so migrations MUST be backward-compatible with the previous release (expand/contract); if one cannot be, restore from the pre-deploy backup manually (documented runbook).
- **CD-7** Deploys are serialised (lock) and idempotent; poll interval ≤5 min. Manual deploy/rollback: one documented command on the host that sets the target SHA.
- **CD-8** Agent logs each deploy (SHA, outcome, duration) and emits a success/failure signal to the same monitor as JOB-5 so failed or stalled deploys are noticed.

## 6. Scheduled Jobs

- **JOB-1** A `scheduler` container runs cron-style jobs. It contains no business logic and MUST NOT access the SQLite file: each job is a single authenticated HTTP request to the `api` over the Compose network. Use a small purpose-built image (e.g. supercronic, or busybox `crond` + `curl`), non-root.
- **JOB-2** Job endpoints are `POST /internal/jobs/<name>` served on a separate internal-only listener/port of the `api` that is not published to the host and not targeted by the tunnel. Auth per AUTH-6.
- **JOB-3** Schedule is a crontab file committed to the repo (`deploy/crontab`), with an explicit `TZ`. Changing a schedule is a code change.
- **JOB-4** Jobs run inside the `api` process (it is the sole SQLite writer, STACK-3) and MUST be: idempotent, safe to run late or twice, single-flight (overlapping runs rejected with 409), and time-limited. Missed runs (e.g. downtime) are NOT replayed.
- **JOB-5** The scheduler MUST fail loudly: non-2xx or timeout → non-zero exit and a log line. Each job logs start/end/outcome as structured JSON in the `api`.
- **JOB-6** Initial job: `backup` (NFR-3). New jobs follow the same pattern and are listed in `AGENTS.md`.
- **JOB-7** Job endpoints MUST also be runnable by hand (`curl` from within the Compose network) for testing, and have integration tests.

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
- **NFR-4 Concurrency** Users edit shared data: handle concurrent edits (optimistic concurrency/version column or last-write-wins, decided per entity `[TBD]`). Use DB transactions and constraints for integrity. Enable `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout`; keep write transactions short.
- **NFR-5 Security** Validate all input at the boundary; parameterised queries only; TLS for all external traffic (provided by Cloudflare; Cloudflare SSL mode MUST NOT be "Flexible"; tunnel is the only path to the origin); security headers (CSP, HSTS, etc.) set by the app; secrets never logged; dependencies scanned in CI, critical vulns patched ≤7 days.
- **NFR-6 Privacy** Store minimum personal data (email, `sub`, name). No PII in logs.
- **NFR-7 Observability** Structured JSON logs to stdout with request IDs (use `docker compose logs`); `/healthz` endpoint; uptime check from an external free monitor `[TBD]`. Metrics/tracing stacks not required.
- **NFR-8 Audit** Record who changed what and when on shared data (`created_by`, `updated_by`, timestamps at minimum). Log login successes/denials.
- **NFR-9 Accessibility/Browsers** WCAG 2.2 AA where practical; latest Chrome, Firefox, Safari, Edge; responsive ≥360 px.
- **NFR-10 Maintainability** Modular monolith: one API process, clear module boundaries. Config via env.

## 9. Open Decisions

1. Host for deployment and domain name (hostname must be on a Cloudflare-managed zone).
2. Concurrent-edit strategy per entity (NFR-4).
3. Session lifetime (AUTH-4).
4. SQLite access library/migration tool.
5. Domain model / functional requirements (not covered here).