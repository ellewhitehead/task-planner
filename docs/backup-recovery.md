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

## Restore

Stop and remove the application container without removing named volumes before starting the one-off restore container. With the correct production configuration available, use the same API image to authenticate and decrypt an encrypted snapshot into a new SQLite file. For example:

```sh
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml down
docker compose --env-file /path/to/host.env -f compose.yml -f compose.prod.yml run --rm --no-deps api node apps/api/src/restore.js /backups/backup-YYYY-MM-DD.enc /data/restored.sqlite
```

Do not pass `-v` to `down`; the database and encrypted-backup volumes must remain. The restore command refuses to overwrite an existing file and does not publish a file unless authentication succeeds. Before replacing the database, inspect the recovered SQLite file with an integrity check, retain the original database and its sidecars as a rollback precaution, and verify that application startup and the task workflow work with the restored database. Use the existing server's approved maintenance procedure for switching files while the application is stopped.

## Production launch prerequisites

- Agree a fresh backup mechanism with the server administrator and technical stakeholder before enabling deployment. CD-3 requires a consistent snapshot immediately before the production version is replaced. The daily trigger may reuse an earlier snapshot from the same UTC date and the migration snapshot only occurs when pending migrations are applied.
- Configure an encrypted-copy destination off-host and protect the recovery key independently of the host. A local encrypted snapshot alone does not meet the required recovery objective.
- Connect backup/deployment success, failure and missed-run monitoring to the agreed external monitor.
- Carry out and record a complete restore from the off-host copy before production launch, then repeat quarterly. The local automated test verifies encryption, authentication, SQLite integrity and recovered data, and is distinct from this operational exercise.
