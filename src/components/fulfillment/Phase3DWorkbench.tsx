"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import { DirectSourcingPanel } from "./DirectSourcingPanel";
import type {
  FulfillmentAction,
  FulfillmentSnapshot,
  FulfillmentLine,
  FulfillmentPod,
} from "@/lib/features/fulfillment/contract";

type Section = "orders" | "fulfillment" | "deliveries";
type DraftAction = FulfillmentAction extends infer T
  ? T extends FulfillmentAction
    ? Omit<T, "idempotencyKey">
    : never
  : never;
type RecordItem = { productId: string; quantity: string; price: string };
const endpoint = "/api/bos/fulfillment";
const format = new Intl.NumberFormat("en-KE", { maximumFractionDigits: 3 });
const cash = new Intl.NumberFormat("en-KE", { maximumFractionDigits: 2 });
const n = (x: number | undefined | null) => format.format(Number(x ?? 0));
const money = (x: number | undefined | null) =>
  "KES " + cash.format(Number(x ?? 0));
const tomorrow = () =>
  new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const input =
  "w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-sm text-[var(--text-primary)]";
const button =
  "rounded-xl bg-[var(--text-primary)] px-4 py-2.5 text-sm font-medium text-[var(--surface)] disabled:opacity-50";
const secondary =
  "rounded-xl border border-[var(--border-subtle)] px-4 py-2.5 text-sm font-medium";
const panel =
  "rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-5 space-y-4";
const label =
  "block space-y-1 text-xs font-medium text-[var(--text-secondary)]";
function Select({
  value,
  onChange,
  options,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={input}
    >
      <option value="">{placeholder}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
function Notice({ text, kind }: { text: string; kind: "success" | "error" }) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className="rounded-xl border border-[var(--border-subtle)] p-4 text-sm"
    >
      <strong>
        {kind === "success"
          ? "Committed successfully"
          : "Operation needs attention"}
      </strong>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </div>
  );
}
function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed border-[var(--border-subtle)] p-5 text-sm text-[var(--text-secondary)]">
      {children}
    </p>
  );
}
function heading(title: string, description: string) {
  return (
    <div className="space-y-1">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-[var(--text-secondary)]">{description}</p>
    </div>
  );
}
function dateTime(v: string | undefined | null) {
  if (!v) return "Not scheduled";
  return new Date(v).toLocaleString("en-KE");
}
const status = (s: string) => (
  <span className="rounded-lg border border-[var(--border-subtle)] px-2 py-1 text-xs">
    {s}
  </span>
);

