"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, RefreshCw, Search, ShieldCheck } from "lucide-react";
import {
  Card, EmptyState, FeedbackBanner, KPI, PageHeader, StatusBadge,
} from "@/components/ui/primitives";
import { ModuleChart } from "@/components/ui/ModuleChart";
import {ModuleDocumentsShell} from "@/components/documents/ModuleDocumentsShell";
import {
  inventoryQueryString, inventoryTabs, getInventoryRiskLabel,
  type InventoryBatch, type InventoryMovement, type InventoryProduct,
  type InventoryProcurementLine, type InventoryRisk, type InventorySnapshot,
  type InventoryTab, type InventoryWarehouse,
} from "@/lib/features/inventory-module/contract";

const labels: Record<InventoryTab, string> = {
  direct: "Direct goods flow",
  batches: "Stored batches",
  products: "Product stock matrix",
  movements: "Movement ledger",
  warehouses: "Facilities",
  inbound: "Inbound bulk orders",
};
const formClass = "ui-field w-full";
const numberFormat = new Intl.NumberFormat("en-KE", { maximumFractionDigits: 3 });
const moneyFormat = new Intl.NumberFormat("en-KE", { maximumFractionDigits: 2 });
const qty = (value: number | null | undefined) => numberFormat.format(Number(value ?? 0));
const money = (value: number | null | undefined) => `KES ${moneyFormat.format(Number(value ?? 0))}`;
const today = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
function relativeExpiry(date: string | null) {
  if (!date) return "No expiry date";
  const days = Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 86400000);
  if (days < 0) return `Expired ${Math.abs(days)}d ago`;
  if (days === 0) return "Expires today";
  return `${days}d until expiry`;
}
function timestamp(value: string) {
  return new Date(value).toLocaleString("en-KE", {
    timeZone: "Africa/Nairobi", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}
function Stat({ label, value, note, warning = false }: {
  label: string; value: string; note: string; warning?: boolean;
}) {
  return <KPI label={label} value={value} sublabel={note} tone={warning ? "warning" : "neutral"} />;
}

function MovementRow({ item }: { item: InventoryMovement }) {
  const change = Number(item.quantityDelta);
  return (
    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={item.movementType} />
          <strong className="text-sm text-[var(--text-primary)]">{item.productName}</strong>
          <span className="ui-meta font-mono-tabular">{item.batchNumber}</span>
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          {item.fromWarehouseName ?? "Outside warehouse"} → {item.toWarehouseName ?? "Outside warehouse"}
          {" · "}{item.reason}
        </p>
        <p className="ui-meta">
          {item.actorName} · {timestamp(item.createdAt)}
          {item.referenceId ? ` · ${item.referenceType}: ${item.referenceId}` : ""}
        </p>
        {item.transferGroupId && <p className="ui-meta">Transfer group: {item.transferGroupId}</p>}
      </div>
      <strong className={`shrink-0 font-mono-tabular text-sm ${change < 0 ? "text-[var(--status-danger-fg)]" : "text-[var(--brand-accent)]"}`}>
        {change > 0 ? "+" : ""}{qty(change)} {item.unit}
      </strong>
    </div>
  );
}

function BatchRow({ item }: { item: InventoryBatch }) {
  const riskLabel = getInventoryRiskLabel(
    "all", item.expiryDate, item.eligible, item.qualityStatus, today, Number(item.atpQty),
  );
  return (
    <div className="grid gap-3 p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto] md:items-center">
      <div className="min-w-0">
        <p className="ui-meta font-mono-tabular">{item.batchNumber} · {item.sku}</p>
        <strong className="text-sm">{item.productName}</strong>
        <p className="ui-meta">{item.warehouseName} · Bin {item.binCode}</p>
        {item.sourceBatchId && <p className="ui-meta">Transferred from {item.sourceBatchId}</p>}
      </div>
      <div className="text-xs">
        <p>Physical <strong>{qty(item.physicalQty)}</strong> {item.unit}</p>
        <p>Reserved <strong>{qty(item.reservedQty)}</strong> {item.unit}</p>
        <p>Eligible ATP <strong className="text-[var(--brand-accent)]">{qty(item.atpQty)}</strong> {item.unit}</p>
      </div>
      <div>
        <StatusBadge status={riskLabel} tone={riskLabel === "Eligible" ? "success" : "warning"} />
        <p className="ui-meta mt-1">{relativeExpiry(item.expiryDate)}</p>
        <p className="ui-meta">Cost {money(item.unitCostKes)} / {item.unit}</p>
      </div>
      <Link href={`/inventory/controls?warehouseId=${encodeURIComponent(item.warehouseId)}&batchId=${encodeURIComponent(item.id)}`}
        className="ui-button ui-button-secondary ui-button-compact">Inspect batch <ArrowRight size={14} /></Link>
    </div>
  );
}

function ProductRow({ item, canEdit }: { item: InventoryProduct; canEdit: boolean }) {
  const low = !item.archived && item.status === "Active" && Number(item.atpQty) < Number(item.reorderPoint);
  return (
    <div className="grid gap-3 p-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] md:items-center">
      <div className="min-w-0">
        <p className="ui-meta font-mono-tabular">{item.sku} · {item.category}</p>
        <strong className="text-sm">{item.name}</strong>
        <p className="ui-meta">{item.batchCount} recorded batches · {item.status}{item.archived ? " (archived)" : ""}</p>
      </div>
      <div className="text-xs">
        <p>Physical <strong>{qty(item.physicalQty)}</strong> {item.unit}</p>
        <p>Reserved <strong>{qty(item.reservedQty)}</strong></p>
        <p>Eligible ATP <strong>{qty(item.atpQty)}</strong></p>
      </div>
      <div className="text-xs">
        <p>Reorder point: {qty(item.reorderPoint)} {item.unit}</p>
        <p>Stock value: {money(item.stockValueKes)}</p>
        <p>Institutional price: {money(item.institutionalPriceKes)} / {item.unit}</p>
        <StatusBadge status={low ? "Below safety buffer" : "Stock reviewed"}
          tone={low ? "warning" : "neutral"} />
      </div>
      {canEdit && <Link href="/products" className="ui-button ui-button-secondary ui-button-compact">
        Edit catalog <ArrowRight size={14} />
      </Link>}
    </div>
  );
}

function WarehouseRow({ item }: { item: InventoryWarehouse }) {
  return (
    <Card className="flex flex-col justify-between gap-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono-tabular text-xs font-semibold text-[var(--brand-accent)]">{item.code}</span>
          <StatusBadge status={item.status} />
        </div>
        <h3 className="ui-section-title">{item.name}</h3>
        <p className="ui-meta">{item.zoneType}{item.temperatureRange ? ` · ${item.temperatureRange}` : ""}</p>
        <div className="grid grid-cols-2 gap-3 border-t border-[var(--border-subtle)] pt-3 text-xs">
          <span>Batches <strong>{qty(item.batchCount)}</strong></span>
          <span>Tracked bins <strong>{qty(item.binCount)}</strong></span>
          <span className="col-span-2">Physical value <strong>{money(item.stockValueKes)}</strong></span>
          <span className="col-span-2">Reserved value <strong>{money(item.reservedValueKes)}</strong></span>
        </div>
      </div>
      <Link href={`/inventory/controls?warehouseId=${encodeURIComponent(item.id)}`}
        className="ui-button ui-button-secondary w-fit">Review warehouse <ArrowRight size={15} /></Link>
    </Card>
  );
}

function ProcurementRow({ item, direct }: { item: InventoryProcurementLine; direct: boolean }) {
  const incoming = Number(item.outstandingQty) > 0;
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="ui-meta font-mono-tabular">
            {direct ? item.orderNumber ?? "Customer order" : item.warehouseName ?? "Bulk warehouse"} · {item.documentNumber}
          </p>
          <h3 className="ui-section-title">{item.productName}</h3>
          <p className="ui-meta">{item.sku} · {item.supplierName}</p>
        </div>
        <StatusBadge status={item.status} tone={incoming ? "warning" : "neutral"} />
      </div>
      <div className="flex flex-wrap items-center gap-4 border-t border-[var(--border-subtle)] pt-3 text-xs">
        <span>Ordered: <strong>{qty(item.requestedQty)} {item.unit}</strong></span>
        <span>Received: <strong>{qty(item.receivedQty)} {item.unit}</strong></span>
        <span>Unreceived: <strong>{qty(item.outstandingQty)} {item.unit}</strong></span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <span className="ui-meta">
          {item.expectedDate ? `Expected ${item.expectedDate}` : "No expected receipt date"}
          {item.sourceType ? ` · ${item.sourceType}` : ""}
        </span>
        <Link href="/procurement" className="ui-button ui-button-secondary ui-button-compact">
          Procurement workspace <ArrowRight size={14} />
        </Link>
      </div>
    </Card>
  );
}

function InventoryContent() {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<InventoryTab>("direct");
  const [warehouseId, setWarehouseId] = useState("");
  const [risk, setRisk] = useState<InventoryRisk>("all");
  const [search, setSearch] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [page, setPage] = useState(1);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<InventorySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const rawTab = searchParams.get("tab");
    const initialTab: InventoryTab = rawTab === "direct-flow" ? "direct"
      : inventoryTabs.find((item) => item === rawTab) ?? "direct";
    const initialRisk = searchParams.get("filter");
    setTab(initialTab);
    if (initialRisk === "at-risk" || initialRisk === "expiring" || initialRisk === "expired") {
      setTab("batches");
      setRisk(initialRisk);
    }
    const selectedWarehouse = searchParams.get("warehouseId");
    if (selectedWarehouse) setWarehouseId(selectedWarehouse);
  }, [searchParams]);

  useEffect(() => {
    const timeout = setTimeout(() => setSearchTerm(search.trim()), 300);
    return () => clearTimeout(timeout);
  }, [search]);

  const query = useMemo(() => inventoryQueryString({
    tab, warehouseId, search: searchTerm, risk, page, pageSize: 30,
  }), [tab, warehouseId, searchTerm, risk, page]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFeedback(null);
    void fetch(`/api/bos/inventory?${query}`, {
      cache: "no-store", credentials: "same-origin", signal: controller.signal,
    }).then(async (response) => {
      const result = await response.json() as InventorySnapshot & { error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Unable to load current inventory.");
      return result;
    }).then((result) => {
      if (!controller.signal.aborted) setSnapshot(result);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setSnapshot(null);
        setFeedback(error instanceof Error ? error.message : "Inventory fetch failed.");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [query, refreshVersion]);

  const current = snapshot?.tab === tab && snapshot.page === page ? snapshot : null;
  const summary = current?.summary;
  const total = Number(current?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / 30));
  const procurementRestricted = (tab === "direct" || tab === "inbound") &&
    current?.capabilities.canSeeProcurement === false;

  function switchTab(next: InventoryTab) {
    setTab(next);
    setRisk("all");
    setSearch("");
    setPage(1);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Inventory"
        description="Live physical inventory, customer reservations, supplier goods flow and audited stock movements."
        actions={<div className="flex flex-wrap gap-2">
          <Link href="/fulfillment/stock" className="ui-button ui-button-secondary">
            Allocate & pick <ArrowRight size={15} />
          </Link>
          <Link href="/inventory/controls" className="ui-button ui-button-primary">
            Stock controls <ArrowRight size={15} />
          </Link>
        </div>} />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] p-4">
        <p className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
          <ShieldCheck size={17} className="text-[var(--brand-accent)]" />
          Database-backed inventory. No simulated batches, facilities or movements.
        </p>
        <button type="button" className="ui-button ui-button-secondary" disabled={loading}
          onClick={() => setRefreshVersion((currentValue) => currentValue + 1)}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <FeedbackBanner message={feedback} type="error" onDismiss={() => setFeedback(null)} />
      <nav aria-label="Inventory views" className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-[var(--border-subtle)] p-1">
        {inventoryTabs.map((nextTab) =>
          <button type="button" key={nextTab} aria-pressed={tab === nextTab}
            className="ui-tab shrink-0 whitespace-nowrap"
            onClick={() => switchTab(nextTab)}>
            {labels[nextTab]}
          </button>)}
      </nav>

      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <label className="ui-label space-y-1">
          <span>Warehouse scope</span>
          <select className={formClass} value={warehouseId}
            onChange={(event) => { setWarehouseId(event.target.value); setPage(1); }}>
            <option value="">All warehouses</option>
            {snapshot?.warehouses.map((wh) =>
              <option key={wh.id} value={wh.id}>{wh.code} · {wh.name} ({wh.status})</option>)}
          </select>
        </label>
        <label className="ui-label space-y-1">
          <span>Search {labels[tab].toLowerCase()}</span>
          <span className="relative block">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input type="search" className={formClass + " pl-9"} value={search}
              maxLength={120} placeholder="SKU, batch, product, order or facility"
              onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
          </span>
        </label>
      </div>

      {loading && <p role="status" className="ui-meta">Loading verified inventory from Supabase…</p>}

      {summary && <div className="space-y-4">
        <div className="bento-metrics">
          <Stat label="Allocatable SKUs" value={qty(summary.availableSkus)} note="Eligible stock after reservations" />
          <Stat label="Reserved SKUs" value={qty(summary.reservedSkus)} note="Customer orders awaiting pick" />
          <Stat label="Below reorder point" value={qty(summary.lowStockSkus)} note="Active products below configured buffer" warning={summary.lowStockSkus > 0} />
          <Stat label="Expiring in 7 days" value={qty(summary.expiringBatches)} note="Physical batches with expiry dates" warning={summary.expiringBatches > 0} />
          <Stat label="Expired batches" value={qty(summary.expiredBatches)} note="Not eligible for allocation" warning={summary.expiredBatches > 0} />
          <Stat label="Physical stock value" value={money(summary.stockValueKes)} note="Recorded batch cost × on-hand" />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm text-[var(--text-secondary)]">
          <span>Allocatable value: <strong>{money(summary.availableValueKes)}</strong></span>
          <span>Quality holds: <strong>{qty(summary.quarantinedBatches)} lots</strong></span>
          {summary.inboundPoCount !== null &&
            <span>Open inbound POs: <strong>{qty(summary.inboundPoCount)}</strong></span>}
          <span>Recorded batches: <strong>{qty(summary.batchCount)}</strong></span>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {summary.categoryValue.length > 0 &&
            <ModuleChart title="Physical stock value by category"
              subtitle="Actual on-hand batch value (KES)"
              data={summary.categoryValue} xKey="category"
              series={[{ key: "value", label: "Stock value (KES)" }]} layout="vertical" />}
          {summary.movementMix.length > 0 &&
            <ModuleChart title="Physical ledger entries"
              subtitle="Transfer movements have an outbound and inbound entry"
              data={summary.movementMix} xKey="type"
              series={[{ key: "count", label: "Ledger entries" }]} />}
        </div>
      </div>}

      {tab === "batches" &&
        <div className="flex flex-wrap gap-2">
          {(["all", "at-risk", "expiring", "expired", "unavailable"] as InventoryRisk[]).map((nextRisk) =>
            <button type="button" key={nextRisk} className="ui-tab whitespace-nowrap"
              aria-pressed={risk === nextRisk}
              onClick={() => { setRisk(nextRisk); setPage(1); }}>
              {nextRisk === "all" ? "All batches" : nextRisk === "at-risk" ? "At risk" :
                nextRisk === "expiring" ? "Expiring ≤7d" :
                nextRisk === "expired" ? "Expired" : "Unavailable"}
            </button>)}
        </div>}

      {!loading && current && <section aria-label={labels[tab]} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="ui-section-title">{labels[tab]}</h2>
          <span className="ui-meta">{qty(total)} persisted records · Page {page} of {pages}</span>
        </div>
        {procurementRestricted ?
          <Card><p className="text-sm text-[var(--text-secondary)]">
            Direct and inbound purchasing records require procurement.view permission.
            No purchasing data is displayed for this role.
          </p></Card>
        : current.items.length === 0 ?
          <EmptyState title="No persisted records found"
            description={searchTerm || warehouseId || risk !== "all"
              ? "Nothing matches these filters. Clear the search or warehouse scope."
              : "This view has no live database records yet. Demonstration data is intentionally hidden."} />
        : tab === "warehouses" ?
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {(current.items as InventoryWarehouse[]).map((item) =>
              <WarehouseRow key={item.id} item={item} />)}
          </div>
        : tab === "direct" || tab === "inbound" ?
          <div className="grid gap-3 lg:grid-cols-2">
            {(current.items as InventoryProcurementLine[]).map((item, index) =>
              <ProcurementRow key={item.documentId + item.sku + index} item={item}
                direct={tab === "direct"} />)}
          </div>
        : <Card padding="p-0" className="divide-y divide-[var(--border-subtle)] overflow-hidden">
          {tab === "batches" && (current.items as InventoryBatch[]).map((item) =>
            <BatchRow key={item.id} item={item} />)}
          {tab === "products" && (current.items as InventoryProduct[]).map((item) =>
            <ProductRow key={item.id} item={item} canEdit={current.capabilities.canEditProducts} />)}
          {tab === "movements" && (current.items as InventoryMovement[]).map((item) =>
            <MovementRow key={item.id} item={item} />)}
        </Card>}
        {total > 30 && <div className="flex items-center justify-between gap-3">
          <button className="ui-button ui-button-secondary" type="button"
            disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
            Previous
          </button>
          <span className="ui-meta">Showing {qty((page - 1) * 30 + 1)}–{qty(Math.min(page * 30, total))} of {qty(total)}</span>
          <button className="ui-button ui-button-secondary" type="button"
            disabled={page >= pages} onClick={() => setPage((value) => value + 1)}>
            Next
          </button>
        </div>}
      </section>}

      <p className="ui-meta">
        Inventory is calculated from Supabase stock batches and append-only movements. ATP excludes
        expired, quarantined, inactive and otherwise ineligible stock. Direct procurement never
        enters a warehouse. Purchasing receipts and customer delivery acceptance are separate workflows.
      </p>
    </div>
  );
}

export default function InventoryPage() {
  return <Suspense fallback={<div className="p-8 text-sm text-[var(--text-secondary)]">
    Loading Inventory…
  </div>}><ModuleDocumentsShell module="inventory"><InventoryContent /></ModuleDocumentsShell></Suspense>;
}
