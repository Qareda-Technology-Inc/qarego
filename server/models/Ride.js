import mongoose from 'mongoose';

import { clientRequestIdIndex } from "../utils/idempotency.js";
const { Schema } = mongoose;

/** Ride types: motorcycle, pragya (tricycle), comfort (car). Service: RIDE, DELIVERY (parcel), FOOD. */
const rideSchema = new Schema(
  {
    serviceType: {
      type: String,
      enum: ["RIDE", "DELIVERY", "FOOD"],
      default: "RIDE",
    },
    vehicle: {
      type: String,
      enum: ["motorcycle", "pragya", "comfort", "bike", "auto", "cabEconomy", "cabPremium"],
      required: true,
    },
    distance: {
      type: Number,
      required: true,
    },
    pickup: {
      address: { type: String, required: true },
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    drop: {
      address: { type: String, required: true },
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    // Delivery-only: recipient and parcel info (optional for RIDE)
    parcelMode: {
      type: String,
      enum: ["SEND", "RECEIVE"],
      default: "SEND",
    },
    recipientName: { type: String, default: null },
    recipientPhone: { type: String, default: null },
    deliveryNote: { type: String, default: null },
    parcelDescription: { type: String, default: null },
    parcelPhotoUrl: { type: String, default: null },
    /** Parcel size the customer picked: DOCUMENT | SMALL | MEDIUM | LARGE (tricycle). */
    parcelSize: { type: String, default: null },
    /** What's inside: CLOTHES | ELECTRONICS | FOOD | DOCUMENTS | OTHER. */
    parcelCategory: { type: String, default: null },
    fragile: { type: Boolean, default: false },
    /** Sender asked us to text the receiver the delivery code once a rider accepts. */
    notifyRecipient: { type: Boolean, default: false },
    recipientSmsSentAt: { type: Date, default: null },
    /** QareGO's team was told no rider had taken this job (utils/noRiderAlerts.js). */
    noRiderAlertSentAt: { type: Date, default: null },
    /** App-generated id for this booking attempt; makes retries duplicate-safe. */
    clientRequestId: { type: String, default: null },
    /** Out-of-town car trip (models/IntercityTrip.js): paid upfront, offered only to opted-in car drivers. */
    tripType: { type: String, enum: ["CITY", "INTERCITY"], default: "CITY" },
    intercityTrip: { type: Schema.Types.ObjectId, ref: "IntercityTrip", default: null },
    /** Parcel only: recipient handoff code (pickup uses `otp`). Secret: see RIDE_CODE_FIELDS. */
    deliveryOtp: { type: String, default: null, select: false },
    foodOrder: { type: Schema.Types.ObjectId, ref: "FoodOrder", default: null },
    restaurantName: { type: String, default: null },
    /** FOOD courier rides: store module vertical for rider/customer copy */
    /** Cooking gas legs: COLLECT = customer's empty to station (REFILL), RETURN = filled back to customer,
     *  DELIVER = full cylinder to customer (EXCHANGE). */
    gasLeg: { type: String, enum: ["COLLECT", "RETURN", "DELIVER", null], default: null },
    /** QareGO's own refill: the rider fills the cylinder at any filling place, not a partner station. */
    gasFillAnywhere: { type: Boolean, default: false },
    storeVertical: {
      type: String,
      enum: ["FOOD", "GROCERY", "PHARMACY", "GAS", "LAUNDRY"],
      default: null,
    },
    foodOrderSummary: { type: String, default: null },
    /**
     * FOOD cash orders only: how the customer's cash is split, shown to the rider.
     * Rider collects `collectFromCustomer`, pays the store `payStore` at pickup, keeps
     * `riderKeeps`; `platformShare` is debited from the rider's balance on delivery.
     */
    cashCollection: {
      type: {
        collectFromCustomer: Number,
        payStore: Number,
        riderKeeps: Number,
        platformShare: Number,
      },
      default: null,
      _id: false,
    },
    fare: {
      type: Number,
      required: true,
    },
    paymentMethod: {
      type: String,
      enum: ["CASH", "MOBILE_MONEY"],
      default: "CASH",
    },
    /** Customer payment lifecycle (mobile money is collected after completion). */
    paymentStatus: {
      type: String,
      // WAIVED: the customer never paid and an admin wrote the trip off (QareGO paid the rider).
      enum: ["NOT_REQUIRED", "UNPAID", "PENDING", "PAID", "FAILED", "REFUNDED", "WAIVED"],
      default: "NOT_REQUIRED",
    },
    /** A MoMo trip the customer paid in cash instead: confirmed by the rider or an admin. */
    paidInCashAt: { type: Date, default: null },
    cashConfirmedBy: { type: String, enum: ["RIDER", "ADMIN", null], default: null },
    waivedAt: { type: Date, default: null },
    /** A MoMo payment that arrived after the trip was already paid in cash: refunded. */
    latePaymentAt: { type: Date, default: null },
    refund: {
      status: { type: String, enum: ["requested", "processed", "failed", null], default: null },
      requestedAt: { type: Date, default: null },
      providerId: { type: String, default: null },
      error: { type: String, default: null },
    },
    paymentReference: { type: String, default: null, index: true },
    paymentLastCheckAt: { type: Date, default: null },
    /** Paystack hosted checkout for this ride's MoMo/card payment (reused while unpaid). */
    paymentCheckoutUrl: { type: String, default: null },
    customer: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    rider: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    status: {
      type: String,
      enum: ["SEARCHING_FOR_RIDER", "START", "ARRIVED", "IN_PROGRESS", "COMPLETED"],
      default: "SEARCHING_FOR_RIDER",
    },
    /** Secret: see RIDE_CODE_FIELDS. */
    otp: {
      type: String,
      default: null,
      select: false,
    },
    customerRating: {
      type: Number,
      min: 1,
      max: 5,
      default: null,
    },
    riderRating: {
      type: Number,
      min: 1,
      max: 5,
      default: null,
    },
    customerReview: {
      type: String,
      default: null,
    },
    riderReview: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

rideSchema.index(...clientRequestIdIndex);

/**
 * The customer's pickup/delivery codes prove the rider met the customer, so they must never
 * reach riders (or anyone but the customer). They are not loaded unless a query asks with
 * `.select(RIDE_CODE_FIELDS)`, and are stripped whenever a document is serialized; the
 * customer's own reads add them back explicitly (see ride controller).
 */
export const RIDE_CODE_FIELDS = "+otp +deliveryOtp";
const stripCodes = (_doc, ret) => {
  delete ret.otp;
  delete ret.deliveryOtp;
  return ret;
};
rideSchema.set("toJSON", { transform: stripCodes });
rideSchema.set("toObject", { transform: stripCodes });

const Ride = mongoose.model("Ride", rideSchema);
export default Ride;
