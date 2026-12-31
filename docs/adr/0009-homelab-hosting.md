# 0009. Homelab hosting

Status: accepted by the technical stakeholder.

Supersedes, in part:

- [0002](0002-sessions-and-completion.md) and [0003](0003-shared-task-updates.md): sessions, and how WebSocket connections are authenticated.
- [0005](0005-container-deployment.md): backups, jobs, sign-in and deployment.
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

The server follows the published image and the Compose file in this repository, and deploys changes by itself. The application publishes no ports, and only the server's proxy can reach it. That proxy is reached through Cloudflare, which is where Access applies.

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

- **TypeScript stays on 6.0.x**, because `typescript-eslint` requires a version below 6.1.0.
- **`openapi-typescript` is in maintenance mode.** It still generates the shared types correctly. Replace it if it stops working with a TypeScript or OpenAPI version we need.
