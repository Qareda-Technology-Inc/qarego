// CSV files for spreadsheets (Excel, Google Sheets, Numbers).

/**
 * A text cell that starts with = + - @ (or a tab / carriage return) is run as a formula by
 * spreadsheet apps. Customer names and notes are typed by users, so put a ' in front of those.
 * Numbers are left alone (a negative amount is not a formula).
 */
function safeText(value) {
  const s = String(value);
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function cell(value) {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const s = safeText(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * columns: [{ key, label }] (or [label, key] pairs); rows: plain objects.
 * Starts with a byte-order mark so Excel reads the file as UTF-8 (names, "→").
 */
export function toCsv(columns, rows) {
  const cols = columns.map((c) => (Array.isArray(c) ? { label: c[0], key: c[1] } : c));
  const lines = [cols.map((c) => cell(c.label)).join(",")];
  for (const row of rows) lines.push(cols.map((c) => cell(row[c.key])).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** "2026-12-13 14:05" in Ghana time (UTC all year), or "" when there's no date. */
export function csvDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 16).replace("T", " ");
}

/** Money to 2 decimals as a number (so spreadsheets can add it up), or "" when missing. */
export function csvMoney(value) {
  if (value == null || value === "") return "";
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : "";
}

/**
 * Ghana numbers as "059 739 7779": spreadsheets keep it as text (no lost leading zero, no
 * 2.34E+11), and it doesn't start with "+", which spreadsheets would read as a formula.
 */
export function csvPhone(value) {
  if (!value) return "";
  const digits = String(value).replace(/[^\d]/g, "");
  let local = null;
  if (/^233\d{9}$/.test(digits)) local = `0${digits.slice(3)}`;
  else if (/^0\d{9}$/.test(digits)) local = digits;
  else if (/^\d{9}$/.test(digits)) local = `0${digits}`;
  if (!local) return String(value);
  return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
}
