import { calculateDistance, calculateFoodDeliveryFee, type FareRateStructure } from "@/utils/mapUtils";

/**
 * Store delivery range. Keep in step with MIN_FOOD_DELIVERY_KM / MAX_FOOD_DELIVERY_KM in
 * server/utils/deliveryFare.js: the server refuses an order outside it, so the app must not
 * show a fee for it either.
 */
export const MIN_STORE_DELIVERY_KM = 0.1;
export const MAX_STORE_DELIVERY_KM = 25;

export const TOO_FAR_SHORT = "Too far";

type Point = { latitude?: number | null; longitude?: number | null } | null | undefined;

function coords(p: Point): { lat: number; lon: number } | null {
  if (p?.latitude == null || p?.longitude == null) return null;
  const lat = Number(p.latitude);
  const lon = Number(p.longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/** Straight-line km from store to the delivery point, or null when either is unknown. */
export function storeDistanceKm(store: Point, delivery: Point): number | null {
  const a = coords(store);
  const b = coords(delivery);
  if (!a || !b) return null;
  return calculateDistance(a.lat, a.lon, b.lat, b.lon);
}

export function isTooFarToDeliver(km: number | null | undefined): boolean {
  return km != null && Number.isFinite(km) && km > MAX_STORE_DELIVERY_KM;
}

/**
 * Estimated delivery fee for a store card.
 * number = the fee; null = too far to deliver; undefined = not known yet (no address).
 */
export function storeDeliveryFee(
  store: Point,
  delivery: Point,
  rates?: FareRateStructure | null
): number | null | undefined {
  const km = storeDistanceKm(store, delivery);
  if (km == null) return undefined;
  if (isTooFarToDeliver(km)) return null;
  return calculateFoodDeliveryFee(km, rates);
}

/** Stores that can deliver first; order inside each group is kept. */
export function deliverableFirst<T extends Point>(stores: T[], delivery: Point): T[] {
  if (!coords(delivery)) return stores;
  const near: T[] = [];
  const far: T[] = [];
  for (const s of stores) (isTooFarToDeliver(storeDistanceKm(s, delivery)) ? far : near).push(s);
  return far.length ? [...near, ...far] : stores;
}

/** Sentence for the store page and cart. */
export function tooFarMessage(km: number): string {
  return `This store doesn't deliver to your address. It is ${Math.round(km).toLocaleString()} km away, and delivery is only available within ${MAX_STORE_DELIVERY_KM} km.`;
}
