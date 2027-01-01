import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { components } from "../../../packages/shared/src/api";
import { groupOutstandingTasks, localDate } from "./task-groups";
import { SuggestionLibrary, suggestionRecurrence } from "./suggestion-library";
import { SignedOut, signOutPath, type SignedOutReason } from "./signed-out";
import { AccountOptions, TaskOptions } from "./task-options";
import "./styles.css";

type User = components["schemas"]["User"];
type Recurrence = components["schemas"]["Recurrence"];
type Suggestion = components["schemas"]["Suggestion"];
type NewSuggestion = components["schemas"]["NewSuggestion"];
type Task = components["schemas"]["Task"];
type ErrorBody = components["schemas"]["Error"];

/** The latest date the API accepts. Browsers otherwise allow six-digit years. */
const latestDate = "9999-12-31";

class ApiError extends Error {
  constructor(
    readonly status: number,
    /** Only the API sends one, so it's missing if Cloudflare answered instead. */
    readonly code: ErrorBody["code"],
    message: string,
  ) {
    super(message);
  }
}

function errorMessage(status: number, code: ErrorBody["code"]) {
  if (code === "next_occurrence_changed")
    return "The next occurrence has since been claimed, rescheduled, reassigned, completed or skipped. Reverse that first, then try again.";
  if (code === "invalid_name")
    return "That name can’t be used. It may contain hidden characters, so try typing it instead of pasting it.";
  if (status === 401) return "Sign in required";
  if (status === 409)
    return "This task has changed or the action is no longer available. Check the latest task list.";
  return "Something went wrong. Please try again.";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, redirect: "manual" });
  if (response.ok)
    return response.status === 204
      ? (undefined as T)
      : ((await response.json()) as T);
  // The API never redirects. When a sign-in expires, Cloudflare Access answers
  // instead, with a redirect to its sign-in page.
  const status = response.type === "opaqueredirect" ? 401 : response.status;
  const body = (await response.json().catch(() => null)) as ErrorBody | null;
  throw new ApiError(status, body?.code, errorMessage(status, body?.code));
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await request<T>(path, init);
  } catch (err) {
    if (err instanceof ApiError || init?.signal?.aborted) throw err;
    // The browser's own message, such as "Failed to fetch", helps nobody.
    throw new Error(
      "The app can’t be reached. Check your connection and try again.",
      { cause: err },
    );
  }
}

