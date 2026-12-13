// Tell a store owner before their commission-free period ends, and again the day it ends, so
// commission on their orders isn't a surprise. SMS + push to the owner (not cooks: it's about
// money). Each message goes once per end date: if admin extends the period, the new date gets
// its own reminder.
import Restaurant from "../models/Restaurant.js";
import User from "../models/User.js";
import { getSettings, getCommissionRateForService } from "./tripSettlement.js";
import { getGasConfig } from "./gasOrders.js";
import { notifyStaffMember } from "./vendorOrderNotifications.js";

const DAY_MS = 86_400_000;
const CHECK_EVERY_MS = 10 * 60 * 1000;
/** An end that happened longer ago than this gets no "ended" message (e.g. before this shipped). */
const ENDED_NOTICE_WINDOW_MS = 3 * DAY_MS;
/** Ghana time (UTC): only text people between 8am and 8pm. */
const SEND_FROM_HOUR = 8;
const SEND_UNTIL_HOUR = 20;

export function freePeriodReminderDays(settings) {
  const n = Number(settings?.storeFreePeriodReminderDays);
  return Number.isInteger(n) && n >= 0 && n <= 30 ? n : 5;
}

/** The commission rate the store pays once its free period is over. */
export function storeCommissionRate(store, settings) {
  if (store?.vertical === "GAS") return getGasConfig(settings).stationCommissionRate;
  return getCommissionRateForService(settings, "FOOD");
}

const percent = (rate) => `${Math.round((Number(rate) || 0) * 1000) / 10}%`;
const dayLabel = (d) =>
  new Date(d).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const priceWord = (vertical) => (vertical === "FOOD" || !vertical ? "food" : vertical === "GAS" ? "gas" : "item");

/** Where a store's free period stands now: null, or what to say about it. */
export function freePeriodStage(store, now = new Date(), reminderDays = 5) {
  const until = store?.commissionFreeUntil ? new Date(store.commissionFreeUntil) : null;
  if (!until || Number.isNaN(until.getTime())) return null;
  const left = until.getTime() - now.getTime();
  if (left > 0) {
    if (reminderDays <= 0 || left > reminderDays * DAY_MS) return null;
    return { stage: "ending", until, daysLeft: Math.max(1, Math.ceil(left / DAY_MS)) };
  }
  if (-left <= ENDED_NOTICE_WINDOW_MS) return { stage: "ended", until };
  return null;
}

export function reminderSms(store, until, rate) {
  return (
    `QareGO: The free period for ${store.name} ends on ${dayLabel(until)}. ` +
    `After that, QareGO's ${percent(rate)} commission applies to the ${priceWord(store.vertical)} price of each new order. ` +
    `Your earnings are on the Transactions page of the merchant portal.`
  );
}

export function endedSms(store, rate) {
  return (
    `QareGO: The free period for ${store.name} has ended. ` +
    `QareGO's ${percent(rate)} commission now applies to the ${priceWord(store.vertical)} price of new orders. ` +
    `Thank you for selling on QareGO.`
  );
}

let lastRun = 0;

/** Called from the scheduler tick; does real work at most every 10 minutes, in the daytime. */
export async function processFreePeriodReminders({ now = new Date(), force = false } = {}) {
  if (!force) {
    if (now.getTime() - lastRun < CHECK_EVERY_MS) return { skipped: "too_soon" };
    const hour = now.getUTCHours();
    if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return { skipped: "night" };
  }
  lastRun = now.getTime();

  const settings = await getSettings();
  const days = freePeriodReminderDays(settings);
  const houseStoreId = getGasConfig(settings).houseStoreId;
  const sent = { reminders: 0, ended: 0 };

  const candidates = await Restaurant.find({
    owner: { $ne: null },
    commissionFreeUntil: {
      $gt: new Date(now.getTime() - ENDED_NOTICE_WINDOW_MS),
      $lte: new Date(now.getTime() + days * DAY_MS),
    },
  })
    .select("name vertical owner commissionFreeUntil freePeriodReminderFor freePeriodEndedNoticeFor")
    .lean();

  for (const store of candidates) {
    if (houseStoreId && String(store._id) === houseStoreId) continue; // QareGO's own gas store
    const stage = freePeriodStage(store, now, days);
    if (!stage) continue;
    const field = stage.stage === "ending" ? "freePeriodReminderFor" : "freePeriodEndedNoticeFor";

    // Claim it first, so two servers (or a slow send) can't text the owner twice.
    const claimed = await Restaurant.updateOne(
      { _id: store._id, commissionFreeUntil: stage.until, [field]: { $ne: stage.until } },
      { $set: { [field]: stage.until } }
    );
    if (!claimed.modifiedCount) continue;
    const owner = await User.findById(store.owner).select("_id phone pushTokens name role isSuspended").lean();
    if (!owner || owner.isSuspended) continue;

    const rate = storeCommissionRate(store, settings);
    const smsMessage = stage.stage === "ending" ? reminderSms(store, stage.until, rate) : endedSms(store, rate);
    const pushPayload =
      stage.stage === "ending"
        ? {
            title: `Free period ends ${stage.daysLeft === 1 ? "tomorrow" : `in ${stage.daysLeft} days`}`,
            body: `${store.name}: no commission until ${dayLabel(stage.until)}. Then ${percent(rate)} applies.`,
            data: { type: "free_period_ending", restaurantId: String(store._id) },
          }
        : {
            title: "Free period ended",
            body: `${store.name}: QareGO's ${percent(rate)} commission now applies to new orders.`,
            data: { type: "free_period_ended", restaurantId: String(store._id) },
          };
    await notifyStaffMember(owner, { pushPayload, smsMessage });
    sent[stage.stage === "ending" ? "reminders" : "ended"] += 1;
    console.log(`[free-period] ${stage.stage} message → store ${store._id} (${store.name})`);
  }
  return sent;
}

/** What the merchant portal shows for the owner's stores (ending soon, or ended in the last week). */
export async function freePeriodNoticesFor(ownerId, now = new Date()) {
  const settings = await getSettings();
  const days = freePeriodReminderDays(settings);
  const stores = await Restaurant.find({
    owner: ownerId,
    commissionFreeUntil: { $gt: new Date(now.getTime() - 7 * DAY_MS), $lte: new Date(now.getTime() + days * DAY_MS) },
  })
    .select("name vertical commissionFreeUntil")
    .lean();
  return stores
    .map((s) => {
      const until = new Date(s.commissionFreeUntil);
      const left = until.getTime() - now.getTime();
      if (left > 0 && days <= 0) return null;
      return {
        restaurantId: String(s._id),
        name: s.name,
        until,
        ended: left <= 0,
        daysLeft: left > 0 ? Math.max(1, Math.ceil(left / DAY_MS)) : 0,
        commissionRate: storeCommissionRate(s, settings),
        priceWord: priceWord(s.vertical),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.until - b.until);
}
