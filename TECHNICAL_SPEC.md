# Technical Requirements

## 1. Scope

- **SCOPE-1** Web app (browser frontend, HTTP API, relational DB) used by ~2 trusted users.
- **SCOPE-2** Single shared dataset. No multitenancy, no per-user data isolation. All users admitted by Cloudflare Access have equal access (no roles).
- **SCOPE-3** MVP is deployed with Docker Compose. Design for it; do not build for scale beyond it.
- **SCOPE-4** Out of scope: mobile apps, public signup, i18n, multi-region, HA.

## 2. Repository

- **REPO-1** One repo (monorepo) containing frontend, backend, shared types, infra/Compose files, docs.
- **REPO-2** Layout `[TBD, proposed]`: `apps/web`, `apps/api`, `packages/shared`, `deploy/`, `docs/adr/`. Workspaces via pnpm.
- **REPO-3** The GitHub repo is PUBLIC. Therefore:
  - No secrets, real env files, user emails, hostnames of private infra, or personal data in the repo, its history, CI logs or images. `.env.example` uses placeholders only. Secret scanning + push protection enabled.
  - Config values that identify users or infrastructure (Access team domain and audience, tunnel token) live only on the host.
  - Forked-PR workflows MUST NOT have access to secrets; avoid `pull_request_target` with untrusted checkout. Workflow `GITHUB_TOKEN` permissions default to read-only, elevated per job.
  - A ruleset on `main` blocks force pushes and deletion before the server follows the repository. Requiring PRs is an open decision (section 9). All maintainers use 2FA. Write access to the repo is equivalent to code execution on production, because pushes to `main` deploy without further review, so keep it minimal.
  - Container images are published to GHCR as public packages and MUST contain no secrets.

## 3. Stack

| Layer        | Choice                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| Language     | TypeScript (strict), Node LTS, everywhere                                                                  |
| Backend      | Fastify                                                                                                    |
| Frontend     | React + Vite                                                                                               |
| Database     | SQLite (WAL mode) via `better-sqlite3`; Kysely typed query builder and migrations |
| API contract | REST; OpenAPI 3 is source of truth; generated types shared with frontend                                   |
| Auth         | Cloudflare Access; the API verifies its signed token on every request                                      |
| Ingress/TLS  | Cloudflare Tunnel (`cloudflared`); TLS terminates at Cloudflare, not the app                               |

- **STACK-1** `any` banned without justified suppression. Lockfile committed; Node and dependency versions pinned.
- **STACK-2** New dependencies MUST be maintained and permissively licensed; justify in PR. Prefer fewer.
- **STACK-3** SQLite requires a single `api` process as sole writer (no horizontal scaling). Revisit (ADR) only if multiple writers or hosts are needed.
- **STACK-4** No Redis, message broker or queue until a concrete need exists (ADR required).

## 4. Authentication & Authorization

- **AUTH-1** Sign-in is handled by Cloudflare Access in front of the app. The API MUST verify the `Cf-Access-Jwt-Assertion` token on every request: RS256 signature against the team's published keys, `iss`, `aud`, `exp` and `iat`. It MUST NOT trust the plain `Cf-Access-Authenticated-User-Email` header. App stores no passwords. See ADR 0009.
- **AUTH-2** The Access policy alone decides who may use the app; there is no allowlist in the app. A missing or invalid token → 401, a token without an email → 403, keys that can't be fetched → 503. The API MUST NOT start without `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.
- **AUTH-3** Users are identified by lower-cased email and created on their first request. The name starts as the part before the @ and each user can edit their own.
- **AUTH-4** No app sessions or cookies. State-changing requests and WebSocket upgrades MUST carry the exact `PUBLIC_URL` origin, because Access authenticates browsers with a cookie. WebSockets close when their token expires. Signing out uses `/cdn-cgi/access/logout`.
- **AUTH-5** Every API route except health MUST require a valid token, enforced in one central place. The static frontend holds no data and is protected by Access only.
- **AUTH-6** Withdrawn with the built-in backup job (ADR 0009). There are no internal job routes.

