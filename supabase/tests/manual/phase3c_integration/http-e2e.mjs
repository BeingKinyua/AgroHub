// Run ONLY with a local Supabase stack and a local Next.js server.
// Never run against hosted Supabase. Creates and cleans up isolated fixtures.
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const baseUrl = process.env.TEST_LOCAL_API_URL ?? "http://127.0.0.1:3001";
const dbUrl = "http://127.0.0.1:54321";
const serviceKey = process.env.TEST_LOCAL_SERVICE_ROLE_KEY;
const anonKey = process.env.TEST_LOCAL_ANON_KEY;
if (!baseUrl.startsWith("http://127.0.0.1:") || !serviceKey || !anonKey) {
  throw new Error("Local-only API URL and local Supabase test keys required.");
}
const probe = await fetch(dbUrl + "/auth/v1/health").catch(() => null);
if (!probe?.ok) throw new Error("Local Supabase Auth is not healthy.");
const admin = createClient(dbUrl, serviceKey, { auth: { persistSession: false } });
const browser = createClient(dbUrl, anonKey, { auth: { persistSession: false } });

const suffix = randomUUID().slice(0, 8);
const email = `phase3c35-${suffix}@example.invalid`;
const password = `LocalE2E-${randomBytes(18).toString("hex")}-A!`;
const warehouseId = `TEST-I35-${suffix}`;
const batchId = `TEST-I35-BATCH-${suffix}`;
const productId = "PRD-b8e350ec-6a80-4309-83cb-cb4fc9bc0ed3";
let userId = null, orderId = null;
let assertions = 0;
const check = (condition, label) => { assert(condition, label); assertions++; console.log(`PASS ${label}`); };

function cleanupSql(statement) {
  const outcome = spawnSync("docker", [
    "exec", "-i", "supabase_db_AgroHub", "psql", "-X", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres",
  ], { input: statement, encoding: "utf8", timeout: 35000 });
  if (outcome.status !== 0) throw new Error(outcome.stderr || outcome.stdout);
}

