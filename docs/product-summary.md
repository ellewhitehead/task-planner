# Household maintenance

A shared browser application for two trusted users to remember, coordinate and complete household maintenance tasks with minimal administration.

Both users have equal access to a shared dataset. The application supports one-off tasks, recurring cleaning and maintenance, replenishment and general household administration. Suggested tasks are optional and configurable.

## Product behaviour

- A task can have an optional due date, planned date and default responsibility. Either user may act on it.
- Claims indicate an intention to do a particular task. Either user can claim, release, take over or complete it.
- Completing a task records the actual person and date, defaulting to the signed-in user and today. Corrections and backdating are supported.
- Recurring tasks have one outstanding occurrence. Fixed schedules retain their calendar pattern, and completion-based schedules follow actual completion. Skipping advances the schedule without recording completion. Rescheduling affects the current occurrence only. Monthly schedules preserve the original day pattern and use the final valid day of shorter months.
- Outstanding and planned work remains visible until resolved. History supports safe correction and undo.
- A responsive browser interface supports planning and quick completion on desktop and mobile. It can be installed as an app on both, but needs a connection to work.

## Delivery direction

1. Local, login-gated one-off task creation, listing and completion, backed by SQLite.
2. Shared access, persistent data and deployment foundations.
3. Recurrence and completion history. Resolve recurrence edge cases before implementation.
4. Shared plans, claims and task library.
5. Trial and refinement based on everyday use.

## Delivery feedback

- First local increment accepted in a browser. Creating tasks with and without due dates and completing tasks worked; the task workflow felt intuitive and the colour palette was well received.
- Shared access accepted in a two-session local browser demonstration. A task created in one session appeared automatically in the other, and completion was reflected across both sessions without a page refresh. WebSockets are the agreed update mechanism.
- Everyday task completion takes priority on the signed-in landing page. Add task opens a separate creation view containing suggestions. Task rows retain a stable layout and place secondary actions in an options menu. The full history has its own view, with completed tasks from the current local calendar day shown below outstanding tasks.
- The signed-in screen uses a single compact header for Tasks, History, Add task and the account menu, with the outstanding list immediately below it. The account menu contains the user’s display name, which they can edit, and the sign-out action.
- Planned dates are deferred until everyday use demonstrates a need for planning separately from due dates. Due dates remain optional.

Success means sustained voluntary use, fewer forgotten tasks, easier coordination and minimal administration. See `TECHNICAL_SPEC.md` for engineering and launch requirements.