## 5. Deployment (Docker Compose)

- **DEP-1** Deployment uses `compose.yml` alone. The local demo adds `compose.dev.yml` to it, named explicitly (`docker compose -f compose.yml -f compose.dev.yml up --build`), and MUST work without any production settings. No development file may be loaded automatically (no `compose.override.yml`).
- **DEP-2** Service: `api` (serves built frontend; SQLite file `household.sqlite` on the named volume `data`). The existing server backs up the database (see NFR-3) and provides the proxy and tunnel. `compose.yml` MUST NOT set `ports`, `networks` or `container_name`, because the server finds the app and its volume by their default names. No DB or proxy container in the application stack.
- **DEP-3** Local: `http://localhost` with the test-only stand-in for Access (`TEST_ACCESS=1`). Deployed: public hostname routed by the server's Cloudflare Tunnel and proxy, HTTPS, behind a Cloudflare Access application.
- **DEP-3a** Behind the tunnel the app sees plain HTTP. It MUST use a configured HTTPS `PUBLIC_URL` for origin checks. The application does not trust forwarded proxy headers, except the Access token, which it verifies. Tunnel token is a secret.
- **DEP-4** One API image built once per `main` commit in CI, tested, then published with the tags `main` and `sha-<first 7 characters of the commit>`. The image that was tested is the image that is published. Config via env (12-factor). Secrets via env/file outside git; `.env.example` committed, `.env` ignored.
- **DEP-5** Containers: non-root, minimal base image, healthchecks, `restart: unless-stopped`, read-only root filesystem, no Linux capabilities, `no-new-privileges`. No ports are published to the host in deployment; the app is reachable only through the server's proxy (locally, `api` publishes one port on localhost).
- **DEP-6** Migrations run automatically and idempotently on `api` start, before serving traffic; versioned, forward-only. Pending migrations are applied in one transaction, so a failure leaves the database as it was. No snapshot is taken first (ADR 0009).
- **DEP-7** Deploy target host is an existing single server. Its deployment orchestration is managed outside this repository.

### Deployment orchestration

- **CD-1** The existing server manages deployment outside this repository. It checks every 5 minutes for a new `main` image and for changes to `compose.yml` on `main`, and deploys them without further review (ADR 0009).
- **CD-2** CI MUST publish only from `main`, and only after every check and the image smoke test pass. It MUST move the `main` tag only for the newest commit on `main`, so that an older image never replaces a newer one. Only the publishing job may write packages. Images and their contents MUST contain no secrets.
- **CD-3** CI MUST verify each image using `/healthz` and `compose.yml` before publishing it, and the container's healthcheck reports its health on the server. The image and `compose.yml` can reach the server a few minutes apart, so each MUST work with the previous version of the other. Rolling back means setting `IMAGE_TAG`. Keep migrations backward-compatible with the previous version; otherwise recovery requires the last nightly backup (NFR-3).
- **CD-4** Failed deployments, failed backups and an unhealthy container MUST raise an alert. The existing server's monitoring does this.

## 6. Scheduled Jobs

- **JOB-1** The application has no scheduled jobs and no job endpoints. The built-in `backup` job was removed in favour of the existing server's backups (NFR-3, ADR 0009).
- **JOB-2** A new job needs an ADR covering how it is scheduled and authenticated. Jobs that write MUST run inside the `api` process (it is the sole SQLite writer, STACK-3).

## 7. Development Practices

