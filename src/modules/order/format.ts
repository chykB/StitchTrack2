// Delivery dates are calendar dates, not instants. Convert them through UTC
// only so the stored DATE and the displayed day cannot shift with local time.
// Date.UTC maps years 0000-0099 to 1900-1999, so the full year is set
// explicitly to keep early dates such as 0050-01-01 exact.
export function parseCalendarDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

// Validate the calendar date arithmetically instead of through Date.UTC so
// years 0001-0099, leap years and impossible days are all handled correctly.
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= length;
}

export function formatCalendarDate(value: Date | string): string {
  return (typeof value === "string" ? value : value.toISOString()).slice(0, 10);
}

// API values always carry two decimal places. Group the integer part directly
// instead of converting the exact decimal through a binary float.
export function formatNaira(value: string): string {
  const [whole, fraction = "00"] = value.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return "₦" + grouped + "." + fraction.padEnd(2, "0").slice(0, 2);
}

export function formatOrderTimestamp(value: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: "year" | "month" | "day") =>
    parts.find((item) => item.type === type)?.value ?? "";
  return part("year") + "-" + part("month") + "-" + part("day");
}
