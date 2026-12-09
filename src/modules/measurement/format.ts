// Measurement timestamps are stored and returned as UTC ISO strings. Display
// the calendar date in the business's configured IANA timezone instead of
// slicing the UTC string, so records near midnight show the correct local day.
export function formatMeasurementDate(recordedAt: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(recordedAt));
  const part = (type: "year" | "month" | "day") =>
    parts.find((item) => item.type === type)?.value ?? "";
  return part("year") + "-" + part("month") + "-" + part("day");
}
