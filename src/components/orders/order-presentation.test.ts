import assert from "node:assert/strict";
import {
  persistentUnfulfilledBadge, isUnfulfilledOrderStatus,
  customerDeliveryLocation, isConfirmedOrderActivity,
} from "./order-presentation";

const statuses = ["Confirmed", "Picking", "Partially Fulfilled", "Packed", "Dispatched"];
for (const status of statuses) {
  assert.equal(isUnfulfilledOrderStatus(status), true, status + " must remain outstanding");
}
for (const status of ["Draft", "Delivered", "Closed", "Cancelled"]) {
  assert.equal(isUnfulfilledOrderStatus(status), false, status + " must not count as outstanding");
}
assert.equal(persistentUnfulfilledBadge([]), 0);
assert.equal(persistentUnfulfilledBadge([{ status: "Confirmed" }, { status: "Delivered" }]), 1);
assert.equal(persistentUnfulfilledBadge(Array.from({ length: 99 }, () => ({ status: "Confirmed" }))), 99);
assert.equal(persistentUnfulfilledBadge(Array.from({ length: 100 }, () => ({ status: "Confirmed" }))), null, "A capped order window must not pretend to be an exact total");
assert.equal(persistentUnfulfilledBadge(Array.from({ length: 100 }, () => ({ status: "Delivered" }))), null, "A capped window could conceal active orders");

assert.equal(customerDeliveryLocation({ delivery_zone: "Ruiru", county: "Kiambu" }), "Ruiru, Kiambu");
assert.equal(customerDeliveryLocation({ delivery_zone: "  Westlands  ", county: " Nairobi " }), "Westlands, Nairobi");
assert.equal(customerDeliveryLocation({ delivery_zone: "", county: "Nairobi" }), null);
assert.equal(customerDeliveryLocation(null), null);
assert.equal(isConfirmedOrderActivity("Confirmed"), true);
assert.equal(isConfirmedOrderActivity("Delivered"), false);
assert.equal(isConfirmedOrderActivity("Draft"), false);
console.log("Phase 3 Order UI presentation: 20+ checks passed.");
