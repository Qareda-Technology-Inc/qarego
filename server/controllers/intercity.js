// Out-of-town car trips: customer booking and payment, driver Upcoming trips, admin list.
// The rules live in utils/intercityTrips.js and utils/intercityFare.js.
import mongoose from "mongoose";
import { StatusCodes } from "http-status-codes";
import IntercityTrip from "../models/IntercityTrip.js";
import User from "../models/User.js";
import { BadRequestError, NotFoundError } from "../errors/index.js";
import { getSettings } from "../utils/tripSettlement.js";
import { calculateDistance } from "../utils/mapUtils.js";
import { intercityPolicy, calculateIntercityFare } from "../utils/intercityFare.js";
import {
  LIVE_TRIP_STATUSES,
  cancelIntercityTrip,
  cancelQuote,
  claimTrip,
  listAvailableTrips,
  listDriverTrips,
  reconcileIntercityPayment,
  releaseTrip,
  startTrip,
} from "../utils/intercityTrips.js";
import { assertServiceAvailableAt } from "../utils/serviceZones.js";
import { assertNoUnpaidRide } from "../utils/ridePayments.js";
import { assertNotBookingBlocked } from "../utils/lateCancel.js";
import { assertMomoEnabled } from "../utils/momoAvailability.js";
import { isPaystackConfigured } from "../utils/paystackService.js";
import { makePaymentRef } from "../utils/momo.js";
import { startPaystackCheckout } from "./payment.js";
import { isDuplicateKeyError, readClientRequestId } from "../utils/idempotency.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Unpaid, open and claimed trips one customer may hold at once. */
const MAX_LIVE_TRIPS = 3;

const RIDER_FIELDS = "name phone averageRating totalRatings driverDetails.vehicle";

const validId = (id) => mongoose.isValidObjectId(id);

function readPlace(p, label) {
  const lat = Number(p?.latitude);
  const lng = Number(p?.longitude);
  const address = typeof p?.address === "string" ? p.address.trim() : "";
  if (!address || !Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    throw new BadRequestError(`Complete ${label} details are required`);
  }
  return { address: address.slice(0, 300), latitude: lat, longitude: lng };
}

/** What the customer sees: hides nothing secret, adds what cancelling would cost. */
function customerView(trip, policy) {
  const quote = LIVE_TRIP_STATUSES.includes(trip.status) ? cancelQuote(trip, policy) : null;
  return { ...trip, cancelQuote: quote };
}

async function loadCustomerTrip(id, customerId) {
  if (!validId(id)) throw new NotFoundError("Trip not found");
  const trip = await IntercityTrip.findOne({ _id: id, customer: customerId });
  if (!trip) throw new NotFoundError("Trip not found");
  return trip;
}

/** Open (or reuse) the Paystack checkout for an unpaid trip. */
async function checkoutFor(req, trip) {
  if (trip.paymentStatus === "PENDING" && trip.paymentCheckoutUrl) {
    await reconcileIntercityPayment(trip, req.io);
    const fresh = await IntercityTrip.findById(trip._id).lean();
    if (fresh.paymentStatus === "PAID") return { status: "success", clientReference: fresh.paymentReference };
    return { status: "pending", clientReference: fresh.paymentReference, checkoutUrl: fresh.paymentCheckoutUrl };
  }
  const reference = makePaymentRef("ic", trip._id);
  let checkout;
  try {
    checkout = await startPaystackCheckout(req, {
      amount: trip.fare,
      reference,
      label: `QareGO out-of-town trip ${trip._id}`,
      metadata: { kind: "intercity_trip", tripId: String(trip._id) },
    });
  } catch (err) {
    throw new BadRequestError(err.message || "Could not start the payment. Please try again.");
  }
  await IntercityTrip.updateOne(
    { _id: trip._id },
    { $set: { paymentReference: reference, paymentCheckoutUrl: checkout.authorizationUrl, paymentStatus: "PENDING" } }
  );
  return { status: "pending", clientReference: reference, checkoutUrl: checkout.authorizationUrl };
}

/* ---------------- Customer ---------------- */

