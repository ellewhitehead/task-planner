import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groupOutstandingTasks,
  localDate,
  outstandingSuggestionNames,
} from "./task-groups";

function task(
  id: number,
  due_date: string | null,
  completed_at: string | null = null,
) {
  return {
    id,
    name: `Example task ${id}`,
    due_date,
    completed_at,
    completed_by_name: null,
    series_id: null,
    repeat_mode: null,
    repeat_unit: null,
    repeat_interval: null,
    version: 0,
    skipped_at: null,
    completion_date: null,
    completed_by: null,
    responsible_by: null,
    responsible_by_name: null,
    claimed_by: null,
    claimed_by_name: null,
  };
}

test("outstanding tasks are grouped by their due date and sorted in urgency order", () => {
  const groups = groupOutstandingTasks(
    [
      task(1, null),
      task(2, "2027-01-02"),
      task(3, "2026-12-18"),
      task(4, "2026-12-17"),
      task(5, "2026-12-01"),
      task(6, "2026-12-21"),
      task(7, "2026-12-15", "2026-12-16T10:00:00.000Z"),
    ],
    "2026-12-18",
  );
  assert.deepEqual(
    groups.map((group) => [group.id, group.tasks.map((task) => task.id)]),
    [
      ["overdue", [5, 4]],
      ["today", [3]],
      ["upcoming", [6, 2]],
      ["undated", [1]],
    ],
  );
});

test("due-date labels follow the local calendar date at midnight", () => {
  assert.equal(localDate(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
  assert.equal(localDate(new Date(2027, 0, 1, 0, 0)), "2027-01-01");
  const tasks = [task(1, "2026-12-31")];
  assert.equal(groupOutstandingTasks(tasks, "2026-12-31")[1].tasks.length, 1);
  assert.equal(groupOutstandingTasks(tasks, "2027-01-01")[0].tasks.length, 1);
});

test("only outstanding tasks count as already added", () => {
  assert.deepEqual(
    [
      ...outstandingSuggestionNames([
        { name: "  FRESH  ", completed_at: null, skipped_at: null },
        { name: "Done", completed_at: "2025-01-01", skipped_at: null },
        { name: "Skipped", completed_at: null, skipped_at: "2025-01-01" },
        { name: "fresh", completed_at: null, skipped_at: null },
      ]),
    ],
    ["fresh"],
  );
});
