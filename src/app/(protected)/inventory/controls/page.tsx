"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Card, FeedbackBanner, KPI, PageHeader, StatusBadge } from "@/components/ui/primitives";
import { podInputClass, podPrimaryClass, podSecondaryClass } from "@/components/ui/PODQuantityForm";
import type { StockControlsSnapshot } from "@/lib/features/inventory-controls/contract";

type Action = "adjust" | "transfer" | "wastage" | "reconcile";
type Feedback = { message: string; type: "success" | "error" };
const endpoint = "/api/bos/inventory-controls";
const empty: StockControlsSnapshot = {
  capabilities: { canAdjust: false, canTransfer: false },
  warehouses: [], batches: [], operations: [], reconciliation: [],
};
const qty = (n: number) => Number(n).toLocaleString("en-KE", { maximumFractionDigits: 3 });

export default function InventoryControlsPage() {
  const [snapshot, setSnapshot] = useState<StockControlsSnapshot>(empty);
  const [warehouseId, setWarehouseId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [destinationWarehouseId, setDestinationWarehouseId] = useState("");
  const [action, setAction] = useState<Action>("adjust");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const retryKey = useRef<{ signature: string; key: string } | null>(null);

  // The Inventory matrix links to exact persisted warehouse/batch records.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const targetWarehouse = params.get("warehouseId");
    const targetBatch = params.get("batchId");
    if (targetWarehouse) setWarehouseId(targetWarehouse);
    if (targetBatch) setBatchId(targetBatch);
  }, []);

  const refresh = useCallback(async (warehouse: string, signal?: AbortSignal) => {
    const params = warehouse ? `?warehouseId=${encodeURIComponent(warehouse)}` : "";
    const response = await fetch(endpoint + params, { credentials: "same-origin", cache: "no-store", signal });
    const data = (await response.json()) as StockControlsSnapshot & { ok?: boolean; error?: string };
    if (!response.ok || !data.ok) throw new Error(data.error ?? "Unable to load current inventory.");
    setSnapshot(data);
    setWarehouseId((current) => current && data.warehouses.some((wh) => wh.id === current)
      ? current : data.warehouses[0]?.id ?? "");
    setBatchId((current) => current && data.batches.some((batch) => batch.id === current)
      ? current : data.batches[0]?.id ?? "");
    setDestinationWarehouseId((current) => current && data.warehouses.some((wh) => wh.id === current)
      ? current : data.warehouses.find((wh) => wh.id !== warehouse && wh.status === "Active")?.id ?? "");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void refresh(warehouseId, controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setFeedback({ type: "error", message: error instanceof Error ? error.message : "Inventory fetch failed." });
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [warehouseId, refresh]);

  useEffect(() => {
    if (!snapshot.capabilities.canAdjust && snapshot.capabilities.canTransfer && action !== "transfer") {
      setAction("transfer");
    }
  }, [snapshot.capabilities.canAdjust, snapshot.capabilities.canTransfer, action]);

  const selectedBatch = snapshot.batches.find((batch) => batch.id === batchId) ?? snapshot.batches[0];
  const selectedWarehouse = snapshot.warehouses.find((wh) => wh.id === warehouseId);
  const selectedBalance = snapshot.reconciliation.find((item) => item.batch_id === selectedBatch?.id);
  const onHand = Number(selectedBatch?.available_qty ?? 0);
  const reserved = Number(selectedBatch?.reserved_qty ?? 0);
  const atp = onHand - reserved;
  const canAct = action === "transfer" ? snapshot.capabilities.canTransfer : snapshot.capabilities.canAdjust;
  const eligible = Boolean(selectedBatch && selectedWarehouse?.status === "Active");
  const totalPhysical = snapshot.batches.reduce((sum, batch) => sum + Number(batch.available_qty), 0);
  const totalReserved = snapshot.batches.reduce((sum, batch) => sum + Number(batch.reserved_qty), 0);
  const discrepancies = snapshot.reconciliation.filter((row) => row.requires_attention).length;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !selectedBatch || !eligible || !canAct) return;
    const basePayload = {
      action, batchId: selectedBatch.id, reason: reason.trim(),
      ...(action === "reconcile" ? { countedQty: Number(quantity) } : { quantity: Number(quantity) }),
      ...(action === "transfer" ? { destinationWarehouseId } : {}),
    };
    const signature = JSON.stringify(basePayload);
    const key = retryKey.current?.signature === signature ? retryKey.current.key : crypto.randomUUID();
    retryKey.current = { signature, key };
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...basePayload, idempotencyKey: key }),
      });
      const result = await response.json() as {
        ok: boolean; error?: string; retryable?: boolean;
        result?: { operationId: string; quantityDelta: number; physicalAfter: number; destinationBatchId?: string };
      };
      if (!response.ok || !result.ok) {
        if (result.retryable === false) retryKey.current = null;
        throw new Error(result.error ?? "Stock control was not completed.");
      }
      retryKey.current = null;
      const confirmed = `${action} recorded. Physical change: ${qty(result.result?.quantityDelta ?? 0)}; remaining on hand: ${qty(result.result?.physicalAfter ?? 0)}. Operation ${result.result?.operationId ?? ""}.`;
      setFeedback({ type: "success", message: confirmed });
      setQuantity("");
      setReason("");
      try {
        await refresh(warehouseId);
      } catch {
        setFeedback({ type: "success", message: confirmed + " Refresh failed; use Refresh to see the committed balances." });
      }
    } catch (error) {
      setFeedback({
        type: "error",
        message: `${error instanceof Error ? error.message : "Unable to confirm outcome."} For ambiguous network failures, retry identical values before starting a new operation.`,
      });
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Stock controls" description="Audit physical quantities, process warehouse transfers, wastage and cycle counts against persistent batches." />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/inventory" className={podSecondaryClass}>Back to Inventory</Link>
        <button type="button" className={podSecondaryClass} disabled={loading || busy}
          onClick={() => { setLoading(true); void refresh(warehouseId).catch((error: unknown) => setFeedback({
            type: "error", message: error instanceof Error ? error.message : "Refresh failed.",
          })).finally(() => setLoading(false)); }}>
          {loading ? "Refreshing…" : "Refresh from Supabase"}
        </button>
      </div>
      <FeedbackBanner message={feedback?.message ?? null} type={feedback?.type} onDismiss={() => setFeedback(null)} />
      <label className="ui-label block max-w-lg space-y-1">
        <span>Warehouse</span>
        <select className={podInputClass} value={warehouseId} disabled={loading || busy}
          onChange={(event) => { setWarehouseId(event.target.value); setBatchId(""); retryKey.current = null; }}>
          {snapshot.warehouses.length === 0 && <option value="">No warehouses configured</option>}
          {snapshot.warehouses.map((wh) =>
            <option value={wh.id} key={wh.id}>{wh.name} ({wh.code}) · {wh.status}</option>)}
        </select>
      </label>
      <div className="bento-metrics">
        <KPI label="Physical on hand" value={qty(totalPhysical)} tone="neutral" />
        <KPI label="Outstanding reserved" value={qty(totalReserved)} tone="neutral" />
        <KPI label="Available to promise" value={qty(totalPhysical - totalReserved)} tone="neutral" />
        <KPI label="Balance discrepancies" value={String(discrepancies)} tone={discrepancies ? "warning" : "neutral"} />
      </div>
      <p className="text-xs text-[var(--text-secondary)]">
        Operational totals reflect the loaded warehouse batches (first 300). The reconciliation report checks up to 1,000 batches per query. Counts are not invoices or sales fulfilment.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card padding="p-5" className="space-y-4">
          <h2 className="ui-section-title">Batch and reservation safeguards</h2>
          <label className="ui-label block space-y-1">
            <span>Physical stock batch</span>
            <select className={podInputClass} value={selectedBatch?.id ?? ""} disabled={busy || loading}
              onChange={(event) => { setBatchId(event.target.value); retryKey.current = null; }}>
              {snapshot.batches.length === 0 && <option value="">No batches in warehouse</option>}
              {snapshot.batches.map((batch) =>
                <option key={batch.id} value={batch.id}>
                  {batch.batch_number} · {batch.product_id} · {qty(batch.available_qty)} on hand
                </option>)}
            </select>
          </label>
          {selectedBatch ? <div className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <strong>{selectedBatch.batch_number}</strong>
              <StatusBadge status={selectedBatch.quality_status} />
            </div>
            <p>Physical: <strong>{qty(onHand)}</strong> · Reserved: <strong>{qty(reserved)}</strong> · ATP: <strong>{qty(atp)}</strong></p>
            <p className="text-[var(--text-secondary)]">Expiry: {selectedBatch.expiry_date ?? "Not tracked"} · Origin batch: {selectedBatch.source_stock_batch_id ?? "Original receipt or opening batch"}</p>
            {selectedBalance?.requires_attention && <p role="alert" className="text-[var(--status-danger-fg)]">
              Reservation reconciliation discrepancy: {qty(selectedBalance.quantity_discrepancy)}. Escalate before adjustment.
            </p>}
          </div> : <p className="text-sm text-[var(--text-secondary)]">Select a warehouse with physical stock to begin.</p>}
        </Card>
        <Card padding="p-5" className="space-y-4">
          <h2 className="ui-section-title">Record stock control</h2>
          {!snapshot.capabilities.canAdjust && !snapshot.capabilities.canTransfer &&
            <p className="text-sm text-[var(--text-secondary)]">Read-only access. Inventory adjustment or transfer permission is required.</p>}
          <form onSubmit={(event) => void submit(event)} className="space-y-3">
            <label className="ui-label block space-y-1">
              <span>Operation</span>
              <select className={podInputClass} value={action} disabled={busy}
                onChange={(event) => { setAction(event.target.value as Action); setQuantity(""); retryKey.current = null; }}>
                {snapshot.capabilities.canAdjust && <option value="adjust">Adjust physical stock (+ or −)</option>}
                {snapshot.capabilities.canTransfer && <option value="transfer">Transfer to another warehouse</option>}
                {snapshot.capabilities.canAdjust && <option value="wastage">Record damaged or wasted goods</option>}
                {snapshot.capabilities.canAdjust && <option value="reconcile">Reconcile counted physical quantity</option>}
                {!snapshot.capabilities.canAdjust && !snapshot.capabilities.canTransfer && <option value="adjust">Read only</option>}
              </select>
            </label>
            {action === "transfer" &&
              <label className="ui-label block space-y-1">
                <span>Destination warehouse</span>
                <select className={podInputClass} required value={destinationWarehouseId} disabled={busy}
                  onChange={(event) => { setDestinationWarehouseId(event.target.value); retryKey.current = null; }}>
                  <option value="">Select a different active warehouse</option>
                  {snapshot.warehouses.filter((wh) => wh.id !== warehouseId && wh.status === "Active").map((wh) =>
                    <option key={wh.id} value={wh.id}>{wh.name} ({wh.code})</option>)}
                </select>
              </label>}
            <label className="ui-label block space-y-1">
              <span>{action === "reconcile" ? "Physically counted total (0 allowed)" :
                action === "adjust" ? "Signed adjustment (+ or −)" : "Positive physical quantity"}</span>
              <input className={podInputClass} type="number" step="0.001"
                min={action === "reconcile" ? "0" : action === "adjust" ? undefined : "0.001"}
                required value={quantity} disabled={busy}
                onChange={(event) => setQuantity(event.target.value)} />
            </label>
            <label className="ui-label block space-y-1">
              <span>Reason (minimum 8 characters)</span>
              <textarea className={podInputClass} minLength={8} maxLength={1000} required
                rows={3} value={reason} disabled={busy}
                onChange={(event) => setReason(event.target.value)} />
            </label>
            <button type="submit" className={podPrimaryClass}
              disabled={busy || loading || !eligible || !canAct || (action === "transfer" && (!destinationWarehouseId || destinationWarehouseId === warehouseId))}>
              {busy ? "Recording…" : "Confirm stock control"}
            </button>
            <p className="text-xs text-[var(--text-secondary)]">
              Only unreserved physical stock may be removed. Transfers produce paired ledger entries.
              Count reconciliations preserve the exact observed quantity and audit trail.
            </p>
          </form>
        </Card>
      </div>
      <Card padding="p-5" className="space-y-3">
        <h2 className="ui-section-title">Reconciliation report</h2>
        {snapshot.reconciliation.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">No batches to reconcile.</p> :
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b border-[var(--border-subtle)]">
                <th className="py-2">Batch</th><th>Physical</th><th>Reserved</th>
                <th>Reservation commitments</th><th>Difference</th>
              </tr></thead>
              <tbody>{snapshot.reconciliation.map((row) =>
                <tr key={row.batch_id} className="border-b border-[var(--border-subtle)]">
                  <td className="py-2">{row.batch_id}</td>
                  <td>{qty(row.physical_qty)}</td><td>{qty(row.reserved_qty)}</td>
                  <td>{qty(row.reservation_commitments)}</td>
                  <td className={row.requires_attention ? "text-[var(--status-danger-fg)]" : ""}>{qty(row.quantity_discrepancy)}</td>
                </tr>)}</tbody>
            </table>
          </div>}
      </Card>
      <Card padding="p-5" className="space-y-3">
        <h2 className="ui-section-title">Recent stock-control operations</h2>
        {snapshot.operations.length === 0 ? <p className="text-sm text-[var(--text-secondary)]">No posted controls for this warehouse yet.</p> :
          <ul className="space-y-2">
            {snapshot.operations.map((entry) =>
              <li key={entry.id} className="rounded-lg border border-[var(--border-subtle)] p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>{entry.operation_type}</strong>
                  <span>{qty(entry.quantity_delta)} physical · {new Date(entry.created_at).toLocaleString("en-KE")}</span>
                </div>
                <p className="text-[var(--text-secondary)]">{entry.source_batch_id}
                  {entry.destination_batch_id ? ` → ${entry.destination_batch_id}` : ""} · {entry.reason}</p>
              </li>)}
          </ul>}
      </Card>
    </div>
  );
}
