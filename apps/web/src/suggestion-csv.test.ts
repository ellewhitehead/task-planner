import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSuggestionCsv, previewImport } from "./suggestion-csv";

const header = "name,repeat_mode,repeat_interval,repeat_unit";

test("CSV accepts UTF-8 BOM, spreadsheet quotes, reordered headers and one-off or repeating suggestions", () => {
  const result = parseSuggestionCsv(
    `\ufeffrepeat_interval,repeat_unit,name,repeat_mode\r\n,,"Check cupboards, shelves and drawers",\r\n3,months,"Clean ""spare"" shelf",after_completion\r\n1,weeks, Change bedding ,fixed\r\n`,
  );
  assert.deepEqual(result, {
    errors: [],
    rows: [
      { line: 2, suggestion: { name: "Check cupboards, shelves and drawers" } },
      {
        line: 3,
        suggestion: {
          name: 'Clean "spare" shelf',
          recurrence: { interval: 3, unit: "months", mode: "after_completion" },
        },
      },
      {
        line: 4,
        suggestion: {
          name: "Change bedding",
          recurrence: { interval: 1, unit: "weeks", mode: "fixed" },
        },
      },
    ],
  });
});

test("CSV identifies invalid records and their physical line numbers", () => {
  const result = parseSuggestionCsv(
    `${header}\nValid,,,\n\n"Text\nwith line break",,,\n, , ,\nPartial,fixed,,months\nDecimal,fixed,1.5,weeks\nOut of range,fixed,366,days\nBad mode,weekly,1,weeks\nExtra,,,,\nUnicode control\u202e,,,\n${"a".repeat(201)},,,\nNext,,,`,
  );
  assert.deepEqual(
    result.rows.map((row) => row.line),
    [2, 14],
  );
  assert.deepEqual(
    result.errors.map((error) => Number(error.match(/^Line (\d+)/)?.[1])),
    [4, 6, 7, 8, 9, 10, 11, 12, 13],
  );
});

test("CSV rejects malformed headers, quote syntax, missing rows and oversized imports", () => {
  assert.throws(
    () => parseSuggestionCsv("name,repeat_mode,repeat_mode,repeat_unit\nA,,,"),
    /header/,
  );
  assert.throws(
    () => parseSuggestionCsv(`${header}\n"Unclosed,,,`),
    /unclosed/,
  );
  assert.throws(
    () => parseSuggestionCsv(`${header}\n"Closed"x,,,`),
    /unexpected/,
  );
  assert.throws(() => parseSuggestionCsv(`${header}\n`), /does not contain/);
  assert.throws(
    () => parseSuggestionCsv(`${header}\n${"A,,,\n".repeat(501)}`),
    /at most 500/,
  );
});

test("duplicate preview trims and folds case including hidden suggestions", () => {
  const { rows } = parseSuggestionCsv(
    `${header}\nHidden,,,\nFresh,,,\n fresh ,,,\nAnother,,,`,
  );
  const preview = previewImport(rows, [
    { name: " HIDDEN ", enabled: false } as { name: string },
  ]);
  assert.deepEqual(
    preview.map((row) => row.duplicate),
    ["Already in library", undefined, "Repeated in CSV", undefined],
  );
});
