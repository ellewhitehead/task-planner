# Household maintenance

A shared household task application. See [product summary](docs/product-summary.md) and [technical requirements](TECHNICAL_SPEC.md).

## Run the local demo

Requires Node 26 (the exact version is in `.node-version`) and pnpm. Node 26 does not include Corepack, so install pnpm with `npm install --global pnpm@12.31.0`. From the project directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:5173 in Chrome for the local demo. Safari requires HTTPS to accept the secure session cookies, including on localhost. Choose a synthetic demo user, add a task and optionally set a due date. Select the circle next to a task to complete it. Stop the servers with Ctrl+C. Restarting the same command retains data in `demo.sqlite`.

To verify shared access, open a regular Chrome window and an Incognito window at the same address and sign in as different demo users. Create a task in either window, then complete it in the other. The task list should update automatically in both windows via WebSocket notifications.

The demo uses an explicitly enabled local synthetic OIDC provider. It performs a signed ID token exchange with state, nonce and PKCE. Use synthetic task information. Google credentials and deployment infrastructure are required for real shared access. The current increment is for local evaluation.

## Checks

```sh
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

For the browser test, run `pnpm exec playwright install chromium` once, then `pnpm test:e2e`.

## Continuous integration and public repository setup

The GitHub Actions workflow runs application checks, including a dependency audit and a redacted secret scan of Git history, on every pull request and push to `main`. The pull request image build checks the production Dockerfile on Linux amd64. Each successful push to `main` builds and publishes the API image to GHCR with the full commit SHA as its tag. The publishing job checks for an existing image before building so a rerun can reuse the published image. An unexpected registry error fails the job. Only publishing requires package write permission.

The following repository settings must be configured in GitHub when setting up the authorised public remote:

- Review the repository and Git history for private data before publication. Enable secret scanning, push protection and Dependabot alerts.
- Set the default workflow token permissions to read-only. Keep forked pull request workflows restricted to read-only tokens, without secrets, and review changes to workflows carefully.
- Require two-factor authentication for maintainers and limit repository and package write access to the trusted maintainers.
- Before enabling external deployment automation or production use, protect `main` with pull requests and required passing checks named `Application checks` and `Pull request image`, restrict who can update the branch and disable force-pushes. Apply these rules to maintainers as well. Direct pushes during the agreed pre-deployment development phase are temporary.
- Once the first image has been published, ensure the package is linked to this repository, grant the workflow repository access and make the package public. GHCR packages may initially be private. Verify anonymous pulls and the published image's digest. Limit permission to publish or delete versions.

These settings must be established and verified by the repository administrator. See [GitHub's container registry guide](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) and [protected branch guide](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches).

## Run the packaged local demo with Docker

This uses the same API image as the production Compose configuration, with a localhost-only test sign-in. It requires Docker with the Compose v2.24.4 or later.

```sh
docker compose up --build
```

Open http://localhost:3000 in Chrome. The packaged frontend is served by the API. Use synthetic task data. A named Docker volume persists SQLite separately from the source-development demo database. Stop with Ctrl+C or use `docker compose down` to remove the containers while preserving their volumes.

Call the backup manually through the one-shot trigger inside the API container:

```sh
docker compose exec -T api node apps/api/src/run-backup.js
```

The local override uses a fixed demonstration key and scheduler token. Production needs the host's confidential values instead.

## Production prerequisites

The existing deployment server manages deployment orchestration, scheduling and its own Cloudflare Tunnel. Obtain the Linux amd64 image published by successful CI for the intended Git SHA, and use the Compose files from that same commit. The image address is `ghcr.io/<owner>/<repository>:<full-commit-sha>` with a lower-case owner and repository. Record the registry digest from CI and use `ghcr.io/<owner>/<repository>@sha256:<digest>` for `API_IMAGE` to pin the exact published image independently of its tag. Keep the corresponding commit SHA with the deployment configuration. Configure the production environment outside Git using `.env.example` as a reference. Follow the [Google OAuth setup guide](docs/google-oauth-setup.md) for separate development and production clients. Generate the scheduler token with `openssl rand -hex 32` and a separate backup encryption key with `openssl rand -base64 32`. Store the backup key securely outside the database host so it remains available for recovery. Never paste these values into source files or chat.

The `cloudflare` external Docker network must already exist and contain the managed tunnel. Configure its application hostname to route to `http://household-maintenance-api:3000`. The production Compose configuration does not include a tunnel service or publish any container port to the host. Ensure Cloudflare HTTPS is configured as approved in the technical requirements. The authenticated backup listener binds to container loopback only; no job port is published.

Use the explicit production files to exclude the automatic local override. Validate configuration and start the stack with the existing server's deployment mechanism:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml config --quiet
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml pull
```

Immediately before replacing an existing production version, the deployment mechanism must invoke the pre-deployment backup trigger in the currently running API container. Generate a random UUID v4 for each deployment attempt and reuse that ID only when retrying the same immediate backup operation. The fresh snapshot is independent of the nightly backup. See [pre-deployment backup instructions](docs/backup-recovery.md#pre-deployment-backup) for the command and retry behaviour.

After the backup succeeds, use the new version's matching immutable image and Compose configuration to replace the container. Initial deployment with no previous database can proceed directly.

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml up -d --no-build
```

The deployment mechanism must check application health and surface failures. Keep image and Compose revisions aligned for recovery.

Configure the existing server scheduler to invoke the following command nightly in the application Compose project with an explicit timezone:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml exec -T api node apps/api/src/run-backup.js
```

The trigger reads `SCHEDULER_TOKEN` from the container environment, sends it only to the loopback job listener and exits nonzero if the operation fails or times out. See [backup and recovery](docs/backup-recovery.md) for launch requirements.
