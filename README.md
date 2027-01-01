# Household maintenance

A shared household task application. See [product summary](docs/product-summary.md) and [technical requirements](TECHNICAL_SPEC.md).

## Run the local demo

Requires Node 26 and pnpm. Node 26 does not include Corepack, so install pnpm with `npm install --global pnpm@12`. It switches to the exact version named in `package.json` by itself. From the project directory:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:5173. Choose a demo user, add a task and optionally set a due date. Select the circle next to a task to complete it. Stop the servers with Ctrl+C. Restarting the same command retains data in `demo.sqlite`, but you need to sign in again.

To verify shared access, open a regular browser window and a private one at the same address and sign in as different demo users. Create a task in either window, then complete it in the other. The task list should update automatically in both windows via WebSocket notifications.

The demo sign-in stands in for Cloudflare Access. It signs real tokens with a temporary key, and the API checks them as it does in deployment. It only starts on localhost, in development or test. Use synthetic task information.

## Install it as an app

Open the deployed address, sign in, then:

- **Chrome or Edge on a computer:** select the install icon in the address bar.
- **Chrome on Android:** open the menu and choose the option to install the app or add it to the home screen.
- **Safari on an iPhone or iPad:** select Share, then Add to Home Screen.
- **Safari on a Mac:** choose File, then Add to Dock.

An iPhone or iPad may ask you to sign in again in the installed app, because it can keep the app's sign-in separate from Safari's.

To try it locally, run `pnpm dev` and install from http://localhost:5173 in Chrome or Edge.

The installed app needs a connection. There is deliberately no service worker, because the app is of no use without live tasks, and a saved copy of the page could get in the way of the Cloudflare Access sign-in. Browsers don't need one to install the app.

## Checks

```sh
pnpm typecheck
pnpm test
pnpm lint
pnpm build
```

For the browser test, run `pnpm exec playwright install chromium` once, then `pnpm test:e2e`.

## Continuous integration and publishing

The workflow in `.github/workflows/ci.yml` runs on every pull request and every push to `main`, and can be started by hand. These jobs run at the same time:

- **Secret scan** checks the whole Git history, with any finding redacted.
- **Application checks** runs the dependency audit, format, lint, type check, tests and build.
- **Browser smoke test** runs the Playwright test.
- **Image** builds the production image and runs `scripts/smoke-test.sh`, which starts it with `compose.yml` and made-up settings.

On `main`, when all of them pass, **Publish image** pushes the image that was tested to `ghcr.io/ellewhitehead/task-planner`. It always adds a tag made of `sha-` and the first seven characters of the commit. It moves the `main` tag only if the commit is still the newest on `main`, so an older image never replaces a newer one. Only this job can write packages.

> **Any push to `main` reaches the server about 5 minutes after CI passes, with no further review.** This includes the Dependabot updates below. The server also follows `compose.yml` on `main` directly, so a change to that file is deployed even if CI fails.

If the newest commit fails CI, the `main` tag stays where it was until a fix is pushed, even if an earlier commit passes in the meantime. The server keeps running the old image. The same happens if the newest commit skips CI with `[skip ci]`.

Running an old run's publish job again doesn't move the `main` tag back. To go back to an earlier version, set `IMAGE_TAG` on the server. The tested image is kept for a day, so after that, run the whole workflow again rather than only the publish job.

### Dependency updates

Dependabot looks for updates every week and waits until a version is 3 days old. It opens one pull request for most minor and patch npm updates, one for Node, and one for all open npm security fixes. Security fixes don't wait for the 3 days.

When every check and the image test pass, the **Merge Dependabot update** job merges a pull request by itself if every update in it is one of these:

- a patch, except of a 0.0.x version
- a minor update of a package at version 1 or later

This covers npm packages, including indirect ones, and Node in the Dockerfile. Everything else waits for a person:

