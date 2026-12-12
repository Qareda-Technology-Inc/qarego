// Out-of-town car trips (models/IntercityTrip.js): payment, going out to drivers, drivers claiming
// scheduled trips, starting them, cancellations with refunds, and the reminders/alerts pass.
//
// Money: the customer pays the whole fare upfront by MoMo/card (Paystack). The live trip is a Ride
// with paymentMethod MOBILE_MONEY already PAID, so it settles like any MoMo trip when completed
// (fare credited to the driver's balance, commission taken). A late cancellation keeps part of the
// fare (intercity.cancelFeeRate) for the driver and refunds the rest.
import IntercityTrip from "../models/IntercityTrip.js";
import Ride from "../models/Ride.js";
import Transaction from "../models/Transaction.js";
import User from "../models/User.js";
import { BadRequestError, NotFoundError } from "../errors/index.js";
import { getSettings } from "./tripSettlement.js";
import { intercityPolicy, intercityCancelSplit } from "./intercityFare.js";
import { isPaystackConfigured, refundPaystackTransaction, verifyPaystackTransaction } from "./paystackService.js";
import { sendPushToUserId } from "./pushNotifications.js";
import { emitRideOfferToEligibleRiders } from "./rideOfferBroadcast.js";
import { riderHasActiveRide } from "./riderActiveRide.js";
import { generateOTP } from "./mapUtils.js";
import { getOrderAlertConfig, sendTeamAlert, superAdminEmails } from "./orderWaitAlerts.js";
import { adminOrigins } from "./portalOrigins.js";
import { normalizePhone } from "./phone.js";
import Settings from "../models/Settings.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money = (n) => `GH₵${round2(n).toFixed(2)}`;

/** Trips still going (not finished, cancelled or expired). */
export const LIVE_TRIP_STATUSES = ["AWAITING_PAYMENT", "OPEN", "ACCEPTED", "ON_TRIP"];
/** A driver can start a scheduled trip from this long before pickup. */
export const START_WINDOW_BEFORE_MS = 60 * MINUTE;
/** A scheduled trip nobody claimed is cancelled (full refund) this long after its pickup time. */
const UNCLAIMED_GRACE_MS = 30 * MINUTE;
/** A "now" trip no driver accepted is cancelled (full refund) after this long. */
export const NOW_SEARCH_MS = 10 * MINUTE;
/** A checkout never paid is dropped after this long. */
const UNPAID_EXPIRY_MS = 20 * MINUTE;
/** Two scheduled trips of one driver must be at least this far apart. */
const DRIVER_GAP_MS = 4 * HOUR;

const paidEnough = (paid, expected) => Number(paid) + 0.005 >= Number(expected);

