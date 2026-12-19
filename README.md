# Household maintenance

A shared household task application. See [product summary](docs/product-summary.md) and [technical requirements](TECHNICAL_SPEC.md).

## Run the local demo

Requires Node 24.24.0 and Corepack. From the project directory:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

Open http://localhost:5173 in Chrome for the local demo. Safari requires HTTPS to accept the secure session cookies, including on localhost. Choose a synthetic demo user, add a task and optionally set a due date. Select the circle next to a task to complete it. Stop the servers with Ctrl+C. Restarting the same command retains data in `demo.sqlite`.

To verify shared access, open a regular Chrome window and an Incognito window at the same address and sign in as different demo users. Create a task in either window, then complete it in the other. The task list should update automatically in both windows via WebSocket notifications.

The demo uses an explicitly enabled local synthetic OIDC provider. It performs a signed ID token exchange with state, nonce and PKCE. Use synthetic task information. Google credentials and deployment infrastructure are required for real shared access. The current increment is for local evaluation.

## Checks

```sh
corepack pnpm typecheck
corepack pnpm test
corepack pnpm lint
corepack pnpm build
```

For the browser test, run `corepack pnpm exec playwright install chromium` once, then `corepack pnpm test:e2e`.