/** POST /intercity — book an out-of-town trip and open its checkout. */
export const createIntercityTrip = async (req, res) => {
  const customerId = req.user.id;
  const clientRequestId = readClientRequestId(req.body);
  if (clientRequestId) {
    const replay = await IntercityTrip.findOne({ customer: customerId, clientRequestId });
    if (replay) {
      const payment = replay.status === "AWAITING_PAYMENT" ? await checkoutFor(req, replay) : { status: "success" };
      return res.status(StatusCodes.OK).json({ trip: replay, payment });
    }
  }

  const settings = await getSettings();
  const policy = intercityPolicy(settings);
  if (!policy.enabled) throw new BadRequestError("Out-of-town trips aren't available yet");
  assertMomoEnabled();
  if (!isPaystackConfigured()) throw new BadRequestError("Online payment isn't set up yet, so out-of-town trips can't be booked.");

  const pickup = readPlace(req.body?.pickup, "pickup");
  const drop = readPlace(req.body?.drop, "drop-off");
  const distance = Math.round(calculateDistance(pickup.latitude, pickup.longitude, drop.latitude, drop.longitude) * 1000) / 1000;
  if (distance < policy.minKm) {
    throw new BadRequestError(`Out-of-town trips start at ${policy.minKm} km. Book a normal ride for this trip.`);
  }

  let scheduledFor = null;
  if (req.body?.scheduledFor) {
    const at = new Date(req.body.scheduledFor);
    if (Number.isNaN(at.getTime())) throw new BadRequestError("Choose a valid pickup time");
    const now = Date.now();
    // A few minutes' slack for the time spent on the booking screen.
    if (at.getTime() < now + policy.minHoursAhead * HOUR - 10 * 60_000) {
      throw new BadRequestError(`Scheduled trips must be at least ${policy.minHoursAhead} hours ahead. Choose a later time, or book for now.`);
    }
    if (at.getTime() > now + policy.maxDaysAhead * DAY) {
      throw new BadRequestError(`You can book up to ${policy.maxDaysAhead} days ahead`);
    }
    scheduledFor = at;
  }

  const passengers = Math.min(Math.max(parseInt(req.body?.passengers, 10) || 1, 1), 6);
  const note = typeof req.body?.note === "string" && req.body.note.trim() ? req.body.note.trim().slice(0, 300) : null;

  await assertServiceAvailableAt(pickup.latitude, pickup.longitude, "RIDE");
  await assertNoUnpaidRide(customerId, req.io);
  await assertNotBookingBlocked(customerId);
  const customer = await User.findById(customerId).select("isSuspended");
  if (customer?.isSuspended) throw new BadRequestError("Your account is suspended. Contact support.");

  const live = await IntercityTrip.find({ customer: customerId, status: { $in: ["OPEN", "ACCEPTED", "ON_TRIP"] } })
    .select("scheduledFor status")
    .lean();
  if (live.length >= MAX_LIVE_TRIPS) {
    throw new BadRequestError(`You already have ${live.length} out-of-town trips booked. Finish or cancel one first.`);
  }
  if (!scheduledFor && live.some((t) => !t.scheduledFor || t.status === "ON_TRIP")) {
    throw new BadRequestError("You already have an out-of-town trip under way");
  }
  // Old unpaid checkouts of this customer are replaced by the new booking.
  await IntercityTrip.updateMany(
    { customer: customerId, status: "AWAITING_PAYMENT", paymentStatus: "UNPAID" },
    { $set: { status: "EXPIRED", cancelledAt: new Date(), cancelledBy: "SYSTEM", cancelReason: "Replaced by a new booking" } }
  );

  const fare = calculateIntercityFare(distance, policy);
  const expected = Number(req.body?.expectedFare);
  if (Number.isFinite(expected) && Math.abs(expected - fare) > 0.01) {
    return res.status(StatusCodes.CONFLICT).json({
      msg: `The price for this trip is now GH₵${fare.toFixed(2)}. Please check it and book again.`,
      code: "FARE_CHANGED",
      fare,
    });
  }

  let trip;
  try {
    trip = await IntercityTrip.create({
      customer: customerId,
      pickup,
      drop,
      distance,
      fare,
      scheduledFor,
      passengers,
      note,
      clientRequestId,
    });
  } catch (err) {
    if (clientRequestId && isDuplicateKeyError(err)) {
      const replay = await IntercityTrip.findOne({ customer: customerId, clientRequestId });
      if (replay) return res.status(StatusCodes.OK).json({ trip: replay, payment: await checkoutFor(req, replay) });
    }
    throw err;
  }
  const payment = await checkoutFor(req, trip);
  const fresh = await IntercityTrip.findById(trip._id).lean();
  res.status(StatusCodes.CREATED).json({ trip: customerView(fresh, policy), payment });
};

