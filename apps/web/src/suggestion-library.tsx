import { useEffect, useRef, useState, type FormEvent } from "react";
import type { components } from "../../../packages/shared/src/api";
import { SuggestionImport } from "./suggestion-import";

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
  onImport: (
    suggestions: NewSuggestion[],
  ) => Promise<components["schemas"]["ImportSuggestionsResult"] | undefined>;
  onSave: (
    input: NewSuggestion,
    existing?: Suggestion,
    enabled?: boolean,
  ) => Promise<boolean>;
}

/** Moves focus to the first of these that can take it, unless the person has already moved on. */
function restoreFocus(targets: (HTMLElement | null | undefined)[]) {
  if (document.activeElement !== document.body) return;
  for (const target of targets) {
    target?.focus();
    if (target && document.activeElement === target) return;
  }
}

export function SuggestionLibrary({
  suggestions,
  busy,
  onUse,
  onSave,
  onImport,
}: Props) {
  const [editing, setEditing] = useState<{
    existing?: Suggestion;
    name: string;
    mode: Recurrence["mode"] | "";
    unit: Recurrence["unit"];
    interval: string;
    /** Changes each time the form is opened, even for the same suggestion. */
    opened: number;
  } | null>(null);
  const opened = editing?.opened;
  const openCount = useRef(0);
  const nameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const editButtons = useRef(new Map<number, HTMLButtonElement>());
  const editTrigger = useRef<HTMLElement | null>(null);
  const toggled = useRef<{ button: HTMLElement; neighbour?: number }>(null);

  useEffect(() => {
    if (busy || !toggled.current) return;
    const { button, neighbour } = toggled.current;
    toggled.current = null;
    // The button only remains if the change failed: a hidden or enabled
    // suggestion moves to the other list.
    restoreFocus([
      button,
      neighbour === undefined ? null : editButtons.current.get(neighbour),
      addButton.current,
    ]);
  }, [busy]);
  useEffect(() => {
    if (opened !== undefined) nameInput.current?.focus();
    else if (editTrigger.current) {
      restoreFocus([editTrigger.current, addButton.current]);
      editTrigger.current = null;
    }
  }, [opened]);

  function edit(trigger: HTMLElement, existing?: Suggestion) {
    editTrigger.current = trigger;
    const recurrence = existing ? suggestionRecurrence(existing) : undefined;
    setEditing({
      existing,
      name: existing?.name ?? "",
      mode: recurrence?.mode ?? "",
      unit: recurrence?.unit ?? "weeks",
      interval: String(recurrence?.interval ?? 1),
      opened: ++openCount.current,
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !editing) return;
    const { existing, name, mode, unit, interval } = editing;
    if (
      await onSave(
        {
          name: name.trim(),
          ...(mode
            ? { recurrence: { mode, unit, interval: Number(interval) } }
            : {}),
        },
        existing,
        existing?.enabled,
      )
    )
      setEditing(null);
  }

  async function toggle(
    button: HTMLElement,
    suggestion: Suggestion,
    entries: Suggestion[],
  ) {
    const index = entries.indexOf(suggestion);
    toggled.current = {
      button,
      neighbour: (entries[index + 1] ?? entries[index - 1])?.id,
    };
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
                  ref={(button) => {
                    if (!button) return;
                    editButtons.current.set(suggestion.id, button);
                    return () => {
                      if (editButtons.current.get(suggestion.id) === button)
                        editButtons.current.delete(suggestion.id);
                    };
                  }}
                  onClick={(event) => edit(event.currentTarget, suggestion)}
                >
                  Edit
                </button>
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={(event) =>
                    void toggle(event.currentTarget, suggestion, entries)
                  }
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
      <button
        className="quiet"
        ref={addButton}
        disabled={busy}
        onClick={(event) => edit(event.currentTarget)}
      >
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
              ref={nameInput}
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
                    setEditing({ ...editing, interval: e.target.value })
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
          <button
            className="primary"
            disabled={!editing.name.trim()}
            aria-disabled={busy}
          >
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
      <SuggestionImport
        suggestions={suggestions}
        busy={busy}
        onImport={onImport}
      />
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
