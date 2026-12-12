import {
  MAX_STORE_DELIVERY_KM,
  deliverableFirst,
  isTooFarToDeliver,
  storeDeliveryFee,
  tooFarMessage,
} from "../deliveryRange";

// Tarkwa store, a customer 2 km away, and Apple's reviewer in Milpitas, California.
const store = { latitude: 5.3, longitude: -1.99 };
const near = { latitude: 5.318, longitude: -1.99 };
const california = { latitude: 37.43, longitude: -121.9 };
const rates = { motorcycle: { baseFare: 8, perKmRate: 4, minimumFare: 20 } };

describe("store delivery range", () => {
  it("keeps the server's 25 km limit", () => {
    expect(MAX_STORE_DELIVERY_KM).toBe(25);
    expect(isTooFarToDeliver(25)).toBe(false);
    expect(isTooFarToDeliver(25.01)).toBe(true);
    expect(isTooFarToDeliver(null)).toBe(false);
  });

  it("gives a normal fee nearby", () => {
    const fee = storeDeliveryFee(store, near, rates);
    expect(typeof fee).toBe("number");
    expect(fee as number).toBeGreaterThan(8);
    expect(fee as number).toBeLessThan(20);
  });

  it("gives no fee (null) when too far, instead of thousands of cedis", () => {
    expect(storeDeliveryFee(store, california, rates)).toBeNull();
  });

  it("is unknown (undefined) without an address", () => {
    expect(storeDeliveryFee(store, null, rates)).toBeUndefined();
    expect(storeDeliveryFee({}, near, rates)).toBeUndefined();
  });

  it("lists stores that can deliver first, keeping their order", () => {
    const far1 = { id: "far1", latitude: 6.69, longitude: -1.62 }; // Kumasi
    const a = { id: "a", ...store };
    const b = { id: "b", latitude: 5.31, longitude: -1.98 };
    const out = deliverableFirst([far1, a, b], near).map((s) => s.id);
    expect(out).toEqual(["a", "b", "far1"]);
    expect(deliverableFirst([far1, a], null).map((s) => s.id)).toEqual(["far1", "a"]);
  });

  it("explains the distance", () => {
    expect(tooFarMessage(12603.4)).toContain("12,603 km");
  });
});
