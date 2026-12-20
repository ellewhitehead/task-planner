export type RepeatUnit = "days" | "weeks" | "months";

export function nextDate(
  date: string,
  interval: number,
  unit: RepeatUnit,
  anchorDay: number,
) {
  const next = new Date(date + "T00:00:00Z");
  if (unit === "months") {
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth() + interval);
    const end = new Date(next);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    next.setUTCDate(Math.min(anchorDay, end.getUTCDate()));
  } else {
    next.setUTCDate(next.getUTCDate() + interval * (unit === "weeks" ? 7 : 1));
  }
  const result = next.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(result) ? result : null;
}
