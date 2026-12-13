// Date ranges picked as whole days ("2026-12-01" to "2026-12-31", both included). Ghana is on
// UTC all year, so a day is a UTC day.
import { BadRequestError } from "../errors/index.js";

const DAY = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const parseDay = (v) => {
  if (!DAY_RE.test(String(v || ""))) return null;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * ?from&to → { from (start of the first day), to (end of the last day), fromKey, toKey, days }.
 * Missing dates default to the last `defaultDays` days up to today.
 */
export function readDayRange(query = {}, { defaultDays = 30, maxDays = 366 } = {}) {
  const today = parseDay(new Date().toISOString().slice(0, 10));
  if ((query.from && !parseDay(query.from)) || (query.to && !parseDay(query.to))) {
    throw new BadRequestError("Pick a valid date range");
  }
  const toDay = parseDay(query.to) || today;
  const fromDay = parseDay(query.from) || new Date(toDay.getTime() - (defaultDays - 1) * DAY);
  if (fromDay > toDay) throw new BadRequestError("The start date is after the end date");
  const days = Math.round((toDay - fromDay) / DAY) + 1;
  if (days > maxDays) throw new BadRequestError("Pick a range of one year or less");
  return {
    from: fromDay,
    to: new Date(toDay.getTime() + DAY - 1),
    fromKey: fromDay.toISOString().slice(0, 10),
    toKey: toDay.toISOString().slice(0, 10),
    days,
  };
}
