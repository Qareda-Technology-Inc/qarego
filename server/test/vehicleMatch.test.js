import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canRiderReceiveOffer,
  getEligibilityRejectReason,
  riderVehicleMatchesRide,
} from "../utils/riderServiceEligibility.js";

const rider = (category, extra = {}) => ({
  role: "rider",
  driverDetails: { status: "active", vehicle: { category }, ...extra },
});
const ride = (serviceType, vehicle, extra = {}) => ({ serviceType, vehicle, ...extra });

test("passenger rides go only to the vehicle the customer booked", () => {
  for (const booked of ["motorcycle", "pragya", "comfort"]) {
    for (const own of ["motorcycle", "pragya", "comfort"]) {
      assert.equal(
        canRiderReceiveOffer(rider(own), ride("RIDE", booked)),
        own === booked,
        `${booked} ride → ${own} rider`
      );
    }
  }
  assert.equal(
    getEligibilityRejectReason(rider("motorcycle"), ride("RIDE", "comfort")),
    "The customer booked a car; your vehicle is a motorbike"
  );
  assert.equal(getEligibilityRejectReason(rider("comfort"), ride("RIDE", "comfort")), null);
});

test("old ride vehicle names map to rider categories", () => {
  assert.equal(riderVehicleMatchesRide(rider("motorcycle"), ride("RIDE", "bike")), true);
  assert.equal(riderVehicleMatchesRide(rider("pragya"), ride("RIDE", "auto")), true);
  assert.equal(riderVehicleMatchesRide(rider("comfort"), ride("RIDE", "cabPremium")), true);
  assert.equal(riderVehicleMatchesRide(rider("motorcycle"), ride("RIDE", "cabEconomy")), false);
});

test("large parcels need a pragya; small parcels go to any parcel vehicle", () => {
  assert.equal(canRiderReceiveOffer(rider("pragya"), ride("DELIVERY", "pragya")), true);
  assert.equal(canRiderReceiveOffer(rider("motorcycle"), ride("DELIVERY", "pragya")), false);
  assert.equal(canRiderReceiveOffer(rider("comfort"), ride("DELIVERY", "pragya")), false);
  for (const own of ["motorcycle", "pragya", "comfort"]) {
    assert.equal(canRiderReceiveOffer(rider(own), ride("DELIVERY", "motorcycle")), true, own);
  }
  assert.equal(
    getEligibilityRejectReason(rider("motorcycle"), ride("DELIVERY", "pragya")),
    "This parcel needs a pragya; your vehicle is a motorbike"
  );
});

test("food offers still follow the vehicle policy, not the ride's vehicle", () => {
  const food = ride("FOOD", "motorcycle");
  assert.equal(canRiderReceiveOffer(rider("motorcycle"), food), true);
  assert.equal(canRiderReceiveOffer(rider("pragya"), food), false);
  const settings = { vehicleCapabilityPolicy: { pragyaFoodEnabled: true } };
  assert.equal(canRiderReceiveOffer(rider("pragya"), food, settings), true);
});

test("out-of-town trips still need an opted-in car driver", () => {
  const trip = ride("RIDE", "comfort", { tripType: "INTERCITY" });
  assert.equal(canRiderReceiveOffer(rider("comfort"), trip), false);
  assert.equal(canRiderReceiveOffer(rider("comfort", { intercityTrips: true }), trip), true);
  assert.equal(canRiderReceiveOffer(rider("motorcycle", { intercityTrips: true }), trip), false);
});
