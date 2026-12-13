import test from "node:test";
import assert from "node:assert/strict";
import {
  freePeriodStage,
  freePeriodReminderDays,
  reminderSms,
  endedSms,
  storeCommissionRate,
} from "../utils/freePeriodReminders.js";

const now = new Date("2026-12-13T10:00:00Z");
const inDays = (d) => new Date(now.getTime() + d * 86_400_000);

test("free period: when the reminder and the 'ended' message are due", () => {
  assert.equal(freePeriodStage({ commissionFreeUntil: null }, now, 5), null);
  assert.equal(freePeriodStage({ commissionFreeUntil: inDays(6) }, now, 5), null); // too early
  assert.deepEqual(freePeriodStage({ commissionFreeUntil: inDays(5) }, now, 5), { stage: "ending", until: inDays(5), daysLeft: 5 });
  assert.equal(freePeriodStage({ commissionFreeUntil: inDays(0.2) }, now, 5).daysLeft, 1);
  assert.equal(freePeriodStage({ commissionFreeUntil: inDays(2) }, now, 0), null); // reminders off
  assert.deepEqual(freePeriodStage({ commissionFreeUntil: inDays(-1) }, now, 5), { stage: "ended", until: inDays(-1) });
  assert.deepEqual(freePeriodStage({ commissionFreeUntil: inDays(-1) }, now, 0), { stage: "ended", until: inDays(-1) });
  assert.equal(freePeriodStage({ commissionFreeUntil: inDays(-4) }, now, 5), null); // ended long ago
});

test("free period: reminder days setting", () => {
  assert.equal(freePeriodReminderDays({}), 5);
  assert.equal(freePeriodReminderDays({ storeFreePeriodReminderDays: 0 }), 0);
  assert.equal(freePeriodReminderDays({ storeFreePeriodReminderDays: 10 }), 10);
  assert.equal(freePeriodReminderDays({ storeFreePeriodReminderDays: 99 }), 5);
});

test("free period: messages name the store, date and commission", () => {
  const settings = { commissionByService: { FOOD: 0.08 }, gas: { stationCommissionRate: 0.05 } };
  const food = { name: "Mama's Kitchen", vertical: "FOOD" };
  const gas = { name: "Osu Gas", vertical: "GAS" };
  assert.equal(storeCommissionRate(gas, settings), 0.05);
  const sms = reminderSms(food, new Date("2026-12-18T00:00:00Z"), 0.08);
  assert.match(sms, /Mama's Kitchen ends on Friday 18 December/);
  assert.match(sms, /8% commission applies to the food price/);
  assert.ok(sms.length <= 306, `two SMS parts at most (${sms.length})`);
  assert.match(endedSms(gas, 0.05), /Osu Gas has ended.*5% commission now applies to the gas price/);
  assert.match(endedSms({ name: "Mart", vertical: "GROCERY" }, 0.1), /10% commission now applies to the item price/);
});
