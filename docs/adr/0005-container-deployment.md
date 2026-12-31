# 0005. Container deployment

Status: accepted by the technical stakeholder. Superseded in part (backups, jobs, sign-in, Compose files, image tags and deployment) by [0009](0009-homelab-hosting.md).

Build the API and frontend into one non-root Node image. The existing server schedules backup operations externally and runs the one-shot trigger inside the API container. The trigger sends an authenticated request to a separate job listener bound only to `127.0.0.1:3001` inside that container. The existing server manages the deployment and its own Cloudflare Tunnel on the external `cloudflare` network. The production application publishes no host ports; the tunnel uses `http://household-maintenance-api:3000`. The configured HTTPS public URL is authoritative for authentication and origin checks.

Use the same Compose base for local and production configurations. The local override binds the public application port to localhost and explicitly enables the test-only OIDC provider. The production override excludes those settings. Build images on the target architecture (amd64 for the production server and arm64 for compatible local development).

GitHub-hosted CI builds the Linux amd64 production image and publishes successful main commits to GHCR tagged with the full commit SHA. The server selects the published image by digest and the Compose configuration from the corresponding commit. Pull requests verify builds without publishing. Repository protection and public package access are configured in GitHub before production use.

The nightly backup job creates consistent SQLite online snapshots encrypted using AES-256-GCM. A temporary plaintext snapshot lives on a container tmpfs; completed encrypted snapshots are stored in a separate named volume. Keep snapshots for at least fourteen days. Production migrations take a pre-migration backup before changes to an existing database. Before replacing a running production version, the existing server invokes the same backup job in pre-deployment mode with a random UUID v4 operation ID. This creates a fresh encrypted snapshot regardless of the last nightly backup, while immediate retries with the same ID authenticate and reuse the snapshot. The server generates a separate ID for any delayed or new deployment attempt.

The off-host backup destination, retention/monitor integration and operational restoration exercise are required before production. The existing server's deployment details remain to be confirmed.
