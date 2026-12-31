# 0003. Shared task updates

Status: accepted by the technical stakeholder. Superseded in part (how connections are authenticated and expire) by [0009](0009-homelab-hosting.md).

Use the maintained MIT-licensed Fastify WebSocket plugin for immediate shared task updates. Each authenticated browser connects to `/api/events` using the session cookie and exact application origin. The API sends a `tasks-changed` notification after a successful database mutation. The browser then fetches the current task list through the REST API, including on reconnection.

Keep connection state in the single API process. No additional services are required. Revalidate sessions before broadcasts and during heartbeat checks, close connections on logout or expiry, and reject incoming client messages. Passive refreshes and connections do not extend the idle session lifetime.

The deployment tunnel must forward WebSocket upgrades to the API. Verify the live deployment route before launch. The local browser smoke test covers two separate signed-in sessions and automatic updates.
