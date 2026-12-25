"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { customerDeliveryLocation } from "@/components/orders/order-presentation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ChevronDown, ChevronLeft, ChevronRight, Plus, RefreshCw, Search, ArrowLeft } from "lucide-react";
import { Card, KPI, Modal, PageHeader, StatusBadge, EmptyState } from "@/components/ui/primitives";
import type { FulfillmentSnapshot, FulfillmentOrder, FulfillmentLine } from "@/lib/features/fulfillment/contract";

const endpoint = "/api/bos/fulfillment";
const pageSize = 10;
const formatKes = (value: number) => "KES " + Number(value).toLocaleString("en-KE", { maximumFractionDigits: 2 });
const formatQty = (value: number) => Number(value).toLocaleString("en-KE", { maximumFractionDigits: 3 });
const dateLabel = (value: string) => {
  if (!value) return "Not scheduled";
  // Requested delivery is a DATE, never convert it into a fabricated appointment time.
  return new Date(value.slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-KE", {
    timeZone: "Africa/Nairobi", day: "numeric", month: "short", year: "numeric",
  });
};
const nextBusinessDate = () => {
  const date = new Date(Date.now() + 86400000);
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
};
const incomplete = (status: string) => !["Draft", "Delivered", "Closed", "Cancelled"].includes(status);
type OrderLineDraft = { productId: string; quantity: string; price: string };

async function readOrders(orderId?: string, signal?: AbortSignal): Promise<FulfillmentSnapshot> {
  const query = orderId ? "?orderId=" + encodeURIComponent(orderId) : "";
  const response = await fetch(endpoint + query, { cache: "no-store", credentials: "same-origin", signal });
  const result = await response.json() as FulfillmentSnapshot & { error?: string };
  if (!response.ok || !result.ok) throw new Error(result.error ?? "Unable to retrieve persistent orders.");
  return result;
}

