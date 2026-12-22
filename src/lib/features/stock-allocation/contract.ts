import { z } from "zod";

const quantity = z.number().finite().positive().max(99999999999.999).refine(
  (value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.0000001,
  "Quantity must have no more than three decimal places.",
);
const idempotencyKey = z.string().trim().min(1).max(160);
const identifier = z.string().trim().min(1).max(160);

export const stockOperationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reserve"),
    orderLineId: identifier,
    warehouseId: identifier,
    quantity,
    allowPartial: z.boolean().default(false),
    idempotencyKey,
  }).strict(),
  z.object({
    action: z.literal("release"),
    reservationRequestId: z.uuid(),
    quantity: quantity.optional(),
    idempotencyKey,
  }).strict(),
  z.object({
    action: z.literal("pick"),
    reservationRequestId: z.uuid(),
    quantity,
    idempotencyKey,
  }).strict(),
]);

export type StockOperation = z.infer<typeof stockOperationSchema>;

export function toRpcOperation(input: StockOperation) {
  switch (input.action) {
    case "reserve":
      return {
        functionName: "reserve_order_stock",
        payload: {
          order_line_id: input.orderLineId,
          warehouse_id: input.warehouseId,
          quantity: input.quantity,
          allow_partial: input.allowPartial,
          idempotency_key: input.idempotencyKey,
        },
      };
    case "release":
      return {
        functionName: "release_order_stock",
        payload: {
          reservation_request_id: input.reservationRequestId,
          ...(input.quantity === undefined ? {} : { quantity: input.quantity }),
          idempotency_key: input.idempotencyKey,
        },
      };
    case "pick":
      return {
        functionName: "pick_order_stock",
        payload: {
          reservation_request_id: input.reservationRequestId,
          quantity: input.quantity,
          idempotency_key: input.idempotencyKey,
        },
      };
  }
}

export function stockOperationError(
  error: { code?: string; message?: string } | null,
): { status: number; message: string; retryable: boolean } {
  const code = error?.code;
  if (code === "42501") return { status: 403, message: "You do not have permission to change stock allocations.", retryable: false };
  if (code === "P0002") return { status: 404, message: "The reservation or order line no longer exists.", retryable: false };
  if (code === "23505") return { status: 409, message: "The idempotency key is already associated with a different operation.", retryable: false };
  if (code === "22023" || code === "23514") return { status: 409, message: error?.message ?? "The stock allocation cannot be completed.", retryable: false };
  if (code === "40001" || code === "40P01" || code === "55P03") return { status: 409, message: "Stock changed concurrently. Refresh and retry.", retryable: true };
  return { status: 503, message: "Unable to confirm the inventory operation. Retry with the same request key before starting a new operation.", retryable: true };
}

export type StockAllocationSnapshot = {
  orders: Array<{ id: string; order_number: string; status: string; requested_delivery_date: string | null }>;
  warehouses: Array<{ id: string; code: string; name: string; status: string }>;
  lines: Array<{ id: string; order_id: string; product_id: string; product_name: string; unit: string; ordered_quantity: number; fulfilled_quantity: number }>;
  requests: Array<{ id: string; order_line_id: string; warehouse_id: string; allocated_qty: number; created_at: string }>;
  reservations: Array<{ id: string; reservation_request_id: string | null; batch_id: string; reserved_qty: number; picked_qty: number; released_qty: number; status: string }>;
  batches: Array<{ id: string; product_id: string; warehouse_id: string; batch_number: string; available_qty: number; reserved_qty: number; expiry_date: string | null; quality_status: string }>;
  releases: Array<{ id: string; reservation_request_id: string; released_qty: number; created_at: string }>;
  picks: Array<{ id: string; reservation_request_id: string; picked_qty: number; created_at: string }>;
};
