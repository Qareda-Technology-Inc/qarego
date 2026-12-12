// Out-of-town (intercity) car trips: the fare and cancellation rules.
// Copy of server/utils/intercityFare.js. Both are tested against
// server/test/fixtures/money-cases.json; change them together.

export type IntercityPolicy = {
  enabled: boolean;
  /** A car trip at least this long (straight-line km) is an out-of-town trip. */
  minKm: number;
  baseFare: number;
  perKmRate: number;
  /** Extra on the distance part for the driver's drive back (0.3 = +30%). */
  returnShare: number;
  minimumFare: number;
  cancelFreeHours: number;
  cancelFeeRate: number;
  minHoursAhead: number;
  maxDaysAhead: number;
  noDriverAlertHours: number;
};

const round2 = (n: number) => Math.round(Number(n) * 100) / 100;

/** base + km × rate × (1 + return share), never below the minimum. Rounded to the pesewa. */
export function calculateIntercityFare(distanceKm: number, policy: IntercityPolicy): number {
  const km = Math.max(Number(distanceKm) || 0, 0);
  const distancePart = km * policy.perKmRate;
  const returnPart = distancePart * policy.returnShare;
  return round2(Math.max(policy.baseFare + distancePart + returnPart, policy.minimumFare));
}

/** What a late cancellation keeps (paid to the driver) and gives back. */
export function intercityCancelSplit(fare: number, feeRate: number): { fee: number; refund: number } {
  const total = round2(fare);
  const fee = Math.min(round2(total * (Number(feeRate) || 0)), total);
  return { fee, refund: round2(total - fee) };
}

export function isIntercityDistance(distanceKm: number, policy: IntercityPolicy | null | undefined): boolean {
  return !!policy?.enabled && Number(distanceKm) >= policy.minKm;
}
