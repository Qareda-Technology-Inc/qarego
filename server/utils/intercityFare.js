// Out-of-town (intercity) car trips: the settings and the money rules.
// The fare and cancellation-fee rules are copied in client/src/utils/intercityFare.ts and both are
// tested against server/test/fixtures/money-cases.json. Change them together.

export const DEFAULT_INTERCITY = {
  /** Off until an admin turns it on in Settings. */
  enabled: false,
  /** A car trip at least this long (straight-line km) is an out-of-town trip. */
  minKm: 40,
  baseFare: 50,
  perKmRate: 6,
  /** Extra on the distance part for the driver's drive back (0.3 = +30%). */
  returnShare: 0.3,
  minimumFare: 300,
  /** Cancelling more than this many hours before pickup is free (and any time before a driver accepts). */
  cancelFreeHours: 2,
  /** Share of the fare kept when cancelling later; it goes to the driver. */
  cancelFeeRate: 0.1,
  /** Scheduled trips: earliest and latest pickup the customer can choose. */
  minHoursAhead: 2,
  maxDaysAhead: 14,
  /** Tell the team when a scheduled trip still has no driver this many hours before pickup. */
  noDriverAlertHours: 3,
};

const round2 = (n) => Math.round(Number(n) * 100) / 100;

const num = (value, fallback, { min = 0, max = Infinity } = {}) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
};

/** The intercity settings with defaults filled in (settings.intercity may be missing or partial). */
export function intercityPolicy(settings) {
  const raw = settings?.intercity && typeof settings.intercity === "object" ? settings.intercity : {};
  const d = DEFAULT_INTERCITY;
  return {
    enabled: raw.enabled === true,
    minKm: num(raw.minKm, d.minKm, { min: 1, max: 1000 }),
    baseFare: num(raw.baseFare, d.baseFare),
    perKmRate: num(raw.perKmRate, d.perKmRate),
    returnShare: num(raw.returnShare, d.returnShare, { max: 1 }),
    minimumFare: num(raw.minimumFare, d.minimumFare),
    cancelFreeHours: num(raw.cancelFreeHours, d.cancelFreeHours, { max: 72 }),
    cancelFeeRate: num(raw.cancelFeeRate, d.cancelFeeRate, { max: 1 }),
    minHoursAhead: num(raw.minHoursAhead, d.minHoursAhead, { min: 0.5, max: 72 }),
    maxDaysAhead: num(raw.maxDaysAhead, d.maxDaysAhead, { min: 1, max: 60 }),
    noDriverAlertHours: num(raw.noDriverAlertHours, d.noDriverAlertHours, { min: 0.5, max: 48 }),
  };
}

/** Clean an admin's intercity settings input; returns null when nothing usable was sent. */
export function normalizeIntercityInput(input, current) {
  if (!input || typeof input !== "object") return null;
  const merged = { ...intercityPolicy({ intercity: current }), ...input };
  const next = intercityPolicy({ intercity: merged });
  next.enabled = input.enabled === undefined ? intercityPolicy({ intercity: current }).enabled : input.enabled === true;
  return next;
}

/**
 * Fare for an out-of-town trip: base + km × rate × (1 + return share), never below the minimum.
 * Rounded to the pesewa.
 */
export function calculateIntercityFare(distanceKm, policy) {
  const p = policy || DEFAULT_INTERCITY;
  const km = Math.max(Number(distanceKm) || 0, 0);
  const distancePart = km * p.perKmRate;
  const returnPart = distancePart * p.returnShare;
  const total = Math.max(p.baseFare + distancePart + returnPart, p.minimumFare);
  return round2(total);
}

/** What a late cancellation keeps (paid to the driver) and gives back. */
export function intercityCancelSplit(fare, feeRate) {
  const total = round2(fare);
  const fee = Math.min(round2(total * (Number(feeRate) || 0)), total);
  return { fee, refund: round2(total - fee) };
}

/** Whether a trip of this length counts as out of town. */
export function isIntercityDistance(distanceKm, policy) {
  return Number(distanceKm) >= (policy || DEFAULT_INTERCITY).minKm;
}

