import { suggestionNameKey } from "../../../packages/shared/src/names";
import type { components } from "../../../packages/shared/src/api";

type Task = components["schemas"]["Task"];

export function localDate(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function groupOutstandingTasks(tasks: Task[], today: string) {
  const overdue: Task[] = [];
  const dueToday: Task[] = [];
  const upcoming: Task[] = [];
  const undated: Task[] = [];

  for (const task of tasks) {
    if (task.completed_at || task.skipped_at) continue;
    if (!task.due_date) undated.push(task);
    else if (task.due_date < today) overdue.push(task);
    else if (task.due_date === today) dueToday.push(task);
    else upcoming.push(task);
  }

  const byDueDate = (a: Task, b: Task) =>
    (a.due_date ?? "").localeCompare(b.due_date ?? "");

  return [
    { id: "overdue", title: "Overdue", tasks: overdue.sort(byDueDate) },
    { id: "today", title: "Due today", tasks: dueToday },
    { id: "upcoming", title: "Upcoming", tasks: upcoming.sort(byDueDate) },
    { id: "undated", title: "No due date", tasks: undated },
  ];
}

/** Suggestion names already represented by an outstanding task. */
export function outstandingSuggestionNames(
  tasks: Pick<Task, "name" | "completed_at" | "skipped_at">[],
) {
  return new Set(
    tasks
      .filter((task) => !task.completed_at && !task.skipped_at)
      .map((task) => suggestionNameKey(task.name)),
  );
}