/** POST /intercity/:id/pay — reopen the checkout of an unpaid trip. */
export const payIntercityTrip = async (req, res) => {
  const trip = await loadCustomerTrip(req.params.id, req.user.id);
  if (trip.paymentStatus === "PAID") {
    return res.status(StatusCodes.OK).json({ payment: { status: "success", clientReference: trip.paymentReference } });
  }
  if (trip.status !== "AWAITING_PAYMENT") throw new BadRequestError("This booking has expired. Please book again.");
  res.status(StatusCodes.OK).json({ payment: await checkoutFor(req, trip) });
};

/** GET /intercity/mine — the customer's out-of-town trips (upcoming first, then recent). */
export const listMyIntercityTrips = async (req, res) => {
  const policy = intercityPolicy(await getSettings());
  const trips = await IntercityTrip.find({ customer: req.user.id, status: { $ne: "EXPIRED" } })
    .sort({ createdAt: -1 })
    .limit(30)
    .populate("rider", RIDER_FIELDS)
    .lean();
  res.status(StatusCodes.OK).json({ trips: trips.map((t) => customerView(t, policy)) });
};

/** GET /intercity/:id — one trip, for its customer or its driver. Checks a pending payment. */
export const getIntercityTrip = async (req, res) => {
  const { id } = req.params;
  if (!validId(id)) throw new NotFoundError("Trip not found");
  let trip = await IntercityTrip.findById(id);
  if (!trip) throw new NotFoundError("Trip not found");
  const isCustomer = String(trip.customer) === String(req.user.id);
  const isDriver = trip.rider && String(trip.rider) === String(req.user.id);
  const canPreview = req.user.role === "rider" && trip.status === "OPEN";
  if (!isCustomer && !isDriver && !canPreview) throw new NotFoundError("Trip not found");

  if (isCustomer && trip.paymentStatus === "PENDING") {
    const since = trip.paymentLastCheckAt ? Date.now() - new Date(trip.paymentLastCheckAt).getTime() : Infinity;
    if (since >= 4000) {
      await IntercityTrip.updateOne({ _id: trip._id }, { $set: { paymentLastCheckAt: new Date() } });
      try {
        await reconcileIntercityPayment(trip, req.io);
      } catch (err) {
        console.warn("[paystack] intercity status check failed:", err.message);
      }
    }
  }
  const policy = intercityPolicy(await getSettings());
  const fresh = await IntercityTrip.findById(id)
    .populate("rider", RIDER_FIELDS)
    .populate("customer", "name phone averageRating totalRatings")
    .lean();
  if (!isCustomer) {
    // Drivers see the customer's phone only once the trip is theirs.
    if (!isDriver && fresh.customer) fresh.customer = { name: fresh.customer.name, averageRating: fresh.customer.averageRating };
    delete fresh.paymentReference;
    delete fresh.paymentCheckoutUrl;
    return res.status(StatusCodes.OK).json({ trip: fresh });
  }
  res.status(StatusCodes.OK).json({ trip: customerView(fresh, policy) });
};

/** POST /intercity/:id/cancel — the customer cancels (late cancels keep a fee for the driver). */
export const cancelMyIntercityTrip = async (req, res) => {
  await loadCustomerTrip(req.params.id, req.user.id);
  const result = await cancelIntercityTrip(req.params.id, {
    by: "CUSTOMER",
    actorId: req.user.id,
    reason: typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : null,
    io: req.io,
  });
  res.status(StatusCodes.OK).json({
    message: result.refund > 0 ? `Trip cancelled. GH₵${result.refund.toFixed(2)} is being refunded to you.` : "Trip cancelled.",
    trip: result.trip,
    fee: result.fee,
    refund: result.refund,
  });
};

/* ---------------- Driver ---------------- */

function assertRider(req) {
  if (req.user.role !== "rider") throw new BadRequestError("Rider access only");
}

/** GET /intercity/rider/trips — open trips to take, and the driver's own. */
export const getRiderIntercityTrips = async (req, res) => {
  assertRider(req);
  const rider = await User.findById(req.user.id).select("role driverDetails").lean();
  const vehicle = String(rider?.driverDetails?.vehicle?.category || "").toLowerCase();
  const optedIn = rider?.driverDetails?.intercityTrips === true;
  const policy = intercityPolicy(await getSettings());
  const [available, mine] = await Promise.all([
    optedIn && vehicle === "comfort" ? listAvailableTrips(req.user.id) : [],
    listDriverTrips(req.user.id),
  ]);
  // Before a trip is taken the driver sees the customer's first name only.
  const shortName = (c) => (c?.name ? { name: String(c.name).split(" ")[0], averageRating: c.averageRating } : null);
  res.status(StatusCodes.OK).json({
    enabled: policy.enabled,
    optedIn,
    isCarDriver: vehicle === "comfort",
    available: available.map((t) => ({ ...t, customer: shortName(t.customer), paymentReference: undefined, paymentCheckoutUrl: undefined })),
    mine: mine.map((t) => ({ ...t, paymentReference: undefined, paymentCheckoutUrl: undefined })),
  });
};