function OrderProducts({ lines }: { lines: FulfillmentLine[] }) {
  return (
    <div className="overflow-x-auto border border-[var(--border-subtle)]">
      <table className="ui-table min-w-full text-left">
        <thead><tr><th className="px-5 py-3">Product</th><th className="px-5 py-3">Quantity</th><th className="px-5 py-3">Unit price</th><th className="px-5 py-3">Line total</th></tr></thead>
        <tbody>{lines.map((line) => (
          <tr key={line.id}>
            <td className="px-5 py-4"><span className="font-medium">{line.productName}</span></td>
            <td className="px-5 py-4">{formatQty(line.orderedQty)} {line.unit}</td>
            <td className="px-5 py-4">{formatKes(line.unitPriceKes)}</td>
            <td className="px-5 py-4 font-medium">{formatKes(line.orderedQty * line.unitPriceKes)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function PersistentOrdersWorkspace({ detailOrderId, createOnly = false, onCreateClose, onCreated }: { detailOrderId?: string; createOnly?: boolean; onCreateClose?: () => void; onCreated?: () => void }) {
  const reducedMotion = useReducedMotion();
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<FulfillmentSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(createOnly);
  const [saving, setSaving] = useState(false);
  const [createError, setCreateError] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(nextBusinessDate);
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [addressLoading, setAddressLoading] = useState(false);
  const [addressError, setAddressError] = useState("");
  const [approvedPrices, setApprovedPrices] = useState<Record<string,number>>({});
  const [priceSources, setPriceSources] = useState<Record<string,string>>({});
  const [pricingLoading, setPricingLoading] = useState(false);
  const [pricingError, setPricingError] = useState("");
  const addressRequest = useRef(0);
  const [items, setItems] = useState<OrderLineDraft[]>([{ productId: "", quantity: "", price: "" }]);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => { if (!detailOrderId && !createOnly) { const customer = new URLSearchParams(window.location.search).get("customer"); if (customer) setSearch(customer); } }, [detailOrderId, createOnly]);
  const [filterStatus, setFilterStatus] = useState("All");
  const [sort, setSort] = useState<"newest" | "delivery_soon" | "delivery_late">("newest");
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [lineCache, setLineCache] = useState<Record<string, FulfillmentLine[]>>({});
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const inFlight = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!customerId) { setApprovedPrices({}); setPriceSources({}); setPricingError(""); return; }
    let active=true;
    const fetchPricing=async()=>{
      setPricingLoading(true);setPricingError("");setApprovedPrices({});setPriceSources({});
      const db=createSupabaseBrowserClient();
      const {data:customer,error:customerError}=await db.from("customers").select("is_institutional").eq("id",customerId).single();
      if(!active)return;
      if(customerError||!customer){setPricingError("Unable to verify selected customer pricing.");setPricingLoading(false);return;}
      if(!customer.is_institutional){
        setItems(previous=>previous.map(item=>item.productId?{...item,price:String(snapshot?.products.find(p=>p.id===item.productId)?.priceKes??"")}:item));
        setPricingLoading(false);return;
      }
      const {data,error}=await db.rpc("get_customer_order_prices",{
        p_customer_id:customerId,p_delivery_date:deliveryDate
      });
      if(!active)return;
      if(error){setPricingError("Unable to verify accepted quote and institutional prices: "+error.message);setPricingLoading(false);return;}
      const effective:Record<string,number>={},locked:Record<string,number>={},sources:Record<string,string>={};
      for(const row of data??[]){
        const price=Number(row.unit_price_kes);
        if(!Number.isFinite(price)||price<=0)continue;
        effective[row.product_id]=price;
        const source=String(row.price_source);
        sources[row.product_id]=source+(row.price_reference?" · "+row.price_reference:"");
        if(source==="Approved quote"||source==="Approved agreement"||source==="Institutional catalog")locked[row.product_id]=price;
      }
      setApprovedPrices(locked);setPriceSources(sources);
      setItems(previous=>previous.map(item=>item.productId?{
        ...item,price:String(effective[item.productId]??snapshot?.products.find(p=>p.id===item.productId)?.priceKes??"")
      }:item));
      setPricingLoading(false);
    };
    void fetchPricing();
    return()=>{active=false;};
  },[customerId,deliveryDate,snapshot?.products]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await readOrders(detailOrderId, signal);
      if (signal?.aborted) return;
      setSnapshot(result);
      if (detailOrderId) setLineCache((old) => ({ ...old, [detailOrderId]: result.lines.filter((l) => l.orderId === detailOrderId) }));
      // Keep the shell's persistent navigation badge in sync after a refresh.
      window.dispatchEvent(new CustomEvent("agrohub:orders-updated"));
    } catch (cause) {
      if (!signal?.aborted) {
        setSnapshot(null);
        setError(cause instanceof Error ? cause.message : "Order data is unavailable.");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [detailOrderId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refresh]);

  const fetchLines = useCallback(async (orderId: string) => {
    if (inFlight.current.has(orderId)) return;
    inFlight.current.add(orderId);
    try {
      const result = await readOrders(orderId);
      setLineCache((old) => ({ ...old, [orderId]: result.lines.filter((line) => line.orderId === orderId) }));
      setLineErrors((old) => ({ ...old, [orderId]: "" }));
    } catch (cause) {
      setLineErrors((old) => ({ ...old, [orderId]: cause instanceof Error ? cause.message : "Unable to load products." }));
    } finally {
      inFlight.current.delete(orderId);
    }
  }, []);

  const orders = snapshot?.orders ?? [];
  const isLimited = orders.length >= 100;
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const selected = orders.filter((order) =>
      (filterStatus === "All" || order.status === filterStatus) &&
      (!query || [order.number, order.customerName, order.status].some((value) => value.toLowerCase().includes(query)))
    );
    return [...selected].sort((a, b) =>
      sort === "newest" ? b.date.localeCompare(a.date) || b.id.localeCompare(a.id)
      : sort === "delivery_soon" ? a.requestedDate.localeCompare(b.requestedDate)
      : b.requestedDate.localeCompare(a.requestedDate)
    );
  }, [orders, search, filterStatus, sort]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pages);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const statuses = useMemo(() => [...new Set(orders.map((order) => order.status))].sort(), [orders]);
  const activeOrders = orders.filter((order) => incomplete(order.status));
  const selected = detailOrderId ? orders.find((order) => order.id === detailOrderId) : undefined;

  // Existing snapshot returns lines for just one order. Fetch visible rows with
  // a bounded concurrency budget so the Products column is backed by real lines.
  useEffect(() => {
    if (!snapshot || detailOrderId) return;
    let cancelled = false;
    const missing = visible.map((order) => order.id).filter((id) => !Object.hasOwn(lineCache, id) && !lineErrors[id]);
    const workers = Array.from({ length: Math.min(2, missing.length) }, async (_, index) => {
      for (let i = index; i < missing.length; i += 2) {
        if (cancelled) return;
        await fetchLines(missing[i]);
      }
    });
    void Promise.all(workers);
    return () => { cancelled = true; };
    // Trigger when the page/filter changes; the cache updates independently.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, detailOrderId, currentPage, search, filterStatus, sort, fetchLines]);

  async function selectCustomer(value: string) {
    const request = ++addressRequest.current;
    setCustomerId(value);
    setDeliveryAddress("");
    setAddressError("");
    setAddressLoading(false);
    if (!value) return;
    setAddressLoading(true);
    try {
      // The persisted customer record owns the destination; the order form must
      // not substitute its own city or reuse an address from another customer.
      const { data, error } = await createSupabaseBrowserClient()
        .from("customers")
        .select("county, delivery_zone")
        .eq("id", value)
        .single();
      if (error) throw error;
      const destination = customerDeliveryLocation(data);
      if (!destination) throw new Error("Customer delivery location is incomplete.");
      if (request === addressRequest.current) setDeliveryAddress(destination);
    } catch {
      if (request === addressRequest.current) {
        setAddressError("The customer's saved delivery location could not be retrieved. Check customer access or complete the customer record.");
      }
    } finally {
      if (request === addressRequest.current) setAddressLoading(false);
    }
  }

  function updateItem(index: number, patch: Partial<OrderLineDraft>) {
    setItems((previous) => previous.map((entry, i) => i === index ? { ...entry, ...patch } : entry));
  }
  const draftTotal = items.reduce((total, item) => total + (Number(item.quantity) || 0) * (Number(item.price) || 0), 0);

  async function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !snapshot?.capabilities.canCreateOrder || !customerId || !deliveryAddress.trim() || addressLoading || addressError || pricingLoading || pricingError) return;
    const payload = {
      action: "create_order",
      order: {
        customer_id: customerId, channel: "Institutional Contract", status: "Confirmed",
        requested_delivery_date: deliveryDate, delivery_address: deliveryAddress,
        lines: items.map((item) => ({
          product_id: item.productId, quantity: Number(item.quantity), unit_price_kes: Number(item.price),
        })),
      },
    };
    const signature = JSON.stringify(payload);
    const key = pending.current?.signature === signature ? pending.current.key : crypto.randomUUID();
    pending.current = { signature, key };
    setSaving(true);
    setCreateError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: key }),
      });
      const result = await response.json() as { ok: boolean; error?: string; retryable?: boolean; result?: { orderId?: string } };
      if (!response.ok || !result.ok) {
        if (result.retryable === false) pending.current = null;
        throw new Error(result.error ?? "Unable to create the persisted order.");
      }
      pending.current = null;
      setCreateOpen(false);
      onCreated?.();
      onCreateClose?.();
      setItems([{ productId: "", quantity: "", price: "" }]);
      setCustomerId("");
      setDeliveryAddress("");
      setAddressError("");
      setNotice("Order saved successfully. The persisted order list has been refreshed.");
      setPage(1);
      setSearch("");
      setFilterStatus("All");
      setRefresh((previous) => previous + 1);
      window.dispatchEvent(new CustomEvent("agrohub:orders-updated"));
    } catch (cause) {
      setCreateError(cause instanceof Error ? cause.message : "Unable to save order.");
    } finally {
      setSaving(false);
    }
  }

  const selectExpanded = (orderId: string) => {
    setExpandedId((previous) => previous === orderId ? null : orderId);
    if (!Object.hasOwn(lineCache, orderId)) void fetchLines(orderId);
  };

  const numberOfLines = (id: string) =>
    Object.hasOwn(lineCache, id) ? String(lineCache[id].length) : lineErrors[id] ? "Unavailable" : "Loading…";

  return (
    <div className={createOnly ? "" : "space-y-6"}>
      {!createOnly && <>
      <PageHeader
        title={detailOrderId ? selected ? "Order " + selected.number : "Order details" : "Customer orders"}
        description={detailOrderId ? "Persistent customer order and its verified operational records." : "Review persistent customer orders, delivery requirements, and progress."}
        actions={detailOrderId
          ? <Link href="/orders" className="ui-button ui-button-secondary"><ArrowLeft size={16} /> All orders</Link>
          : <div className="flex flex-wrap gap-2">
              <button type="button" className="ui-button ui-button-secondary" onClick={() => setRefresh((previous) => previous + 1)} disabled={loading}><RefreshCw size={16}/> Refresh</button>
              {snapshot?.capabilities.canCreateOrder && <button type="button" className="ui-button ui-button-primary" onClick={() => setCreateOpen(true)}><Plus size={16}/> Create Order</button>}
            </div>}
      />
      {notice && <p role="status" className="rounded-[var(--radius-card)] border border-[var(--status-success-border)] bg-[var(--status-success-bg)] p-3 text-sm text-[var(--status-success-fg)]">{notice}</p>}
      {error && <div role="alert" className="rounded-[var(--radius-card)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-4 text-sm text-[var(--status-danger-fg)]">{error} <button type="button" className="ui-button ui-button-secondary ml-3" onClick={() => setRefresh((v) => v + 1)}>Retry</button></div>}
      {loading && <p role="status" className="ui-meta">Loading persistent orders…</p>}
      {snapshot && !detailOrderId && <>
        <div className="bento-metrics">
          <KPI label="Orders in loaded window" value={orders.length.toLocaleString("en-KE")} sublabel={isLimited ? "Latest 100 records; not all-time total" : "Current persistent records"} />
          <KPI label="Unfulfilled" value={activeOrders.length.toLocaleString("en-KE")} sublabel={isLimited ? "Within latest 100 only" : "Excludes draft and completed orders"} />
          <KPI label="Delivered / closed" value={orders.filter((order) => ["Delivered", "Closed"].includes(order.status)).length.toLocaleString("en-KE")} sublabel={isLimited ? "Within latest 100 only" : "Persisted statuses"} />
          <KPI label="Order value" value={formatKes(orders.reduce((total, order) => total + Number(order.totalKes), 0))} sublabel={isLimited ? "Latest 100 orders only" : "Order totals, not collected revenue"} />
        </div>
        <Card padding="p-4 sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="ui-section-title">All visible orders</h2><p className="ui-meta">Based on persistent orders returned by the existing fulfillment service.</p></div>
            <span className="ui-meta" role="status">{filtered.length} matching order{filtered.length === 1 ? "" : "s"}</span>
          </div>
          {isLimited && <p role="note" className="mb-4 rounded-[var(--radius-card)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-3 text-sm text-[var(--status-warning-fg)]">The existing API exposes the latest 100 orders. Counts, search and pagination here apply to this window, not the complete order history. Full database pagination requires a future read-model enhancement.</p>}
          <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <label className="relative"><span className="sr-only">Search order number, customer, or status</span><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]"/><input className="ui-field w-full pl-9" placeholder="Search orders or customers…" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }}/></label>
            <label className="flex items-center gap-2 text-sm"><span className="sr-only">Filter order status</span><select className="ui-field" value={filterStatus} onChange={(event) => { setFilterStatus(event.target.value); setPage(1); }}><option value="All">All statuses</option>{statuses.map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
            <label className="flex items-center gap-2 text-sm"><span className="sr-only">Sort orders</span><select className="ui-field" value={sort} onChange={(event) => { setSort(event.target.value as typeof sort); setPage(1); }}><option value="newest">Newest first</option><option value="delivery_soon">Delivery date: earliest</option><option value="delivery_late">Delivery date: latest</option></select></label>
          </div>
          {filtered.length === 0 ? <EmptyState title="No matching orders" description="Try another search or filter. New orders appear here once saved to the database."/> :
            <div className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)]"><table className="ui-table min-w-full text-left">
              <thead className="bg-[var(--bg-canvas)]"><tr>{["Order", "Customer", "Products", "Price", "Expected delivery", "Status", ""].map((label, index) => <th key={index} scope="col" className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-[var(--text-secondary)]">{label || <span className="sr-only">Expand products</span>}</th>)}</tr></thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">{visible.map((order) => (
                <OrderRow key={order.id} order={order} open={expandedId === order.id} toggle={() => selectExpanded(order.id)} lines={lineCache[order.id]} lineCount={numberOfLines(order.id)} lineError={lineErrors[order.id]} reducedMotion={Boolean(reducedMotion)} />
              ))}</tbody>
            </table></div>
          }
          {filtered.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
            <span className="ui-meta">Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filtered.length)} of {filtered.length}{isLimited ? " loaded" : ""}</span>
            <div className="flex items-center gap-2"><button className="ui-button ui-button-secondary ui-button-compact" type="button" disabled={currentPage <= 1} onClick={() => { setPage(currentPage - 1); setExpandedId(null); }} aria-label="Previous orders page"><ChevronLeft size={16}/></button><span className="ui-meta">Page {currentPage} of {pages}</span><button className="ui-button ui-button-secondary ui-button-compact" type="button" disabled={currentPage >= pages} onClick={() => { setPage(currentPage + 1); setExpandedId(null); }} aria-label="Next orders page"><ChevronRight size={16}/></button></div>
          </div>}
        </Card>
      </>}
      {detailOrderId && snapshot && (
        !selected ? <EmptyState title="Order not found in the current read window" description="This existing read model lists only the latest 100 orders. The selected order may be older or unavailable."/> :
        <>
          <Card padding="p-4 sm:p-5">
            <h2 className="ui-section-title mb-3">Order summary</h2>
            <dl className="grid gap-4 sm:grid-cols-2">
              {[["Order", selected.number],["Customer", selected.customerName],["Status", selected.status],["Order date", dateLabel(selected.date)],["Expected delivery", dateLabel(selected.requestedDate) + " · time not specified"],["Delivery address", selected.deliveryAddress || "Not provided"],["Payment status", selected.paymentStatus],["Order value", formatKes(selected.totalKes)]].map(([title, value]) => <div key={title}><dt className="ui-meta">{title}</dt><dd className="mt-1 text-sm font-medium">{value}</dd></div>)}
            </dl>
          </Card>
          <Card className="!rounded-lg" padding="p-4 sm:p-5"><h2 className="ui-section-title mb-3">Ordered products</h2>{lineCache[selected.id] ? <OrderProducts lines={lineCache[selected.id]}/> : <p role="status" className="ui-meta">Loading order lines…</p>}</Card>
          <Card padding="p-4 sm:p-5">
            <h2 className="ui-section-title mb-3">Order fulfillment progress</h2>
            <p className="ui-meta mb-4">These quantities and records come from the existing persisted order read model.</p>
            <div className="overflow-x-auto">
              <table className="ui-table min-w-full text-left">
                <thead><tr><th>Product</th><th>Ordered</th><th>Verified accepted</th><th>Warehouse committed</th><th>Direct committed</th><th>Unallocated</th></tr></thead>
                <tbody>{(lineCache[selected.id] ?? []).map((line) => <tr key={line.id}><td>{line.productName}</td><td className="px-5 py-4">{formatQty(line.orderedQty)} {line.unit}</td><td>{formatQty(line.fulfilledQty)}</td><td>{formatQty(line.warehouseCommittedQty)}</td><td>{formatQty(line.directCommittedQty)}</td><td>{formatQty(line.unallocatedQty)}</td></tr>)}</tbody>
              </table>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <div><p className="ui-meta">Verified fulfillment sources</p><p className="font-semibold">{snapshot.sources.length}</p></div>
              <div><p className="ui-meta">Packing records</p><p className="font-semibold">{snapshot.packs.length}</p></div>
              <div><p className="ui-meta">Proofs of delivery</p><p className="font-semibold">{snapshot.pods.filter((pod) => pod.orderId === selected.id).length}</p></div>
            </div>
          </Card>
          <Card padding="p-4 sm:p-5"><h2 className="ui-section-title mb-2">Related operations</h2><p className="ui-meta mb-4">Sourcing, packing, dispatch and POD verification are managed in their respective workspaces.</p><div className="flex flex-wrap gap-2"><Link href="/procurement" className="ui-button ui-button-secondary">Procurement</Link><Link href="/fulfillment" className="ui-button ui-button-secondary">Fulfillment</Link><Link href="/deliveries" className="ui-button ui-button-secondary">Deliveries</Link><Link href="/invoices" className="ui-button ui-button-secondary">Invoices</Link></div></Card>
        </>
      )}
      </>}
      {!detailOrderId && <Modal open={createOpen} onClose={() => { if (!saving) { setCreateOpen(false); onCreateClose?.(); } }} title="Create Order" subtitle="Confirmed orders enter the existing persistent sourcing and fulfillment workflow." size="xl" allowBackdropClose={!saving} allowEscapeClose={!saving}>
        <form onSubmit={(event) => void createOrder(event)} className="space-y-4">
          {createError && <p role="alert" className="rounded-[var(--radius-card)] border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-3 text-sm text-[var(--status-danger-fg)]">{createError} Retry unchanged values if the outcome is uncertain.</p>}
          <label className="ui-label block">Customer<select className="ui-field mt-1 w-full" required value={customerId} onChange={(event) => void selectCustomer(event.target.value)}><option value="">Choose a customer</option>{snapshot?.customers.map((customer) => <option value={customer.id} key={customer.id}>{customer.name}</option>)}</select></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="ui-label block">Requested delivery date<input className="ui-field mt-1 w-full" type="date" required value={deliveryDate} onChange={(event) => setDeliveryDate(event.target.value)}/><span className="ui-meta mt-1 block">The current backend accepts a date only.</span></label>
            <label className="ui-label block">Customer delivery location
              <input className="ui-field mt-1 w-full border-[var(--brand-accent)] bg-[var(--bg-subtle)] font-medium" required readOnly aria-readonly="true" value={addressLoading ? "Loading saved customer location…" : deliveryAddress} placeholder="Select a customer to load their location" onFocus={(event) => event.currentTarget.select()} />
              <span className="ui-meta mt-1 block">Auto-filled from the customer's saved delivery zone and county; editing is disabled.</span>
              {addressError && <span role="alert" className="mt-1 block text-sm text-[var(--status-danger-fg)]">{addressError}</span>}
            </label>
          </div>
          <div className="space-y-3"><h3 className="ui-section-title">Products</h3>{pricingLoading&&<p className="ui-meta">Checking accepted quotations and customer prices…</p>}{pricingError&&<p role="alert" className="ui-meta">{pricingError}</p>}{items.map((item, index) => (
            <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-3" key={index}>
              <label className="ui-label block">Product<select className="ui-field mt-1 w-full" required value={item.productId} onChange={(event) => { const id = event.target.value; updateItem(index, { productId: id, price: String(approvedPrices[id] ?? snapshot?.products.find((product) => product.id === id)?.priceKes ?? "") }); }}><option value="">Choose product</option>{snapshot?.products.map((product) => <option value={product.id} key={product.id}>{product.name} · {product.unit}</option>)}</select></label>
              <div className="grid gap-3 sm:grid-cols-2"><label className="ui-label block">Quantity<input className="ui-field mt-1 w-full" type="number" step=".001" min=".001" required value={item.quantity} onChange={(event) => updateItem(index, { quantity: event.target.value })}/></label><label className="ui-label block">Unit price (KES)<input className="ui-field mt-1 w-full" type="number" step=".01" min=".01" required readOnly={approvedPrices[item.productId]!==undefined} value={item.price} onChange={(event) => {if(approvedPrices[item.productId]===undefined)updateItem(index, { price: event.target.value });}}/></label></div>
              <div className="flex items-center justify-between gap-2"><span className="ui-meta">{priceSources[item.productId]?priceSources[item.productId]+" · ":""}Line total: {formatKes((Number(item.quantity) || 0) * (Number(item.price) || 0))}</span>{items.length > 1 && <button type="button" className="ui-button ui-button-secondary ui-button-compact" onClick={() => setItems((old) => old.filter((_, i) => i !== index))}>Remove</button>}</div>
            </div>
          ))}</div>
          <button type="button" className="ui-button ui-button-secondary" onClick={() => setItems((old) => [...old, { productId: "", quantity: "", price: "" }])} disabled={items.length >= 100}><Plus size={16}/> Add product</button>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4"><div><span className="ui-meta">Estimated order total</span><p className="text-lg font-semibold">{formatKes(draftTotal)}</p></div><div className="flex items-center gap-2"><button type="button" className="ui-button ui-button-secondary" disabled={saving} onClick={() => { setCreateOpen(false); onCreateClose?.(); }}>Cancel</button><button type="submit" className="ui-button ui-button-primary" disabled={saving || addressLoading || !!addressError || pricingLoading || !!pricingError || !deliveryAddress || !customerId || !items.length}>{saving ? "Saving…" : "Save confirmed order"}</button></div></div>
        </form>
      </Modal>}
    </div>
  );
}

