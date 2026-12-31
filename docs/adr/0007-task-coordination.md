# 0007. Default responsibility and occurrence claims

Status: implemented for evaluation in the next application demonstration. Superseded in part (the allowlist, and pre-deployment and pre-migration snapshots) by [0009](0009-homelab-hosting.md).

Either household user can optionally assign a default responsibility when creating a task or edit the default responsibility of its outstanding occurrence. The selected user must have signed in and be on the configured allowlist. Recurring occurrences inherit the latest responsibility from their predecessor. Historical occurrences retain the responsibility that applied when they were resolved.

A claim records an intention to complete a particular outstanding occurrence. Either user can claim an unclaimed occurrence for themselves, release an existing claim or take over another person's claim. Claims do not determine access to the task or the actual person recorded for completion. Completing or skipping an occurrence removes its current claim. Undo reopens the occurrence unclaimed. New recurring occurrences start unclaimed.

Version checks, audit fields, transactional updates and WebSocket notifications apply to all coordination changes. A completion-date correction that changes the next occurrence's schedule or undo that removes that occurrence requires it to remain outstanding, unclaimed, on its scheduled due date and with its inherited default responsibility. Removing an active claim or changing responsibility back to the inherited value allows such an operation again. This protects current shared coordination choices. Both user IDs reference the users table, and migrations retain existing records with null responsibility and claim.

The authenticated household member list contains only allowlisted users who have signed in and exposes IDs and display names. When a new member signs in or a name changes, connected clients receive the existing task-change notification and refresh the member list.

Rollback to the previous binary requires restoring the pre-deployment snapshot after coordination data has been written, since the previous binary does not preserve the new fields on recurring successors.