const cookies = new Map();
const ssr = createServerClient(dbUrl, anonKey, {
  cookies: {
    getAll() { return [...cookies.entries()].map(([name,value]) => ({ name, value })); },
    setAll(entries) { for (const { name, value } of entries) cookies.set(name,value); },
  },
});
let cookieHeader = "";
async function api(method, path, body, origin = baseUrl) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      ...(method === "POST" ? { "Content-Type": "application/json", Origin: origin } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
  });
  const result = await response.json().catch(() => ({}));
  return { status: response.status, result };
}
try {
  const roles = await admin.from("roles").select("id").eq("name", "Administrator").single();
  if (roles.error || !roles.data?.id) throw new Error("Local administrator role fixture unavailable.");
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || !created.data?.user?.id) throw created.error ?? new Error("Could not create temporary local user");
  userId = created.data.user.id;
  const operator = await admin.from("users").insert({
    id: userId, email, full_name: "Phase 3C Test Operator", role_id: roles.data.id,
    status: "Active", department: "Operations", branch: "Nairobi Central Hub",
  });
  if (operator.error) throw operator.error;
  const signedIn = await browser.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) throw signedIn.error ?? new Error("Local test sign-in failed");
  const session = signedIn.data.session;
  const cookieResult = await ssr.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (cookieResult.error) throw cookieResult.error;
  cookieHeader = [...cookies.entries()].map(([key,value]) => `${key}=${value}`).join("; ");
  check(cookieHeader.includes("auth-token"), "authenticated SSR cookies issued");

  const warehouse = await admin.from("warehouses").insert({
    id: warehouseId, name: "Integration Warehouse " + suffix,
    code: "I35" + suffix.slice(0, 6), zone_type: "Ambient", status: "Active",
  });
  if (warehouse.error) throw warehouse.error;
  const batch = await admin.from("stock_batches").insert({
    id: batchId, product_id: productId, warehouse_id: warehouseId,
    batch_number: batchId, bin_code: "I35", supplier_id: "SUP-0001",
    received_date: new Date().toISOString().slice(0,10),
    expiry_date: new Date(Date.now() + 10 * 86400000).toISOString().slice(0,10),
    available_qty: 300, reserved_qty: 0, unit_cost_kes: 120,
    quality_status: "Approved", fefo_rank: 1,
  });
  if (batch.error) throw batch.error;
  const orderPayload = {
    customer_id: "CUS-201", channel: "Institutional Contract", status: "Confirmed",
    requested_delivery_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0,10),
    lines: [{ product_id: productId, quantity: 300, unit_price_kes: 150 }],
  };
  const ordered = await browser.rpc("create_customer_order", { p_payload: orderPayload });
  if (ordered.error) throw ordered.error;
  orderId = ordered.data.orderId;
  const lineId = ordered.data.lines?.[0]?.id;
  check(Boolean(orderId && lineId), "persisted customer order created through authenticated RPC");

  const listing = await api("GET", "/api/bos/stock-allocation");
  check(listing.status === 200 && listing.result.orders?.some((o) => o.id === orderId), "authenticated order list readable via Next API");
  const initial = await api("GET", `/api/bos/stock-allocation?orderId=${encodeURIComponent(orderId)}`);
  check(initial.status === 200 && initial.result.lines?.some((l) => l.id === lineId), "persisted order line loaded");
  check(initial.result.warehouses?.some((w) => w.id === warehouseId), "active warehouse available");
  check(initial.result.batches?.some((b) => b.id === batchId && Number(b.available_qty) === 300), "physical batch displayed");

  const reserveRequest = {
    action: "reserve", orderLineId: lineId, warehouseId, quantity: 180,
    allowPartial: false, idempotencyKey: "e2e-reserve-" + suffix,
  };
  const reserved = await api("POST", "/api/bos/stock-allocation", reserveRequest);
  if (reserved.status !== 200) console.log("Reserve HTTP failure", reserved.status, reserved.result.error);
  check(reserved.status === 200 && Number(reserved.result.result?.reservedQuantity) === 180, "180 units committed through Next RPC facade");
  const requestId = reserved.result.result.reservationRequestId;
  const replay = await api("POST", "/api/bos/stock-allocation", reserveRequest);
  check(replay.status === 200 && replay.result.result?.replayed === true, "idempotent HTTP reservation retry returns replay");

  const reserveState = await api("GET", `/api/bos/stock-allocation?orderId=${encodeURIComponent(orderId)}`);
  check(reserveState.result.requests?.some((r) => r.id === requestId), "persisted reservation request appears after refresh");
  check(reserveState.result.reservations?.some((r) => r.reservation_request_id === requestId && Number(r.reserved_qty) === 180), "batch reservation balance visible");

  const picked = await api("POST", "/api/bos/stock-allocation", {
    action: "pick", reservationRequestId: requestId, quantity: 110,
    idempotencyKey: "e2e-pick-" + suffix,
  });
  check(picked.status === 200 && Number(picked.result.result?.pickedQuantity) === 110, "110 units physically picked via HTTP");
  const released = await api("POST", "/api/bos/stock-allocation", {
    action: "release", reservationRequestId: requestId,
    idempotencyKey: "e2e-release-" + suffix,
  });
  check(released.status === 200 && Number(released.result.result?.releasedQuantity) === 70, "remaining 70 units released via HTTP");
  const finalState = await api("GET", `/api/bos/stock-allocation?orderId=${encodeURIComponent(orderId)}`);
  check(finalState.status === 200 && finalState.result.reservations?.some(
    (r) => r.reservation_request_id === requestId && Number(r.picked_qty) === 110 &&
      Number(r.released_qty) === 70 && r.status === "Picked and Released"
  ), "mixed terminal reservation status reads correctly");
  check(finalState.result.batches?.some(
    (b) => b.id === batchId && Number(b.available_qty) === 190 && Number(b.reserved_qty) === 0
  ), "physical 190 / reserved 0 after pick and release");
  check(finalState.result.picks?.length === 1 && finalState.result.releases?.length === 1, "pick and release history visible");

  const conflicting = await api("POST", "/api/bos/stock-allocation", {
    ...reserveRequest, quantity: 140,
  });
  check(conflicting.status === 409, "conflicting idempotency payload rejected by HTTP API");
  const invalid = await api("POST", "/api/bos/stock-allocation", {
    ...reserveRequest, quantity: -1, idempotencyKey: "invalid-" + suffix,
  });
  check(invalid.status === 400, "invalid quantity rejected before database mutation");
  const crossOrigin = await api("POST", "/api/bos/stock-allocation", reserveRequest, "https://untrusted.example");
  check(crossOrigin.status === 403, "cross-origin mutation rejected");
  const anonymous = await fetch(baseUrl + "/api/bos/stock-allocation", { redirect: "manual" });
  check(anonymous.status === 401, "anonymous stock snapshot denied");

  const movements = await admin.from("stock_movements")
    .select("id,quantity_delta").eq("reference_type", "Stock Picking")
    .eq("reference_id", picked.result.result.pickingRequestId);
  check(!movements.error && movements.data?.length === 1 && Number(movements.data[0].quantity_delta) === -110,
    "physical movement ledger posted exactly once");

  const viewer = await admin.from("roles").select("id").eq("name", "Viewer").single();
  const logistics = await admin.from("roles").select("id").eq("name", "Logistics Officer").single();
  if (viewer.error || logistics.error || !viewer.data || !logistics.data) {
    throw new Error("Local viewer/logistics role fixtures unavailable.");
  }
  async function changeRole(roleId) {
    const changed = await admin.from("users").update({ role_id: roleId }).eq("id", userId);
    if (changed.error) throw changed.error;
  }
  await changeRole(viewer.data.id);
  const viewerRead = await api("GET", `/api/bos/stock-allocation?orderId=${encodeURIComponent(orderId)}`);
  check(viewerRead.status === 200, "Viewer with fulfillment.view and inventory.view can read allocation state");
  const viewerWrite = await api("POST", "/api/bos/stock-allocation", {
    ...reserveRequest, quantity: 1, idempotencyKey: "viewer-denied-" + suffix,
  });
  check(viewerWrite.status === 403, "Viewer cannot create a stock allocation");
  await changeRole(logistics.data.id);
  const logisticsRead = await api("GET", `/api/bos/stock-allocation?orderId=${encodeURIComponent(orderId)}`);
  check(logisticsRead.status === 403, "Logistics without inventory.view cannot inspect stock batches");
  const logisticsWrite = await api("POST", "/api/bos/stock-allocation", {
    ...reserveRequest, quantity: 1, idempotencyKey: "logistics-denied-" + suffix,
  });
  check(logisticsWrite.status === 403, "Logistics without fulfillment.manage cannot mutate stock");
  await changeRole(roles.data.id);
  console.log(`FINAL: ${assertions} authenticated HTTP assertions passed.`);
} finally {
  if (orderId) {
    // Deletion order follows the picking/release FKs and the immutable movement ledger.
    const sql = `begin;
      delete from public.audit_logs where entity_type='Stock Picking' and entity_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.audit_logs where entity_type='Stock Reservation Release' and entity_id in (select id::text from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.audit_logs where entity_type='Stock Reservation' and entity_id in (select id::text from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.fulfillment_sources where order_id='${orderId}';
      delete from public.stock_picking_lines where picking_request_id in (select id from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.stock_movements where reference_type='Stock Picking' and reference_id in (select id::text from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.stock_picking_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
      delete from public.stock_reservation_release_lines where release_id in (select id from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}'));
      delete from public.stock_reservation_releases where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
      delete from public.stock_reservations where order_id='${orderId}';
      delete from public.stock_reservation_requests where order_line_id in (select id from public.customer_order_lines where order_id='${orderId}');
      delete from public.audit_logs where entity_type='Customer Order' and entity_id='${orderId}';
      delete from public.customer_order_lines where order_id='${orderId}';
      delete from public.orders where id='${orderId}';
      commit;`;
    cleanupSql(sql);
  }
  cleanupSql(`begin;
    delete from public.stock_batches where warehouse_id='${warehouseId}';
    delete from public.warehouses where id='${warehouseId}';
    ${userId ? `delete from public.users where id='${userId}';` : ""}
    commit;`);
  if (userId) {
    const deleted = await admin.auth.admin.deleteUser(userId);
    if (deleted.error) throw deleted.error;
  }
  console.log("Local integration fixture cleanup completed.");
}