function OrderRow({ order, open, toggle, lines, lineCount, lineError, reducedMotion }: {
  order: FulfillmentOrder; open: boolean; toggle: () => void; lines?: FulfillmentLine[];
  lineCount: string; lineError?: string; reducedMotion: boolean;
}) {
  const router = useRouter();
  const openDetails = () => router.push("/orders/" + encodeURIComponent(order.id));
  return <>
    <tr
      className="cursor-pointer hover:bg-[var(--bg-canvas)] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]"
      tabIndex={0}
      aria-label={"View details for order " + order.number}
      onClick={openDetails}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          openDetails();
        }
      }}
    >
      <td className="px-4 py-3 text-xs font-semibold text-[var(--text-primary)]">{order.number}</td>
      <td className="px-4 py-3 text-xs font-medium">{order.customerName}</td>
      <td className="px-4 py-3 text-xs">{lineCount}</td>
      <td className="px-4 py-3 text-xs font-mono font-medium whitespace-nowrap">{formatKes(order.totalKes)}</td>
      <td className="px-4 py-3 text-xs"><span className="whitespace-nowrap">{dateLabel(order.requestedDate)}</span><span className="ui-meta block">Time not specified</span></td>
      <td className="px-4 py-3 text-xs"><StatusBadge status={order.status}/></td>
      <td className="px-4 py-3 text-right">
        <button type="button" className="ui-button ui-button-ghost ui-button-compact" onClick={(event) => { event.stopPropagation(); toggle(); }} aria-expanded={open} aria-controls={"order-products-" + order.id} aria-label={(open ? "Hide products for " : "Show products for ") + order.number}>
          <ChevronDown size={16} className={"transition-transform duration-200 " + (open ? "rotate-180" : "")}/>
        </button>
      </td>
    </tr>
    <tr><td colSpan={7} className="!p-0">
      <AnimatePresence initial={false}>
        {open && <motion.div id={"order-products-" + order.id} initial={reducedMotion ? false : { height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={reducedMotion ? undefined : { height: 0, opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.16, 1, 0.3, 1] }} className="overflow-hidden">
          <div className="bg-[var(--bg-canvas)] px-5 py-5 sm:px-8 sm:py-6">
            {lineError ? <p role="alert" className="text-sm text-[var(--status-danger-fg)]">{lineError}</p> : lines ? <OrderProducts lines={lines}/> : <p role="status" className="ui-meta">Loading products…</p>}
          </div>
        </motion.div>}
      </AnimatePresence>
    </td></tr>
  </>;
}
