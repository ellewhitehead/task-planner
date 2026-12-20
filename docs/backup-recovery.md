# Backup and recovery

The existing server schedules a one-shot trigger nightly (for example, 02:00 UTC). The trigger sends an authenticated request to the API container’s loopback-only job listener; the application does not run its own scheduler or replay missed jobs. The API takes a consistent SQLite online snapshot, encrypts it before publishing the file atomically, synchronises the file and containing directory to storage, and keeps files for at least fourteen days. Concurrent backup attempts return HTTP 409; a completed daily snapshot is authenticated and reused for repeat requests on the same UTC date. A damaged daily snapshot causes the job to fail and requires investigation. Before pending migrations on an existing database, the API also takes a uniquely named encrypted snapshot. The data volume and encrypted-backup volume are separate. The one-shot trigger does not directly access either volume.

The encrypted file format is four ASCII bytes `HHB1`, a random twelve-byte AES-256-GCM nonce, ciphertext, and a sixteen-byte authentication tag. The header is included as authenticated data. The plaintext staging database is held on the API container's `/tmp` tmpfs and deleted after encryption. The key is a host-only base64-encoded 32-byte value and is needed for recovery.

## External schedule and manual trigger

Configure the existing host scheduler to execute the following command nightly from the application Compose project, with an explicit timezone:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml exec -T api node apps/api/src/run-backup.js
```

Run the same command manually to request a backup. For local demonstration use `docker compose exec -T api node apps/api/src/run-backup.js`. The trigger reads `SCHEDULER_TOKEN` from the container environment and never supplies it on the command line. HTTP failure or a timeout produces a nonzero exit code and an error message. Only the API container can reach the loopback job listener.

The API uses a two-minute deadline for the job, and the trigger times out after 130 seconds. Filesystem operations such as synchronising a file may need to finish after the deadline if storage is stalled. The API retains the single-flight lock until the operation and cleanup finish.

## Pre-deployment backup

The existing server's deployment mechanism must request a fresh consistent snapshot immediately before replacing a running production version (CD-3). The pre-deployment mode uses the same authenticated loopback job, deadline and single-flight lock as the nightly trigger. It produces a separate encrypted snapshot even when the daily backup already exists.

On the Linux deployment server, generate a random UUID v4 once for the deployment attempt. Preserve the ID in the deployment mechanism's operation state so it remains available if the trigger needs retrying. Use the Compose configuration and project of the existing running version to invoke the trigger before replacing its container.

```sh
deployment_id="$(cat /proc/sys/kernel/random/uuid)"
```

Invoke this command with the saved ID for the initial request and any immediate retry.

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml exec -T api node apps/api/src/run-backup.js --pre-deploy "$deployment_id"
```

The snapshot is stored as `/backups/pre-deploy-<uuid>.enc` with the UUID in lower case. A retry with the same UUID authenticates and reuses a completed snapshot without replacing it. If the snapshot is damaged, the trigger fails. Use the same ID for immediate retries of this backup operation (including after a lost response or an overlapping job). Generate a new ID when a deployment is delayed, abandoned or started afresh so the next attempt captures a fresh snapshot. The UUID is an opaque random identifier and must be distinct for each deployment attempt.

Proceed with container replacement only after the trigger succeeds, using the matching image and Compose configuration of the new production version. The server owns the deployment sequence, its health check and reporting. The pre-deployment snapshots follow the same fourteen-day retention policy as daily and migration snapshots, and should be included in encrypted off-host copies.

## Restore

Stop and remove the application container without removing named volumes before starting the one-off restore container. With the correct production configuration available, use the same API image to authenticate and decrypt an encrypted snapshot into a new SQLite file. For example:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml down
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml run --rm --no-deps api node apps/api/src/restore.js /backups/backup-YYYY-MM-DD.enc /data/restored.sqlite
```

Do not pass `-v` to `down`; the database and encrypted-backup volumes must remain. The restore command refuses to overwrite an existing file and does not publish a file unless authentication succeeds. Before replacing the database, inspect the recovered SQLite file with an integrity check, retain the original database and its sidecars as a rollback precaution, and verify that application startup and the task workflow work with the restored database. Use the existing server's approved maintenance procedure for switching files while the application is stopped.

For a deployment rollback, use the recorded pre-deployment snapshot filename `/backups/pre-deploy-<uuid>.enc` in place of the daily backup source in the restore command.

## Production launch prerequisites

- Configure and verify the server's deployment mechanism using the pre-deployment trigger before enabling production. Record the pre-deployment operation ID with each replacement so the correct snapshot can be selected for rollback.
- Configure an encrypted-copy destination off-host and protect the recovery key independently of the host. A local encrypted snapshot alone does not meet the required recovery objective.
- Connect backup/deployment success, failure and missed-run monitoring to the agreed external monitor.
- Carry out and record a complete restore from the off-host copy before production launch, then repeat quarterly. The local automated test verifies encryption, authentication, SQLite integrity and recovered data, and is distinct from this operational exercise.
