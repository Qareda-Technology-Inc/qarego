// Admin money view: everything that moved through Paystack (mobile money and card payments,
// payouts and refunds), each with the reference to look up in the Paystack dashboard.
import FoodPayment from "../../models/FoodPayment.js";
import FoodOrder from "../../models/FoodOrder.js";
import Ride from "../../models/Ride.js";
import PendingTopUp from "../../models/PendingTopUp.js";
import StorePayment from "../../models/StorePayment.js";
import Transaction from "../../models/Transaction.js";
import IntercityTrip from "../../models/IntercityTrip.js";
import { StatusCodes } from "http-status-codes";

const DAY = 86_400_000;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const shortId = (id) => `#${String(id).slice(-6).toUpperCase()}`;

/** ?from=YYYY-MM-DD&to=YYYY-MM-DD (inclusive). Defaults to the last 30 days. */
export function readRange(query) {
  const to = query.to ? new Date(`${query.to}T23:59:59.999`) : new Date();
  const from = query.from ? new Date(`${query.from}T00:00:00`) : new Date(to.getTime() - 29 * DAY);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return readRange({});
  return { from, to };
}

const placeLabel = (p) => String(p?.address || "").split(",")[0].trim() || "?";
const intercityRoute = (t) => `${placeLabel(t.pickup)} → ${placeLabel(t.drop)}`;

/**
 * Money in, money out and refunds between two dates. The Money page shows the latest `limit`
 * of each kind; the CSV exports pass limit 0 (everything).
 */