export function Phase3DWorkbench({ section }: { section: Section }) {
  const [snapshot, setSnapshot] = useState<FulfillmentSnapshot | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [selectedRunId, setSelectedRunId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [alert, setAlert] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [customerId, setCustomerId] = useState("");
  const [deliveryDate, setDeliveryDate] = useState(tomorrow());
  const [deliveryAddress, setDeliveryAddress] = useState("Nairobi, Kenya");
  const [orderItems, setOrderItems] = useState<RecordItem[]>([
    { productId: "", quantity: "", price: "" },
  ]);
  const [packAmounts, setPackAmounts] = useState<Record<string, string>>({});
  const [driverName, setDriverName] = useState("");
  const [driverLicense, setDriverLicense] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [vehicleReg, setVehicleReg] = useState("");
  const [vehicleCapacity, setVehicleCapacity] = useState("");
  const [driverId, setDriverId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [stopPackId, setStopPackId] = useState("");
  const [stopAddress, setStopAddress] = useState("");
  const [recipient, setRecipient] = useState("");
  const [recipientRole, setRecipientRole] = useState("");
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [evidenceUrlsInput, setEvidenceUrlsInput] = useState("");
  const [podQuantities, setPodQuantities] = useState<
    Record<string, { received: string; accepted: string; rejected: string }>
  >({});
  const [verificationNotes, setVerificationNotes] = useState("");
  const [resolution, setResolution] = useState<
    "Accept Final Quantities" | "Schedule Re-delivery"
  >("Accept Final Quantities");
  const [replacementDate, setReplacementDate] = useState(tomorrow());
  const [podToVerify, setPodToVerify] = useState("");
  const pending = useRef<{ signature: string; key: string } | null>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (selectedOrderId) p.set("orderId", selectedOrderId);
    if (selectedRunId) p.set("runId", selectedRunId);
    return p.toString();
  }, [selectedOrderId, selectedRunId]);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(endpoint + (query ? "?" + query : ""), {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      const result = (await response.json()) as FulfillmentSnapshot & {
        error?: string;
      };
      if (!response.ok || !result.ok)
        throw new Error(
          result.error ?? "Unable to load persisted fulfillment.",
        );
      setSnapshot(result);
      if (!selectedOrderId && result.selectedOrderId)
        setSelectedOrderId(result.selectedOrderId);
      if (!selectedRunId && result.selectedRunId)
        setSelectedRunId(result.selectedRunId);
      return result;
    },
    [query, selectedOrderId, selectedRunId],
  );
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void load(controller.signal)
      .catch((e) => {
        if (!controller.signal.aborted) {
          setSnapshot(null);
          setAlert({
            kind: "error",
            text: e instanceof Error ? e.message : "Fulfillment unavailable.",
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [load, refreshVersion]);
  const selectedOrder = snapshot?.orders.find((o) => o.id === selectedOrderId);
  const selectedRun = snapshot?.runs.find((r) => r.id === selectedRunId);
  const orderLines = snapshot?.lines ?? [];
  const sources = snapshot?.sources ?? [];
  const packs = snapshot?.packs ?? [];
  const stops = snapshot?.stops ?? [];
  const dispatch = snapshot?.dispatchLines ?? [];
  const pods = snapshot?.pods ?? [];
  const selectedPod =
    pods.find((p) => p.id === podToVerify) ??
    pods.find((p) => p.status === "Submitted");
  const selectedStop =
    stops.find(
      (s) => s.orderId === selectedOrderId && s.status === "Dispatched",
    ) ?? stops.find((s) => s.status === "Dispatched");
  const dispatchForStop = dispatch.filter((d) => d.stopId === selectedStop?.id);
  const availablePacks = packs.filter((p) => !p.scheduled);
  const cap = snapshot?.capabilities;
  const isAllowed = Boolean(
    cap?.canCreateOrder ||
    cap?.canPack ||
    cap?.canAssign ||
    cap?.canDispatch ||
    cap?.canManageFleet,
  );

  async function mutate(payload: DraftAction) {
    if (busy) return;
    const signature = JSON.stringify(payload);
    const key =
      pending.current?.signature === signature
        ? pending.current.key
        : crypto.randomUUID();
    pending.current = { signature, key };
    setBusy(true);
    setAlert(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, idempotencyKey: key }),
      });
      const result = (await response.json()) as {
        ok: boolean;
        result?: Record<string, unknown>;
        error?: string;
        retryable?: boolean;
      };
      if (!response.ok || !result.ok) {
        if (result.retryable === false) pending.current = null;
        throw new Error(
          result.error ?? "Database operation could not be completed.",
        );
      }
      pending.current = null;
      const operation = result.result ?? {};
      if (typeof operation.orderId === "string")
        setSelectedOrderId(operation.orderId);
      if (typeof operation.runId === "string")
        setSelectedRunId(operation.runId);
      const detail = JSON.stringify(operation, null, 2);
      setAlert({
        kind: "success",
        text: "The database committed this operation.\n" + detail,
      });
      setRefreshVersion((x) => x + 1);
    } catch (e) {
      setAlert({
        kind: "error",
        text:
          (e instanceof Error ? e.message : "Unknown operation failure") +
          "\nRetry the same values if the outcome is uncertain; the idempotency key is retained.",
      });
    } finally {
      setBusy(false);
    }
  }
  async function createOrder(e: FormEvent) {
    e.preventDefault();
    const lines = orderItems.map((x) => ({
      product_id: x.productId,
      quantity: Number(x.quantity),
      unit_price_kes: Number(x.price),
    }));
    await mutate({
      action: "create_order",
      order: {
        customer_id: customerId,
        channel: "Institutional Contract",
        status: "Confirmed",
        requested_delivery_date: deliveryDate,
        delivery_address: deliveryAddress,
        lines,
      },
    });
  }
  async function pack(e: FormEvent) {
    e.preventDefault();
    const lines = orderLines
      .map((l) => ({
        orderLineId: l.id,
        quantity: Number(packAmounts[l.id] ?? 0),
      }))
      .filter((l) => l.quantity > 0);
    await mutate({ action: "pack", orderId: selectedOrderId, lines });
  }
  async function schedule(e: FormEvent) {
    e.preventDefault();
    await mutate({
      action: "schedule",
      driverId,
      vehicleId,
      deliveryDate,
      stops: [
        {
          packId: stopPackId,
          deliveryAddress:
            stopAddress || selectedOrder?.deliveryAddress || "Nairobi, Kenya",
        },
      ],
    });
  }
  async function recordPod(e: FormEvent) {
    e.preventDefault();
    if (!selectedStop) return;
    await mutate({
      action: "record_pod",
      stopId: selectedStop.id,
      recipientName: recipient,
      recipientRole,
      notes: deliveryNotes,
      evidenceUrls: evidenceUrlsInput
        .split(/\r?\n/)
        .map((url) => url.trim())
        .filter(Boolean),
      lines: dispatchForStop.map((line) => ({
        dispatchLineId: line.id,
        receivedQty: Number(podQuantities[line.id]?.received ?? line.quantity),
        acceptedQty: Number(podQuantities[line.id]?.accepted ?? line.quantity),
        rejectedQty: Number(podQuantities[line.id]?.rejected ?? 0),
      })),
    });
  }
  async function verifyPod(e: FormEvent) {
    e.preventDefault();
    if (!selectedPod) return;
    await mutate({
      action: "verify_pod",
      podId: selectedPod.id,
      resolution,
      resolutionNotes: verificationNotes,
      ...(resolution === "Schedule Re-delivery" ? { replacementDate } : {}),
    });
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            {section === "orders"
              ? "Customer orders"
              : section === "fulfillment"
                ? "Fulfillment"
                : "Deliveries"}
          </h1>
        </div>
      </header>
      <nav className="flex flex-wrap gap-2" aria-label="Operational phases">
        {(
          [
            ["orders", "Orders"],
            ["fulfillment", "Fulfillment"],
            ["deliveries", "Deliveries"],
          ] as const
        ).map(([key, title]) => (
          <Link
            className={section === key ? button : secondary}
            key={key}
            href={key === "fulfillment" ? "/fulfillment" : "/" + key}
          >
            {title}
          </Link>
        ))}
        <Link href="/fulfillment/stock" className={secondary}>
          Reserve & pick stock
        </Link>
        <Link href="/inventory" className={secondary}>
          Inventory
        </Link>
      </nav>
      {alert && <Notice kind={alert.kind} text={alert.text} />}
      {loading && (
        <p role="status" className="text-sm">
          Loading persisted workflow…
        </p>
      )}
      {snapshot && (
        <div className="grid gap-3 md:grid-cols-3">
          <div className={panel}>
            <span className="text-xs">Persisted customer orders</span>
            <strong className="text-2xl">{n(snapshot.orders.length)}</strong>
          </div>
          <div className={panel}>
            <span className="text-xs">Delivery runs</span>
            <strong className="text-2xl">{n(snapshot.runs.length)}</strong>
          </div>
          <div className={panel}>
            <span className="text-xs">Selected-order billing handoffs</span>
            <strong className="text-2xl">
              {n(snapshot.billingHandoffs.length)}
            </strong>
          </div>
        </div>
      )}
      {snapshot && (
        <section className={panel}>
          {heading(
            "Selected customer order",
            "All sourcing, packing and POD details below relate to the selected persisted order.",
          )}
          <Select
            value={selectedOrderId}
            onChange={setSelectedOrderId}
            placeholder="Choose a persisted order"
            options={snapshot.orders.map((o) => ({
              value: o.id,
              label: o.number + " · " + o.customerName + " · " + o.status,
            }))}
          />
          {selectedOrder && (
            <div className="flex flex-wrap gap-3 text-sm">
              {status(selectedOrder.status)}
              <span>
                Customer: <strong>{selectedOrder.customerName}</strong>
              </span>
              <span>
                Order value: <strong>{money(selectedOrder.totalKes)}</strong>
              </span>
              <span>Requested: {selectedOrder.requestedDate}</span>
            </div>
          )}
          {orderLines.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)]">
                    <th className="py-2">Product</th>
                    <th>Ordered</th>
                    <th>Verified accepted</th>
                    <th>Warehouse commitment</th>
                    <th>Direct commitment</th>
                    <th>Unallocated</th>
                  </tr>
                </thead>
                <tbody>
                  {orderLines.map((l) => (
                    <tr
                      key={l.id}
                      className="border-b border-[var(--border-subtle)]"
                    >
                      <td className="py-3">
                        {l.productName}
                        <p className="text-xs text-[var(--text-secondary)]">
                          {l.sku}
                        </p>
                      </td>
                      <td>
                        {n(l.orderedQty)} {l.unit}
                      </td>
                      <td>{n(l.fulfilledQty)}</td>
                      <td>{n(l.warehouseCommittedQty)}</td>
                      <td>{n(l.directCommittedQty)}</td>
                      <td>{n(l.unallocatedQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {section === "orders" && snapshot && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className={panel}>
            {heading(
              "Create persisted customer order",
              "Confirmed orders enter sourcing; allocation and procurement are separate verified steps.",
            )}
            {!cap?.canCreateOrder ? (
              <Empty>Order creation requires orders.create permission.</Empty>
            ) : (
              <form className="space-y-3" onSubmit={(e) => void createOrder(e)}>
                <label className={label}>
                  Customer
                  <Select
                    value={customerId}
                    onChange={setCustomerId}
                    placeholder="Choose a customer"
                    options={snapshot.customers.map((c) => ({
                      value: c.id,
                      label: c.name,
                    }))}
                  />
                </label>
                <label className={label}>
                  Requested delivery date
                  <input
                    className={input}
                    type="date"
                    value={deliveryDate}
                    required
                    onChange={(e) => setDeliveryDate(e.target.value)}
                  />
                </label>
                <label className={label}>
                  Delivery address
                  <input
                    className={input}
                    value={deliveryAddress}
                    minLength={6}
                    required
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                  />
                </label>
                {orderItems.map((item, index) => (
                  <div
                    className="grid gap-2 rounded-xl border border-[var(--border-subtle)] p-3"
                    key={index}
                  >
                    <label className={label}>
                      Product
                      <Select
                        value={item.productId}
                        onChange={(v) =>
                          setOrderItems((a) =>
                            a.map((it, i) =>
                              i === index
                                ? {
                                    ...it,
                                    productId: v,
                                    price: String(
                                      snapshot.products.find((p) => p.id === v)
                                        ?.priceKes ?? "",
                                    ),
                                  }
                                : it,
                            ),
                          )
                        }
                        placeholder="Choose product"
                        options={snapshot.products.map((p) => ({
                          value: p.id,
                          label: p.name + " · " + p.unit,
                        }))}
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className={label}>
                        Quantity
                        <input
                          type="number"
                          step=".001"
                          min=".001"
                          required
                          className={input}
                          value={item.quantity}
                          onChange={(e) =>
                            setOrderItems((a) =>
                              a.map((it, i) =>
                                i === index
                                  ? { ...it, quantity: e.target.value }
                                  : it,
                              ),
                            )
                          }
                        />
                      </label>
                      <label className={label}>
                        Unit price (KES)
                        <input
                          type="number"
                          step=".01"
                          min=".01"
                          required
                          className={input}
                          value={item.price}
                          onChange={(e) =>
                            setOrderItems((a) =>
                              a.map((it, i) =>
                                i === index
                                  ? { ...it, price: e.target.value }
                                  : it,
                              ),
                            )
                          }
                        />
                      </label>
                    </div>
                    {orderItems.length > 1 && (
                      <button
                        type="button"
                        className={secondary}
                        onClick={() =>
                          setOrderItems((a) => a.filter((_, i) => i !== index))
                        }
                      >
                        Remove line
                      </button>
                    )}
                  </div>
                ))}
                <button
                  className={secondary}
                  type="button"
                  onClick={() =>
                    setOrderItems((a) => [
                      ...a,
                      { productId: "", quantity: "", price: "" },
                    ])
                  }
                >
                  Add line
                </button>
                <button
                  className={button}
                  disabled={busy || !customerId}
                  type="submit"
                >
                  Save confirmed order
                </button>
              </form>
            )}
          </section>
          <section className={panel}>
            {heading(
              "Order sourcing status",
              "Physical picks and direct supplier receipts create separate source records.",
            )}
            <div className="space-y-2">
              {sources.map((s) => {
                const line = orderLines.find((l) => l.id === s.orderLineId);
                return (
                  <div
                    className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
                    key={s.id}
                  >
                    <strong>{line?.productName ?? s.productId}</strong>{" "}
                    {status(s.sourceType)}
                    <p>
                      Verified sourced: {n(s.sourceQty)} · Packed:{" "}
                      {n(s.packedQty)} · Dispatched: {n(s.dispatchedQty)}
                    </p>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Warehouse batch: {s.batchId ?? "Direct supplier PO"} ·
                      Source: {s.sourceRecordId}
                    </p>
                  </div>
                );
              })}
              {sources.length === 0 && (
                <Empty>
                  No verified picked or collected sources yet. Reserve/pick
                  through Fulfillment Stock or record a direct supplier goods
                  receipt in Procurement.
                </Empty>
              )}
            </div>
            <Link href="/procurement" className={secondary}>
              Open procurement
            </Link>
          </section>
        </div>
      )}

      {section === "fulfillment" && snapshot && selectedOrderId && (
        <section className={panel}>
          <DirectSourcingPanel
            orderId={selectedOrderId}
            lines={orderLines}
            onCommitted={() => setRefreshVersion((x) => x + 1)}
          />
        </section>
      )}

      {section === "fulfillment" && snapshot && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className={panel}>
            {heading(
              "Verified sourcing and packing",
              "Only already picked or supplier-collected goods can be packed. No simulated stock.",
            )}
            {sources.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
              >
                {status(s.sourceType)}{" "}
                <strong>
                  {orderLines.find((l) => l.id === s.orderLineId)?.productName}
                </strong>
                <p>
                  Source {n(s.sourceQty)} · Available to pack{" "}
                  {n(s.remainingToPack)} · Already packed {n(s.packedQty)}
                </p>
              </div>
            ))}
            {!cap?.canPack ? (
              <Empty>
                Fulfillment packing requires fulfillment.manage permission.
              </Empty>
            ) : (
              <form onSubmit={(e) => void pack(e)} className="space-y-3">
                {orderLines.map((l) => (
                  <label key={l.id} className={label}>
                    Pack quantity for {l.productName} ({l.unit})
                    <input
                      className={input}
                      type="number"
                      min="0"
                      step=".001"
                      value={packAmounts[l.id] ?? ""}
                      onChange={(e) =>
                        setPackAmounts((m) => ({
                          ...m,
                          [l.id]: e.target.value,
                        }))
                      }
                    />
                    <small>
                      Verified sources:{" "}
                      {n(
                        sources
                          .filter((s) => s.orderLineId === l.id)
                          .reduce(
                            (sum, s) => sum + Number(s.remainingToPack),
                            0,
                          ),
                      )}{" "}
                      remaining
                    </small>
                  </label>
                ))}
                <button
                  className={button}
                  type="submit"
                  disabled={busy || !selectedOrderId || !orderLines.length}
                >
                  Confirm source-specific packing
                </button>
              </form>
            )}
          </section>
          <section className={panel}>
            {heading(
              "Packs, dispatch and verified delivery",
              "Trace each pack through dispatch and customer acceptance.",
            )}
            {packs.map((p) => (
              <div
                className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
                key={p.id}
              >
                {status(p.status)} <strong>Pack {p.id.slice(0, 8)}</strong>
                <p>
                  {n(p.quantity)} packed ·{" "}
                  {p.scheduled
                    ? "Assigned to a delivery run"
                    : "Awaiting delivery scheduling"}
                </p>
                <p className="text-xs">{dateTime(p.packedAt)}</p>
              </div>
            ))}
            {packs.length === 0 && (
              <Empty>
                No persisted packs yet. A warehouse reservation alone does not
                count as a picked or packed item.
              </Empty>
            )}
            {snapshot.replacementCases.map((c) => (
              <div
                key={c.id}
                className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
              >
                {status(c.status)} <strong>Replacement case</strong>
                <p>
                  {n(c.requiredQty)} outstanding ·{" "}
                  {orderLines.find((l) => l.id === c.orderLineId)?.productName}
                </p>
                <p>Requested {c.requestedDate ?? "Not yet scheduled"}</p>
              </div>
            ))}
            <h3 className="font-semibold">Billing handoffs</h3>
            {snapshot.billingHandoffs.length === 0 ? (
              <Empty>
                Billing cannot start before accepted quantities are verified.
              </Empty>
            ) : (
              snapshot.billingHandoffs.map((h) => (
                <div
                  key={h.id}
                  className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
                >
                  {status(h.status)}{" "}
                  <strong>{money(h.billableTotalKes)}</strong>
                  <p className="text-xs">
                    POD {h.podId} · {dateTime(h.createdAt)}
                  </p>
                  {h.lines.map((l, i) => (
                    <p key={i}>
                      {n(l.billableQty)} × {money(l.unitPriceKes)} ={" "}
                      {money(l.lineTotalKes)}
                    </p>
                  ))}
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {section === "deliveries" && snapshot && (
        <div className="space-y-5">
          {cap?.canManageFleet && (
            <div className="grid gap-4 lg:grid-cols-2">
              <section className={panel}>
                {heading(
                  "Register driver",
                  "Driver records and active status come from the database.",
                )}
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void mutate({
                      action: "register_driver",
                      fullName: driverName,
                      licenseNumber: driverLicense,
                      phone: driverPhone,
                    });
                  }}
                >
                  <label className={label}>
                    Full name
                    <input
                      className={input}
                      required
                      minLength={3}
                      value={driverName}
                      onChange={(e) => setDriverName(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Driving licence
                    <input
                      className={input}
                      required
                      minLength={4}
                      value={driverLicense}
                      onChange={(e) => setDriverLicense(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Phone
                    <input
                      className={input}
                      value={driverPhone}
                      onChange={(e) => setDriverPhone(e.target.value)}
                    />
                  </label>
                  <button className={button} disabled={busy}>
                    Register driver
                  </button>
                </form>
              </section>
              <section className={panel}>
                {heading(
                  "Register vehicle",
                  "Capacity is enforced in kilograms when scheduling runs.",
                )}
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void mutate({
                      action: "register_vehicle",
                      registration: vehicleReg,
                      ...(vehicleCapacity
                        ? { capacityKg: Number(vehicleCapacity) }
                        : {}),
                    });
                  }}
                >
                  <label className={label}>
                    Registration
                    <input
                      className={input}
                      required
                      minLength={4}
                      value={vehicleReg}
                      onChange={(e) => setVehicleReg(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Capacity (kg)
                    <input
                      className={input}
                      type="number"
                      min=".001"
                      step=".001"
                      value={vehicleCapacity}
                      onChange={(e) => setVehicleCapacity(e.target.value)}
                    />
                  </label>
                  <button className={button} disabled={busy}>
                    Register vehicle
                  </button>
                </form>
              </section>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className={panel}>
              {heading(
                "Plan delivery run",
                "Assign an unscheduled, physically packed order to an active driver and vehicle.",
              )}
              {!cap?.canAssign ? (
                <Empty>
                  Delivery scheduling requires deliveries.assign permission.
                </Empty>
              ) : (
                <form className="space-y-3" onSubmit={(e) => void schedule(e)}>
                  <label className={label}>
                    Packed order
                    <Select
                      value={stopPackId}
                      onChange={(v) => {
                        setStopPackId(v);
                        const pack = packs.find((p) => p.id === v);
                        setStopAddress(
                          snapshot.orders.find((o) => o.id === pack?.orderId)
                            ?.deliveryAddress ?? "Nairobi, Kenya",
                        );
                      }}
                      placeholder="Select an unscheduled pack"
                      options={availablePacks.map((p) => ({
                        value: p.id,
                        label:
                          "Pack " + p.id.slice(0, 8) + " · " + n(p.quantity),
                      }))}
                    />
                  </label>
                  <label className={label}>
                    Driver
                    <Select
                      value={driverId}
                      onChange={setDriverId}
                      placeholder="Active driver"
                      options={snapshot.drivers.map((d) => ({
                        value: d.id,
                        label: d.name + " · " + d.license,
                      }))}
                    />
                  </label>
                  <label className={label}>
                    Vehicle
                    <Select
                      value={vehicleId}
                      onChange={setVehicleId}
                      placeholder="Active vehicle"
                      options={snapshot.vehicles.map((v) => ({
                        value: v.id,
                        label:
                          v.registration +
                          (v.capacityKg ? " · " + n(v.capacityKg) + "kg" : ""),
                      }))}
                    />
                  </label>
                  <label className={label}>
                    Delivery date
                    <input
                      className={input}
                      type="date"
                      min={tomorrow().slice(0, 10)}
                      value={deliveryDate}
                      onChange={(e) => setDeliveryDate(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Delivery address
                    <input
                      className={input}
                      required
                      minLength={6}
                      value={stopAddress}
                      onChange={(e) => setStopAddress(e.target.value)}
                    />
                  </label>
                  <button
                    className={button}
                    type="submit"
                    disabled={busy || !stopPackId || !driverId || !vehicleId}
                  >
                    Schedule delivery
                  </button>
                </form>
              )}
            </section>
            <section className={panel}>
              {heading(
                "Delivery dispatch",
                "Dispatch creates an immutable source-specific loading record.",
              )}
              <Select
                value={selectedRunId}
                onChange={setSelectedRunId}
                placeholder="Select delivery run"
                options={snapshot.runs.map((r) => ({
                  value: r.id,
                  label:
                    r.deliveryDate +
                    " · " +
                    r.vehicleRegistration +
                    " · " +
                    r.status,
                }))}
              />
              {selectedRun && (
                <div className="space-y-2 text-sm">
                  {status(selectedRun.status)}
                  <p>Driver: {selectedRun.driverName}</p>
                  <p>Vehicle: {selectedRun.vehicleRegistration}</p>
                  <p>
                    {selectedRun.stopCount} stop(s) · {selectedRun.deliveryDate}
                  </p>
                  {selectedRun.dispatchedAt && (
                    <p>Dispatched {dateTime(selectedRun.dispatchedAt)}</p>
                  )}
                  {cap?.canDispatch && selectedRun.status === "Scheduled" && (
                    <button
                      className={button}
                      disabled={busy}
                      onClick={() =>
                        void mutate({
                          action: "dispatch",
                          runId: selectedRun.id,
                        })
                      }
                    >
                      Confirm loading and dispatch
                    </button>
                  )}
                </div>
              )}
              <h3 className="font-semibold">Run stops</h3>
              {stops.map((s) => (
                <div
                  key={s.id}
                  className="rounded-xl border border-[var(--border-subtle)] p-3 text-sm"
                >
                  {status(s.status)} <strong>{s.orderNumber}</strong>
                  <p>
                    Stop {s.sequence} · {s.address}
                  </p>
                </div>
              ))}
              {stops.length === 0 && (
                <Empty>No persisted stops for this run.</Empty>
              )}
            </section>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className={panel}>
              {heading(
                "Capture proof of delivery",
                "Enter quantities for every dispatched source line. Submission is not verification.",
              )}
              {!cap?.canDispatch ? (
                <Empty>
                  Proof-of-delivery capture requires deliveries.dispatch
                  permission.
                </Empty>
              ) : (
                <form className="space-y-3" onSubmit={(e) => void recordPod(e)}>
                  <label className={label}>
                    Dispatched customer stop
                    <Select
                      value={selectedStop?.id ?? ""}
                      onChange={(v) => {
                        const stop = stops.find((s) => s.id === v);
                        if (stop) setSelectedOrderId(stop.orderId);
                      }}
                      placeholder="Choose a dispatched stop"
                      options={stops
                        .filter((s) => s.status === "Dispatched")
                        .map((s) => ({
                          value: s.id,
                          label: s.orderNumber + " · " + s.address,
                        }))}
                    />
                  </label>
                  {dispatchForStop.map((d) => {
                    const q = podQuantities[d.id] ?? {
                      received: String(d.quantity),
                      accepted: String(d.quantity),
                      rejected: "0",
                    };
                    const update = (
                      field: "received" | "accepted" | "rejected",
                      value: string,
                    ) =>
                      setPodQuantities((prev) => ({
                        ...prev,
                        [d.id]: { ...q, [field]: value },
                      }));
                    return (
                      <div
                        key={d.id}
                        className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3 text-xs"
                      >
                        <p>
                          <strong>{d.productName}</strong> · Dispatched{" "}
                          {n(d.quantity)} {d.unit}
                        </p>
                        <p className="text-[var(--text-secondary)]">
                          Source: {d.sourceId.slice(0, 8)}
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          <label className={label}>
                            Received
                            <input
                              className={input}
                              type="number"
                              min="0"
                              step=".001"
                              value={q.received}
                              onChange={(e) =>
                                update("received", e.target.value)
                              }
                            />
                          </label>
                          <label className={label}>
                            Accepted
                            <input
                              className={input}
                              type="number"
                              min="0"
                              step=".001"
                              value={q.accepted}
                              onChange={(e) =>
                                update("accepted", e.target.value)
                              }
                            />
                          </label>
                          <label className={label}>
                            Rejected
                            <input
                              className={input}
                              type="number"
                              min="0"
                              step=".001"
                              value={q.rejected}
                              onChange={(e) =>
                                update("rejected", e.target.value)
                              }
                            />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                  <label className={label}>
                    Recipient full name
                    <input
                      className={input}
                      value={recipient}
                      required
                      minLength={2}
                      onChange={(e) => setRecipient(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Recipient role
                    <input
                      className={input}
                      value={recipientRole}
                      onChange={(e) => setRecipientRole(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Delivery notes
                    <textarea
                      className={input}
                      value={deliveryNotes}
                      onChange={(e) => setDeliveryNotes(e.target.value)}
                    />
                  </label>
                  <label className={label}>
                    Proof-of-delivery evidence URLs (HTTPS, one per line, up to
                    10)
                    <textarea
                      className={input}
                      rows={3}
                      value={evidenceUrlsInput}
                      placeholder="https://.../delivery-photo.jpg"
                      onChange={(e) => setEvidenceUrlsInput(e.target.value)}
                    />
                  </label>
                  <button
                    className={button}
                    disabled={
                      busy || !selectedStop || dispatchForStop.length === 0
                    }
                  >
                    Submit customer POD
                  </button>
                </form>
              )}
            </section>
            <section className={panel}>
              {heading(
                "Verify POD and resolve discrepancies",
                "Only verification moves accepted quantities into fulfillment and billing.",
              )}
              <Select
                value={podToVerify || selectedPod?.id || ""}
                onChange={setPodToVerify}
                placeholder="Select submitted POD"
                options={pods
                  .filter((p) => p.status === "Submitted")
                  .map((p) => ({
                    value: p.id,
                    label:
                      p.recipientName +
                      " · " +
                      p.id.slice(0, 8) +
                      (p.hasDiscrepancies ? " · Discrepancy" : ""),
                  }))}
              />
              {selectedPod && (
                <div className="space-y-2 text-sm">
                  {status(selectedPod.status)}{" "}
                  <strong>{selectedPod.recipientName}</strong>
                  <p>Recorded {dateTime(selectedPod.recordedAt)}</p>
                  {selectedPod.evidenceUrls
                    ?.filter((link) => link.startsWith("https://"))
                    .map((link, index) => (
                      <a
                        href={link}
                        key={index}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block text-xs underline"
                      >
                        POD evidence {index + 1}
                      </a>
                    ))}
                  {selectedPod.hasDiscrepancies && (
                    <p>
                      Received quantities differ from dispatched goods.
                      Resolution notes are required.
                    </p>
                  )}
                  {snapshot.podLines
                    .filter((l) => l.podId === selectedPod.id)
                    .map((l) => (
                      <div
                        key={l.id}
                        className="rounded-xl border border-[var(--border-subtle)] p-3 text-xs"
                      >
                        <p>
                          Expected: {n(l.expectedQty)} · Received:{" "}
                          {n(l.receivedQty)} · Accepted: {n(l.acceptedQty)}
                        </p>
                        <p>
                          Rejected: {n(l.rejectedQty)} · Short:{" "}
                          {n(l.shortageQty)} · Excess: {n(l.excessQty)}
                        </p>
                      </div>
                    ))}
                  {selectedPod.status === "Submitted" && cap?.canPack && (
                    <form
                      className="space-y-3"
                      onSubmit={(e) => void verifyPod(e)}
                    >
                      <label className={label}>
                        Discrepancy resolution
                        <select
                          className={input}
                          value={resolution}
                          onChange={(e) =>
                            setResolution(e.target.value as typeof resolution)
                          }
                        >
                          <option value="Accept Final Quantities">
                            Accept final quantities
                          </option>
                          <option value="Schedule Re-delivery">
                            Schedule re-delivery
                          </option>
                        </select>
                      </label>
                      <label className={label}>
                        Resolution notes
                        <textarea
                          className={input}
                          value={verificationNotes}
                          minLength={
                            selectedPod.hasDiscrepancies ? 8 : undefined
                          }
                          required={selectedPod.hasDiscrepancies}
                          onChange={(e) => setVerificationNotes(e.target.value)}
                        />
                      </label>
                      {resolution === "Schedule Re-delivery" && (
                        <label className={label}>
                          Replacement date
                          <input
                            className={input}
                            type="date"
                            value={replacementDate}
                            onChange={(e) => setReplacementDate(e.target.value)}
                          />
                        </label>
                      )}
                      <button className={button} disabled={busy} type="submit">
                        Verify accepted quantities and create billing handoff
                      </button>
                    </form>
                  )}
                </div>
              )}
              {!selectedPod && (
                <Empty>
                  No pending POD verification for the selected order or run.
                </Empty>
              )}
            </section>
          </div>
        </div>
      )}

      {snapshot && !isAllowed && (
        <Empty>
          This account has read-only access. Mutations are checked by the API
          and PostgreSQL permission model.
        </Empty>
      )}
    </div>
  );
}
