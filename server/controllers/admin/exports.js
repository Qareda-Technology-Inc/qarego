// Admin CSV downloads: every row for a date range (the portal pages only show the latest few
// hundred). GET /admin/exports/:kind?from=YYYY-MM-DD&to=YYYY-MM-DD, both days included.
import Ride from "../../models/Ride.js";
import FoodOrder from "../../models/FoodOrder.js";
import IntercityTrip from "../../models/IntercityTrip.js";
import Transaction from "../../models/Transaction.js";
import { BadRequestError } from "../../errors/index.js";
import { toCsv, csvDate, csvMoney, csvPhone } from "../../utils/csv.js";
import { buildMoneyMovements } from "./money.js";
import { recordAdminExport } from "../../utils/adminActivity.js";

const DAY = 86_400_000;
const MAX_DAYS = 366;
const shortId = (id) => (id ? String(id).slice(-6).toUpperCase() : "");
const nameOf = (u) => u?.name || "";
const phoneOf = (u) => csvPhone(u?.phone);
const titleCase = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());

/** "2026-10-01" → that day's midnight in Ghana (UTC). Both days are included. */
export function readExportRange(query) {
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? new Date(`${v}T00:00:00.000Z`) : null);
  const today = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
  const toDay = day(query.to) || today;
  const fromDay = day(query.from) || new Date(toDay.getTime() - 29 * DAY);
  if (Number.isNaN(fromDay.getTime()) || Number.isNaN(toDay.getTime())) {
    throw new BadRequestError("Pick a valid date range");
  }
  if (fromDay > toDay) throw new BadRequestError("The start date is after the end date");
  if ((toDay - fromDay) / DAY + 1 > MAX_DAYS) throw new BadRequestError("Pick a range of one year or less");
  return {
    from: fromDay,
    to: new Date(toDay.getTime() + DAY - 1),
    fromKey: fromDay.toISOString().slice(0, 10),
    toKey: toDay.toISOString().slice(0, 10),
  };
}

const VEHICLE = { motorcycle: "Motorbike", pragya: "Pragya", comfort: "Car", bike: "Motorbike", auto: "Pragya" };
const RIDE_STATUS = {
  SEARCHING_FOR_RIDER: "Looking for a rider",
  START: "Rider on the way",
  ARRIVED: "Rider arrived",
  IN_PROGRESS: "On the trip",
  COMPLETED: "Completed",
};
const PAY_METHOD = { CASH: "Cash", MOBILE_MONEY: "Mobile money / card" };
const PAY_STATUS = {
  NOT_REQUIRED: "Cash",
  UNPAID: "Not paid",
  PENDING: "Payment pending",
  PAID: "Paid",
  FAILED: "Payment failed",
  REFUNDED: "Refunded",
  WAIVED: "Written off",
};