/** PATCH /intercity/rider/opt-in { enabled } — take out-of-town trips or not. */
export const setRiderIntercityOptIn = async (req, res) => {
  assertRider(req);
  const enabled = req.body?.enabled === true;
  const rider = await User.findById(req.user.id).select("driverDetails");
  if (!rider?.driverDetails) throw new BadRequestError("Driver profile not found");
  if (enabled && String(rider.driverDetails.vehicle?.category || "").toLowerCase() !== "comfort") {
    throw new BadRequestError("Out-of-town trips are for car drivers only");
  }
  rider.driverDetails.intercityTrips = enabled;
  rider.markModified("driverDetails");
  await rider.save();
  res.status(StatusCodes.OK).json({ optedIn: enabled });
};

export const claimIntercityTrip = async (req, res) => {
  assertRider(req);
  if (!validId(req.params.id)) throw new NotFoundError("Trip not found");
  const trip = await claimTrip(req.params.id, req.user.id, req.io);
  res.status(StatusCodes.OK).json({ message: "Trip is yours", trip });
};

export const releaseIntercityTrip = async (req, res) => {
  assertRider(req);
  if (!validId(req.params.id)) throw new NotFoundError("Trip not found");
  const trip = await releaseTrip(req.params.id, req.user.id, req.io);
  res.status(StatusCodes.OK).json({ message: "Trip dropped", trip });
};

export const startIntercityTrip = async (req, res) => {
  assertRider(req);
  if (!validId(req.params.id)) throw new NotFoundError("Trip not found");
  const ride = await startTrip(req.params.id, req.user.id, req.io);
  const populated = await ride.populate([
    { path: "customer", select: "name phone averageRating totalRatings" },
    { path: "rider", select: "name phone averageRating totalRatings currentLocation" },
  ]);
  res.status(StatusCodes.OK).json({ message: "Trip started", ride: populated });
};

/* ---------------- Admin ---------------- */

/** GET /admin/intercity?status=&page= */
export const adminListIntercityTrips = async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = 30;
  const query = {};
  const status = String(req.query.status || "");
  if (status === "upcoming") query.status = { $in: ["OPEN", "ACCEPTED", "ON_TRIP"] };
  else if (status === "needs_driver") query.status = "OPEN";
  else if (status === "refunds") query["refund.status"] = { $in: ["requested", "failed"] };
  else if (status) query.status = status;
  else query.status = { $ne: "EXPIRED" };

  const [trips, total] = await Promise.all([
    IntercityTrip.find(query)
      .sort(status === "upcoming" || status === "needs_driver" ? { scheduledFor: 1, createdAt: 1 } : { createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("customer", "name phone")
      .populate("rider", "name phone driverDetails.vehicle")
      .lean(),
    IntercityTrip.countDocuments(query),
  ]);
  const counts = {
    needsDriver: await IntercityTrip.countDocuments({ status: "OPEN" }),
    upcoming: await IntercityTrip.countDocuments({ status: { $in: ["OPEN", "ACCEPTED", "ON_TRIP"] } }),
    refundIssues: await IntercityTrip.countDocuments({ "refund.status": "failed" }),
  };
  res.status(StatusCodes.OK).json({ trips, total, page, pages: Math.ceil(total / limit), counts });
};

/** POST /admin/intercity/:id/cancel — cancel with a full refund. */
export const adminCancelIntercityTrip = async (req, res) => {
  if (!validId(req.params.id)) throw new NotFoundError("Trip not found");
  const reason = typeof req.body?.reason === "string" && req.body.reason.trim() ? req.body.reason.trim().slice(0, 200) : "Cancelled by QareGO";
  const result = await cancelIntercityTrip(req.params.id, { by: "ADMIN", reason, io: req.app.get("io") });
  res.status(StatusCodes.OK).json({ message: "Trip cancelled and refunded", trip: result.trip, refund: result.refund });
};
