"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Card, PageHeader, FeedbackBanner, StatusBadge } from "@/components/ui/primitives";
import { podInputClass, podPrimaryClass, podSecondaryClass } from "@/components/ui/PODQuantityForm";
import type { StockAllocationSnapshot } from "@/lib/features/stock-allocation/contract";

type ServerResult = { ok: boolean; error?: string; retryable?: boolean; result?: Record<string, unknown> };
type Feedback = { message: string; type: "success" | "error" };
type AllocationAction = "pick" | "release";

const endpoint = "/api/bos/stock-allocation";
const emptySnapshot: StockAllocationSnapshot = {
  orders: [], warehouses: [], lines: [], requests: [], reservations: [],
  batches: [], releases: [], picks: [],
};
const formatQty = (qty: number) => Number(qty).toLocaleString("en-KE", { maximumFractionDigits: 3 });

/** Database-backed operations. The older order lifecycle remains separate
 * until its persistent delivery and POD workflow is integrated. */
export default function StockAllocationPage() {
  const [snapshot, setSnapshot] = useState<StockAllocationSnapshot>(emptySnapshot);
  const [orderId, setOrderId] = useState("");
  const [lineId, setLineId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [requestId, setRequestId] = useState("");
  const [reserveQuantity, setReserveQuantity] = useState("");
  const [actionQuantity, setActionQuantity] = useState("");
  const [allowPartial, setAllowPartial] = useState(false);
  const [action, setAction] = useState<AllocationAction>("pick");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const retryKey = useRef<{ signature: string; key: string } | null>(null);

  const refresh = useCallback(async (selected: string, signal?: AbortSignal) => {
    const params = selected ? `?orderId=${encodeURIComponent(selected)}` : "";
    const response = await fetch(`${endpoint}${params}`, { credentials: "same-origin", cache: "no-store", signal });
    const data = (await response.json()) as StockAllocationSnapshot & { ok?: boolean; error?: string };
    if (!response.ok || !data.ok) {
      throw new Error(data.error ?? "Unable to load warehouse allocation data.");
    }
    setSnapshot(data);
    setOrderId((current) => current && data.orders.some((order) => order.id === current)
      ? current : (data.orders[0]?.id ?? ""));
    setWarehouseId((current) => current && data.warehouses.some((warehouse) => warehouse.id === current)
      ? current : (data.warehouses[0]?.id ?? ""));
    setLineId((current) => current && data.lines.some((line) => line.id === current)
      ? current : (data.lines[0]?.id ?? ""));
    setRequestId((current) => current && data.requests.some((request) => request.id === current)
      ? current : (data.requests[0]?.id ?? ""));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void refresh(orderId, controller.signal).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setFeedback({ type: "error", message: error instanceof Error ? error.message : "Unable to load allocations." });
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [orderId, refresh]);

  const selectedLine = snapshot.lines.find((line) => line.id === lineId);
  const selectedOrder = snapshot.orders.find((order) => order.id === orderId);
  const relevantRequests = snapshot.requests.filter((request) => request.order_line_id === lineId);
  const selectedRequest = relevantRequests.find((request) => request.id === requestId) ?? relevantRequests[0];
  const requestAllocations = snapshot.reservations.filter((allocation) => allocation.reservation_request_id === selectedRequest?.id);
  const remainingReserved = requestAllocations.reduce(
    (total, reservation) => total + Number(reservation.reserved_qty) - Number(reservation.picked_qty) - Number(reservation.released_qty), 0,
  );
  const picked = requestAllocations.reduce((total, entry) => total + Number(entry.picked_qty), 0);
  const released = requestAllocations.reduce((total, entry) => total + Number(entry.released_qty), 0);
  const relevantBatches = snapshot.batches.filter(
    (batch) => batch.product_id === selectedLine?.product_id && batch.warehouse_id === warehouseId,
  );
  const today = new Date().toISOString().slice(0, 10);
  const indicativeAtp = relevantBatches.filter(
    (batch) => batch.quality_status === "Approved" && (!batch.expiry_date || batch.expiry_date >= today),
  ).reduce((total, batch) => total + Math.max(0, Number(batch.available_qty) - Number(batch.reserved_qty)), 0);

  async function submit(event: FormEvent<HTMLFormElement>, mode: "reserve" | AllocationAction) {
    event.preventDefault();
    if (working) return;
    if (mode === "reserve" && (!selectedLine || !warehouseId)) return;
    if (mode !== "reserve" && (!selectedRequest || remainingReserved <= 0)) return;

    const basePayload = mode === "reserve" ? {
      action: "reserve",
      orderLineId: selectedLine!.id,
      warehouseId,
      quantity: Number(reserveQuantity),
      allowPartial,
    } : {
      action: mode,
      reservationRequestId: selectedRequest!.id,
      ...(mode === "pick" || actionQuantity.trim() !== "" ? { quantity: Number(actionQuantity) } : {}),
    };
    const signature = JSON.stringify(basePayload);
    const key = retryKey.current?.signature === signature
      ? retryKey.current.key : crypto.randomUUID();
    retryKey.current = { signature, key };

    setWorking(true);
    setFeedback(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, idempotencyKey: key }),
      });
      const result = await response.json() as ServerResult;
      if (!response.ok || !result.ok) {
        if (result.retryable === false) retryKey.current = null;
        throw new Error(result.error ?? "The stock operation could not be completed.");
      }
      retryKey.current = null;
      const verb = mode === "reserve" ? "reserved" : mode === "pick" ? "picked" : "released";
      const resultQuantity = Number(result.result?.reservedQuantity ?? result.result?.pickedQuantity ?? result.result?.releasedQuantity ?? 0);
      const confirmed = `${formatQty(resultQuantity)} ${selectedLine?.unit ?? "units"} ${verb} successfully. Changes are saved in Supabase.`;
      setFeedback({ type: "success", message: confirmed });
      setReserveQuantity("");
      setActionQuantity("");
      try {
        await refresh(orderId);
      } catch {
        setFeedback({ type: "success", message: `${confirmed} The list could not refresh; use the Refresh button to load the committed balances.` });
      }
    } catch (error) {
      setFeedback({
        type: "error",
        message: `${error instanceof Error ? error.message : "Unable to confirm the operation."} If the network failed after submission, retry the same operation before changing its values.`,
      });
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Stock allocation workbench" description="Reserve warehouse inventory, release commitments and record physical picks against persisted customer orders." />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/fulfillment" className={podSecondaryClass}>Back to fulfilment</Link>
        <button type="button" className={podSecondaryClass} disabled={loading || working}
          onClick={() => { setLoading(true); void refresh(orderId).catch((error: unknown) =>
            setFeedback({ type: "error", message: error instanceof Error ? error.message : "Refresh failed." }))
            .finally(() => setLoading(false)); }}>
          {loading ? "Refreshing…" : "Refresh from database"}
        </button>
      </div>
      <FeedbackBanner message={feedback?.message ?? null} type={feedback?.type} onDismiss={() => setFeedback(null)} />
      <Card padding="p-5" className="space-y-3">
        <h2 className="ui-section-title">Persisted customer order</h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Only confirmed orders stored in Supabase appear here. Demo orders from the legacy fulfilment interface are not eligible.
        </p>
        <label className="ui-label block space-y-1">
          <span>Customer order</span>
          <select className={podInputClass} value={orderId} disabled={loading || working}
            onChange={(event) => { setOrderId(event.target.value); setLineId(""); setRequestId(""); retryKey.current = null; }}>
            {snapshot.orders.length === 0 && <option value="">No confirmed persisted orders</option>}
            {snapshot.orders.map((order) => <option key={order.id} value={order.id}>{order.order_number} · {order.status}</option>)}
          </select>
        </label>
        {selectedOrder && <StatusBadge status={selectedOrder.status} />}
        <label className="ui-label block space-y-1">
          <span>Order line</span>
          <select className={podInputClass} value={lineId} disabled={!selectedOrder || loading || working}
            onChange={(event) => { setLineId(event.target.value); setRequestId(""); retryKey.current = null; }}>
            {snapshot.lines.length === 0 && <option value="">No persisted order lines</option>}
            {snapshot.lines.map((line) => <option key={line.id} value={line.id}>{line.product_name} · {formatQty(line.ordered_quantity)} {line.unit}</option>)}
          </select>
        </label>
        {selectedLine && <p className="text-sm text-[var(--text-secondary)]">
          Ordered: {formatQty(selectedLine.ordered_quantity)} {selectedLine.unit}.
          Fulfilled: {formatQty(selectedLine.fulfilled_quantity)} {selectedLine.unit}.
          Outstanding customer demand is calculated transactionally by the database and also includes direct procurement commitments.
        </p>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card padding="p-5" className="space-y-4">
          <h2 className="ui-section-title">1. Reserve stock</h2>
          <form onSubmit={(event) => void submit(event, "reserve")} className="space-y-3">
            <label className="ui-label block space-y-1"><span>Active warehouse</span>
              <select className={podInputClass} value={warehouseId} disabled={loading || working} required
                onChange={(event) => { setWarehouseId(event.target.value); retryKey.current = null; }}>
                {snapshot.warehouses.length === 0 && <option value="">No active warehouses</option>}
                {snapshot.warehouses.map((warehouse) => <option value={warehouse.id} key={warehouse.id}>{warehouse.name} ({warehouse.code})</option>)}
              </select>
            </label>
            <p className="text-sm text-[var(--text-secondary)]">
              Eligible batch ATP (indicative): {formatQty(indicativeAtp)} {selectedLine?.unit ?? "units"}.
              Final eligibility, FEFO/FIFO and customer demand are validated inside PostgreSQL.
            </p>
            <label className="ui-label block space-y-1"><span>Quantity to reserve</span>
              <input className={podInputClass} type="number" step="0.001" min="0.001" required
                value={reserveQuantity} disabled={working} onChange={(event) => setReserveQuantity(event.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={allowPartial} disabled={working}
                onChange={(event) => { setAllowPartial(event.target.checked); retryKey.current = null; }} />
              Allow partial allocation when eligible stock is insufficient
            </label>
            <button type="submit" className={podPrimaryClass} disabled={working || loading || !selectedLine || !warehouseId}>
              {working ? "Saving…" : "Reserve warehouse stock"}
            </button>
          </form>
        </Card>

        <Card padding="p-5" className="space-y-4">
          <h2 className="ui-section-title">2. Release or physically pick</h2>
          <form onSubmit={(event) => void submit(event, action)} className="space-y-3">
            <label className="ui-label block space-y-1"><span>Reservation request</span>
              <select className={podInputClass} value={selectedRequest?.id ?? ""} disabled={working || loading}
                onChange={(event) => { setRequestId(event.target.value); retryKey.current = null; }}>
                {relevantRequests.length === 0 && <option value="">No reservations for this order line</option>}
                {relevantRequests.map((request) =>
                  <option value={request.id} key={request.id}>{request.id.slice(0, 8)} · {formatQty(request.allocated_qty)} allocated</option>)}
              </select>
            </label>
            <p className="text-sm text-[var(--text-secondary)]">
              Outstanding: {formatQty(remainingReserved)} · Picked: {formatQty(picked)} · Released: {formatQty(released)}
            </p>
            <label className="ui-label block space-y-1"><span>Operation</span>
              <select className={podInputClass} value={action} disabled={working}
                onChange={(event) => { setAction(event.target.value as AllocationAction); setActionQuantity(""); retryKey.current = null; }}>
                <option value="pick">Physically pick stock</option>
                <option value="release">Release reservation</option>
              </select>
            </label>
            <label className="ui-label block space-y-1"><span>Quantity {action === "release" ? "(leave blank to release all remaining)" : ""}</span>
              <input className={podInputClass} type="number" step="0.001" min="0.001"
                required={action === "pick"} value={actionQuantity} disabled={working}
                onChange={(event) => setActionQuantity(event.target.value)} />
            </label>
            <button type="submit" className={podPrimaryClass} disabled={working || loading || !selectedRequest || remainingReserved <= 0}>
              {working ? "Saving…" : action === "pick" ? "Confirm physical pick" : "Release outstanding stock"}
            </button>
            <p className="text-xs text-[var(--text-secondary)]">
              Picking writes negative physical movements. Releasing restores ATP without changing physical stock.
              Neither operation marks goods delivered.
            </p>
          </form>
        </Card>
      </div>

      <Card padding="p-5" className="space-y-3">
        <h2 className="ui-section-title">3. Reservation audit and balances</h2>
        {relevantRequests.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">No persisted reservations for the selected order line.</p> :
          <div className="space-y-3">
            {relevantRequests.map((request) => {
              const entries = snapshot.reservations.filter((entry) => entry.reservation_request_id === request.id);
              const remaining = entries.reduce((sum, entry) => sum + Number(entry.reserved_qty) - Number(entry.picked_qty) - Number(entry.released_qty), 0);
              const picks = snapshot.picks.filter((entry) => entry.reservation_request_id === request.id);
              const releases = snapshot.releases.filter((entry) => entry.reservation_request_id === request.id);
              return <section key={request.id} className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm space-y-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <strong className="break-all">{request.id}</strong>
                  <span>{formatQty(remaining)} outstanding</span>
                </div>
                <p className="text-[var(--text-secondary)]">{formatQty(request.allocated_qty)} allocated · {picks.length} picks · {releases.length} releases</p>
                {entries.map((entry) =>
                  <div key={entry.id} className="flex flex-wrap justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                    <span>Batch {snapshot.batches.find((batch) => batch.id === entry.batch_id)?.batch_number ?? entry.batch_id}</span>
                    <span>{formatQty(entry.reserved_qty)} reserved · {formatQty(entry.picked_qty)} picked · {formatQty(entry.released_qty)} released · {entry.status}</span>
                  </div>)}
              </section>;
            })}
          </div>}
      </Card>
    </div>
  );
}