/** Rides and parcels (store order courier trips belong to their order and aren't listed). */
async function tripsSheet({ from, to }) {
  const rides = await Ride.aggregate([
    { $match: { foodOrder: null, createdAt: { $gte: from, $lte: to } } },
    { $sort: { createdAt: 1 } },
    {
      $lookup: {
        from: "transactions",
        let: { rideId: "$_id" },
        pipeline: [
          { $match: { $expr: { $eq: ["$ride", "$$rideId"] }, type: "COMMISSION_DEBIT" } },
          { $group: { _id: null, total: { $sum: "$amount" } } },
        ],
        as: "commission",
      },
    },
    { $lookup: { from: "users", localField: "customer", foreignField: "_id", as: "customerDoc" } },
    { $lookup: { from: "users", localField: "rider", foreignField: "_id", as: "riderDoc" } },
    {
      $project: {
        createdAt: 1, serviceType: 1, tripType: 1, vehicle: 1, status: 1, distance: 1, fare: 1,
        paymentMethod: 1, paymentStatus: 1, paymentReference: 1, paidInCashAt: 1,
        "pickup.address": 1, "drop.address": 1,
        commission: { $ifNull: [{ $arrayElemAt: ["$commission.total", 0] }, 0] },
        customer: { $arrayElemAt: ["$customerDoc", 0] },
        rider: { $arrayElemAt: ["$riderDoc", 0] },
      },
    },
  ]);

  const rows = rides.map((r) => {
    const done = r.status === "COMPLETED";
    const qarego = done ? -(r.commission || 0) : null;
    return {
      date: csvDate(r.createdAt),
      id: shortId(r._id),
      type: r.tripType === "INTERCITY" ? "Out-of-town ride" : r.serviceType === "DELIVERY" ? "Parcel" : "Ride",
      vehicle: VEHICLE[r.vehicle] || r.vehicle || "",
      status: RIDE_STATUS[r.status] || titleCase(r.status),
      customer: nameOf(r.customer),
      customerPhone: phoneOf(r.customer),
      rider: nameOf(r.rider),
      riderPhone: phoneOf(r.rider),
      pickup: r.pickup?.address || "",
      drop: r.drop?.address || "",
      km: csvMoney(r.distance),
      fare: csvMoney(r.fare),
      method: PAY_METHOD[r.paymentMethod] || r.paymentMethod || "",
      payStatus: r.paidInCashAt ? "Paid in cash" : PAY_STATUS[r.paymentStatus] || r.paymentStatus || "",
      reference: r.paymentReference || "",
      qarego: csvMoney(qarego),
      riderGets: done ? csvMoney((r.fare || 0) - qarego) : "",
    };
  });

  return {
    name: "trips",
    columns: [
      ["Date", "date"], ["Trip", "id"], ["Type", "type"], ["Vehicle", "vehicle"], ["Status", "status"],
      ["Customer", "customer"], ["Customer phone", "customerPhone"], ["Rider", "rider"], ["Rider phone", "riderPhone"],
      ["Pickup", "pickup"], ["Drop-off", "drop"], ["Distance (km)", "km"], ["Fare (GHS)", "fare"],
      ["Payment", "method"], ["Payment status", "payStatus"], ["Paystack reference", "reference"],
      ["QareGO commission (GHS)", "qarego"], ["Rider gets (GHS)", "riderGets"],
    ],
    rows,
  };
}

