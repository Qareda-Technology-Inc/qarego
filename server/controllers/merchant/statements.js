// Merchant statements (what a store earned in a period, how the money reached it, and its
// balance with QareGO) and customer reviews.
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import Restaurant from "../../models/Restaurant.js";
import FoodOrder from "../../models/FoodOrder.js";
import StoreLedgerEntry from "../../models/StoreLedgerEntry.js";
import User from "../../models/User.js";
import { BadRequestError } from "../../errors/index.js";
import { readDayRange } from "../../utils/dayRange.js";
import { toCsv, csvDate, csvMoney } from "../../utils/csv.js";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const shortId = (id) => String(id).slice(-6).toUpperCase();
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "Customer";

/**
 * The stores a request may see. Owners: all their stores, or one (?restaurantId=<id>).
 * Cooks: only the store they work at.
 */
async function storesInScope(req, restaurantId = "all") {
  if (req.user.role === "cook") {
    const cook = await User.findById(req.user.id).select("restaurant").lean();
    const store = cook?.restaurant
      ? await Restaurant.findById(cook.restaurant).select("name imageEmoji vertical rating ratingCount commissionFreeUntil").lean()
      : null;
    if (!store) throw new BadRequestError("You aren't linked to a store");
    return { stores: [store], all: [store], scope: String(store._id) };
  }
  const all = await Restaurant.find({ owner: req.user.id })
    .select("name imageEmoji vertical rating ratingCount commissionFreeUntil address")
    .sort({ createdAt: 1 })
    .lean();
  if (!restaurantId || String(restaurantId) === "all") return { stores: all, all, scope: "all" };
  const id = String(restaurantId);
  const store = all.find((r) => String(r._id) === id);
  if (!store) throw new BadRequestError("Store not found or not owned by you");
  return { stores: [store], all, scope: id };
}

/** How the store got its money for one order. */
export function payoutOf(order) {
  if (order.paymentMethod === "MOBILE_MONEY") {
    const leg = order.settlementDetails?.restaurant?.status;
    const status =
      leg === "sent" || leg === "not_applicable"
        ? "paid"
        : leg === "pending"
          ? "on_the_way"
          : leg === "failed"
            ? "failed"
            : order.settlementStatus === "settled"
              ? "paid"
              : "waiting";
    return { method: "momo", status };
  }
  if (order.fulfillmentType === "PICKUP") return { method: "counter", status: "paid" };
  return { method: "courier", status: "paid" };
}

/** What the store earns on a delivered order (laundry the customer declined earns nothing). */
export function storeEarnings(order) {
  if (order.laundry?.priceStatus === "declined") return 0;
  if (order.restaurantNet != null) return round2(order.restaurantNet);
  return round2(Math.max(0, (Number(order.subtotal) || 0) - (Number(order.restaurantCommission) || 0)));
}

/**
 * Add up a period's delivered orders. Pure, so the money rules can be tested without a database.
 * Counter (pickup, cash) orders: the customer paid the store the full total and QareGO's share
 * (commission + service fee) goes onto the store's balance.
 */
export function summarizeOrders(orders) {
  const s = {
    orders: 0,
    sales: 0,
    commission: 0,
    earnings: 0,
    momo: { orders: 0, earnings: 0, paid: 0, onTheWay: 0, waiting: 0, failed: 0 },
    courier: { orders: 0, earnings: 0 },
    counter: { orders: 0, collected: 0, qaregoShare: 0, earnings: 0 },
  };
  for (const o of orders) {
    const net = storeEarnings(o);
    const { method, status } = payoutOf(o);
    s.orders += 1;
    s.sales += Number(o.subtotal) || 0;
    s.commission += o.laundry?.priceStatus === "declined" ? 0 : Number(o.restaurantCommission) || 0;
    s.earnings += net;
    if (method === "momo") {
      s.momo.orders += 1;
      s.momo.earnings += net;
      const key = { paid: "paid", on_the_way: "onTheWay", failed: "failed", waiting: "waiting" }[status];
      s.momo[key] += net;
    } else if (method === "courier") {
      s.courier.orders += 1;
      s.courier.earnings += net;
    } else {
      const total = Number(o.total) || 0;
      s.counter.orders += 1;
      s.counter.collected += total;
      s.counter.qaregoShare += Math.max(0, total - net);
      s.counter.earnings += net;
    }
  }
  const r = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, k === "orders" ? v : round2(v)]));
  return { ...r(s), momo: r(s.momo), courier: r(s.courier), counter: r(s.counter) };
}

const ORDER_FIELDS =
  "createdAt restaurant restaurantName status fulfillmentType paymentMethod subtotal serviceFee deliveryFee total " +
  "restaurantCommission restaurantNet commissionFree settlementStatus settlementDetails.restaurant.status " +
  "laundry.priceStatus gasMode items.name items.quantity";

