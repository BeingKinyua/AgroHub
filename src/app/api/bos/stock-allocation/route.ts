import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import { hasDatabasePermission } from "@/lib/auth/identity-access";
import {
  stockOperationError,
  stockOperationSchema,
  toRpcOperation,
} from "@/lib/features/stock-allocation/contract";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

function databaseUnavailable(error: { code?: string; message?: string } | null) {
  console.error("[stock-allocation.api] read_failed", { code: error?.code });
  return json({ ok: false, error: "Unable to load current stock allocations." }, 503);
}

/** Lists persisted, eligible orders. A selected order reveals its real database
 * lines, reservation batches and picking/release history. No simulated data. */
export async function GET(request: NextRequest) {
  const authorization = await authorizeServerOperation("fulfillment.view");
  if (authorization.ok === false) return json({ ok: false, error: authorization.error }, authorization.status);
  if (!hasDatabasePermission("inventory.view", authorization.operator.profile.permissions ?? [])) {
    return json({ ok: false, error: "Inventory viewing permission is required." }, 403);
  }

  const orderId = request.nextUrl.searchParams.get("orderId")?.trim() ?? "";
  if (orderId.length > 160) return json({ ok: false, error: "Invalid order identifier." }, 400);

  const supabase = authorization.supabase;
  const [ordersResult, warehousesResult] = await Promise.all([
    supabase.from("orders")
      .select("id,order_number,status,requested_delivery_date")
      .in("status", ["Confirmed", "Picking", "Partially Fulfilled"])
      .order("created_at", { ascending: false }).limit(80),
    supabase.from("warehouses")
      .select("id,code,name,status")
      .eq("status", "Active").order("name").limit(100),
  ]);
  if (ordersResult.error || warehousesResult.error) {
    return databaseUnavailable(ordersResult.error ?? warehousesResult.error);
  }

  const orders = ordersResult.data ?? [];
  const warehouses = warehousesResult.data ?? [];
  const selectedOrder = orders.find((order) => order.id === orderId);
  if (!orderId || !selectedOrder) {
    return json({
      ok: true, orders, warehouses, lines: [], requests: [],
      reservations: [], batches: [], releases: [], picks: [],
      ...(orderId ? { message: "Selected order is unavailable in the current open-order window." } : {}),
    });
  }

  const { data: lines, error: linesError } = await supabase.from("customer_order_lines")
    .select("id,order_id,product_id,product_name,unit,ordered_quantity,fulfilled_quantity")
    .eq("order_id", selectedOrder.id).order("line_number").limit(100);
  if (linesError) return databaseUnavailable(linesError);
  const orderLines = lines ?? [];
  if (orderLines.length === 0) {
    return json({ ok: true, orders, warehouses, lines: [], requests: [], reservations: [], batches: [], releases: [], picks: [] });
  }

  const lineIds = orderLines.map((line) => line.id);
  const productIds = [...new Set(orderLines.map((line) => line.product_id))];
  const [requestsResult, batchesResult] = await Promise.all([
    supabase.from("stock_reservation_requests")
      .select("id,order_line_id,warehouse_id,allocated_qty,created_at")
      .in("order_line_id", lineIds).order("created_at", { ascending: false }).limit(300),
    warehouses.length > 0
      ? supabase.from("stock_batches")
        .select("id,product_id,warehouse_id,batch_number,available_qty,reserved_qty,expiry_date,quality_status")
        .in("product_id", productIds).in("warehouse_id", warehouses.map((warehouse) => warehouse.id))
        .order("expiry_date", { ascending: true, nullsFirst: false }).limit(500)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (requestsResult.error || batchesResult.error) {
    return databaseUnavailable(requestsResult.error ?? batchesResult.error);
  }
  const requests = requestsResult.data ?? [];
  const requestIds = requests.map((entry) => entry.id);
  if (requestIds.length === 0) {
    return json({
      ok: true, orders, warehouses, lines: orderLines, requests,
      reservations: [], batches: batchesResult.data ?? [], releases: [], picks: [],
    });
  }

  const [reservationsResult, releasesResult, picksResult] = await Promise.all([
    supabase.from("stock_reservations")
      .select("id,reservation_request_id,batch_id,reserved_qty,picked_qty,released_qty,status")
      .in("reservation_request_id", requestIds).limit(500),
    supabase.from("stock_reservation_releases")
      .select("id,reservation_request_id,released_qty,created_at")
      .in("reservation_request_id", requestIds).order("created_at", { ascending: false }).limit(300),
    supabase.from("stock_picking_requests")
      .select("id,reservation_request_id,picked_qty,created_at")
      .in("reservation_request_id", requestIds).order("created_at", { ascending: false }).limit(300),
  ]);
  if (reservationsResult.error || releasesResult.error || picksResult.error) {
    return databaseUnavailable(reservationsResult.error ?? releasesResult.error ?? picksResult.error);
  }

  return json({
    ok: true, orders, warehouses, lines: orderLines, requests,
    reservations: reservationsResult.data ?? [],
    batches: batchesResult.data ?? [],
    releases: releasesResult.data ?? [],
    picks: picksResult.data ?? [],
  });
}

/** HTTP is only a facade: PostgreSQL RPC functions enforce authorization,
 * row locks, FEFO/FIFO and idempotency in the same transaction. */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin) {
    const allowedHosts = [request.headers.get("host"), request.headers.get("x-forwarded-host")];
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      return json({ ok: false, error: "Invalid request origin." }, 403);
    }
    if (!allowedHosts.includes(originHost)) {
      return json({ ok: false, error: "Cross-origin inventory changes are not permitted." }, 403);
    }
  }
  const authorization = await authorizeServerOperation("fulfillment.manage");
  if (authorization.ok === false) return json({ ok: false, error: authorization.error }, authorization.status);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "The request must contain valid JSON." }, 400);
  }
  const parsed = stockOperationSchema.safeParse(body);
  if (!parsed.success) {
    return json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid stock operation." }, 400);
  }

  const operation = toRpcOperation(parsed.data);
  const { data, error } = await authorization.supabase.rpc(operation.functionName, {
    p_payload: operation.payload,
  });
  if (error) {
    const failure = stockOperationError(error);
    if (failure.status === 503) console.error("[stock-allocation.api] rpc_failed", { code: error.code, action: parsed.data.action });
    return json({ ok: false, error: failure.message, retryable: failure.retryable }, failure.status);
  }
  return json({ ok: true, committed: true, result: data });
}
