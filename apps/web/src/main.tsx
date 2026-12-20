import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { components } from "../../../packages/shared/src/api";
import { groupOutstandingTasks, localDate } from "./task-groups";
import { SuggestionLibrary, suggestionRecurrence } from "./suggestion-library";
import "./styles.css";

type User = components["schemas"]["User"];
type Recurrence = components["schemas"]["Recurrence"];
type Suggestion = components["schemas"]["Suggestion"];
type NewSuggestion = components["schemas"]["NewSuggestion"];
type Task = components["schemas"]["Task"];

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 401
        ? "Sign in required"
        : response.status === 409
          ? "This task has changed or the action is no longer available. Check the latest task list."
          : "Something went wrong. Please try again.",
    );
  return response.status === 204
    ? (undefined as T)
    : ((await response.json()) as T);
}

function displayDate(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value.length === 10 ? `${value}T12:00:00` : value));
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const taskNameInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [responsible, setResponsible] = useState<number | null>(null);
  const [mode, setMode] = useState<Recurrence["mode"] | "">("");
  const [unit, setUnit] = useState<Recurrence["unit"]>("weeks");
  const [interval, setIntervalValue] = useState(1);
  const [users, setUsers] = useState<User[]>([]);
  const [editing, setEditing] = useState<{
    task: Task;
    action: "complete" | "correct" | "reschedule" | "responsibility";
  } | null>(null);
  const [actualDate, setActualDate] = useState("");
  const [actualPerson, setActualPerson] = useState(0);
  const [editedResponsible, setEditedResponsible] = useState<number | null>(
    null,
  );
  const [today, setToday] = useState(localDate);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [connected, setConnected] = useState(false);
  const [syncErrors, setSyncErrors] = useState({
    tasks: false,
    users: false,
    suggestions: false,
  });
  const [error, setError] = useState(() =>
    new URLSearchParams(window.location.search).get("signin") === "expired"
      ? import.meta.env.DEV
        ? "Sign-in expired. Please try again in Chrome for the local demo."
        : "Sign-in expired. Please try signing in again."
      : "",
  );
  useEffect(() => {
    async function load() {
      try {
        setUser(await api<User>("/me"));
        setTasks(await api<Task[]>("/tasks"));
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setUser(null);
          setTasks([]);
        } else if (err instanceof Error) {
          setError(err.message);
        }
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, []);
  useEffect(() => {
    const updateDate = () => setToday(localDate());
    const timer = window.setInterval(updateDate, 60_000);
    window.addEventListener("focus", updateDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateDate);
    };
  }, []);
  useEffect(() => {
    if (!user || loading) return;
    let socket: WebSocket;
    let retry: ReturnType<typeof setTimeout>;
    let stopped = false;
    function connect() {
      const url = new URL("/api/events", window.location.origin);
      url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(url);
      socket.onopen = () => {
        if (stopped) return;
        setConnected(true);
        setRevision((current) => current + 1);
      };
      socket.onmessage = (event) => {
        if (!stopped && event.data === "tasks-changed")
          setRevision((current) => current + 1);
      };
      socket.onclose = () => {
        if (stopped) return;
        setConnected(false);
        setRevision((current) => current + 1);
        retry = setTimeout(connect, 2000);
      };
    }
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket.close();
      setConnected(false);
    };
  }, [user, loading]);
  useEffect(() => {
    if (!user || loading || busy) return;
    const controller = new AbortController();
    type Resource = keyof typeof syncErrors;
    const retries: Partial<Record<Resource, ReturnType<typeof setTimeout>>> =
      {};
    async function refresh<T>(resource: Resource, update: (value: T) => void) {
      if (controller.signal.aborted) return;
      try {
        const value = await api<T>(`/${resource}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        update(value);
        setSyncErrors((current) => ({ ...current, [resource]: false }));
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          controller.abort();
          setUser(null);
          setTasks([]);
          setUsers([]);
          setSuggestions([]);
          setEditing(null);
        } else {
          setSyncErrors((current) => ({ ...current, [resource]: true }));
          retries[resource] = setTimeout(
            () => void refresh(resource, update),
            2000,
          );
        }
      }
    }
    void refresh<Task[]>("tasks", setTasks);
    void refresh<User[]>("users", setUsers);
    void refresh<Suggestion[]>("suggestions", setSuggestions);
    return () => {
      controller.abort();
      for (const retry of Object.values(retries)) clearTimeout(retry);
    };
  }, [user, loading, busy, revision]);
  async function addTask(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const task = await api<Task>("/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          due_date: date || null,
          responsible_by: responsible,
          ...(mode ? { recurrence: { mode, unit, interval } } : {}),
        }),
      });
      setTasks((current) => [task, ...current]);
      setName("");
      setDate("");
      setMode("");
      setResponsible(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add task.");
    } finally {
      setBusy(false);
    }
  }
  function useSuggestion(suggestion: Suggestion) {
    const recurrence = suggestionRecurrence(suggestion);
    setName(suggestion.name);
    setMode(recurrence?.mode ?? "");
    setUnit(recurrence?.unit ?? "weeks");
    setIntervalValue(recurrence?.interval ?? 1);
    taskNameInput.current?.focus();
  }
  async function saveSuggestion(
    input: NewSuggestion,
    existing?: Suggestion,
    enabled?: boolean,
  ) {
    setBusy(true);
    setError("");
    try {
      const saved = await api<Suggestion>(
        existing ? `/suggestions/${existing.id}` : "/suggestions",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            existing
              ? {
                  ...input,
                  version: existing.version,
                  enabled: enabled ?? existing.enabled,
                }
              : input,
          ),
        },
      );
      setSuggestions((current) =>
        existing
          ? current.map((suggestion) =>
              suggestion.id === saved.id ? saved : suggestion,
            )
          : [...current, saved],
      );
      return true;
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409;
      setError(
        conflict
          ? "This suggestion has changed. Review the latest suggestions and try again."
          : err instanceof Error
            ? err.message
            : "Could not save suggestion.",
      );
      setRevision((current) => current + 1);
      return conflict;
    } finally {
      setBusy(false);
    }
  }
  async function changeTask(
    task: Task,
    action:
      | "complete"
      | "correct"
      | "reschedule"
      | "skip"
      | "undo"
      | "claim"
      | "release"
      | "take-over"
      | "responsibility",
    details: {
      completion_date?: string;
      completed_by?: number;
      due_date?: string | null;
      responsible_by?: number | null;
    } = {},
  ) {
    setBusy(true);
    setError("");
    try {
      await api<Task>(`/tasks/${task.id}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: task.version, ...details }),
      });
      setEditing(null);
      setTasks(await api<Task[]>("/tasks"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update task.");
      if (err instanceof ApiError && err.status === 409) setEditing(null);
      setRevision((current) => current + 1);
    } finally {
      setBusy(false);
    }
  }
  function edit(
    task: Task,
    action: "complete" | "correct" | "reschedule" | "responsibility",
  ) {
    setEditing({ task, action });
    setActualDate(
      action === "reschedule"
        ? (task.due_date ?? "")
        : (task.completion_date ?? today),
    );
    setActualPerson(task.completed_by ?? user!.id);
    setEditedResponsible(task.responsible_by);
  }
  function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    void changeTask(
      editing.task,
      editing.action,
      editing.action === "reschedule"
        ? { due_date: actualDate || null }
        : editing.action === "responsibility"
          ? { responsible_by: editedResponsible }
          : { completion_date: actualDate, completed_by: actualPerson },
    );
  }
  async function logout() {
    setBusy(true);
    setError("");
    try {
      await api("/logout", { method: "POST" });
      setUser(null);
      setTasks([]);
      setEditing(null);
      setSuggestions([]);
      setResponsible(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out.");
    } finally {
      setBusy(false);
    }
  }
  const outstandingGroups = groupOutstandingTasks(tasks, today);
  const outstandingCount = outstandingGroups.reduce(
    (count, group) => count + group.tasks.length,
    0,
  );
  const completed = tasks
    .filter((task) => task.completed_at || task.skipped_at)
    .sort((a, b) =>
      (b.completed_at ?? b.skipped_at!).localeCompare(
        a.completed_at ?? a.skipped_at!,
      ),
    );
  return (
    <>
      <header>
        <div className="header-inner">
          <span className="brand">
            <span className="brand-icon" aria-hidden="true">
              ⌂
            </span>{" "}
            Household
          </span>
          {user && (
            <button
              className="quiet"
              disabled={busy}
              onClick={() => void logout()}
            >
              Sign out
            </button>
          )}
        </div>
      </header>
      <main>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {loading ? (
          <p role="status">Loading…</p>
        ) : !user ? (
          <section className="login panel">
            <h1>Household maintenance</h1>
            <p>Keep track of the things that need doing around the home.</p>
            <a className="primary" href="/auth/login">
              Sign in
            </a>
          </section>
        ) : (
          <>
            <div className="heading">
              <h1>Tasks</h1>
              <p>Signed in as {user.name}</p>
              {(!connected || syncErrors.tasks) && (
                <p role="status">Reconnecting to shared tasks…</p>
              )}
              {(syncErrors.users || syncErrors.suggestions) && (
                <p role="status">Updating household members and suggestions…</p>
              )}
            </div>
            <section className="panel">
              <h2>Add a task</h2>
              <form onSubmit={addTask}>
                <label>
                  Task name
                  <input
                    required
                    maxLength={200}
                    ref={taskNameInput}
                    placeholder="e.g. Replace batteries"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  Due date{" "}
                  {!mode && <span className="optional">(optional)</span>}
                  <input
                    type="date"
                    required={!!mode}
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                <label>
                  Default responsibility
                  <select
                    value={responsible ?? ""}
                    onChange={(e) =>
                      setResponsible(
                        e.target.value ? Number(e.target.value) : null,
                      )
                    }
                  >
                    <option value="">Anyone</option>
                    {users.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Repeat
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as typeof mode)}
                  >
                    <option value="">Does not repeat</option>
                    <option value="fixed">Fixed schedule</option>
                    <option value="after_completion">After completion</option>
                  </select>
                </label>
                {mode && (
                  <>
                    <label>
                      Every{" "}
                      <input
                        type="number"
                        min={1}
                        max={365}
                        required
                        value={interval}
                        onChange={(e) =>
                          setIntervalValue(Number(e.target.value))
                        }
                      />
                    </label>
                    <label>
                      Period{" "}
                      <select
                        value={unit}
                        onChange={(e) => setUnit(e.target.value as typeof unit)}
                      >
                        <option value="days">Days</option>
                        <option value="weeks">Weeks</option>
                        <option value="months">Months</option>
                      </select>
                    </label>
                  </>
                )}
                <button
                  className="primary"
                  disabled={busy || !name.trim()}
                  type="submit"
                >
                  Add task
                </button>
              </form>
            </section>
            <SuggestionLibrary
              suggestions={suggestions}
              busy={busy}
              onUse={useSuggestion}
              onSave={saveSuggestion}
            />
            {editing && (
              <section className="panel edit-panel" aria-label="Update task">
                <h2>
                  {editing.action === "reschedule"
                    ? "Reschedule"
                    : editing.action === "correct"
                      ? "Correct completion"
                      : editing.action === "responsibility"
                        ? "Change responsibility for"
                        : "Complete"}{" "}
                  {editing.task.name}
                </h2>
                <form onSubmit={saveEdit}>
                  {editing.action === "responsibility" ? (
                    <label>
                      Default responsibility
                      <select
                        value={editedResponsible ?? ""}
                        onChange={(e) =>
                          setEditedResponsible(
                            e.target.value ? Number(e.target.value) : null,
                          )
                        }
                      >
                        <option value="">Anyone</option>
                        {users.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <label>
                      {editing.action === "reschedule"
                        ? "New due date"
                        : "Completion date"}
                      <input
                        type="date"
                        required={
                          editing.action !== "reschedule" ||
                          !!editing.task.series_id
                        }
                        max={
                          editing.action === "reschedule" ? undefined : today
                        }
                        value={actualDate}
                        onChange={(e) => setActualDate(e.target.value)}
                      />
                    </label>
                  )}
                  {(editing.action === "complete" ||
                    editing.action === "correct") && (
                    <label>
                      Completed by
                      <select
                        value={actualPerson}
                        onChange={(e) =>
                          setActualPerson(Number(e.target.value))
                        }
                      >
                        {users.map((person) => (
                          <option key={person.id} value={person.id}>
                            {person.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button className="primary" disabled={busy}>
                    Save
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => setEditing(null)}
                  >
                    Cancel
                  </button>
                </form>
              </section>
            )}
            <section className="task-section">
              <div className="section-heading">
                <h2>Outstanding</h2>
                <span className="count">{outstandingCount}</span>
              </div>
              {outstandingCount ? (
                outstandingGroups
                  .filter((group) => group.tasks.length > 0)
                  .map((group) => (
                    <section
                      className={`task-group ${group.id}`}
                      key={group.id}
                      aria-labelledby={`group-${group.id}`}
                    >
                      <h3 id={`group-${group.id}`}>{group.title}</h3>
                      <ul className="task-list">
                        {group.tasks.map((task) => (
                          <li key={task.id}>
                            <button
                              className="check"
                              aria-label={`Complete ${task.name}`}
                              disabled={busy}
                              onClick={() =>
                                void changeTask(task, "complete", {
                                  completion_date: today,
                                })
                              }
                            />
                            <div>
                              <strong>{task.name}</strong>
                              {task.due_date && (
                                <small>Due {displayDate(task.due_date)}</small>
                              )}
                              {task.series_id && (
                                <small>
                                  Every {task.repeat_interval}{" "}
                                  {task.repeat_unit} ·{" "}
                                  {task.repeat_mode === "fixed"
                                    ? "Fixed schedule"
                                    : "After completion"}
                                </small>
                              )}
                              {task.responsible_by_name && (
                                <small>
                                  Responsibility: {task.responsible_by_name}
                                </small>
                              )}
                              {task.claimed_by_name && (
                                <small>Claimed by {task.claimed_by_name}</small>
                              )}
                              <div className="task-actions">
                                {task.claimed_by === null ? (
                                  <button
                                    className="quiet"
                                    disabled={busy}
                                    onClick={() =>
                                      void changeTask(task, "claim")
                                    }
                                  >
                                    Claim
                                  </button>
                                ) : (
                                  <>
                                    {task.claimed_by !== user.id && (
                                      <button
                                        className="quiet"
                                        disabled={busy}
                                        onClick={() =>
                                          void changeTask(task, "take-over")
                                        }
                                      >
                                        Take over
                                      </button>
                                    )}
                                    <button
                                      className="quiet"
                                      disabled={busy}
                                      onClick={() =>
                                        void changeTask(task, "release")
                                      }
                                    >
                                      Release
                                    </button>
                                  </>
                                )}
                                <button
                                  className="quiet"
                                  disabled={busy}
                                  onClick={() => edit(task, "responsibility")}
                                >
                                  Change responsibility
                                </button>
                                <button
                                  className="quiet"
                                  disabled={busy}
                                  onClick={() => edit(task, "complete")}
                                >
                                  Complete with details
                                </button>
                                <button
                                  className="quiet"
                                  disabled={busy}
                                  onClick={() => edit(task, "reschedule")}
                                >
                                  Reschedule
                                </button>
                                {task.series_id && (
                                  <button
                                    className="quiet"
                                    disabled={busy}
                                    onClick={() =>
                                      void changeTask(task, "skip")
                                    }
                                  >
                                    Skip
                                  </button>
                                )}
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))
              ) : (
                <p className="empty">No outstanding tasks.</p>
              )}
            </section>
            {completed.length > 0 && (
              <section className="task-section">
                <div className="section-heading">
                  <h2>History</h2>
                  <span className="count">{completed.length}</span>
                </div>
                <ul className="task-list completed">
                  {completed.map((task) => (
                    <li key={task.id}>
                      <span className="check done" aria-hidden="true">
                        {task.skipped_at ? "–" : "✓"}
                      </span>
                      <div>
                        <strong>{task.name}</strong>
                        <small>
                          {task.skipped_at
                            ? `Skipped ${displayDate(task.skipped_at)}`
                            : `Completed ${displayDate(task.completion_date ?? task.completed_at!)}`}
                          {task.completed_by_name &&
                            ` by ${task.completed_by_name}`}
                        </small>
                        <div className="task-actions">
                          {task.completed_at && (
                            <button
                              className="quiet"
                              disabled={busy}
                              onClick={() => edit(task, "correct")}
                            >
                              Correct
                            </button>
                          )}
                          <button
                            className="quiet"
                            disabled={busy}
                            onClick={() => void changeTask(task, "undo")}
                          >
                            Undo
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
