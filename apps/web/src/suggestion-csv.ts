import type { components } from "../../../packages/shared/src/api";
import {
  acceptableName,
  suggestionNameKey,
} from "../../../packages/shared/src/names";

type NewSuggestion = components["schemas"]["NewSuggestion"];
const columns = ["name", "repeat_mode", "repeat_interval", "repeat_unit"];
export const maxImportRows = 500;
export const maxImportFileSize = 1024 * 1024;

interface Record {
  line: number;
  cells: string[];
}

/** Reads comma-delimited CSV, including spreadsheet exports with quoted fields and CRLF. */
function records(text: string): Record[] {
  const result: Record[] = [];
  let cells: string[] = [];
  let field = "";
  let state: "unquoted" | "quoted" | "closed" = "unquoted";
  let line = 1;
  let start = 1;
  function endRecord() {
    cells.push(field);
    if (cells.length > 1 || cells[0].trim()) {
      result.push({ line: start, cells });
      if (result.length > maxImportRows + 1)
        throw new Error(
          `Import at most ${maxImportRows} suggestions at a time.`,
        );
    }
    cells = [];
    field = "";
    state = "unquoted";
  }
  const source = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (state === "quoted") {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else state = "closed";
      } else {
        field += char;
        if (char === "\n" || (char === "\r" && source[i + 1] !== "\n")) line++;
      }
    } else if (char === ",") {
      cells.push(field);
      field = "";
      state = "unquoted";
    } else if (char === "\r" || char === "\n") {
      endRecord();
      if (char === "\r" && source[i + 1] === "\n") i++;
      line++;
      start = line;
    } else if (char === '"' && !field && state === "unquoted") state = "quoted";
    else if (char === '"' || state === "closed")
      throw new Error(
        `Line ${line}: unexpected character in a quoted CSV field.`,
      );
    else field += char;
  }
  if (state === "quoted")
    throw new Error(`Line ${start}: unclosed quoted CSV field.`);
  endRecord();
  return result;
}

export interface ImportRow {
  line: number;
  suggestion: NewSuggestion;
}

export function parseSuggestionCsv(text: string): {
  rows: ImportRow[];
  errors: string[];
} {
  const [header, ...data] = records(text);
  const headings = header?.cells.map((cell) => cell.trim());
  if (
    headings?.length !== columns.length ||
    !columns.every((column) => headings.includes(column))
  )
    throw new Error(`The CSV header must contain ${columns.join(", ")}.`);
  if (!data.length)
    throw new Error("The CSV does not contain any suggestions.");
  const rows: ImportRow[] = [];
  const errors: string[] = [];
  for (const { line, cells } of data) {
    if (cells.length !== columns.length) {
      errors.push(`Line ${line}: expected four columns.`);
      continue;
    }
    const [nameValue, mode, intervalText, unit] = columns.map((column) =>
      cells[headings.indexOf(column)].trim(),
    );
    const name = acceptableName(nameValue);
    if (!name || [...name].length > 200) {
      errors.push(
        `Line ${line}: enter a visible name of 1 to 200 characters without hidden control characters.`,
      );
      continue;
    }
    if (!mode && !intervalText && !unit) {
      rows.push({ line, suggestion: { name } });
      continue;
    }
    const interval = Number(intervalText);
    if (
      (mode !== "fixed" && mode !== "after_completion") ||
      (unit !== "days" && unit !== "weeks" && unit !== "months") ||
      !/^\d+$/.test(intervalText) ||
      !Number.isInteger(interval) ||
      interval < 1 ||
      interval > 365
    ) {
      errors.push(
        `Line ${line}: repeat mode must be fixed or after_completion, interval a whole number from 1 to 365, and unit days, weeks or months. Leave all three blank for a one-off suggestion.`,
      );
      continue;
    }
    rows.push({
      line,
      suggestion: { name, recurrence: { mode, interval, unit } },
    });
  }
  return { rows, errors };
}

export function previewImport(rows: ImportRow[], existing: { name: string }[]) {
  const names = new Set(existing.map(({ name }) => suggestionNameKey(name)));
  const seen = new Set<string>();
  return rows.map((row) => {
    const key = suggestionNameKey(row.suggestion.name);
    const duplicate = names.has(key)
      ? "Already in library"
      : seen.has(key)
        ? "Repeated in CSV"
        : undefined;
    seen.add(key);
    return { ...row, duplicate };
  });
}
