import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { components } from "../../../packages/shared/src/api";
import { groupOutstandingTasks, localDate } from "./task-groups";
import "./styles.css";

type User = components["schemas"]["User"];
type Task = components["schemas"]["Task"];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, init);
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "Sign in required"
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
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [today, setToday] = useState(localDate);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [connected, setConnected] = useState(false);
  const [syncError, setSyncError] = useState(false);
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
        if (err instanceof Error && err.message !== "Sign in required")
          setError(err.message);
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
    let retry: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const latest = await api<Task[]>("/tasks", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setTasks(latest);
          setSyncError(false);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof Error && err.message === "Sign in required") {
          setUser(null);
          setTasks([]);
        } else {
          setSyncError(true);
          retry = setTimeout(() => void refresh(), 2000);
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(retry);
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
        body: JSON.stringify({ name: name.trim(), due_date: date || null }),
      });
      setTasks((current) => [task, ...current]);
      setName("");
      setDate("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add task.");
    } finally {
      setBusy(false);
    }
  }
  async function complete(task: Task) {
    setBusy(true);
    setError("");
    try {
      const completed = await api<Task>(`/tasks/${task.id}/complete`, {
        method: "POST",
      });
      setTasks((current) =>
        current.map((item) => (item.id === completed.id ? completed : item)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not complete task.");
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    setError("");
    try {
      await api("/logout", { method: "POST" });
      setUser(null);
      setTasks([]);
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
  const completed = tasks.filter((task) => task.completed_at);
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
              {(!connected || syncError) && (
                <p role="status">Reconnecting to shared tasks…</p>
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
                    placeholder="e.g. Replace batteries"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  Due date <span className="optional">(optional)</span>
                  <input
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                <button
                  className="primary"
                  disabled={busy || !name.trim()}
                  type="submit"
                >
                  Add task
                </button>
              </form>
            </section>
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
                              onClick={() => void complete(task)}
                            />
                            <div>
                              <strong>{task.name}</strong>
                              {task.due_date && (
                                <small>Due {displayDate(task.due_date)}</small>
                              )}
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
                  <h2>Completed</h2>
                  <span className="count">{completed.length}</span>
                </div>
                <ul className="task-list completed">
                  {completed.map((task) => (
                    <li key={task.id}>
                      <span className="check done" aria-hidden="true">
                        ✓
                      </span>
                      <div>
                        <strong>{task.name}</strong>
                        <small>
                          Completed {displayDate(task.completed_at!)}
                          {task.completed_by_name &&
                            ` by ${task.completed_by_name}`}
                        </small>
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