/** "Sat 14 Dec, 09:30" in Ghana time. */
export function pickupLabel(date) {
  if (!date) return "now";
  return new Date(date).toLocaleString("en-GB", {
    timeZone: "Africa/Accra",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const placeShort = (p) => String(p?.address || "").split(",")[0].trim() || "pickup";
const routeLabel = (trip) => `${placeShort(trip.pickup)} → ${placeShort(trip.drop)}`;

/** Can this rider take out-of-town trips? (active car driver who switched them on) */
export function isIntercityDriver(rider) {
  return (
    !!rider &&
    rider.role === "rider" &&
    rider.driverDetails?.status === "active" &&
    String(rider.driverDetails?.vehicle?.category || "").toLowerCase() === "comfort" &&
    rider.driverDetails?.intercityTrips === true
  );
}

export function intercityDriverRejectReason(rider) {
  if (!rider || rider.role !== "rider") return "Not a rider account";
  if (rider.driverDetails?.status !== "active") return "Driver account is not active";
  if (String(rider.driverDetails?.vehicle?.category || "").toLowerCase() !== "comfort") {
    return "Out-of-town trips are for car drivers only";
  }
  if (rider.driverDetails?.intercityTrips !== true) {
    return "Turn on out-of-town trips in your work settings first";
  }
  return null;
}

/** Tell the customer's screens (and the driver's) about a change. */
export async function emitTripUpdate(io, tripOrId) {
  if (!io) return;
  const trip = await IntercityTrip.findById(tripOrId?._id || tripOrId)
    .populate("rider", "name phone averageRating totalRatings driverDetails.vehicle")
    .lean();
  if (!trip) return;
  io.to(`customer_${trip.customer}`).emit("intercityTripUpdated", trip);
  if (trip.rider?._id) io.to(`rider_${trip.rider._id}`).emit("intercityTripUpdated", trip);
}

/** Make the live Ride for a trip: searching (now trips) or already with its driver (scheduled). */
async function createLiveRide(trip, rider = null) {
  return Ride.create({
    serviceType: "RIDE",
    tripType: "INTERCITY",
    intercityTrip: trip._id,
    vehicle: "comfort",
    distance: trip.distance,
    fare: trip.fare,
    pickup: trip.pickup,
    drop: trip.drop,
    customer: trip.customer,
    otp: generateOTP(),
    paymentMethod: "MOBILE_MONEY",
    paymentStatus: "PAID",
    ...(rider ? { rider, status: "START" } : {}),
  });
}

/** Push every car driver who takes out-of-town trips about a new scheduled one. */
async function notifyIntercityDrivers(trip, { except = [] } = {}) {
  const skip = new Set([...except, ...(trip.releasedBy || [])].map(String));
  const drivers = await User.find({
    role: "rider",
    "driverDetails.status": "active",
    "driverDetails.vehicle.category": "comfort",
    "driverDetails.intercityTrips": true,
  })
    .select("_id")
    .lean();
  const body = `${routeLabel(trip)}, ${pickupLabel(trip.scheduledFor)}. ${money(trip.fare)}, paid. Open Upcoming trips to take it.`;
  for (const d of drivers) {
    if (skip.has(String(d._id))) continue;
    sendPushToUserId(d._id, {
      title: "New out-of-town trip",
      body,
      data: { type: "intercity_trip_available", tripId: String(trip._id) },
    }).catch(() => {});
  }
  return drivers.length;
}

/** Start a refund of `amount` (cedis) of the trip's payment. */
async function startRefund(trip, amount, reason) {
  const value = round2(amount);
  if (value <= 0 || trip.paymentStatus !== "PAID") return;
  if (!isPaystackConfigured() || !trip.paymentReference) {
    await IntercityTrip.updateOne(
      { _id: trip._id },
      { $set: { refund: { status: "failed", amount: value, requestedAt: new Date(), providerId: null, error: "Refund by hand: automatic refunds need Paystack" } } }
    );
    return;
  }
  await IntercityTrip.updateOne(
    { _id: trip._id },
    { $set: { refund: { status: "requested", amount: value, requestedAt: new Date(), providerId: null, error: null } } }
  );
  const full = value >= round2(trip.fare);
  const result = await refundPaystackTransaction(trip.paymentReference, reason, {
    amount: full ? null : value,
    customerNote: "Your QareGO out-of-town trip was cancelled. This is your refund.",
  });
  if (result.success) {
    await IntercityTrip.updateOne({ _id: trip._id }, { $set: { "refund.providerId": result.id } });
  } else {
    await IntercityTrip.updateOne(
      { _id: trip._id },
      { $set: { "refund.status": "failed", "refund.error": result.error || "Refund failed" } }
    );
    console.warn("[intercity] refund failed:", String(trip._id), result.error);
  }
}

/** Paystack's refund webhook. Returns true when the reference was an out-of-town trip. */
export async function applyIntercityRefundOutcome(paymentReference, outcome, message) {
  const trip = await IntercityTrip.findOne({ paymentReference, "refund.status": "requested" });
  if (!trip) return false;
  if (outcome === "processed") {
    trip.set("refund.status", "processed");
    trip.paymentStatus = round2(trip.refund.amount) >= round2(trip.fare) ? "REFUNDED" : "PARTLY_REFUNDED";
  } else if (outcome === "failed") {
    trip.set("refund.status", "failed");
    trip.set("refund.error", message || "Refund failed");
  }
  await trip.save();
  return true;
}

/**
 * The trip's payment is confirmed. A now trip goes out to drivers; a scheduled one goes to the
 * drivers' Upcoming trips list. Paid after it was cancelled or expired: refunded in full.
 */
export async function processIntercityPaymentSuccess(trip, io) {
  const paidAt = new Date();
  const opened = await IntercityTrip.findOneAndUpdate(
    { _id: trip._id, status: "AWAITING_PAYMENT", paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "PAID", paidAt, status: "OPEN" } },
    { new: true }
  );
  if (!opened) {
    // Too late (the checkout expired or the customer cancelled): give the money back.
    const late = await IntercityTrip.findOneAndUpdate(
      { _id: trip._id, status: { $in: ["CANCELLED", "EXPIRED"] }, paymentStatus: { $in: ["UNPAID", "PENDING"] } },
      { $set: { paymentStatus: "PAID", paidAt } },
      { new: true }
    );
    if (late) await startRefund(late, late.fare, `Out-of-town trip ${late._id} was paid after it was cancelled`);
    return;
  }

  if (!opened.scheduledFor) {
    const ride = await createLiveRide(opened);
    await IntercityTrip.updateOne({ _id: opened._id }, { $set: { ride: ride._id } });
    try {
      await emitRideOfferToEligibleRiders(io, ride);
    } catch (err) {
      console.error("[intercity] first offer failed:", String(ride._id), err.message);
    }
  } else {
    await notifyIntercityDrivers(opened);
  }
  await emitTripUpdate(io, opened._id);
}

/** Ask Paystack about the trip's payment and apply it. Safe to call repeatedly. */
export async function reconcileIntercityPayment(trip, io) {
  if (!trip?.paymentReference || trip.paymentStatus === "PAID" || trip.paymentStatus === "REFUNDED") return;
  const result = await verifyPaystackTransaction(trip.paymentReference);
  if (result.status !== "success") return;
  if (paidEnough(result.amount, trip.fare)) {
    await processIntercityPaymentSuccess(trip, io);
  } else {
    console.warn("[paystack] intercity payment amount mismatch:", trip.paymentReference, result.amount, trip.fare);
  }
}

/** What cancelling now would cost the customer: { fee, refund, free }. */
export function cancelQuote(trip, policy, now = new Date()) {
  const paid = trip.paymentStatus === "PAID";
  if (!paid) return { fee: 0, refund: 0, free: true };
  const hasDriver = !!trip.rider;
  const hoursToPickup = trip.scheduledFor ? (new Date(trip.scheduledFor) - now) / HOUR : 0;
  const late = hasDriver && (!trip.scheduledFor || hoursToPickup < policy.cancelFreeHours);
  if (!late) return { fee: 0, refund: round2(trip.fare), free: true };
  const { fee, refund } = intercityCancelSplit(trip.fare, policy.cancelFeeRate);
  return { fee, refund, free: fee === 0 };
}

/** Pay a late-cancellation fee into the driver's balance. */
async function payDriverCancelFee(trip, fee) {
  if (!trip.rider || fee <= 0) return;
  const reference = `icf_${trip._id}`;
  if (await Transaction.findOne({ reference, type: "CANCELLATION_CREDIT" })) return;
  const updated = await User.findByIdAndUpdate(trip.rider, { $inc: { balance: fee } }, { new: true }).select(
    "balance driverDetails.status"
  );
  const balance = round2(updated?.balance);
  await Transaction.create({
    ride: trip.ride || null,
    driver: trip.rider,
    amount: fee,
    type: "CANCELLATION_CREDIT",
    note: `Out-of-town trip cancelled late by the customer (${routeLabel(trip)})`,
    reference,
    balanceAfter: balance,
  });
  if (updated?.driverDetails?.status === "suspended_debt" && balance >= 0) {
    await User.updateOne({ _id: trip.rider }, { $set: { "driverDetails.status": "active" } });
  }
}

/** Remove the live Ride (if any) and tell its driver and screens. */
async function dropLiveRide(trip, io, message) {
  if (!trip.ride) return;
  const ride = await Ride.findOneAndDelete({ _id: trip.ride, status: { $ne: "COMPLETED" } }).lean();
  if (!ride || !io) return;
  const payload = { rideId: String(ride._id), message };
  if (ride.rider) io.to(`rider_${ride.rider}`).emit("rideCanceled", payload);
  io.to(`ride_${ride._id}`).emit("rideCanceled", payload);
  io.to("onDuty").emit("rideCanceled", { rideId: String(ride._id), message: "Ride no longer available." });
}

/**
 * Cancel a trip. by: CUSTOMER | RIDER | ADMIN | SYSTEM. Only a customer's late cancellation keeps
 * a fee (for the driver); everything else refunds in full. Once the passenger is on board
 * (ride IN_PROGRESS) only an admin can cancel.
 * @returns the cancelled trip with { fee, refund }.
 */
export async function cancelIntercityTrip(tripId, { by, reason = null, io = null, actorId = null } = {}) {
  const trip = await IntercityTrip.findById(tripId);
  if (!trip) throw new NotFoundError("Trip not found");
  if (!LIVE_TRIP_STATUSES.includes(trip.status)) {
    throw new BadRequestError("This trip can no longer be cancelled");
  }
  if (by === "CUSTOMER" && actorId && String(trip.customer) !== String(actorId)) {
    throw new NotFoundError("Trip not found");
  }
  if (trip.ride && by !== "ADMIN" && by !== "SYSTEM") {
    const ride = await Ride.findById(trip.ride).select("status").lean();
    if (ride?.status === "IN_PROGRESS") {
      throw new BadRequestError("The trip has started, so it can't be cancelled from the app. Call QareGO support if something is wrong.");
    }
  }

  const policy = intercityPolicy(await getSettings());
  const quote = by === "CUSTOMER" ? cancelQuote(trip, policy) : { fee: 0, refund: trip.paymentStatus === "PAID" ? round2(trip.fare) : 0 };

  const cancelled = await IntercityTrip.findOneAndUpdate(
    { _id: trip._id, status: trip.status },
    {
      $set: {
        status: trip.status === "AWAITING_PAYMENT" ? "EXPIRED" : "CANCELLED",
        cancelledAt: new Date(),
        cancelledBy: by,
        cancelReason: reason,
        cancelFee: quote.fee,
      },
    },
    { new: true }
  );
  if (!cancelled) throw new BadRequestError("This trip changed just now. Please try again.");

  await dropLiveRide(trip, io, by === "CUSTOMER" ? "The customer cancelled the out-of-town trip." : "The out-of-town trip was cancelled.");
  if (quote.fee > 0) await payDriverCancelFee(trip, quote.fee);
  if (quote.refund > 0) {
    await startRefund(trip, quote.refund, `Out-of-town trip ${trip._id} cancelled (${by.toLowerCase()})`);
  }

  // Tell the other side.
  const route = routeLabel(trip);
  if (by !== "CUSTOMER") {
    const why = by === "SYSTEM" && reason ? ` ${reason}.` : "";
    sendPushToUserId(trip.customer, {
      title: "Out-of-town trip cancelled",
      body: `${route} was cancelled.${why} ${quote.refund > 0 ? `${money(quote.refund)} is being refunded to you.` : ""}`.trim(),
      data: { type: "intercity_trip", tripId: String(trip._id) },
    }).catch(() => {});
  }
  if (trip.rider && by !== "RIDER") {
    sendPushToUserId(trip.rider, {
      title: "Out-of-town trip cancelled",
      body: `${route} (${pickupLabel(trip.scheduledFor)}) was cancelled.${quote.fee > 0 ? ` ${money(quote.fee)} cancellation pay was added to your balance.` : ""}`,
      data: { type: "intercity_trip", tripId: String(trip._id) },
    }).catch(() => {});
  }
  await emitTripUpdate(io, trip._id);
  if (trip.rider && io) io.to(`rider_${trip.rider}`).emit("intercityTripUpdated", cancelled.toObject());
  return { trip: cancelled, fee: quote.fee, refund: quote.refund };
}

/* ---------------- Live ride hooks ---------------- */

/** A driver accepted a now trip's ride (or an admin assigned it): note the driver on the trip. */
export async function onIntercityRideAccepted(ride, io) {
  if (!ride?.intercityTrip || !ride.rider) return;
  const riderId = ride.rider._id || ride.rider;
  await IntercityTrip.updateOne(
    { _id: ride.intercityTrip, status: "OPEN" },
    { $set: { rider: riderId, status: "ON_TRIP", acceptedAt: new Date(), startedAt: new Date() } }
  );
  await emitTripUpdate(io, ride.intercityTrip);
}

/** The ride finished: so did the trip. */
export async function onIntercityRideCompleted(ride, io) {
  if (!ride?.intercityTrip) return;
  await IntercityTrip.updateOne(
    { _id: ride.intercityTrip, status: { $in: ["OPEN", "ACCEPTED", "ON_TRIP"] } },
    { $set: { status: "COMPLETED", completedAt: new Date() } }
  );
  await emitTripUpdate(io, ride.intercityTrip);
}

/* ---------------- Driver: scheduled trips ---------------- */

const RIDER_POPULATE = "name phone averageRating totalRatings driverDetails.vehicle";
const CUSTOMER_POPULATE = "name phone averageRating totalRatings";

/** Paid scheduled trips nobody has taken yet that this driver may claim. */
export async function listAvailableTrips(riderId, now = new Date()) {
  return IntercityTrip.find({
    status: "OPEN",
    scheduledFor: { $gt: new Date(now.getTime() - UNCLAIMED_GRACE_MS) },
    rider: null,
    releasedBy: { $ne: riderId },
  })
    .sort({ scheduledFor: 1 })
    .limit(50)
    .populate("customer", CUSTOMER_POPULATE)
    .lean();
}

/** This driver's claimed and running out-of-town trips. */
export async function listDriverTrips(riderId) {
  return IntercityTrip.find({ rider: riderId, status: { $in: ["ACCEPTED", "ON_TRIP"] } })
    .sort({ scheduledFor: 1 })
    .populate("customer", CUSTOMER_POPULATE)
    .lean();
}

export async function claimTrip(tripId, riderId, io) {
  const rider = await User.findById(riderId).select("role driverDetails name");
  const why = intercityDriverRejectReason(rider);
  if (why) throw new BadRequestError(why);

  const trip = await IntercityTrip.findById(tripId).lean();
  if (!trip || trip.status !== "OPEN" || !trip.scheduledFor) throw new BadRequestError("This trip is no longer available");
  if ((trip.releasedBy || []).some((id) => String(id) === String(riderId))) {
    throw new BadRequestError("You dropped this trip earlier, so it went to other drivers");
  }
  const at = new Date(trip.scheduledFor).getTime();
  const clash = await IntercityTrip.findOne({
    rider: riderId,
    status: "ACCEPTED",
    scheduledFor: { $gt: new Date(at - DRIVER_GAP_MS), $lt: new Date(at + DRIVER_GAP_MS) },
  }).lean();
  if (clash) {
    throw new BadRequestError(`You already have an out-of-town trip at ${pickupLabel(clash.scheduledFor)}. Trips must be 4 hours apart.`);
  }

  const claimed = await IntercityTrip.findOneAndUpdate(
    { _id: tripId, status: "OPEN", rider: null },
    { $set: { rider: riderId, status: "ACCEPTED", acceptedAt: new Date(), noDriverAlertAt: null } },
    { new: true }
  );
  if (!claimed) throw new BadRequestError("Another driver took this trip just now");

  sendPushToUserId(claimed.customer, {
    title: "Driver confirmed for your trip",
    body: `${rider.name || "Your driver"} will drive you ${routeLabel(claimed)} on ${pickupLabel(claimed.scheduledFor)}.`,
    data: { type: "intercity_trip", tripId: String(claimed._id) },
  }).catch(() => {});
  if (io) io.to("onDuty").emit("intercityTripTaken", { tripId: String(claimed._id) });
  await emitTripUpdate(io, claimed._id);
  return claimed;
}

/** The driver can't make it after all: back to other drivers. */
export async function releaseTrip(tripId, riderId, io) {
  const released = await IntercityTrip.findOneAndUpdate(
    { _id: tripId, rider: riderId, status: "ACCEPTED" },
    { $set: { rider: null, status: "OPEN", acceptedAt: null, riderDayReminderAt: null, riderHourReminderAt: null, customerReminderAt: null }, $addToSet: { releasedBy: riderId } },
    { new: true }
  );
  if (!released) throw new BadRequestError("You can only drop a trip you took that hasn't started");
  sendPushToUserId(released.customer, {
    title: "Finding you another driver",
    body: `Your driver can no longer make ${routeLabel(released)} on ${pickupLabel(released.scheduledFor)}. We're finding another driver. You can still cancel for free until a new one accepts.`,
    data: { type: "intercity_trip", tripId: String(released._id) },
  }).catch(() => {});
  await notifyIntercityDrivers(released, { except: [riderId] });
  await emitTripUpdate(io, released._id);
  return released;
}

/** The driver sets off for a scheduled trip: it becomes a live ride. */
export async function startTrip(tripId, riderId, io, now = new Date()) {
  const trip = await IntercityTrip.findOne({ _id: tripId, rider: riderId }).lean();
  if (!trip) throw new NotFoundError("Trip not found");
  if (trip.status === "ON_TRIP" && trip.ride) {
    const ride = await Ride.findById(trip.ride);
    if (ride) return ride;
  }
  if (trip.status !== "ACCEPTED") throw new BadRequestError("This trip can't be started");
  const at = new Date(trip.scheduledFor).getTime();
  if (now.getTime() < at - START_WINDOW_BEFORE_MS) {
    throw new BadRequestError(`You can start this trip from 1 hour before pickup (${pickupLabel(trip.scheduledFor)}).`);
  }
  if (await riderHasActiveRide(riderId)) {
    throw new BadRequestError("Finish your current trip before starting this one");
  }
  const marked = await IntercityTrip.findOneAndUpdate(
    { _id: tripId, rider: riderId, status: "ACCEPTED" },
    { $set: { status: "ON_TRIP", startedAt: now } },
    { new: true }
  );
  if (!marked) throw new BadRequestError("This trip changed just now. Please try again.");
  const ride = await createLiveRide(marked, riderId);
  await IntercityTrip.updateOne({ _id: tripId }, { $set: { ride: ride._id } });

  const driver = await User.findById(riderId).select("name").lean();
  sendPushToUserId(marked.customer, {
    title: "Your driver is on the way",
    body: `${driver?.name || "Your driver"} is heading to ${placeShort(marked.pickup)} for your out-of-town trip.`,
    data: { type: "intercity_trip", tripId: String(marked._id), rideId: String(ride._id) },
  }).catch(() => {});
  await emitTripUpdate(io, tripId);
  return ride;
}

/* ---------------- Scheduler: expiry, alerts, reminders ---------------- */

async function teamAlertFor(trip, { subject, sms, lines, pushTitle }) {
  const settings = await Settings.findOne({ key: "global" }).select("orderAlerts").lean();
  const config = getOrderAlertConfig(settings);
  const team = { phones: config.phones, emails: await superAdminEmails() };
  if (!team.phones.length && !team.emails.length) return;
  const customer = await User.findById(trip.customer).select("name phone").lean();
  const who = `${customer?.name || "Customer"} ${normalizePhone(customer?.phone) || ""}`.trim();
  const adminBase = adminOrigins()[0]?.replace(/\/$/, "");
  await sendTeamAlert(team, {
    sms: `${sms} Customer: ${who}. Trip ${String(trip._id).slice(-6)}.`,
    subject,
    emailLines: [...lines, `Customer: ${who}`, `Trip: ${String(trip._id).slice(-6)}`],
    link: adminBase ? `${adminBase}/intercity` : null,
    pushTitle,
    data: { type: "admin_intercity_alert", tripId: String(trip._id) },
    logTag: `intercity ${trip._id}`,
  });
}

/** One pass of the out-of-town trip housekeeping. Runs every minute on the food scheduler. */
export async function processIntercityTrips(io, now = new Date()) {
  const settings = await getSettings();
  const policy = intercityPolicy(settings);
  const t = now.getTime();

  // 1. Checkouts never paid: check once more with Paystack, then drop them.
  const unpaid = await IntercityTrip.find({ status: "AWAITING_PAYMENT", createdAt: { $lt: new Date(t - UNPAID_EXPIRY_MS) } }).limit(20);
  for (const trip of unpaid) {
    try {
      await reconcileIntercityPayment(trip, io);
      await IntercityTrip.updateOne(
        { _id: trip._id, status: "AWAITING_PAYMENT" },
        { $set: { status: "EXPIRED", cancelledAt: now, cancelledBy: "SYSTEM", cancelReason: "Not paid in time" } }
      );
    } catch (err) {
      console.warn("[intercity] unpaid expiry failed:", String(trip._id), err.message);
    }
  }

  // 2. Now trips no driver accepted: cancel with a full refund.
  const stale = await IntercityTrip.find({ status: "OPEN", scheduledFor: null, paidAt: { $lt: new Date(t - NOW_SEARCH_MS) } }).limit(20);
  for (const trip of stale) {
    try {
      await cancelIntercityTrip(trip._id, { by: "SYSTEM", reason: "No driver was free to take it", io });
    } catch (err) {
      console.warn("[intercity] now-trip timeout failed:", String(trip._id), err.message);
    }
  }

  // 3. Scheduled trips nobody claimed by pickup time (+30 min): cancel with a full refund.
  const missed = await IntercityTrip.find({ status: "OPEN", scheduledFor: { $ne: null, $lt: new Date(t - UNCLAIMED_GRACE_MS) } }).limit(20);
  for (const trip of missed) {
    try {
      await cancelIntercityTrip(trip._id, { by: "SYSTEM", reason: "No driver was free to take it", io });
    } catch (err) {
      console.warn("[intercity] unclaimed cancel failed:", String(trip._id), err.message);
    }
  }

  // 4. Scheduled trips still without a driver close to pickup: tell the team (once).
  const soon = await IntercityTrip.find({
    status: "OPEN",
    noDriverAlertAt: null,
    scheduledFor: { $ne: null, $gt: new Date(t - UNCLAIMED_GRACE_MS), $lt: new Date(t + policy.noDriverAlertHours * HOUR) },
  }).limit(20);
  for (const trip of soon) {
    const claimed = await IntercityTrip.updateOne({ _id: trip._id, noDriverAlertAt: null, status: "OPEN" }, { $set: { noDriverAlertAt: now } });
    if (!claimed.modifiedCount) continue;
    try {
      const when = pickupLabel(trip.scheduledFor);
      await teamAlertFor(trip, {
        subject: `No driver yet: out-of-town trip ${when}`,
        sms: `QareGO alert: no driver has taken the out-of-town trip ${routeLabel(trip)} at ${when}. ${money(trip.fare)} paid.`,
        lines: [
          `No driver has taken this out-of-town trip yet.`,
          "",
          `Pickup: ${trip.pickup.address}`,
          `Drop-off: ${trip.drop.address}`,
          `Pickup time: ${when}`,
          `Fare: ${money(trip.fare)} (paid)`,
          "",
          "Call car drivers who do out-of-town trips. If nobody takes it, it is cancelled and refunded 30 minutes after pickup time.",
        ],
        pushTitle: "Out-of-town trip needs a driver",
      });
    } catch (err) {
      console.warn("[intercity] no-driver alert failed:", String(trip._id), err.message);
    }
  }

  // 5. Claimed trips: reminders, and a no-show alert if the driver hasn't started 30 min after pickup.
  const accepted = await IntercityTrip.find({ status: "ACCEPTED", scheduledFor: { $lt: new Date(t + 25 * HOUR) } }).limit(50);
  for (const trip of accepted) {
    const at = new Date(trip.scheduledFor).getTime();
    const route = routeLabel(trip);
    const when = pickupLabel(trip.scheduledFor);
    try {
      // Day-before reminder, only for trips taken more than a day ahead.
      if (!trip.riderDayReminderAt && at - t <= 24 * HOUR && at - t > 2 * HOUR && trip.acceptedAt && at - new Date(trip.acceptedAt).getTime() > 24 * HOUR) {
        const r = await IntercityTrip.updateOne({ _id: trip._id, riderDayReminderAt: null }, { $set: { riderDayReminderAt: now } });
        if (r.modifiedCount) {
          sendPushToUserId(trip.rider, {
            title: "Out-of-town trip tomorrow",
            body: `${route}, ${when}. Can't make it? Drop it in Upcoming trips now so another driver can take it.`,
            data: { type: "intercity_trip", tripId: String(trip._id) },
          }).catch(() => {});
        }
      }
      if (!trip.riderHourReminderAt && at - t <= HOUR && at > t) {
        const r = await IntercityTrip.updateOne({ _id: trip._id, riderHourReminderAt: null }, { $set: { riderHourReminderAt: now } });
        if (r.modifiedCount) {
          sendPushToUserId(trip.rider, {
            title: "Out-of-town trip in 1 hour",
            body: `${route} at ${when}. Open Upcoming trips and tap Start trip when you set off.`,
            data: { type: "intercity_trip", tripId: String(trip._id) },
          }).catch(() => {});
        }
      }
      if (!trip.customerReminderAt && at - t <= HOUR && at > t) {
        const r = await IntercityTrip.updateOne({ _id: trip._id, customerReminderAt: null }, { $set: { customerReminderAt: now } });
        if (r.modifiedCount) {
          const driver = await User.findById(trip.rider).select("name").lean();
          sendPushToUserId(trip.customer, {
            title: "Your trip is in 1 hour",
            body: `${driver?.name || "Your driver"} will pick you up at ${placeShort(trip.pickup)} at ${when}.`,
            data: { type: "intercity_trip", tripId: String(trip._id) },
          }).catch(() => {});
        }
      }
      if (!trip.noShowAlertAt && t > at + 30 * MINUTE) {
        const r = await IntercityTrip.updateOne({ _id: trip._id, noShowAlertAt: null }, { $set: { noShowAlertAt: now } });
        if (r.modifiedCount) {
          const driver = await User.findById(trip.rider).select("name phone").lean();
          await teamAlertFor(trip, {
            subject: `Driver hasn't started out-of-town trip ${when}`,
            sms: `QareGO alert: driver ${driver?.name || ""} ${normalizePhone(driver?.phone) || ""} hasn't started the out-of-town trip ${route} (${when}).`,
            lines: [
              `The driver hasn't started this out-of-town trip, 30 minutes after pickup time.`,
              "",
              `Driver: ${driver?.name || "Driver"}, ${normalizePhone(driver?.phone) || "no phone"}`,
              `Pickup: ${trip.pickup.address}`,
              `Pickup time: ${when}`,
              "",
              "Call the driver and the customer. You can cancel and refund the trip from Admin → Out-of-town.",
            ],
            pushTitle: "Out-of-town driver no-show?",
          });
        }
      }
    } catch (err) {
      console.warn("[intercity] reminder pass failed:", String(trip._id), err.message);
    }
  }
}
