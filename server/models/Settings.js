import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * Global settings (admin-editable). Single document for platform config.
 * commission_rate: e.g. 0.15 = 15%. Driver keeps (1 - commission_rate) * fare.
 * debt_limit: negative balance threshold (e.g. -100). If driver_balance < debt_limit, suspend (SUSPENDED_DEBT).
 */
const settingsSchema = new Schema(
  {
    key: {
      type: String,
      default: 'global',
      unique: true,
    },
    commissionRate: {
      type: Number,
      default: 0.15,
      min: 0,
      max: 1,
    },
    /** Optional per-service commission override: { RIDE, DELIVERY, FOOD } */
    commissionByService: {
      type: Schema.Types.Mixed,
      default: null,
    },
    debtLimit: {
      type: Number,
      default: -100,
      // Negative number: e.g. -100 means driver blocked when balance < -100 (owes more than 100)
    },
    /** Minimum rider wallet cash-out amount (GHS). */
    minCashoutAmount: {
      type: Number,
      default: 1,
      min: 0,
    },
    /** Per-vehicle fare: { motorcycle: { baseFare, perKmRate, minimumFare }, pragya, comfort } */
    fareRates: {
      type: Schema.Types.Mixed,
      default: null,
    },
    /** Food checkout platform service fee: subtotal * rate, clamped by min/max */
    foodServiceFeeRate: {
      type: Number,
      default: 0.08,
      min: 0,
      max: 1,
    },
    foodServiceFeeMin: {
      type: Number,
      default: 2,
      min: 0,
    },
    foodServiceFeeMax: {
      type: Number,
      default: 12,
      min: 0,
    },
    /**
     * Most a store may owe QareGO (cash pickup commission, cancellation charges) before it stops
     * getting new orders. 0 = no limit.
     */
    storeDebtLimit: {
      type: Number,
      default: 0,
      min: 0,
    },
    /**
     * A customer cancels a ride or parcel after the rider has arrived (or during the trip):
     * QareGO pays the rider this fee (0 = off). The customer isn't charged.
     */
    lateCancelFee: { type: Number, default: 0, min: 0 },
    /**
     * Customers who keep cancelling late: after lateCancelLimit late cancels within
     * lateCancelWindowDays, no ride or parcel bookings for lateCancelBlockDays. Limit 0 = off.
     */
    lateCancelLimit: { type: Number, default: 0, min: 0 },
    lateCancelWindowDays: { type: Number, default: 30, min: 1 },
    lateCancelBlockDays: { type: Number, default: 3, min: 1 },
    /** Out-of-town car trips: on/off, pricing, booking window, cancellation (utils/intercityFare.js). */
    intercity: { type: Schema.Types.Mixed, default: null },
    /** Days without commission a new store gets when it goes live (0 = no free period). */
    storeFreePeriodDays: {
      type: Number,
      default: 0,
      min: 0,
      max: 365,
    },
    /**
     * Days before a store's free period ends that its owner gets an SMS/push reminder (and the
     * portal shows a notice). 0 = no reminder. See utils/freePeriodReminders.js.
     */
    storeFreePeriodReminderDays: {
      type: Number,
      default: 5,
      min: 0,
      max: 30,
    },
    /** Rider commission on food delivery fee (0 = rider keeps full delivery fee). */
    foodDeliveryCommissionRate: {
      type: Number,
      default: 0,
      min: 0,
      max: 1,
    },
    /** URL path or absolute URL for merchant kitchen new-order alert (looped mp3) */
    kitchenAlertSoundUrl: {
      type: String,
      default: '/sounds/new-order.mp3',
    },
    /** Rider app: loops while ride/food offers are waiting for acceptance */
    riderAlertSoundUrl: {
      type: String,
      default: '/sounds/rider.mp3',
    },
    /** Admin: allow pragya/comfort to receive food courier offers */
    vehicleCapabilityPolicy: {
      type: Schema.Types.Mixed,
      default: () => ({ pragyaFoodEnabled: false, comfortFoodEnabled: false }),
    },
    /** Per-service maintenance: { RIDE, DELIVERY, FOOD } — true = offers paused */
    serviceMaintenance: {
      type: Schema.Types.Mixed,
      default: () => ({}),
    },
    /** Dispatch score tuning: fareWeight, pickupPenaltyPerKm, etc. */
    dispatchRankingWeights: {
      type: Schema.Types.Mixed,
      default: null,
    },
    /** Per-service strike rules: strikesBeforePause, pauseDurationHours, etc. */
    reliabilityPolicy: {
      type: Schema.Types.Mixed,
      default: () => ({
        strikesBeforePause: 5,
        pauseDurationHours: 24,
        strikeDecayOnCompletion: 1,
      }),
    },
    /** Admin-editable FCM templates: { [templateKey]: { title, body, enabled } } */
    pushNotificationTemplates: {
      type: Schema.Types.Mixed,
      default: () => ({}),
    },
    /**
     * Default customer menu layout per category name (row = horizontal scroll, column = grid).
     * [{ name: "Drinks", displayLayout: "row" }, ...]
     */
    menuCategoryLayouts: {
      type: Schema.Types.Mixed,
      default: () => [
        { name: "Drinks", displayLayout: "row" },
        { name: "Sides", displayLayout: "row" },
        { name: "Mains", displayLayout: "column" },
      ],
    },
    /**
     * Customer food/grocery/pharmacy home promos — admin uploads images.
     * [{ imageUrl, vertical?: FOOD|GROCERY|PHARMACY|ALL, enabled, sortOrder }]
     */
    /**
     * Cooking gas (LPG). Owner sets sizes and prices here; stations don't.
     * { enabled, momoEnabled, stationCommissionRate, delivery, amountRefill: { enabled, minAmount },
     *   cylinders: [{ sizeKg, label, refillPrice, exchangePrice, active }] }
     */
    gas: {
      type: Schema.Types.Mixed,
      default: null,
    },
    /**
     * Orders a store hasn't accepted: remind the store, then text QareGO's team.
     * { storeReminderMinutes, teamAlertMinutes, phones: ["+233…"] } (see utils/orderWaitAlerts.js)
     */
    orderAlerts: {
      type: Schema.Types.Mixed,
      default: null,
    },
    /**
     * Update prompts in the app: { android|ios: { latestBuild, minBuild, storeUrl }, message }
     * (see utils/appVersions.js).
     */
    appVersions: {
      type: Schema.Types.Mixed,
      default: null,
    },
    foodPromoBanners: {
      type: Schema.Types.Mixed,
      default: () => [],
    },
    /** One-time data fixes already applied at startup (see utils/serviceZones.js). */
    appliedMigrations: {
      type: [String],
      default: () => [],
    },
  },
  { timestamps: true }
);

const Settings = mongoose.model('Settings', settingsSchema);
export default Settings;
