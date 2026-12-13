import test from "node:test";
import assert from "node:assert/strict";
import { toCsv, csvDate, csvMoney, csvPhone } from "../utils/csv.js";
import { readExportRange } from "../controllers/admin/exports.js";

test("csv: quoting, formulas and Excel UTF-8 marker", () => {
  const out = toCsv(
    [["Name", "name"], ["Amount", "amount"], ["Note", "note"]],
    [
      { name: "Ama, Kofi", amount: -12.5, note: 'said "hi"' },
      { name: "=HYPERLINK(\"x\")", amount: 3, note: "line1\nline2" },
      { name: "+233 24", amount: null, note: "@home" },
    ]
  );
  assert.ok(out.startsWith("﻿"));
  const lines = out.slice(1).split("\r\n");
  assert.equal(lines[0], "Name,Amount,Note");
  assert.equal(lines[1], '"Ama, Kofi",-12.5,"said ""hi"""');
  assert.equal(lines[2], `"'=HYPERLINK(""x"")",3,"line1\nline2"`);
  assert.equal(lines[3], "'+233 24,,'@home");
});

test("csv: dates in Ghana time and money to 2 decimals", () => {
  assert.equal(csvDate("2026-12-13T14:05:59Z"), "2026-12-13 14:05");
  assert.equal(csvDate(null), "");
  assert.equal(csvMoney(10.005 + 0.001), 10.01);
  assert.equal(csvMoney(null), "");
  assert.equal(csvMoney(0), 0);
});

test("exports: date range includes both days and is checked", () => {
  const r = readExportRange({ from: "2026-12-01", to: "2026-12-13" });
  assert.equal(r.from.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(r.to.toISOString(), "2026-12-13T23:59:59.999Z");
  assert.equal(r.fromKey, "2026-12-01");
  assert.throws(() => readExportRange({ from: "2026-12-14", to: "2026-12-13" }), /after the end date/);
  assert.throws(() => readExportRange({ from: "2025-01-01", to: "2026-12-13" }), /one year or less/);
});

test("csv: Ghana phone numbers stay readable text", () => {
  assert.equal(csvPhone("+233597397779"), "059 739 7779");
  assert.equal(csvPhone("0597397779"), "059 739 7779");
  assert.equal(csvPhone("233 59 739 7779"), "059 739 7779");
  assert.equal(csvPhone(null), "");
  assert.equal(csvPhone("+44 20 7946 0958"), "+44 20 7946 0958"); // not Ghanaian: left as is (toCsv guards the +)
});
