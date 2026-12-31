# 0001. SQLite access

Status: accepted by the technical stakeholder. Superseded in part (pre-deployment and pre-migration snapshots) by [0009](0009-homelab-hosting.md).

Use Kysely as the typed query builder and migration runner with the required better-sqlite3 driver. Kysely supports typed SQL queries and explicit migration ordering while retaining SQLite transactions and constraints. The first increment will verify real SQLite persistence and integrity using this combination.

The application remains a single API process and will configure WAL, foreign keys and a busy timeout before serving requests. Production migration backups are required before deployment.
