import { useState, type FormEvent } from "react";
import type { components } from "../../../packages/shared/src/api";

type Suggestion = components["schemas"]["Suggestion"];
type Recurrence = components["schemas"]["Recurrence"];
type NewSuggestion = components["schemas"]["NewSuggestion"];

export function suggestionRecurrence(
  suggestion: Suggestion,
): Recurrence | undefined {
  if (
    suggestion.repeat_mode &&
    suggestion.repeat_unit &&
    suggestion.repeat_interval
  )
    return {
      mode: suggestion.repeat_mode,
      unit: suggestion.repeat_unit,
      interval: suggestion.repeat_interval,
    };
}

interface Props {
  suggestions: Suggestion[];
  busy: boolean;
  onUse: (suggestion: Suggestion) => void;
  onSave: (
    input: NewSuggestion,
    existing?: Suggestion,
    enabled?: boolean,
  ) => Promise<boolean>;
}

export function SuggestionLibrary({ suggestions, busy, onUse, onSave }: Props) {
  const [editing, setEditing] = useState<{
    existing?: Suggestion;
    name: string;
    mode: Recurrence["mode"] | "";
    unit: Recurrence["unit"];
    interval: number;
  } | null>(null);

  function edit(existing?: Suggestion) {
    const recurrence = existing ? suggestionRecurrence(existing) : undefined;
    setEditing({
      existing,
      name: existing?.name ?? "",
      mode: recurrence?.mode ?? "",
      unit: recurrence?.unit ?? "weeks",
      interval: recurrence?.interval ?? 1,
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const { existing, name, mode, unit, interval } = editing;
    if (
      await onSave(
        {
          name: name.trim(),
          ...(mode ? { recurrence: { mode, unit, interval } } : {}),
        },
        existing,
        existing?.enabled,
      )
    )
      setEditing(null);
  }

  async function toggle(suggestion: Suggestion) {
    if (
      await onSave(
        { name: suggestion.name, recurrence: suggestionRecurrence(suggestion) },
        suggestion,
        !suggestion.enabled,
      )
    ) {
      if (editing?.existing?.id === suggestion.id) setEditing(null);
    }
  }

  function list(entries: Suggestion[]) {
    return (
      <ul className="task-list suggestion-list">
        {entries.map((suggestion) => (
          <li key={suggestion.id}>
            <div>
              <strong>{suggestion.name}</strong>
              {suggestion.repeat_mode && (
                <small>
                  Every {suggestion.repeat_interval} {suggestion.repeat_unit} ·{" "}
                  {suggestion.repeat_mode === "fixed"
                    ? "Fixed schedule"
                    : "After completion"}
                </small>
              )}
              <div className="task-actions">
                {suggestion.enabled && (
                  <button
                    className="quiet"
                    disabled={busy}
                    onClick={() => onUse(suggestion)}
                  >
                    Use suggestion
                  </button>
                )}
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => edit(suggestion)}
                >
                  Edit
                </button>
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => void toggle(suggestion)}
                >
                  {suggestion.enabled ? "Hide" : "Enable"}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    );
  }

  const enabled = suggestions.filter((suggestion) => suggestion.enabled);
  const hidden = suggestions.filter((suggestion) => !suggestion.enabled);

  return (
    <details className="panel suggestion-library">
      <summary>Suggested tasks</summary>
      <p>
        Use a suggestion to fill in the task form, then choose a due date if
        needed and add it.
      </p>
      <button className="quiet" disabled={busy} onClick={() => edit()}>
        Add custom suggestion
      </button>
      {editing && (
        <form
          className="suggestion-editor"
          aria-label={editing.existing ? "Edit suggestion" : "New suggestion"}
          onSubmit={(event) => void save(event)}
        >
          <label>
            Suggestion name
            <input
              required
              maxLength={200}
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </label>
          <label>
            Suggested repeat
            <select
              value={editing.mode}
              onChange={(e) =>
                setEditing({
                  ...editing,
                  mode: e.target.value as typeof editing.mode,
                })
              }
            >
              <option value="">Does not repeat</option>
              <option value="fixed">Fixed schedule</option>
              <option value="after_completion">After completion</option>
            </select>
          </label>
          {editing.mode && (
            <>
              <label>
                Every
                <input
                  type="number"
                  min={1}
                  max={365}
                  required
                  value={editing.interval}
                  onChange={(e) =>
                    setEditing({ ...editing, interval: Number(e.target.value) })
                  }
                />
              </label>
              <label>
                Period
                <select
                  value={editing.unit}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      unit: e.target.value as Recurrence["unit"],
                    })
                  }
                >
                  <option value="days">Days</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                </select>
              </label>
            </>
          )}
          <button className="primary" disabled={busy || !editing.name.trim()}>
            Save suggestion
          </button>
          <button
            className="quiet"
            type="button"
            disabled={busy}
            onClick={() => setEditing(null)}
          >
            Cancel
          </button>
        </form>
      )}
      {enabled.length ? list(enabled) : <p>No enabled suggestions.</p>}
      {!!hidden.length && (
        <details className="hidden-suggestions">
          <summary>Hidden suggestions ({hidden.length})</summary>
          {list(hidden)}
        </details>
      )}
    </details>
  );
}
