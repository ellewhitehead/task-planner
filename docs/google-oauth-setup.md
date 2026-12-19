# Google OAuth setup

Use separate Google Auth Platform projects and Web application OAuth clients for development and production. The application requests OpenID Connect identity claims only, through the `openid email profile` scopes. It does not need permission to use other Google APIs, request offline access or retain a Google refresh token.

## Development

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create or select the dedicated development Google Auth Platform project.
2. Under **Google Auth Platform → Branding**, configure the app name, user support email and developer contact email.
3. Under **Audience**, choose **External**. Use Testing status for development and add the intended test users as needed. Google exempts apps requesting only basic identity scopes (openid, email and profile) from some Testing restrictions. The application's independent allowlist still governs who may sign in.
4. Under **Data Access**, configure only `openid`, `email` and `profile`.
5. Under **Clients**, create a **Web application** OAuth client. Add the exact redirect URI for each local configuration you intend to use:
   - Source development: `http://localhost:5173/auth/callback`
   - Local container: `http://localhost:3000/auth/callback`
6. Store the client ID and client secret in local configuration outside version control. Configure the approved emails with `ALLOWLIST`. The commands below select the corresponding localhost origin and disable the synthetic provider when testing Google sign-in.

### Source development with Google sign-in

Create an ignored `.env.google.source` file and fill in the placeholder values in an editor. Quote values using single quotes so the file can be sourced by your shell:

```sh
TEST_OIDC=0
GOOGLE_CLIENT_ID='placeholder'
GOOGLE_CLIENT_SECRET='placeholder'
ALLOWLIST='user@example.invalid'
```

From the project directory, stop any existing source-development server and run:

```sh
(set -a; . ./.env.google.source; set +a; corepack pnpm dev)
```

Open http://localhost:5173. The real Google development database defaults to `google-dev.sqlite`, separate from the synthetic `demo.sqlite` database. Use synthetic task information when testing.

### Local Docker with Google sign-in

Stop the ordinary local Compose demo with `docker compose down` (without `-v`). Create an ignored `.env.google.compose` file with the following placeholder entries filled in using an editor. Generate a separate random scheduler token and backup key with `openssl rand -hex 32` and `openssl rand -base64 32` respectively.

```dotenv
TEST_OIDC=0
GOOGLE_CLIENT_ID='placeholder'
GOOGLE_CLIENT_SECRET='placeholder'
ALLOWLIST='user@example.invalid'
SCHEDULER_TOKEN='placeholder'
BACKUP_KEY='placeholder'
```

Start a separate local Compose project:

```sh
docker compose --env-file .env.google.compose -p household-google-local up --build
```

Open http://localhost:3000. This mode uses separate database and backup volumes and requires a real backup key and scheduler token distinct from the fixed synthetic-demo defaults. Stop it with the same project and environment options:

```sh
docker compose --env-file .env.google.compose -p household-google-local down
```

Ordinary `corepack pnpm dev` and `docker compose up --build` commands still default to the synthetic provider without Google credentials.

Chrome supports the secure cookies used by the localhost demo. Safari requires local HTTPS for these cookies.

## Production

1. Create a separate production Google Auth Platform project and configure its Branding, External audience and basic identity scopes.
2. Create a production **Web application** OAuth client. Add `https://<public-hostname>/auth/callback` as the exact redirect URI, replacing the placeholder with the approved public hostname. Supply `PUBLIC_URL=https://<public-hostname>` to the application. Production requires HTTPS.
3. Configure these values only in the server's protected environment file, using `.env.example` as a reference:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `ALLOWLIST` (comma-separated approved email addresses)
   - `PUBLIC_URL`
4. When ready for production, publish the production OAuth app. Complete Google's branding, homepage, authorisation and privacy-policy requirements applicable to the project, including verified domains where required.
5. Verify that an approved account can sign in and that an unapproved account is denied. The application also requires a verified Google email and pins each user's Google subject identifier.

Do not place real hostnames, client credentials, user email addresses or personal information in tracked files or container images.

Official guidance:

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [Google Auth Platform audience settings](https://support.google.com/cloud/answer/15549945)
