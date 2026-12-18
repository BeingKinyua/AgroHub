import assert from "node:assert/strict";
import {
  inventoryControlSchema, inventoryControlFailure,
  inventoryPermission, toInventoryControlPayload,
} from "../contract";
let count = 0;
function valid(input: unknown) {
  const result = inventoryControlSchema.safeParse(input);
  assert(result.success, JSON.stringify(result.error?.issues ?? []));
  count++; return result.data;
}
function invalid(input: unknown) {
  assert.equal(inventoryControlSchema.safeParse(input).success, false);
  count++;
}
const common = { batchId: "SB-001", reason: "Verified physical inventory count", idempotencyKey: "op-key-001" };
const adjust = valid({ ...common, action: "adjust", quantity: -25.125 });
assert.deepEqual(toInventoryControlPayload(adjust), {
  action: "adjust", batch_id: "SB-001", quantity: -25.125,
  reason: common.reason, idempotency_key: common.idempotencyKey,
});
count++;
assert.equal(inventoryPermission(adjust), "inventory.adjust");count++;
const transfer = valid({ ...common, action: "transfer", quantity: 42, destinationWarehouseId: "WH-002" });
assert.deepEqual(toInventoryControlPayload(transfer), {
  action: "transfer", batch_id: "SB-001", quantity: 42,
  destination_warehouse_id: "WH-002", reason: common.reason,
  idempotency_key: common.idempotencyKey,
});count++;
assert.equal(inventoryPermission(transfer), "inventory.transfer");count++;
const waste = valid({ ...common, action: "wastage", quantity: 3.125 });
assert.deepEqual(toInventoryControlPayload(waste), {
  action: "wastage", batch_id: "SB-001", quantity: 3.125,
  reason: common.reason, idempotency_key: common.idempotencyKey,
});count++;
const reconcile = valid({ ...common, action: "reconcile", countedQty: 0 });
assert.deepEqual(toInventoryControlPayload(reconcile), {
  action: "reconcile", batch_id: "SB-001", counted_qty: 0,
  reason: common.reason, idempotency_key: common.idempotencyKey,
});count++;
for (const value of [
  NaN, Infinity, -Infinity, 0.0001, -0.0001, 1.1234, 100000000000,
  -100000000000, "10", null, undefined,
]) {
  invalid({ ...common, action: "adjust", quantity: value });
}
invalid({ ...common, action: "adjust", quantity: 0 });
for (const value of [0,-1,-0.001,1.1234,NaN,"10"]) {
  invalid({ ...common, action: "transfer", quantity: value,destinationWarehouseId:"WH-2" });
  invalid({ ...common, action: "wastage", quantity: value });
}
for (const value of [-1,-0.001,0.0001,NaN,"12",null]) {
  invalid({ ...common, action: "reconcile", countedQty: value });
}
for (const value of [
  {},null,[],{...common,action:"release",quantity:1},
  {...common,action:"adjust",quantity:1,reason:"short"},
  {...common,action:"adjust",quantity:1,idempotencyKey:""},
  {...common,action:"transfer",quantity:1,destinationWarehouseId:""},
  {...common,action:"transfer",quantity:1},
  {...common,action:"wastage",quantity:1,extra:"unexpected"},
]) invalid(value);
for (const [code,status,retryable] of [
  ["42501",403,false],["P0002",404,false],["23505",409,false],
  ["23514",409,false],["22023",409,false],["40001",409,true],
  ["40P01",409,true],["55P03",409,true],["08006",503,true],
] as const) {
  const result = inventoryControlFailure({code,message:"Test condition"});
  assert.equal(result.status,status);assert.equal(result.retryable,retryable);
  count++;
}
console.log(`Phase 3C.4 inventory-controls contract: ${count} assertions passed.`);