/** Why an error means the page has to be loaded again, if it does. */
function signedOutReason(error: unknown): SignedOutReason | undefined {
  if (!(error instanceof ApiError)) return;
  if (error.status === 401) return "signed-out";
  if (error.code === "no_email") return "no-email";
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
  const [signedOut, setSignedOut] = useState<SignedOutReason>("signed-out");
  const signedIn = user !== null;
  const [tasks, setTasks] = useState<Task[]>([]);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const taskNameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef(false);
  const editDialog = useRef<HTMLDialogElement>(null);
  const editReturnFocus = useRef<HTMLElement | null>(null);
  const directReturnFocus = useRef<HTMLElement | null>(null);
  const [view, setView] = useState<"tasks" | "add" | "history">("tasks");
  const adding = view === "add";
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [responsible, setResponsible] = useState<number | null>(null);
  const [mode, setMode] = useState<Recurrence["mode"] | "">("");
  const [unit, setUnit] = useState<Recurrence["unit"]>("weeks");
  const [interval, setIntervalValue] = useState("1");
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
  const [error, setError] = useState("");
  useEffect(() => {
    if (view === "add") taskNameInput.current?.focus();
    else if (returnFocus.current) {
      addButton.current?.focus();
      returnFocus.current = false;
    } else heading.current?.focus();
  }, [view]);
  useEffect(() => {
    if (editing && editDialog.current && !editDialog.current.open)
      editDialog.current.showModal();
    else if (!editing && editReturnFocus.current) {
      const trigger = editReturnFocus.current;
      editReturnFocus.current = null;
      if (trigger.isConnected) trigger.focus();
      else heading.current?.focus();
    }
  }, [editing]);
  useEffect(() => {
    if (busy || !directReturnFocus.current) return;
    const trigger = directReturnFocus.current;
    directReturnFocus.current = null;
    const active = document.activeElement;
    if (active !== trigger && active !== document.body) return;
    if (trigger.isConnected) trigger.focus();
    else heading.current?.focus();
  }, [busy]);
  useEffect(() => {
    async function load() {
      try {
        setUser(await api<User>("/me"));
        setTasks(await api<Task[]>("/tasks"));
      } catch (err) {
        leave(signedOutReason(err) ?? "unavailable");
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
    if (!signedIn || loading) return;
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
  }, [signedIn, loading]);
  useEffect(() => {
    if (!signedIn || loading || busy) return;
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
        const reason = signedOutReason(err);
        if (reason) {
          controller.abort();
          leave(reason);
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
  }, [signedIn, loading, busy, revision]);
  function leave(reason: SignedOutReason) {
    setSignedOut(reason);
    setUser(null);
    setTasks([]);
    setUsers([]);
    setSuggestions([]);
    setEditing(null);
    setError("");
    setView("tasks");
    resetDraft();
  }
  function leaveIfSignedOut(err: unknown) {
    const reason = signedOutReason(err);
    if (!reason) return false;
    leave(reason);
    return true;
  }
  /** Returns a message if the name couldn't be saved. */
  async function rename(name: string) {
    setBusy(true);
    try {
      const saved = await api<User>("/me", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setUser(saved);
      setUsers((current) =>
        current.map((person) => (person.id === saved.id ? saved : person)),
      );
    } catch (err) {
      if (leaveIfSignedOut(err)) return;
      return err instanceof Error ? err.message : "Could not save your name.";
    } finally {
      setBusy(false);
    }
  }
  function resetDraft() {
    setName("");
    setDate("");
    setMode("");
    setUnit("weeks");
    setIntervalValue("1");
    setResponsible(null);
  }
  function navigate(next: typeof view) {
    setError("");
    if (next === view) {
      if (adding) taskNameInput.current?.focus();
      else heading.current?.focus();
      return;
    }
    if (adding) resetDraft();
    setView(next);
  }
  function leaveAddView() {
    returnFocus.current = true;
    navigate("tasks");
  }
  async function addTask(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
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
          ...(mode
            ? { recurrence: { mode, unit, interval: Number(interval) } }
            : {}),
        }),
      });
      setTasks((current) => [task, ...current]);
      leaveAddView();
    } catch (err) {
      if (leaveIfSignedOut(err)) return;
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
    setIntervalValue(String(recurrence?.interval ?? 1));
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
      if (leaveIfSignedOut(err)) return false;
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
  async function addSelectedSuggestions(
    suggestions: components["schemas"]["AddSelectedSuggestions"]["suggestions"],
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<
        components["schemas"]["AddSelectedSuggestionsResult"]
      >("/tasks/from-suggestions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ suggestions, first_due_date: localDate() }),
      });
      setTasks((current) => [
        ...result.created.filter(
          (created) => !current.some((task) => task.id === created.id),
        ),
        ...current,
      ]);
      return result;
    } catch (err) {
      if (!leaveIfSignedOut(err))
        setError(
          err instanceof ApiError && err.status === 409
            ? "Selected suggestions have changed. Review the library and select again."
            : err instanceof Error
              ? err.message
              : "Could not add selected suggestions.",
        );
      setRevision((current) => current + 1);
    } finally {
      setBusy(false);
    }
  }
  async function importSuggestions(suggestions: NewSuggestion[]) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<
        components["schemas"]["ImportSuggestionsResult"]
      >("/suggestions/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ suggestions }),
      });
      setSuggestions((current) => [
        ...current,
        ...result.created.filter(
          (created) => !current.some((existing) => existing.id === created.id),
        ),
      ]);
      return result;
    } catch (err) {
      if (!leaveIfSignedOut(err))
        setError(
          err instanceof Error ? err.message : "Could not import suggestions.",
        );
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
    if (
      !editing &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement.closest(".compact-task-list li")
    ) {
      directReturnFocus.current = document.activeElement;
    }
    setBusy(true);
    setError("");
    async function refreshAfterChange(updated?: Task) {
      try {
        setTasks(await api<Task[]>("/tasks"));
      } catch {
        // Keep the known mutation result visible while the shared refresh retries.
        if (updated) {
          setTasks((current) =>
            current
              .filter(
                (item) =>
                  action !== "undo" ||
                  !updated.series_id ||
                  item.id === updated.id ||
                  item.series_id !== updated.series_id ||
                  item.completed_at ||
                  item.skipped_at,
              )
              .map((item) => (item.id === updated.id ? updated : item)),
          );
        }
        setSyncErrors((current) => ({ ...current, tasks: true }));
        setRevision((current) => current + 1);
      }
    }
    try {
      const updated = await api<Task>(`/tasks/${task.id}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: task.version, ...details }),
      });
      await refreshAfterChange(updated);
      setEditing(null);
    } catch (err) {
      if (leaveIfSignedOut(err)) return;
      // Trying again never helps with a changed next occurrence, so that has its
      // own message, and stays in the dialog with what was entered.
      const conflict =
        err instanceof ApiError &&
        err.code !== "next_occurrence_changed" &&
        (err.status === 404 || err.status === 409);
      setError(
        conflict
          ? "This task has changed or is no longer available. Check the latest task list."
          : err instanceof Error
            ? err.message
            : "Could not update task.",
      );
      if (conflict) {
        await refreshAfterChange();
        setEditing(null);
      } else {
        setRevision((current) => current + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  /** The date right now. The one on screen can be up to a minute old. */
  function currentDate() {
    const current = localDate();
    setToday(current);
    return current;
  }
  function edit(
    task: Task,
    action: "complete" | "correct" | "reschedule" | "responsibility",
  ) {
    setError("");
    if (document.activeElement instanceof HTMLElement)
      editReturnFocus.current = document.activeElement;
    const current = currentDate();
    setEditing({ task, action });
    setActualDate(
      action === "reschedule"
        ? (task.due_date ?? "")
        : (task.completion_date ?? current),
    );
    setActualPerson(task.completed_by ?? user!.id);
    setEditedResponsible(task.responsible_by);
  }
  function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (busy || !editing) return;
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
  const visibleHistory =
    view === "history"
      ? completed
      : completed.filter(
          (task) => task.completed_at && task.completion_date === today,
        );
  return (
    <>
      <header>
        <div className="header-inner">
          {user && !loading ? (
            <>
              <nav className="main-nav" aria-label="Main navigation">
                <button
                  className="nav-item"
                  aria-current={view === "tasks" ? "page" : undefined}
                  disabled={busy}
                  onClick={() => navigate("tasks")}
                >
                  <span className="nav-home-icon" aria-hidden="true">
                    ⌂
                  </span>
                  Tasks
                </button>
                <button
                  className="nav-item"
                  aria-current={view === "history" ? "page" : undefined}
                  disabled={busy}
                  onClick={() => navigate("history")}
                >
                  History
                </button>
                <button
                  ref={addButton}
                  className="nav-item nav-add"
                  aria-current={view === "add" ? "page" : undefined}
                  disabled={busy}
                  onClick={() => navigate("add")}
                >
                  Add task
                </button>
              </nav>
              <AccountOptions
                name={
                  users.find((person) => person.id === user.id)?.name ??
                  user.name
                }
                busy={busy}
                onRename={rename}
                onSignOut={() => window.location.assign(signOutPath)}
              />
            </>
          ) : (
            <span className="brand">
              <span className="brand-icon" aria-hidden="true">
                ⌂
              </span>{" "}
              Household
            </span>
          )}
        </div>
      </header>
      <main className={user && !loading ? "signed-in-main" : undefined}>
        {error && !editing && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {loading ? (
          <p role="status">Loading…</p>
        ) : !user ? (
          <SignedOut reason={signedOut} />
        ) : (
          <>
            {(!connected || syncErrors.tasks) && (
              <p className="sync-status" role="status">
                Reconnecting to shared tasks…
              </p>
            )}
            {(syncErrors.users || syncErrors.suggestions) && (
              <p className="sync-status" role="status">
                Updating household members and suggestions…
              </p>
            )}
            {adding ? (
              <>
                <h1 className="visually-hidden">Add a task</h1>
                <section className="panel" aria-label="Add task form">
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
                        max={latestDate}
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
                        <option value="after_completion">
                          After completion
                        </option>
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
                            onChange={(e) => setIntervalValue(e.target.value)}
                          />
                        </label>
                        <label>
                          Period{" "}
                          <select
                            value={unit}
                            onChange={(e) =>
                              setUnit(e.target.value as typeof unit)
                            }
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
                      disabled={!name.trim()}
                      aria-disabled={busy}
                      type="submit"
                    >
                      Create task
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy}
                      onClick={leaveAddView}
                    >
                      Cancel
                    </button>
                  </form>
                </section>
                <SuggestionLibrary
                  suggestions={suggestions}
                  tasks={tasks}
                  onAddSelected={addSelectedSuggestions}
                  busy={busy}
                  onUse={useSuggestion}
                  onSave={saveSuggestion}
                  onImport={importSuggestions}
                />
              </>
            ) : (
              <>
                {view === "tasks" && (
                  <section className="task-section">
                    <div className="section-heading">
                      <h1 ref={heading} tabIndex={-1}>
                        Outstanding
                      </h1>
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
                            <h2 id={`group-${group.id}`}>{group.title}</h2>
                            <ul className="task-list compact-task-list">
                              {group.tasks.map((task) => (
                                <li key={task.id}>
                                  <button
                                    className="check"
                                    aria-label={`Complete ${task.name}`}
                                    disabled={busy}
                                    onClick={() =>
                                      void changeTask(task, "complete", {
                                        completion_date: currentDate(),
                                      })
                                    }
                                  />
                                  <div className="task-info">
                                    <strong>{task.name}</strong>
                                    {task.due_date && (
                                      <small>
                                        Due {displayDate(task.due_date)}
                                      </small>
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
                                      <small
                                        className="task-status"
                                        title={`Responsibility: ${task.responsible_by_name}`}
                                      >
                                        Responsibility:{" "}
                                        {task.responsible_by_name}
                                      </small>
                                    )}
                                    <small
                                      className="task-status"
                                      title={
                                        task.claimed_by_name
                                          ? `Claimed by ${task.claimed_by_name}`
                                          : undefined
                                      }
                                    >
                                      {task.claimed_by_name
                                        ? `Claimed by ${task.claimed_by_name}`
                                        : "Unclaimed"}
                                    </small>
                                  </div>
                                  <TaskOptions
                                    name={task.name}
                                    busy={busy}
                                    actions={[
                                      ...(task.claimed_by === null
                                        ? [
                                            {
                                              label: "Claim",
                                              run: () =>
                                                void changeTask(task, "claim"),
                                            },
                                          ]
                                        : [
                                            ...(task.claimed_by !== user.id
                                              ? [
                                                  {
                                                    label: "Take over",
                                                    run: () =>
                                                      void changeTask(
                                                        task,
                                                        "take-over",
                                                      ),
                                                  },
                                                ]
                                              : []),
                                            {
                                              label: "Release",
                                              run: () =>
                                                void changeTask(
                                                  task,
                                                  "release",
                                                ),
                                            },
                                          ]),
                                      {
                                        label: "Change responsibility",
                                        run: () => edit(task, "responsibility"),
                                      },
                                      {
                                        label: "Complete with details",
                                        run: () => edit(task, "complete"),
                                      },
                                      {
                                        label: "Reschedule",
                                        run: () => edit(task, "reschedule"),
                                      },
                                      ...(task.series_id
                                        ? [
                                            {
                                              label: "Skip",
                                              run: () =>
                                                void changeTask(task, "skip"),
                                            },
                                          ]
                                        : []),
                                    ]}
                                  />
                                </li>
                              ))}
                            </ul>
                          </section>
                        ))
                    ) : (
                      <p className="empty">No outstanding tasks.</p>
                    )}
                  </section>
                )}
                {(view === "history" || visibleHistory.length > 0) && (
                  <section className="task-section history-section">
                    <div className="section-heading">
                      {view === "history" ? (
                        <h1 ref={heading} tabIndex={-1}>
                          Completed and skipped
                        </h1>
                      ) : (
                        <h2>Completed today</h2>
                      )}
                      <span className="count">{visibleHistory.length}</span>
                    </div>
                    {visibleHistory.length === 0 ? (
                      <p className="empty">
                        No completed or skipped tasks yet.
                      </p>
                    ) : (
                      <ul className="task-list compact-task-list completed">
                        {visibleHistory.map((task) => (
                          <li key={task.id}>
                            <span className="check done" aria-hidden="true">
                              {task.skipped_at ? "–" : "✓"}
                            </span>
                            <div className="task-info">
                              <strong>{task.name}</strong>
                              <small>
                                {task.skipped_at
                                  ? `Skipped ${displayDate(task.skipped_at)}`
                                  : `Completed ${displayDate(task.completion_date ?? task.completed_at!)}`}
                                {task.completed_by_name &&
                                  ` by ${task.completed_by_name}`}
                              </small>
                            </div>
                            <TaskOptions
                              name={task.name}
                              busy={busy}
                              actions={[
                                ...(task.completed_at
                                  ? [
                                      {
                                        label: "Correct",
                                        run: () => edit(task, "correct"),
                                      },
                                    ]
                                  : []),
                                {
                                  label: "Undo",
                                  run: () => void changeTask(task, "undo"),
                                },
                              ]}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}
              </>
            )}
            {editing && (
              <dialog
                ref={editDialog}
                className="panel edit-dialog"
                aria-labelledby="task-edit-title"
                onCancel={(event) => {
                  event.preventDefault();
                  if (!busy) {
                    setEditing(null);
                    setError("");
                  }
                }}
                // Browsers close the dialog if Escape is pressed repeatedly,
                // whatever onCancel does.
                onClose={(event) => {
                  if (busy) event.currentTarget.showModal();
                  else setEditing(null);
                }}
              >
                <h2 id="task-edit-title">
                  {editing.action === "reschedule"
                    ? "Reschedule"
                    : editing.action === "correct"
                      ? "Correct completion"
                      : editing.action === "responsibility"
                        ? "Change responsibility for"
                        : "Complete"}{" "}
                  {editing.task.name}
                </h2>
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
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
                          editing.action === "reschedule" ? latestDate : today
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
                  {/* Disabling a focused button would lose focus. */}
                  <button className="primary" aria-disabled={busy}>
                    Save
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => {
                      setEditing(null);
                      setError("");
                    }}
                  >
                    Cancel
                  </button>
                </form>
              </dialog>
            )}
          </>
        )}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
