# Household maintenance

A shared household task application. See [product summary](docs/product-summary.md) and [technical requirements](TECHNICAL_SPEC.md).

## Run the local demo

Requires Node 26 (the exact version is in `.node-version`) and pnpm. Node 26 does not include Corepack, so install pnpm with `npm install --global pnpm@12.31.0`. From the project directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:5173. Choose a demo user, add a task and optionally set a due date. Select the circle next to a task to complete it. Stop the servers with Ctrl+C. Restarting the same command retains data in `demo.sqlite`, but you need to sign in again.

To verify shared access, open a regular browser window and a private one at the same address and sign in as different demo users. Create a task in either window, then complete it in the other. The task list should update automatically in both windows via WebSocket notifications.

The demo sign-in stands in for Cloudflare Access. It signs real tokens with a temporary key, and the API checks them as it does in deployment. It only starts on localhost, in development or test. Use synthetic task information.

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

Open http://localhost:3000. The packaged frontend is served by the API. Use synthetic task data. A named Docker volume persists SQLite separately from the source-development demo database. Stop with Ctrl+C or use `docker compose down` to remove the containers while preserving their volumes.

## Production prerequisites

The existing deployment server manages deployment orchestration, database backups and its own Cloudflare Tunnel. Obtain the Linux amd64 image published by successful CI for the intended Git SHA, and use the Compose files from that same commit. The image address is `ghcr.io/<owner>/<repository>:<full-commit-sha>` with a lower-case owner and repository. Record the registry digest from CI and use `ghcr.io/<owner>/<repository>@sha256:<digest>` for `API_IMAGE` to pin the exact published image independently of its tag. Keep the corresponding commit SHA with the deployment configuration. Configure the production environment outside Git using `.env.example` as a reference. Never paste these values into source files or chat.

The application must be behind a Cloudflare Access application, which decides who can use it:

- `ACCESS_TEAM_DOMAIN` is the team's hostname without `https://`, such as `my-team.cloudflareaccess.com`.
- `ACCESS_AUD` is the Application Audience (AUD) tag of the Access application.
- `PUBLIC_URL` is the address people open, such as `https://tasks.example.com`.

The API does not start without them. Sign-in lasts as long as the session set in Access. See [ADR 0009](docs/adr/0009-homelab-hosting.md).

The `cloudflare` external Docker network must already exist and contain the managed tunnel. Configure its application hostname to route to `http://household-maintenance-api:3000`. The production Compose configuration does not include a tunnel service or publish any container port to the host. Ensure Cloudflare HTTPS is configured as approved in the technical requirements.

Use the explicit production files to exclude the automatic local override. Validate configuration and start the stack with the existing server's deployment mechanism:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml config --quiet
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml pull
```

Use the matching immutable image and Compose configuration to start or replace the container:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml up -d --no-build
```

The deployment mechanism must check application health and surface failures. Keep image and Compose revisions aligned for recovery.

## Backups

The application does not back itself up. The server must take a consistent copy of `/data/household.sqlite` from the `database` volume every night, using SQLite's online backup rather than copying the file. No snapshot is taken before a migration or a deployment, so recovery means restoring the last nightly copy. See [ADR 0009](docs/adr/0009-homelab-hosting.md) for the decision and what it gives up.
