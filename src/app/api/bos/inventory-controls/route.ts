import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import {
  inventoryControlFailure, inventoryControlSchema, inventoryPermission,
  toInventoryControlPayload,
} from "@/lib/features/inventory-controls/contract";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}
function readFailure(error: { code?: string } | null) {
  console.error("[inventory-controls.api] read_failed", { code: error?.code });
  return json({ ok: false, error: "Unable to load current stock controls." }, 503);
}

export async function GET(request: NextRequest) {
  const authorization = await authorizeServerOperation("inventory.view");
  if (authorization.ok === false) return json({ ok: false, error: authorization.error }, authorization.status);
  const warehouseId = request.nextUrl.searchParams.get("warehouseId")?.trim() ?? "";
  if (warehouseId.length > 160) return json({ ok: false, error: "Invalid warehouse identifier." }, 400);

  const supabase = authorization.supabase;
  let batchQuery = supabase.from("stock_batches")
    .select("id,batch_number,product_id,warehouse_id,available_qty,reserved_qty,quality_status,expiry_date,source_stock_batch_id")
    .order("batch_number").limit(300);
  let operationsQuery = supabase.from("stock_control_operations")
    .select("id,operation_type,source_batch_id,destination_batch_id,quantity_delta,counted_qty,reason,created_at")
    .order("created_at", { ascending: false }).limit(200);
  if (warehouseId) {
    batchQuery = batchQuery.eq("warehouse_id", warehouseId);
    operationsQuery = operationsQuery.eq("source_warehouse_id", warehouseId);
  }
  const [warehouses, batches, operations, reconciliation] = await Promise.all([
    supabase.from("warehouses").select("id,name,code,status")
      .order("name").limit(100),
    batchQuery, operationsQuery,
    supabase.rpc("get_inventory_reconciliation", {
      p_warehouse_id: warehouseId || null, p_product_id: null,
    }),
  ]);
  if (warehouses.error || batches.error || operations.error || reconciliation.error) {
    return readFailure(warehouses.error ?? batches.error ?? operations.error ?? reconciliation.error);
  }
  return json({
    ok: true, warehouses: warehouses.data ?? [], batches: batches.data ?? [],
    operations: operations.data ?? [], reconciliation: reconciliation.data ?? [],
    capabilities: {
      canAdjust: authorization.operator.profile.permissions?.includes("inventory.adjust") ?? false,
      canTransfer: authorization.operator.profile.permissions?.includes("inventory.transfer") ?? false,
    },
  });
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return json({ ok: false, error: "Invalid request origin." }, 403);
    }
    if (![request.headers.get("host"), request.headers.get("x-forwarded-host")].includes(originHost)) {
      return json({ ok: false, error: "Cross-origin inventory changes are prohibited." }, 403);
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Valid JSON is required." }, 400);
  }
  const parsed = inventoryControlSchema.safeParse(body);
  if (!parsed.success) {
    return json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid stock control input." }, 400);
  }
  const authorization = await authorizeServerOperation(inventoryPermission(parsed.data));
  if (authorization.ok === false) return json({ ok: false, error: authorization.error }, authorization.status);
  const { data, error } = await authorization.supabase.rpc("apply_stock_control", {
    p_payload: toInventoryControlPayload(parsed.data),
  });
  if (error) {
    const failure = inventoryControlFailure(error);
    if (failure.status === 503) {
      console.error("[inventory-controls.api] mutation_failed", { code: error.code, action: parsed.data.action });
    }
    return json({ ok: false, error: failure.error, retryable: failure.retryable }, failure.status);
  }
  return json({ ok: true, committed: true, result: data });
}
