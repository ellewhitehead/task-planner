# 0008. Optional task suggestions

Status: implemented for evaluation in the next application demonstration. Superseded in part (pre-deployment and pre-migration snapshots) by [0009](0009-homelab-hosting.md).

The shared suggestion library is separate from actual tasks. A forward-only migration seeds a small generic catalogue of cleaning, maintenance, replenishment and household administration suggestions once. The proposed repeat patterns are editable starting points. The migration creates no tasks, and seeds have no household user attribution.

Either user may add or edit suggestions and hide or re-enable individual entries. The optional library is initially collapsed, and hidden entries remain available for re-enabling. The same shared data, version checks, audit fields, transaction semantics and authenticated notification mechanism used for task changes apply. Hiding a suggestion retains its configuration and does not delete work.

Selecting a suggestion fills the task form's name and repeat pattern. The person can change the values, select any due date and responsibility and use the existing Add task action to confirm creation. The library does not automatically create or schedule tasks, and edits to a suggestion do not affect existing tasks. Recurring tasks still require a first due date. Planned dates remain deferred pending everyday use.

Seeded suggestions are persisted in SQLite, including household changes and custom entries, so backup and recovery include the library. Rollback to an earlier binary after suggestion configuration has been written requires the pre-deployment snapshot, as with other forward-only migration changes.
