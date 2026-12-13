import test from "node:test";
import assert from "node:assert/strict";
import { summarizeOrders, payoutOf, storeEarnings } from "../controllers/merchant/statements.js";

const momo = (leg, extra = {}) => ({
  paymentMethod: "MOBILE_MONEY",
  fulfillmentType: "DELIVERY",
  subtotal: 100,
  restaurantCommission: 15,
  restaurantNet: 85,
  total: 125,
  settlementDetails: leg ? { restaurant: { status: leg } } : null,
  ...extra,
});

test("statement: how each order reached the store", () => {
  assert.deepEqual(payoutOf(momo("sent")), { method: "momo", status: "paid" });
  assert.deepEqual(payoutOf(momo("pending")), { method: "momo", status: "on_the_way" });
  assert.deepEqual(payoutOf(momo("failed")), { method: "momo", status: "failed" });
  assert.deepEqual(payoutOf(momo(null)), { method: "momo", status: "waiting" });
  assert.deepEqual(payoutOf(momo(null, { settlementStatus: "settled" })), { method: "momo", status: "paid" });
  assert.deepEqual(payoutOf({ paymentMethod: "CASH", fulfillmentType: "DELIVERY" }).method, "courier");
  assert.deepEqual(payoutOf({ paymentMethod: "CASH", fulfillmentType: "PICKUP" }).method, "counter");
});

test("statement: earnings, and declined laundry earns nothing", () => {
  assert.equal(storeEarnings({ subtotal: 50, restaurantCommission: 7.5, restaurantNet: 42.5 }), 42.5);
  assert.equal(storeEarnings({ subtotal: 50, restaurantCommission: 7.5 }), 42.5);
  assert.equal(storeEarnings({ subtotal: 50, restaurantNet: 42.5, laundry: { priceStatus: "declined" } }), 0);
});

test("statement: totals by how the store was paid", () => {
  const s = summarizeOrders([
    momo("sent"),
    momo("pending"),
    momo("failed"),
    { paymentMethod: "CASH", fulfillmentType: "DELIVERY", subtotal: 40, restaurantCommission: 6, restaurantNet: 34, total: 60 },
    // Pickup, cash: the customer pays the store 42 (food 40 + service fee 2, no delivery). QareGO's
    // share is total − store earnings = 8 (commission 6 + service fee 2) and goes on the balance.
    { paymentMethod: "CASH", fulfillmentType: "PICKUP", subtotal: 40, restaurantCommission: 6, restaurantNet: 34, total: 42 },
    { paymentMethod: "CASH", fulfillmentType: "DELIVERY", subtotal: 30, restaurantCommission: 4.5, restaurantNet: 25.5, total: 45, commissionFree: false, laundry: { priceStatus: "declined" } },
  ]);
  assert.equal(s.orders, 6);
  assert.equal(s.sales, 410);
  assert.equal(s.commission, 57);
  assert.equal(s.earnings, 323);
  assert.deepEqual(s.momo, { orders: 3, earnings: 255, paid: 85, onTheWay: 85, waiting: 0, failed: 85 });
  assert.deepEqual(s.courier, { orders: 2, earnings: 34 });
  assert.deepEqual(s.counter, { orders: 1, collected: 42, qaregoShare: 8, earnings: 34 });
});
