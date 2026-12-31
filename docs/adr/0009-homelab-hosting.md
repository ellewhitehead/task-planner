# 0009. Homelab hosting

Status: accepted by the technical stakeholder.

Supersedes the backup and job decisions in [0005](0005-container-deployment.md), and the pre-deployment and pre-migration snapshots that [0001](0001-sqlite-access.md), [0006](0006-recurring-occurrences.md), [0007](0007-task-coordination.md) and [0008](0008-optional-task-suggestions.md) rely on.

The application runs on an existing home server that already backs up every application it hosts. The server's configuration is maintained in a separate repository.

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