- **DEV-1** Trunk-based: `main` always deployable. Agreed work items may be pushed directly to `main` (ADR 0004); other changes use short-lived branches and PRs.
- **DEV-2** CI on every PR: format, lint, type-check, tests, dependency + secret scan, image build and image smoke test. Failing CI blocks publishing, and blocks Dependabot updates from merging. Agent-authored changes held to the same bar.
- **DEV-3** Testing: unit tests for logic; integration tests against real SQLite (temp file or in-memory, same pragmas as prod); one E2E smoke test for login-gated happy path. Bug fixes include a regression test.
- **DEV-4** Conventional Commits. Significant decisions recorded as short ADRs in `docs/adr/`.
- **DEV-5** Formatting/lint automated (Prettier, ESLint).
- **DEV-6** Repo MUST include `README.md` (run locally in ≤5 commands) and `AGENTS.md` (commands, conventions, boundaries for coding agents).
- **DEV-7** Local dev: hot reload for api and web; seeded or empty SQLite file via one command; auth bypass is NOT allowed (use a test-only stand-in for Access, gated by environment variable, whose signed tokens go through the normal verification).
- **DEV-8** Dependabot proposes updates weekly, once a version is 3 days old, and security fixes as soon as it finds them. When every check passes, CI merges npm and Docker pull requests in which every update is clearly a patch (except of 0.0.x) or a minor of version 1 or later. This includes security fixes and indirect dependencies. Major updates, minor updates of 0.x packages, GitHub Actions updates and anything unclear need a person. The job that merges MUST NOT check out the pull request or run for GitHub Actions updates, and MUST check that the commit is Dependabot's.

## 8. Non-Functional Requirements

Sized for 2 users; avoid over-engineering.

- **NFR-1 Performance** Typical API response p95 <250 ms; initial page load <2 s.
- **NFR-2 Availability** Best effort; planned downtime acceptable. Target recovery from host failure ≤1 day.
- **NFR-3 Backup/Recovery** The existing server takes a nightly consistent snapshot using SQLite's online backup API or `VACUUM INTO` (never copy the live file/WAL by hand), checks it and keeps ≥14 nightly copies. The application has no backup function of its own (ADR 0009). RPO ≤24 h. The copies are on the same host and are not encrypted; copying them off-host is the server's responsibility and is not in place yet. Restore MUST be documented with the server's configuration, and tested before launch and then quarterly.
- **NFR-4 Concurrency** Users edit shared data: handle concurrent edits (optimistic concurrency/version column or last-write-wins, decided per entity). Use DB transactions and constraints for integrity. Enable `foreign_keys=ON`, `journal_mode=WAL`, `busy_timeout`; keep write transactions short.
- **NFR-5 Security** Validate all input at the boundary; parameterised queries only; TLS for all external traffic (provided by Cloudflare; Cloudflare SSL mode MUST NOT be "Flexible"; tunnel is the only path to the origin); security headers (CSP, HSTS, etc.) set by the app; secrets never logged; dependencies scanned in CI, critical vulns patched ≤7 days.
- **NFR-6 Privacy** Store minimum personal data (email, name). No PII in logs.
- **NFR-7 Observability** Structured JSON logs to stdout with request IDs (use `docker compose logs`); `/healthz` endpoint; uptime check from an external free monitor `[TBD]`. Metrics/tracing stacks not required.
- **NFR-8 Audit** Record who changed what and when on shared data (`created_by`, `updated_by`, timestamps at minimum). Log when a user first signs in, and log denials.
- **NFR-9 Accessibility/Browsers** WCAG 2.2 AA where practical; latest Chrome, Firefox, Safari, Edge; responsive ≥360 px.
- **NFR-10 Maintainability** Modular monolith: one API process, clear module boundaries. Config via env.

## 9. Open Decisions

1. Whether `main` should require reviewed PRs once the app is in production. This would stop direct pushes and automatic Dependabot merges.
2. Future editable task definitions and occurrences use optimistic version checks; remaining entities have decisions as needed (NFR-4).
3. Session lifetime: set in Cloudflare Access (AUTH-4).
4. SQLite access library and migration tool: Kysely.
5. Domain model / functional requirements (not covered here).