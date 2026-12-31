# 0002. Sessions and one-off completion

Status: accepted by the technical stakeholder. Superseded in part (sessions) by [0009](0009-homelab-hosting.md).

Use server-side SQLite sessions with seven days of idle expiry, refreshed when the application loads the signed-in user or an authenticated mutation is made. Store hashed session tokens and invalidate them on logout. Browser cookies use HttpOnly, Secure and SameSite=Lax. Require the configured application origin on state-changing requests to prevent cross-site request forgery.

Complete a one-off task with an atomic conditional update. Repeated completion requests return the existing completion, preserving the original person and timestamp. Future editable task definitions and occurrences will use optimistic version checks.