/** Everything on a statement, for the page and the CSV. */
async function buildStatement(req) {
  const range = readDayRange(req.query, { defaultDays: 30 });
  const { stores, scope } = await storesInScope(req, req.query.restaurantId);
  const ids = stores.map((s) => s._id);
  const inRange = { $gte: range.from, $lte: range.to };

  const [delivered, cancelled, open, ledger, opening] = await Promise.all([
    FoodOrder.find({ restaurant: { $in: ids }, status: "DELIVERED", createdAt: inRange })
      .select(ORDER_FIELDS)
      .sort({ createdAt: 1 })
      .lean(),
    FoodOrder.countDocuments({ restaurant: { $in: ids }, status: "CANCELLED", createdAt: inRange }),
    FoodOrder.countDocuments({ restaurant: { $in: ids }, status: { $nin: ["DELIVERED", "CANCELLED"] }, createdAt: inRange }),
    StoreLedgerEntry.find({ restaurant: { $in: ids }, createdAt: inRange }).sort({ createdAt: 1 }).lean(),
    // Balance owed at the start: each store's last entry before the period.
    StoreLedgerEntry.aggregate([
      { $match: { restaurant: { $in: ids }, createdAt: { $lt: range.from } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$restaurant", owedAfter: { $first: "$owedAfter" } } },
    ]),
  ]);

  const summary = summarizeOrders(delivered);
  const openingOwed = round2(opening.reduce((sum, o) => sum + (Number(o.owedAfter) || 0), 0));
  const charges = round2(ledger.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0));
  const payments = round2(-ledger.filter((e) => e.amount < 0).reduce((sum, e) => sum + e.amount, 0));
  const storeName = new Map(stores.map((s) => [String(s._id), s.name]));

  return {
    range,
    scope,
    stores,
    summary: { ...summary, cancelled, open },
    balance: {
      opening: openingOwed,
      charges,
      payments,
      closing: round2(openingOwed + charges - payments),
    },
    orders: delivered.map((o) => {
      const { method, status } = payoutOf(o);
      const net = storeEarnings(o);
      return {
        _id: String(o._id),
        id: shortId(o._id),
        createdAt: o.createdAt,
        store: o.restaurantName || storeName.get(String(o.restaurant)) || "",
        items: (o.items || []).map((i) => `${i.quantity}× ${i.name}`).join(", "),
        method,
        status,
        sales: round2(o.subtotal),
        commission: o.laundry?.priceStatus === "declined" ? 0 : round2(o.restaurantCommission),
        earnings: net,
        collected: method === "counter" ? round2(o.total) : null,
        qaregoShare: method === "counter" ? round2(Math.max(0, (Number(o.total) || 0) - net)) : null,
        commissionFree: !!o.commissionFree,
        declined: o.laundry?.priceStatus === "declined",
      };
    }),
    ledger: ledger.map((e) => ({
      _id: String(e._id),
      createdAt: e.createdAt,
      type: e.type,
      amount: round2(e.amount),
      owedAfter: round2(e.owedAfter),
      note: e.note || null,
      store: storeName.get(String(e.restaurant)) || "",
      order: e.foodOrder ? shortId(e.foodOrder) : null,
    })),
  };
}

/** GET /merchant/statement?from&to&restaurantId */
export const getMyStatement = async (req, res) => {
  const s = await buildStatement(req);
  res.status(StatusCodes.OK).json({
    from: s.range.fromKey,
    to: s.range.toKey,
    generatedAt: new Date(),
    scope: s.scope,
    stores: s.stores.map((r) => ({
      _id: String(r._id),
      name: r.name,
      imageEmoji: r.imageEmoji || null,
      address: r.address || null,
      vertical: r.vertical || "FOOD",
    })),
    summary: s.summary,
    balance: s.balance,
    orders: s.orders,
    ledger: s.ledger,
  });
};

const METHOD_LABEL = { momo: "MoMo payout", courier: "Cash from courier", counter: "Cash at counter (pickup)" };
const STATUS_LABEL = { paid: "Paid", on_the_way: "On its way", waiting: "Not sent yet", failed: "Failed, QareGO will resend" };
const LEDGER_LABEL = {
  PICKUP_COMMISSION: "QareGO's share of a pickup order",
  CANCELLATION_FEE: "Cancellation charge",
  MOMO_PAYMENT: "You paid QareGO (MoMo/card)",
  CASH_PAYMENT: "You paid QareGO (cash)",
};

/** GET /merchant/statement.csv?from&to&restaurantId: the statement as a spreadsheet. */
export const downloadMyStatement = async (req, res) => {
  const s = await buildStatement(req);
  const rows = s.orders.map((o) => ({
    date: csvDate(o.createdAt),
    id: o.id,
    store: o.store,
    items: o.items,
    sales: csvMoney(o.sales),
    commission: csvMoney(o.commission),
    earnings: csvMoney(o.earnings),
    method: METHOD_LABEL[o.method],
    status: STATUS_LABEL[o.status],
    collected: csvMoney(o.collected),
    share: csvMoney(o.qaregoShare),
    note: o.declined ? "Customer declined the count: returned unwashed" : o.commissionFree ? "Free period" : "",
  }));
  const blank = {};
  const line = (label, value) => ({ date: label, sales: csvMoney(value) });
  const sum = s.summary;
  const tail = [
    blank,
    line("Delivered orders", sum.orders),
    line("Sales (GHS)", sum.sales),
    line("QareGO commission (GHS)", sum.commission),
    line("Your earnings (GHS)", sum.earnings),
    line("MoMo payouts sent (GHS)", sum.momo.paid),
    line("MoMo payouts on the way or not sent yet (GHS)", round2(sum.momo.onTheWay + sum.momo.waiting + sum.momo.failed)),
    line("Cash from couriers (GHS)", sum.courier.earnings),
    line("Cash you collected at the counter (GHS)", sum.counter.collected),
    blank,
    line("Owed to QareGO at the start (GHS)", s.balance.opening),
    line("Added in this period (GHS)", s.balance.charges),
    line("You paid in this period (GHS)", s.balance.payments),
    line("Owed to QareGO at the end (GHS)", s.balance.closing),
  ];
  const ledgerRows = s.ledger.length
    ? [
        blank,
        { date: "Balance with QareGO" },
        { date: "Date", id: "Order", store: "Store", items: "What", sales: "Amount (GHS)", commission: "Owed after (GHS)", note: "Note" },
        ...s.ledger.map((e) => ({
          date: csvDate(e.createdAt),
          id: e.order || "",
          store: e.store,
          items: LEDGER_LABEL[e.type] || e.type,
          sales: csvMoney(e.amount),
          commission: csvMoney(e.owedAfter),
          note: e.note || "",
        })),
      ]
    : [];
  const columns = [
    ["Date", "date"], ["Order", "id"], ["Store", "store"], ["Items", "items"], ["Sales (GHS)", "sales"],
    ["Commission (GHS)", "commission"], ["You earn (GHS)", "earnings"], ["How you were paid", "method"],
    ["Payout", "status"], ["Cash collected (GHS)", "collected"], ["QareGO's share (GHS)", "share"], ["Note", "note"],
  ];
  const label = s.scope === "all" ? "all-stores" : String(s.stores[0]?.name || "store").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "store";
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="qarego-statement-${label}-${s.range.fromKey}-to-${s.range.toKey}.csv"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(toCsv(columns, [...rows, ...tail, ...ledgerRows]));
};

/**
 * GET /merchant/reviews?restaurantId&stars&page — what customers said. Only the customer's first
 * name is shown.
 */
export const getMyReviews = async (req, res) => {
  const { stores, scope } = await storesInScope(req, req.query.restaurantId);
  const ids = stores.map((s) => s._id);
  const stars = Number(req.query.stars);
  const perPage = 20;
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const base = { restaurant: { $in: ids }, restaurantRating: { $gte: 1 } };
  const match = Number.isInteger(stars) && stars >= 1 && stars <= 5 ? { ...base, restaurantRating: stars } : base;

  const [counts, total, rows] = await Promise.all([
    FoodOrder.aggregate([
      { $match: { ...base, restaurant: { $in: ids.map((id) => new mongoose.Types.ObjectId(String(id))) } } },
      {
        $group: {
          _id: "$restaurantRating",
          count: { $sum: 1 },
          withText: { $sum: { $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$restaurantReview", ""] } }, 0] }, 1, 0] } },
        },
      },
    ]),
    FoodOrder.countDocuments(match),
    FoodOrder.find(match)
      .select("createdAt restaurant restaurantName restaurantRating restaurantReview customer items.name items.quantity")
      .populate("customer", "name")
      .sort({ createdAt: -1 })
      .skip((page - 1) * perPage)
      .limit(perPage)
      .lean(),
  ]);

  const byStars = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let ratings = 0;
  let sum = 0;
  let withText = 0;
  for (const c of counts) {
    if (byStars[c._id] == null) continue;
    byStars[c._id] = c.count;
    ratings += c.count;
    sum += c._id * c.count;
    withText += c.withText;
  }

  res.status(StatusCodes.OK).json({
    scope,
    // Average of the ratings customers actually gave (a new store's listing starts at 4.5).
    average: ratings ? Math.round((sum / ratings) * 10) / 10 : null,
    ratings,
    withText,
    byStars,
    stores: stores.map((s) => ({ _id: String(s._id), name: s.name, imageEmoji: s.imageEmoji || null })),
    reviews: rows.map((o) => ({
      _id: String(o._id),
      order: shortId(o._id),
      orderedAt: o.createdAt,
      store: o.restaurantName || "",
      stars: o.restaurantRating,
      text: o.restaurantReview || null,
      customer: firstName(o.customer?.name),
      items: (o.items || []).map((i) => `${i.quantity}× ${i.name}`).join(", "),
    })),
    total,
    page,
    pages: Math.max(Math.ceil(total / perPage), 1),
  });
};