- **Major updates.** While a package's major update is waiting, Dependabot doesn't propose its newer minor and patch versions, apart from security fixes. Some versions are held back and not proposed at all: Node, `@types/node` and TypeScript (see [ADR 0009](docs/adr/0009-homelab-hosting.md#dependencies-held-back)).
- **Minor updates of 0.x packages**, such as Kysely, because they can contain breaking changes.
- **GitHub Actions updates**, because a new version could otherwise run with permission to change `main` before anyone had looked at it. Read what changed before merging one.
- **Anything unclear**, such as a prerelease, or a security fix that removes a package.

One update that has to wait holds back everything in the same pull request. For security fixes, CI also fails on `main` until every open vulnerability is fixed, because of the dependency audit. **Nothing new is published until then**, so deal with a waiting security pull request first.

**Merge or close waiting pull requests within 90 days.** Otherwise Dependabot can pause itself, which would also stop security fixes. Automatic merges may not count as activity.

Merging this way doesn't start CI on `main`, so the job starts it. If several updates merge at about the same time, CI on `main` tests the combination before anything is published. **If that run fails, the old image keeps running and GitHub may not notify anyone**, because no person started the run. Check the Actions tab if an update hasn't arrived. If the job merges but can't start CI, it fails: run it again, or run CI on `main` by hand.

These versions are updated by hand:

- pnpm, in `packageManager` in `package.json`. The image and CI both use that version.
- The Gitleaks image, in `ci.yml`.
- The Node major: the Dockerfile, `.node-version`, `engines` and `@types/node`.

The exact Node version is set only in `deploy/api.Dockerfile`, and CI tests with the same one.

### Repository settings

The published image is public, so the server needs no login to pull it. An administrator of the repository must set the rest:

- **Before the server follows this repository:** a ruleset on `main` that blocks force pushes and deletion, with nobody on its bypass list.
- Secret scanning and push protection.
- The dependency graph, Dependabot alerts and Dependabot security updates. Without all three, Dependabot doesn't open pull requests for security fixes. Leave "Grouped security updates" off, because `.github/dependabot.yml` sets the group.
- Read-only default permissions for the workflow token, with forked pull requests kept to read-only tokens and no secrets.
- Two-factor authentication for maintainers, and as few people as possible with write access. Anyone who can push to `main` can run code on the server.

Think twice before requiring more on `main`:

- **Required status checks** also block direct pushes of commits that haven't passed them yet. If you add them, use `Secret scan`, `Application checks`, `Browser smoke test` and `Image`.
- **Required reviews** also stop Dependabot updates merging by themselves.
- **Restricting who can update `main`** (the "Restrict updates" rule) would do the same, so don't add it. Those merges use the workflow's own token, and GitHub probably doesn't let a repository owned by a personal account exempt it. We haven't tested this. Limit who has write access instead.

## Run the packaged local demo with Docker

This runs the production image with a sign-in that only works on localhost. It needs Docker with Compose v2, and no settings.

```sh
docker compose -f compose.yml -f compose.dev.yml up --build
```

Open http://localhost:3000. Use synthetic task data. The demo's database is in its own Docker volume, `task-planner-dev_data`, and is kept when you stop with Ctrl+C. To remove the containers and the data:

```sh
docker compose -f compose.yml -f compose.dev.yml down --volumes
```

Always name both files. `docker compose up` on its own uses the production `compose.yml`, which doesn't start without the settings below.

## Deployment

The server checks this repository every 5 minutes, and deploys changes to `compose.yml` on `main` and new `main` images. Its own configuration covers the deployment, the tunnel and the backups. See [ADR 0009](docs/adr/0009-homelab-hosting.md).

The application must be behind a Cloudflare Access application, which decides who can use it. The server sets these variables, and `.env.example` lists them:

- `PUBLIC_URL` is the address people open, such as `https://tasks.example.com`.
- `ACCESS_TEAM_DOMAIN` is the team's hostname without `https://`, such as `my-team.cloudflareaccess.com`.
- `ACCESS_AUD` is the Application Audience (AUD) tag of the Access application.
- `IMAGE_TAG` is optional. Set it to a tag such as `sha-1a2b3c4` to run that image instead of the newest.

The API does not start without the first three. Never put their real values in this repository. Sign-in lasts as long as the session set in Access.

`compose.yml` publishes no ports. The server's proxy joins the application's own network and connects to the `api` service on port 3000.

Database migrations only go forward. If the newer version changed the database, going back to an earlier image also means restoring a backup.

## Backups

The application does not back itself up. The server must take a consistent copy of `/data/household.sqlite` from the `data` volume (`task-planner_data` when the project is called `task-planner`) every night, using SQLite's online backup rather than copying the file. No snapshot is taken before a migration or a deployment, so recovery means restoring the last nightly copy. See [ADR 0009](docs/adr/0009-homelab-hosting.md) for the decision and what it gives up.
