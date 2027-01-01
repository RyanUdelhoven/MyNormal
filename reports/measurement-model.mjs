// Schema v1 report subset. The parity test compares this code with the app model.
export const factor = unit => unit === "lb" ? 0.45359237 : unit === "in" ? 2.54 : 1;
export const units = kind => ({
  weight: ["lb", "kg"], length: ["in", "cm"], percentage: ["%"], number: ["number"]
})[kind] ?? [];

export function validSchedule(s) {
  return s && ["daily", "weekly", "monthly", "intervalWeeks"].includes(s.frequency) &&
    Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 &&
    Array.isArray(s.days) && s.days.length > 0 &&
    s.days.every(n => Number.isInteger(n) && n >= 1 && n <= 31) &&
    Number.isInteger(s.interval) && s.interval >= 1 && s.interval <= 520 &&
    /^\d{4}-\d{2}-\d{2}$/.test(s.anchor) && /^\d{2}:\d{2}$/.test(s.time);
}

export function due(s, day) {
  if (s.frequency === "daily") return true;
  const date = new Date(day);
  if (s.frequency === "monthly") {
    const last = new Date(day);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return s.days.some(n => Math.min(n, last.getUTCDate()) === date.getUTCDate());
  }
  if (date.getUTCDay() !== s.weekday) return false;
  if (s.frequency === "weekly") return true;
  const sunday = d => d.getTime() - d.getUTCDay() * 86400000;
  return ((sunday(date) - sunday(new Date(s.anchor))) / 604800000) % s.interval === 0;
}
