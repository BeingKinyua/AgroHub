import { z } from "zod";

const quantity = z.number().finite().max(99999999999.999).min(-99999999999.999)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 0.0000001,
    "Quantity supports no more than three decimal places.");
const positiveQuantity = quantity.positive();
const id = z.string().trim().min(1).max(160);
const reason = z.string().trim().min(8).max(1000);

export const inventoryControlSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("adjust"), batchId: id, quantity: quantity.refine((value) => value !== 0),
    reason, idempotencyKey: id,
  }).strict(),
  z.object({
    action: z.literal("wastage"), batchId: id, quantity: positiveQuantity,
    reason, idempotencyKey: id,
  }).strict(),
  z.object({
    action: z.literal("transfer"), batchId: id, destinationWarehouseId: id,
    quantity: positiveQuantity, reason, idempotencyKey: id,
  }).strict(),
  z.object({
    action: z.literal("reconcile"), batchId: id, countedQty: quantity.nonnegative(),
    reason, idempotencyKey: id,
  }).strict(),
]);

export type InventoryControlInput = z.infer<typeof inventoryControlSchema>;

export function inventoryPermission(input: InventoryControlInput) {
  return input.action === "transfer" ? "inventory.transfer" : "inventory.adjust";
}

export function toInventoryControlPayload(input: InventoryControlInput) {
  return {
    action: input.action,
    batch_id: input.batchId,
    reason: input.reason,
    idempotency_key: input.idempotencyKey,
    ...(input.action === "reconcile" ? { counted_qty: input.countedQty } :
      { quantity: input.quantity }),
    ...(input.action === "transfer" ?
      { destination_warehouse_id: input.destinationWarehouseId } : {}),
  };
}

export function inventoryControlFailure(error: { code?: string; message?: string } | null) {
  const code = error?.code;
  if (code === "42501") return { status: 403, retryable: false, error: "Inventory control permission denied." };
  if (code === "P0002") return { status: 404, retryable: false, error: "Inventory batch not found." };
  if (code === "23505") return { status: 409, retryable: false, error: "Idempotency key already used with a different operation." };
  if (code === "23514" || code === "22023") return {
    status: 409, retryable: false, error: error?.message ?? "Invalid stock movement or reservation conflict.",
  };
  if (code === "40001" || code === "40P01" || code === "55P03") return {
    status: 409, retryable: true, error: "Inventory changed concurrently. Refresh and retry with the same key.",
  };
  return {
    status: 503, retryable: true,
    error: "Unable to confirm stock-control outcome. Retry the same request before starting another operation.",
  };
}

export type StockControlsSnapshot = {
  capabilities: { canAdjust: boolean; canTransfer: boolean };
  warehouses: Array<{ id: string; name: string; code: string; status: string }>;
  batches: Array<{
    id: string; batch_number: string; product_id: string; warehouse_id: string;
    available_qty: number; reserved_qty: number; quality_status: string;
    expiry_date: string | null; source_stock_batch_id: string | null;
  }>;
  operations: Array<{
    id: string; operation_type: string; source_batch_id: string;
    destination_batch_id: string | null; quantity_delta: number;
    counted_qty: number | null; reason: string; created_at: string;
  }>;
  reconciliation: Array<{
    batch_id: string; product_id: string; warehouse_id: string;
    physical_qty: number; reserved_qty: number; reservation_commitments: number;
    available_to_promise: number; quantity_discrepancy: number;
    requires_attention: boolean;
  }>;
};
