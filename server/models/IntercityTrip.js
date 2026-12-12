import mongoose from "mongoose";

const { Schema } = mongoose;

const place = {
  address: { type: String, required: true },
  latitude: { type: Number, required: true },
  longitude: { type: Number, required: true },
};

/**
 * An out-of-town car trip (utils/intercityTrips.js). The customer pays upfront; drivers who opted
 * in to out-of-town trips take it. A "now" trip goes out to drivers as soon as it's paid; a
 * scheduled one waits in the drivers' Upcoming trips list until one claims it. The live trip runs
 * as a normal Ride (`ride`), created when it goes out (now) or when the driver starts it (scheduled).
 *
 * Status: AWAITING_PAYMENT → OPEN (paid, no driver) → ACCEPTED (driver claimed) → ON_TRIP → COMPLETED,
 * or CANCELLED / EXPIRED (never paid).
 */
const intercityTripSchema = new Schema(
  {
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    rider: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    vehicle: { type: String, default: "comfort" },
    pickup: place,
    drop: place,
    /** Straight-line km (the fare is per straight-line km). */
    distance: { type: Number, required: true },
    fare: { type: Number, required: true },
    /** null = pick up now. */
    scheduledFor: { type: Date, default: null, index: true },
    passengers: { type: Number, default: 1, min: 1, max: 6 },
    note: { type: String, default: null },
    status: {
      type: String,
      enum: ["AWAITING_PAYMENT", "OPEN", "ACCEPTED", "ON_TRIP", "COMPLETED", "CANCELLED", "EXPIRED"],
      default: "AWAITING_PAYMENT",
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ["UNPAID", "PENDING", "PAID", "REFUNDED", "PARTLY_REFUNDED"],
      default: "UNPAID",
    },
    paymentReference: { type: String, default: null, index: true },
    paymentCheckoutUrl: { type: String, default: null },
    paymentLastCheckAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    /** The live trip, once it goes out to drivers or the driver starts it. */
    ride: { type: Schema.Types.ObjectId, ref: "Ride", default: null },
    acceptedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: String, enum: ["CUSTOMER", "RIDER", "ADMIN", "SYSTEM", null], default: null },
    cancelReason: { type: String, default: null },
    /** Kept from the customer on a late cancellation and paid to the driver. */
    cancelFee: { type: Number, default: 0 },
    refund: {
      status: { type: String, enum: ["requested", "processed", "failed", null], default: null },
      amount: { type: Number, default: 0 },
      requestedAt: { type: Date, default: null },
      providerId: { type: String, default: null },
      error: { type: String, default: null },
    },
    /** Drivers who dropped this trip (they aren't offered it again). */
    releasedBy: [{ type: Schema.Types.ObjectId, ref: "User" }],
    noDriverAlertAt: { type: Date, default: null },
    noShowAlertAt: { type: Date, default: null },
    riderDayReminderAt: { type: Date, default: null },
    riderHourReminderAt: { type: Date, default: null },
    customerReminderAt: { type: Date, default: null },
    clientRequestId: { type: String, default: null },
  },
  { timestamps: true }
);

intercityTripSchema.index(
  { customer: 1, clientRequestId: 1 },
  { unique: true, partialFilterExpression: { clientRequestId: { $type: "string" } } }
);

export default mongoose.model("IntercityTrip", intercityTripSchema);