export async function buildMoneyMovements(from, to, { limit = 500 } = {}) {
  const inRange = { $gte: from, $lte: to };

  const [
    foodPays,
    ridePays,
    topUps,
    payoutTx,
    settledOrders,
    refundOrders,
    storePays,
    intercityPays,
    intercityRefunds,
    rideRefunds,
  ] = await Promise.all([
    FoodPayment.find({ updatedAt: inRange, status: { $in: ["success", "failed", "pending"] } })
      .populate("customer", "name phone")
      .populate("order", "restaurantName status")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean(),
    Ride.find({ paymentMethod: "MOBILE_MONEY", paymentReference: { $ne: null }, updatedAt: inRange })
      .select("paymentReference paymentStatus fare serviceType customer updatedAt")
      .populate("customer", "name phone")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean(),
    PendingTopUp.find({ createdAt: inRange })
      .populate("driver", "name phone")
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    Transaction.find({ type: "PAYOUT", createdAt: inRange })
      .populate("driver", "name phone")
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    FoodOrder.find({ paymentMethod: "MOBILE_MONEY", settlementDetails: { $ne: null }, updatedAt: inRange })
      .select("restaurantName settlementDetails updatedAt")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean(),
    FoodOrder.find({ refundStatus: { $in: ["DUE", "REFUNDED"] }, updatedAt: inRange })
      .select("restaurantName total paymentReference refundStatus refund refundedAt cancelledAt customer updatedAt")
      .populate("customer", "name phone")
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean(),
    StorePayment.find({ createdAt: inRange })
      .populate("restaurant", "name")
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean(),
    IntercityTrip.find({ paidAt: inRange })
      .select("fare paymentReference paidAt customer pickup drop")
      .populate("customer", "name phone")
      .sort({ paidAt: -1 })
      .limit(limit)
      .lean(),
    IntercityTrip.find({ "refund.requestedAt": inRange })
      .select("fare refund paymentReference cancelFee cancelledBy customer pickup drop")
      .populate("customer", "name phone")
      .sort({ "refund.requestedAt": -1 })
      .limit(limit)
      .lean(),
    // A MoMo payment that came in after the trip was paid in cash is refunded.
    Ride.find({ "refund.requestedAt": inRange })
      .select("fare refund paymentReference serviceType customer")
      .populate("customer", "name phone")
      .sort({ "refund.requestedAt": -1 })
      .limit(limit)
      .lean(),
  ]);

  // A payout is failed when it was given back (reversal_<ref>).
  const reversed = new Set(
    (
      await Transaction.find({ reference: { $in: payoutTx.map((t) => `reversal_${t.reference}`) } })
        .select("reference")
        .lean()
    ).map((t) => t.reference.replace(/^reversal_/, ""))
  );

  const moneyIn = [
    ...foodPays.map((p) => ({
      kind: "Store order",
      at: p.updatedAt,
      amount: round2(p.amount),
      status: p.status === "success" ? "paid" : p.status,
      reference: p.clientReference,
      who: p.customer?.name || p.customer?.phone || "Customer",
      detail: p.order
        ? `${p.order.restaurantName || "Store"} · order ${shortId(p.order._id || p.order)}`
        : "Checkout started, no order made",
      channel: p.paymentChannel || null,
      link: p.order?._id ? `/food-orders/${p.order._id}` : null,
    })),
    ...ridePays.map((r) => ({
      kind: r.serviceType === "DELIVERY" ? "Parcel" : "Ride",
      at: r.updatedAt,
      amount: round2(r.fare),
      status: r.paymentStatus === "PAID" ? "paid" : String(r.paymentStatus || "").toLowerCase(),
      reference: r.paymentReference,
      who: r.customer?.name || r.customer?.phone || "Customer",
      detail: `Trip ${shortId(r._id)}`,
      channel: null,
      link: null,
    })),
    ...topUps.map((t) => ({
      kind: "Rider top-up",
      at: t.createdAt,
      amount: round2(t.amount),
      status: t.status === "completed" ? "paid" : t.status,
      reference: t.clientReference,
      who: t.driver?.name || t.driver?.phone || "Rider",
      detail: "Commission debt",
      channel: t.provider || "paystack",
      link: null,
    })),
    ...storePays.map((p) => ({
      kind: "Store paid QareGO",
      at: p.completedAt || p.createdAt,
      amount: round2(p.amount),
      status: p.status === "completed" ? "paid" : p.status,
      reference: p.clientReference,
      who: p.restaurant?.name || "Store",
      detail: "Balance owed (pickup commission, cancellation charges)",
      channel: p.channel || null,
      link: p.restaurant?._id ? `/restaurants/${p.restaurant._id}` : null,
    })),
    ...intercityPays.map((t) => ({
      kind: "Out-of-town trip",
      at: t.paidAt,
      amount: round2(t.fare),
      status: "paid",
      reference: t.paymentReference,
      who: t.customer?.name || t.customer?.phone || "Customer",
      detail: `${intercityRoute(t)} · trip ${shortId(t._id)}`,
      channel: null,
      link: "/intercity",
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  const legStatus = (s) => (["sent", "failed", "pending", "wallet"].includes(s) ? s : null);
  const moneyOut = [
    ...payoutTx.map((t) => ({
      kind: /weekly|admin/i.test(t.note || "") ? "Admin payout" : "Rider cash-out",
      at: t.createdAt,
      amount: round2(Math.abs(t.amount)),
      status: reversed.has(t.reference) ? "failed" : "sent",
      reference: t.reference,
      who: t.driver?.name || t.driver?.phone || "Rider",
      detail: reversed.has(t.reference) ? "Failed, money returned to the rider's wallet" : t.note || "",
      link: null,
    })),
    ...settledOrders.flatMap((o) =>
      ["restaurant", "rider"]
        .map((leg) => {
          const d = o.settlementDetails?.[leg];
          const status = legStatus(d?.status);
          if (!d || !status || !(Number(d.amount) > 0)) return null;
          return {
            kind: leg === "restaurant" ? "Store payout" : "Rider delivery pay",
            at: o.updatedAt,
            amount: round2(d.amount),
            status,
            reference: d.reference,
            who: leg === "restaurant" ? o.restaurantName || "Store" : "Rider",
            detail:
              status === "wallet"
                ? `Order ${shortId(o._id)} · MoMo transfer failed, added to the rider's wallet${d.error ? ` (${d.error})` : ""}`
                : `Order ${shortId(o._id)}${d.error ? ` · ${d.error}` : ""}`,
            link: `/food-orders/${o._id}`,
          };
        })
        .filter(Boolean)
    ),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  const refunds = refundOrders.map((o) => ({
    kind: "Refund",
    at: o.refundedAt || o.refund?.requestedAt || o.cancelledAt || o.updatedAt,
    amount: round2(o.total),
    status:
      o.refundStatus === "REFUNDED" ? "refunded" : o.refund?.status === "failed" ? "failed" : o.refund ? "processing" : "due",
    reference: o.paymentReference,
    who: o.customer?.name || o.customer?.phone || "Customer",
    detail: `${o.restaurantName || "Store"} · order ${shortId(o._id)}${o.refund?.error ? ` · ${o.refund.error}` : ""}`,
    link: `/food-orders/${o._id}`,
  }));
  const refundState = (r) =>
    r?.status === "processed" ? "refunded" : r?.status === "failed" ? "failed" : "processing";
  refunds.push(
    ...intercityRefunds.map((t) => ({
      kind: "Out-of-town refund",
      at: t.refund.requestedAt,
      amount: round2(t.refund.amount ?? t.fare),
      status: refundState(t.refund),
      reference: t.paymentReference,
      who: t.customer?.name || t.customer?.phone || "Customer",
      detail: `${intercityRoute(t)} · trip ${shortId(t._id)}${
        t.cancelFee > 0 ? ` · GHS ${round2(t.cancelFee).toFixed(2)} kept for the driver` : ""
      }${t.refund.error ? ` · ${t.refund.error}` : ""}`,
      link: "/intercity",
    })),
    ...rideRefunds.map((r) => ({
      kind: "Trip refund",
      at: r.refund.requestedAt,
      amount: round2(r.fare),
      status: refundState(r.refund),
      reference: r.paymentReference,
      who: r.customer?.name || r.customer?.phone || "Customer",
      detail: `${r.serviceType === "DELIVERY" ? "Parcel" : "Ride"} ${shortId(r._id)} · paid twice (cash and mobile money)${
        r.refund.error ? ` · ${r.refund.error}` : ""
      }`,
      link: `/trips/${r._id}`,
    }))
  );
  refunds.sort((a, b) => new Date(b.at) - new Date(a.at));

  const sum = (rows, ok) => round2(rows.filter((r) => ok.includes(r.status)).reduce((s, r) => s + r.amount, 0));
  return {
    from,
    to,
    totals: {
      in: sum(moneyIn, ["paid"]),
      out: sum(moneyOut, ["sent", "pending"]),
      refunded: sum(refunds, ["refunded"]),
      refundsOpen: sum(refunds, ["due", "processing", "failed"]),
      problems:
        moneyOut.filter((r) => r.status === "failed").length + refunds.filter((r) => r.status === "failed").length,
    },
    moneyIn,
    moneyOut,
    refunds,
  };
}

/** GET /admin/money?from&to */
export const getMoneyMovements = async (req, res) => {
  const { from, to } = readRange(req.query);
  res.status(StatusCodes.OK).json(await buildMoneyMovements(from, to));
};
