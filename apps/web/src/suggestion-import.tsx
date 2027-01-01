import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { components } from "../../../packages/shared/src/api";
import {
  maxImportFileSize,
  maxImportRows,
  parseSuggestionCsv,
  previewImport,
} from "./suggestion-csv";

type NewSuggestion = components["schemas"]["NewSuggestion"];
type ImportResult = components["schemas"]["ImportSuggestionsResult"];

interface Props {
  suggestions: components["schemas"]["Suggestion"][];
  busy: boolean;
  onImport: (suggestions: NewSuggestion[]) => Promise<ImportResult | undefined>;
}

export function SuggestionImport({ suggestions, busy, onImport }: Props) {
  const [parsed, setParsed] = useState<ReturnType<
    typeof parseSuggestionCsv
  > | null>(null);
  const [fileError, setFileError] = useState("");
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (busy || !returnFocus.current) return;
    returnFocus.current = false;
    if (
      document.activeElement === document.body &&
      !input.current?.closest("details:not([open])")
    )
      input.current?.focus();
  }, [busy, message]);
  const preview = previewImport(parsed?.rows ?? [], suggestions);
  const ready = preview.filter((row) => !row.duplicate);
  const skipped = preview.length - ready.length;
  const canImport = ready.length > 0 && !parsed?.errors.length && !fileError;

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setParsed(null);
    setFileError("");
    setFileName(file?.name ?? "");
    setMessage("");
    if (!file) return;
    // Allow choosing a corrected copy of the same file.
    event.target.value = "";
    if (file.size > maxImportFileSize) {
      setFileError("Choose a CSV file no larger than 1 MB.");
      return;
    }
    setReading(true);
    try {
      const data = await file.arrayBuffer();
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        throw new Error(
          "Save the CSV file using UTF-8 encoding, then try again.",
        );
      }
      setParsed(parseSuggestionCsv(text));
    } catch (error) {
      setFileError(
        error instanceof Error ? error.message : "Could not read the CSV file.",
      );
    } finally {
      setReading(false);
    }
  }

  async function confirm() {
    if (busy || reading || !canImport) return;
    const imported = await onImport(ready.map((row) => row.suggestion));
    if (!imported) return;
    returnFocus.current = true;
    setParsed(null);
    setFileName("");
    setMessage(
      `Added ${imported.created.length} ${imported.created.length === 1 ? "suggestion" : "suggestions"}. Skipped ${skipped + imported.skipped} ${skipped + imported.skipped === 1 ? "duplicate" : "duplicates"}.`,
    );
  }

  return (
    <details className="suggestion-import">
      <summary>Import suggestions from CSV</summary>
      <p>
        Choose a UTF-8 CSV containing up to {maxImportRows} suggestions. Use
        these column names and leave all three repeat columns blank for one-off
        suggestions.
      </p>
      <code>name,repeat_mode,repeat_interval,repeat_unit</code>
      <p>
        Repeat mode is fixed or after_completion, interval is 1–365, and unit is
        days, weeks or months.
      </p>
      <label>
        CSV file
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          disabled={reading || busy}
          onChange={(event) => void read(event)}
        />
      </label>
      <p role="status">{reading ? "Reading CSV…" : message}</p>
      {fileError && (
        <p className="error" role="alert">
          {fileError}
        </p>
      )}
      {parsed && (
        <section aria-label="Import preview">
          <h3>Import preview</h3>
          <p>File: {fileName}</p>
          {!!parsed.errors.length && (
            <div role="alert" className="error">
              <p>
                Correct these errors in the CSV and choose the file again before
                importing.
              </p>
              <ul>
                {parsed.errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          )}
          <p>
            {ready.length} ready to add · {skipped} duplicates to skip
          </p>
          <ul className="task-list suggestion-list">
            {preview.map(({ line, suggestion, duplicate }) => (
              <li key={line}>
                <div>
                  <strong>{suggestion.name}</strong>
                  <small>
                    {suggestion.recurrence
                      ? `Every ${suggestion.recurrence.interval} ${suggestion.recurrence.unit} · ${suggestion.recurrence.mode === "fixed" ? "Fixed schedule" : "After completion"}`
                      : "Does not repeat"}
                  </small>
                  <small>
                    Line {line} · {duplicate ? `Skip: ${duplicate}` : "Add"}
                  </small>
                </div>
              </li>
            ))}
          </ul>
          <button
            className="primary"
            type="button"
            disabled={!canImport}
            aria-disabled={busy || reading}
            onClick={() => void confirm()}
          >
            Import {ready.length}{" "}
            {ready.length === 1 ? "suggestion" : "suggestions"}
          </button>
          <button
            className="quiet"
            type="button"
            disabled={busy}
            onClick={() => {
              setParsed(null);
              setFileName("");
              if (input.current) {
                input.current.value = "";
                input.current.focus();
              }
            }}
          >
            Cancel import
          </button>
        </section>
      )}
    </details>
  );
}
