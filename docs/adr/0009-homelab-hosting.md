# 0009. Homelab hosting

Status: accepted by the technical stakeholder.

Supersedes, in part:

- [0002](0002-sessions-and-completion.md) and [0003](0003-shared-task-updates.md): sessions, and how WebSocket connections are authenticated.
- [0004](0004-agent-review-workflow.md): protecting `main` with required pull requests before deployment.
- [0005](0005-container-deployment.md): backups, jobs, sign-in, Compose files, image tags and deployment.
- [0006](0006-recurring-occurrences.md) and [0007](0007-task-coordination.md): the allowlist.
- The pre-deployment and pre-migration snapshots that [0001](0001-sqlite-access.md), [0006](0006-recurring-occurrences.md), [0007](0007-task-coordination.md) and [0008](0008-optional-task-suggestions.md) rely on.

The application runs on an existing home server that already handles sign-in, deployment and backups for every application it hosts. The server's configuration is maintained in a separate repository.

## Cloudflare Access handles sign-in

Cloudflare Access sits in front of the application and signs a token for each request it lets through. The API verifies the token in the `Cf-Access-Jwt-Assertion` header on every request: RS256 signature against the team's published keys, issuer, audience and expiry, with 10 seconds allowed for clock differences. It never reads the plain `Cf-Access-Authenticated-User-Email` header, which anything able to reach the container could send. The API refuses to start without `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.

A missing or invalid token gives 401, a token without an email address gives 403, and 503 means the keys couldn't be fetched.

Consequences:

- **Access alone decides who can use the application.** The Google sign-in, the allowlist and the sessions are gone. Anyone the Access policy admits gets a user on their first request, and can see and change everything. Removing someone from the policy keeps their name on past tasks, and they can still be chosen as responsible for new ones.
- **People are identified by their email address in lower case.** Migration 005 removes Google's subject and the sessions. If two existing users differ only by case, it merges them into the one with the lower ID. Someone whose email address changes becomes a new user.
- **Names are editable.** Access tokens carry no name, so a name starts as the part of the email address before the @, and each person can change their own.
- **The origin check stays.** Access identifies the browser with a cookie, so changes and WebSocket connections still require the exact `PUBLIC_URL` origin.
- **WebSockets last as long as the token.** The token is checked when the connection opens, and the server closes the connection when that token expires. Until then, signing out elsewhere or being removed from the policy doesn't close an open connection. It carries only a "something changed" message, and the data is fetched with a checked request.
- **Local development signs in for real.** With `TEST_ACCESS=1`, a stand-in signs demo tokens with a temporary key and the normal verification checks them. It only starts in development or test, on localhost. Restarting the API signs everyone out.

## Deployment belongs to the server

Every 5 minutes, the server checks for a new `main` image and for changes to `compose.yml` on `main`, and deploys them. The application publishes no ports, and only the server's proxy can reach it. That proxy is reached through Cloudflare, which is where Access applies.

- **`compose.yml` is the production file.** It uses the default container, network and volume names, because the server relies on them. The local demo adds `compose.dev.yml`, which Compose never loads by itself.
- **The API checks the settings, not Compose.** Marking them as required in `compose.yml` would also require them for the local demo, because Compose checks each file before combining them. Without them, the container stops with an error and never becomes healthy.
- **CI publishes the image it tested**, as `main` and `sha-<short commit>`. Only the newest commit on `main` moves the `main` tag, so an older image can't replace a newer one. Rolling back means setting `IMAGE_TAG` on the server.

Consequences:

- **Pushing to `main` is deploying.** Nobody reviews a change between a push and the server, so anyone who can push can run code there. A ruleset must block force pushes and deletion of `main` before the server follows it. Requiring pull requests remains an open decision, because it would stop direct pushes and automatic dependency updates.
- **`compose.yml` doesn't wait for CI.** The server reads it from `main` directly, and it can arrive a few minutes before the matching image.

## Dependency updates merge by themselves

When CI passes, Dependabot's npm and Docker updates merge if every update is a patch, or a minor of version 1 or later. They then reach the server with nobody reviewing them. This includes security fixes and indirect dependencies. The checks, the image test and a 3-day wait for new versions are the only safeguards, and security fixes skip the wait.

The job that merges uses an action that GitHub's Dependabot team publishes, `dependabot/fetch-metadata`, to read what each pull request updates. We tried doing without it, because its code runs with a token that can change `main`. Without it, only pull requests from groups limited to minor and patch could be recognised, so security fixes and 0.x patches had to wait for a person. **We chose quick updates, including security fixes, over keeping outside code out of that job.**

What limits the risk:

- The action is pinned to one exact commit, so its code can't change without a change to this repository.
- The job never starts for GitHub Actions updates, so a person reviews each new version of the action, and of every other action, before it runs with that token.
- The job never checks out or runs code from the pull request. It accepts only a single commit that GitHub made and signed for Dependabot, and merges only the commit that was tested.
- The job checks both versions of every update itself, and leaves anything unclear for a person.

Consequences:

- **0.x minors wait for a person**, because those versions make no promise of compatibility. Dependabot treats them like any other minor.
- **All open security fixes share one pull request**, because the dependency audit fails while any vulnerability is left. If one of them needs a major update, they all wait, and nothing is published until a person deals with it.
- **A failed run on `main` after a merge is quiet.** The old image keeps running, and GitHub may notify nobody.

## Backups belong to the server

The application no longer backs itself up. The server's nightly job copies the live SQLite database with SQLite's online backup, checks the copy and keeps the newest fourteen. The application needs no scheduler, token, encryption key or second listener for this.

The server backs up each application with its own script, so it needs one for this application before the application holds real data.

The built-in system is removed: the `backup` job and its loopback listener on port 3001, the one-shot trigger, the restore command, the encrypted snapshot format, and the backup volume. The API now has a single listener.

What is lost:

- **Snapshots before migrations and deployments.** The most recent restore point is the last nightly backup, so recovering from a bad release or a migration that damages data can lose up to a day of changes. To reduce that risk, all pending migrations now run in one transaction: if one fails, the database stays as it was and the application does not start.
- **Encryption by the application.** The server's copies are not encrypted. They are protected only by the server's own access controls.
- **Files made by the old system.** Current versions cannot read encrypted `.enc` snapshots. To restore one, use an image built before this change and its key.

The server's copies are on the same host as the database. Copying them elsewhere is planned in the server's configuration and is not in place yet, so losing the host loses both.

Migrations stay forward-only. Going back to an earlier version after its data format has changed means restoring a nightly backup.

## Dependencies held back

- **Node stays on an LTS version.** New majors are chosen by hand, and `@types/node` follows the same major. Dependabot proposes neither.
- **TypeScript stays on 6.0.x**, because `typescript-eslint` requires a version below 6.1.0.
- **`openapi-typescript` is in maintenance mode.** It still generates the shared types correctly. Replace it if it stops working with a TypeScript or OpenAPI version we need.
