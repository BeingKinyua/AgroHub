import assert from "node:assert/strict";
import {
  stockOperationSchema,
  stockOperationError,
  toRpcOperation,
} from "../contract";

const requestId = "00000000-0000-4000-8000-000000000001";
const reserve = {
  action: "reserve",
  orderLineId: "LINE-001",
  warehouseId: "WH-001",
  quantity: 250.125,
  idempotencyKey: "reservation-test-001",
};
const release = {
  action: "release",
  reservationRequestId: requestId,
  quantity: 125,
  idempotencyKey: "release-test-001",
};
const pick = {
  action: "pick",
  reservationRequestId: requestId,
  quantity: 100,
  idempotencyKey: "pick-test-001",
};

let checks = 0;
function valid(input: unknown) {
  const result = stockOperationSchema.safeParse(input);
  assert(result.success, JSON.stringify(result.error?.issues ?? []));
  checks++;
  return result.data;
}
function invalid(input: unknown) {
  assert.equal(stockOperationSchema.safeParse(input).success, false);
  checks++;
}
const parsedReserve = valid(reserve);
assert.deepEqual(toRpcOperation(parsedReserve), {
  functionName: "reserve_order_stock",
  payload: {
    order_line_id: "LINE-001",
    warehouse_id: "WH-001",
    quantity: 250.125,
    allow_partial: false,
    idempotency_key: "reservation-test-001",
  },
});
checks++;
assert.deepEqual(toRpcOperation(valid({ ...reserve, allowPartial: true })), {
  functionName: "reserve_order_stock",
  payload: {
    order_line_id: "LINE-001",
    warehouse_id: "WH-001",
    quantity: 250.125,
    allow_partial: true,
    idempotency_key: "reservation-test-001",
  },
});
checks++;
assert.deepEqual(toRpcOperation(valid(release)), {
  functionName: "release_order_stock",
  payload: {
    reservation_request_id: requestId,
    quantity: 125,
    idempotency_key: "release-test-001",
  },
});
checks++;
assert.deepEqual(toRpcOperation(valid({ ...release, quantity: undefined })), {
  functionName: "release_order_stock",
  payload: {
    reservation_request_id: requestId,
    idempotency_key: "release-test-001",
  },
});
checks++;
assert.deepEqual(toRpcOperation(valid(pick)), {
  functionName: "pick_order_stock",
  payload: {
    reservation_request_id: requestId,
    quantity: 100,
    idempotency_key: "pick-test-001",
  },
});
checks++;
for (const value of [
  0, -1, 0.0001, 0.0009, 1.1234, Number.NaN, Number.POSITIVE_INFINITY,
  100000000000, "3", null,
]) {
  invalid({ ...reserve, quantity: value });
}
for (const value of [
  {}, null, [], "reserve", { ...reserve, action: "transfer" },
  { ...reserve, warehouseId: "" },
  { ...reserve, orderLineId: "" },
  { ...reserve, idempotencyKey: "" },
  { ...reserve, idempotencyKey: "x".repeat(161) },
  { ...reserve, unknown: true },
  { ...release, reservationRequestId: "invalid" },
  { ...release, quantity: 0 },
  { ...pick, quantity: undefined },
  { ...pick, quantity: 1.0011 },
  { ...pick, reservationRequestId: "LINE-1" },
]) {
  invalid(value);
}
for (const [code, status, retryable] of [
  ["42501", 403, false],
  ["P0002", 404, false],
  ["23505", 409, false],
  ["22023", 409, false],
  ["23514", 409, false],
  ["40001", 409, true],
  ["40P01", 409, true],
  ["55P03", 409, true],
  ["08006", 503, true],
] as const) {
  const result = stockOperationError({ code, message: "operation error" });
  assert.equal(result.status, status);
  assert.equal(result.retryable, retryable);
  checks++;
}
console.log(`Phase 3C.3.5 stock allocation contract: ${checks} assertions passed.`);