const VERTICAL = { FOOD: "Food", GROCERY: "Groceries", PHARMACY: "Pharmacy", GAS: "Gas", LAUNDRY: "Laundry" };
const ORDER_STATUS = {
  PLACED: "Placed",
  CONFIRMED: "Accepted",
  PREPARING: "Preparing",
  READY_FOR_PICKUP: "Ready",
  PICKED_UP: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
const FULFILMENT = { DELIVERY: "Delivery", PICKUP: "Pickup", SCHEDULED: "Scheduled delivery" };
const SETTLEMENT = {
  pending: "Not settled yet",
  processing: "Sending",
  settled: "Settled",
  failed: "Failed",
  not_required: "Not needed",
};

/** Store orders of every kind (food, groceries, pharmacy, gas, laundry). */
async function ordersSheet({ from, to }) {
  const orders = await FoodOrder.find({ createdAt: { $gte: from, $lte: to } })
    .select(
      "createdAt restaurant restaurantName status fulfillmentType customer rider subtotal serviceFee deliveryFee total " +
        "paymentMethod paymentStatus paymentReference commissionFree restaurantCommission restaurantNet riderCommission " +
        "riderNet platformNet settlementStatus refundStatus cancelledBy cancelReason ride"
    )
    .populate("restaurant", "vertical")
    .populate("customer", "name phone")
    .populate({ path: "ride", select: "rider", populate: { path: "rider", select: "name phone" } })
    .sort({ createdAt: 1 })
    .lean();

  const rows = orders.map((o) => ({
    date: csvDate(o.createdAt),
    id: shortId(o._id),
    store: o.restaurantName || "",
    type: VERTICAL[o.restaurant?.vertical] || "Food",
    status: ORDER_STATUS[o.status] || titleCase(o.status),
    fulfilment: FULFILMENT[o.fulfillmentType] || "",
    customer: nameOf(o.customer),
    customerPhone: phoneOf(o.customer),
    rider: nameOf(o.ride?.rider),
    subtotal: csvMoney(o.subtotal),
    serviceFee: csvMoney(o.serviceFee),
    deliveryFee: csvMoney(o.deliveryFee),
    total: csvMoney(o.total),
    method: PAY_METHOD[o.paymentMethod] || o.paymentMethod || "",
    payStatus: PAY_STATUS[o.paymentStatus] || o.paymentStatus || "",
    reference: o.paymentReference || "",
    freePeriod: o.commissionFree ? "Yes" : "",
    storeCommission: csvMoney(o.restaurantCommission),
    storeGets: csvMoney(o.restaurantNet),
    riderCommission: csvMoney(o.riderCommission),
    riderGets: csvMoney(o.riderNet),
    qarego: csvMoney(o.platformNet),
    settlement: SETTLEMENT[o.settlementStatus] || o.settlementStatus || "",
    refund: o.refundStatus === "REFUNDED" ? "Refunded" : o.refundStatus === "DUE" ? "Refund due" : "",
    cancelledBy: o.status === "CANCELLED" ? titleCase(o.cancelledBy) : "",
    cancelReason: o.cancelReason || "",
  }));

  return {
    name: "store-orders",
    columns: [
      ["Date", "date"], ["Order", "id"], ["Store", "store"], ["Type", "type"], ["Status", "status"],
      ["Fulfilment", "fulfilment"], ["Customer", "customer"], ["Customer phone", "customerPhone"], ["Rider", "rider"],
      ["Items subtotal (GHS)", "subtotal"], ["Service fee (GHS)", "serviceFee"], ["Delivery fee (GHS)", "deliveryFee"],
      ["Customer paid (GHS)", "total"], ["Payment", "method"], ["Payment status", "payStatus"],
      ["Paystack reference", "reference"], ["Free period", "freePeriod"],
      ["Store commission (GHS)", "storeCommission"], ["Store gets (GHS)", "storeGets"],
      ["Rider commission (GHS)", "riderCommission"], ["Rider gets (GHS)", "riderGets"],
      ["QareGO keeps (GHS)", "qarego"], ["Settlement", "settlement"], ["Refund", "refund"],
      ["Cancelled by", "cancelledBy"], ["Cancel reason", "cancelReason"],
    ],
    rows,
  };
}

const IC_STATUS = {
  AWAITING_PAYMENT: "Waiting for payment",
  OPEN: "Needs a driver",
  ACCEPTED: "Driver booked",
  ON_TRIP: "On the trip",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  EXPIRED: "Never paid",
};
const IC_PAY = {
  UNPAID: "Not paid",
  PENDING: "Payment pending",
  PAID: "Paid",
  REFUNDED: "Refunded",
  PARTLY_REFUNDED: "Partly refunded",
};
const REFUND_STATE = { requested: "Processing", processed: "Refunded", failed: "Failed (refund by hand)" };

/** Out-of-town trips booked in the range (unpaid checkouts that expired are left out). */
async function intercitySheet({ from, to }) {
  const trips = await IntercityTrip.find({ createdAt: { $gte: from, $lte: to }, status: { $ne: "EXPIRED" } })
    .populate("customer", "name phone")
    .populate("rider", "name phone")
    .sort({ createdAt: 1 })
    .lean();
  const rideIds = trips.map((t) => t.ride).filter(Boolean);
  const commissionByRide = new Map(
    (
      await Transaction.aggregate([
        { $match: { ride: { $in: rideIds }, type: "COMMISSION_DEBIT" } },
        { $group: { _id: "$ride", total: { $sum: "$amount" } } },
      ])
    ).map((c) => [String(c._id), c.total])
  );

  const rows = trips.map((t) => {
    const done = t.status === "COMPLETED";
    const qarego = done ? -(commissionByRide.get(String(t.ride)) || 0) : null;
    return {
      booked: csvDate(t.createdAt),
      id: shortId(t._id),
      pickupTime: t.scheduledFor ? csvDate(t.scheduledFor) : "Now",
      from: t.pickup?.address || "",
      to: t.drop?.address || "",
      km: csvMoney(t.distance),
      passengers: t.passengers || "",
      status: IC_STATUS[t.status] || titleCase(t.status),
      customer: nameOf(t.customer),
      customerPhone: phoneOf(t.customer),
      driver: nameOf(t.rider),
      driverPhone: phoneOf(t.rider),
      fare: csvMoney(t.fare),
      payStatus: IC_PAY[t.paymentStatus] || t.paymentStatus || "",
      reference: t.paymentReference || "",
      qarego: csvMoney(qarego),
      driverGets: done ? csvMoney((t.fare || 0) - qarego) : "",
      cancelledBy: t.cancelledBy ? titleCase(t.cancelledBy) : "",
      cancelReason: t.cancelReason || "",
      cancelFee: t.cancelFee > 0 ? csvMoney(t.cancelFee) : "",
      refund: t.refund?.status ? csvMoney(t.refund.amount) : "",
      refundStatus: REFUND_STATE[t.refund?.status] || "",
    };
  });

  return {
    name: "out-of-town-trips",
    columns: [
      ["Booked", "booked"], ["Trip", "id"], ["Pickup time", "pickupTime"], ["From", "from"], ["To", "to"],
      ["Distance (km)", "km"], ["Passengers", "passengers"], ["Status", "status"],
      ["Customer", "customer"], ["Customer phone", "customerPhone"], ["Driver", "driver"], ["Driver phone", "driverPhone"],
      ["Fare (GHS)", "fare"], ["Payment status", "payStatus"], ["Paystack reference", "reference"],
      ["QareGO commission (GHS)", "qarego"], ["Driver gets (GHS)", "driverGets"],
      ["Cancelled by", "cancelledBy"], ["Cancel reason", "cancelReason"],
      ["Cancel fee to driver (GHS)", "cancelFee"], ["Refund (GHS)", "refund"], ["Refund status", "refundStatus"],
    ],
    rows,
  };
}

/** Money in, payouts and refunds: the same rows as Finance → Money, without the 500-row cap. */
const MONEY_COLUMNS = [
  ["Date", "date"], ["Kind", "kind"], ["Who", "who"], ["Details", "detail"], ["Amount (GHS)", "amount"],
  ["Status", "status"], ["Paystack reference", "reference"],
];
async function moneySheet(range, part, name) {
  const data = await buildMoneyMovements(range.from, range.to, { limit: 0 });
  const rows = [...data[part]]
    .sort((a, b) => new Date(a.at) - new Date(b.at))
    .map((r) => ({
      date: csvDate(r.at),
      kind: r.kind,
      who: r.who || "",
      detail: r.detail || "",
      amount: csvMoney(r.amount),
      status: titleCase(r.status),
      reference: r.reference || "",
      channel: r.channel ? titleCase(r.channel) : "",
    }));
  const columns = part === "moneyIn" ? [...MONEY_COLUMNS, ["Channel", "channel"]] : MONEY_COLUMNS;
  return { name, columns, rows };
}

export const EXPORTS = {
  trips: { label: "Rides and parcels", build: tripsSheet },
  orders: { label: "Store orders", build: ordersSheet },
  intercity: { label: "Out-of-town trips", build: intercitySheet },
  payments: { label: "Payments received", build: (r) => moneySheet(r, "moneyIn", "payments-received") },
  payouts: { label: "Payouts", build: (r) => moneySheet(r, "moneyOut", "payouts") },
  refunds: { label: "Refunds", build: (r) => moneySheet(r, "refunds", "refunds") },
};

/** GET /admin/exports/:kind?from&to → a CSV download. */
export const downloadExport = async (req, res) => {
  const spec = EXPORTS[req.params.kind];
  if (!spec) throw new BadRequestError("Unknown export");
  const range = readExportRange(req.query);
  const sheet = await spec.build(range);
  const filename = `qarego-${sheet.name}-${range.fromKey}-to-${range.toKey}.csv`;

  await recordAdminExport(req, { label: spec.label, ...range, rows: sheet.rows.length });

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(toCsv(sheet.columns, sheet.rows));
};
