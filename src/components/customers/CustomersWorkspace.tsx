"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Plus,
  Search,
  Download,
  ChevronRight,
  Archive,
  Phone,
  Copy,
  X,
  RefreshCw,
  FileText,
  CheckCircle2,
} from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { useBos } from "@/lib/services/bos-context";
import { useConfirmedOrderFeed } from "@/components/orders/useConfirmedOrderFeed";
import {
  Card,
  PageHeader,
  StatusBadge,
  Modal,
  EmptyState,
} from "@/components/ui/primitives";
import { CustomerTenderPanel } from "./CustomerTenderPanel";
import { CustomerQuotesPanel } from "./CustomerQuotesPanel";
import {QuoteDocumentCard} from "./QuoteDocumentCard";
import { CustomerAccountForm } from "./CustomerAccountForm";
import {
  customerException,
  customerExceptionCounts,
  customerExceptionFilters,
  customerLifecycle,
  nextExpectedDate,
} from "./customer-status";
import {
  type CustomerRecord,
  type CustomerAgreement,
  type CustomerAgreementLine,
  type CustomerTouchpoint,
  type CatalogProduct,
  type CustomerFormData,
  type OperationalCustomerMetric,
  freshCustomer,
  kes,
  dateText,
  cycleHealth,
  insightsFromOperational,
  eligibleOrder,
} from "./customer-model";

const supabase = createSupabaseBrowserClient();
const todayNairobi = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
type SortKey = "name" | "last" | "value" | "renewal";

export default function CustomersWorkspace() {
  const { can } = useBos();
  const canView = can("customers.view"),
    canEdit = can("customers.edit"),
    canCreate = can("customers.create");
  const params = useSearchParams();
  const { allOrders, ordersReady, ordersUnavailable, isLimited } =
    useConfirmedOrderFeed(canView);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [agreements, setAgreements] = useState<CustomerAgreement[]>([]);
  const [lines, setLines] = useState<CustomerAgreementLine[]>([]);
  const [touchpoints, setTouchpoints] = useState<CustomerTouchpoint[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [operational, setOperational] = useState<OperationalCustomerMetric[]>(
    [],
  );
  const [operationalReady, setOperationalReady] = useState(false);
  const [tab, setTab] = useState<"customers" | "stats" | "quotes">(params.get("tab")==="quotes"?"quotes":"customers");
  const [selectedId, setSelectedId] = useState<string | null>(
    params.get("customerId"),
  );
  const [filter, setFilter] = useState("All"),
    [zone, setZone] = useState("All"),
    [sort, setSort] = useState<SortKey>("name");
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [hideZeroHistory, setHideZeroHistory] = useState(false);
  const [copyAlert, setCopyAlert] = useState("");
  const [addZone, setAddZone] = useState(false);
  const [period, setPeriod] = useState<30 | 90>(30);
  const [createOpen, setCreateOpen] = useState(false),
    [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState<CustomerFormData>(freshCustomer);
  const [notice, setNotice] = useState("");
  const [touchOpen, setTouchOpen] = useState(false),
    [touchChannel, setTouchChannel] = useState("Call"),
    [touchNote, setTouchNote] = useState("");
  const [tenderOpen, setTenderOpen] = useState(false);
  const [approvedQuotes,setApprovedQuotes]=useState<{id:string;customer_id:string;quote_number:string;version:number;status:string;pdf_storage_path:string|null}[]>([]);
  const [createQuoteCustomerId,setCreateQuoteCustomerId]=useState<string|undefined>();
  const [createQuoteToken,setCreateQuoteToken]=useState(0);
  useEffect(() => {
    if (!copyAlert) return;
    const timeout = window.setTimeout(() => setCopyAlert(""), 3000);
    return () => window.clearTimeout(timeout);
  }, [copyAlert]);
  const copyField = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyAlert(label + " copied successfully");
    } catch {
      setError("Clipboard access unavailable.");
    }
  };

  const load = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    // Refresh customer records without unmounting an open quote drawer.
    setError("");
    const [c, a, l, t, p, q] = await Promise.all([
      supabase.from("customers").select("*").order("name"),
      supabase
        .from("customer_agreements")
        .select("*")
        .order("created_at", { ascending: false }),
      supabase.from("customer_agreement_lines").select("*"),
      supabase
        .from("customer_touchpoints")
        .select("*")
        .order("recorded_at", { ascending: false })
        .limit(500),
      supabase
        .from("products")
        .select("id,name,sku,unit")
        .eq("status", "Active")
        .order("name"),
      supabase.from("customer_quotes").select("id,customer_id,quote_number,version,status,pdf_storage_path").in("status",["Approved","Sent"]).order("approved_at",{ascending:false}).limit(350),
    ]);
    if (c.error) {
      setError(c.error.message);
      setLoading(false);
      return;
    }
    // New tables may be unavailable on a hosted DB until the migration is applied.
    if (a.error || l.error || t.error)
      setError(
        "Customer records loaded, but the commercial agreement migration is not available here yet.",
      );
    setCustomers((c.data ?? []) as CustomerRecord[]);
    setAgreements((a.data ?? []) as CustomerAgreement[]);
    setLines((l.data ?? []) as CustomerAgreementLine[]);
    setTouchpoints((t.data ?? []) as CustomerTouchpoint[]);
    setProducts((p.data ?? []) as CatalogProduct[]);
    if(q.data&&!q.error)setApprovedQuotes(q.data as typeof approvedQuotes);
    setLoading(false);
  }, [canView]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  useEffect(() => {
    const onRefresh = () => setRefreshKey((v) => v + 1);
    window.addEventListener("agrohub:orders-updated", onRefresh);
    window.addEventListener("agrohub:quotes-updated", onRefresh);
    return () => {
      window.removeEventListener("agrohub:orders-updated", onRefresh);
      window.removeEventListener("agrohub:quotes-updated", onRefresh);
    };
  }, []);
  useEffect(() => {
    if (!selectedId) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editOpen && !tenderOpen && !touchOpen)
        setSelectedId(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [selectedId, editOpen, tenderOpen, touchOpen]);
  const selected = customers.find((c) => c.id === selectedId) ?? null;
  useEffect(() => {
    const id = params.get("customerId");
    if (id) setSelectedId(id);
  }, [params]);
  const today = todayNairobi();
  const canViewOrders = can("orders.view");
  useEffect(() => {
    if (!canView || !canViewOrders) {
      setOperationalReady(false);
      return;
    }
    let active = true;
    setOperationalReady(false);
    const get = async () => {
      const { data, error: err } = await supabase.rpc(
        "get_customer_operational_snapshot",
        { p_days: period },
      );
      if (!active) return;
      if (err || !data?.customers) {
        setOperationalReady(false);
        setError(err?.message ?? "Customer metrics unavailable.");
        return;
      }
      setOperational(data.customers as OperationalCustomerMetric[]);
      setOperationalReady(true);
    };
    void get();
    return () => {
      active = false;
    };
  }, [canView, canViewOrders, period, refreshKey]);
  const insights = useMemo(
    () => insightsFromOperational(customers, operational, today, period),
    [customers, operational, today, period],
  );
  const dates = useMemo(
    () =>
      new Map(
        customers.map((c) => [
          c.id,
          insights.byId.get(c.id)?.lastOrderDate ?? null,
        ]),
      ),
    [customers, insights],
  );
  const values = useMemo(
    () => new Map(insights.sums.map((s) => [s.id, s.total])),
    [insights],
  );
  const currentAgreement = (id: string) =>
    agreements
      .filter((a) => a.customer_id === id && a.status === "Active")
      .sort((a, b) => a.effective_to.localeCompare(b.effective_to))[0];
  const renewal = (id: string) => currentAgreement(id)?.effective_to ?? null;
  const renewalSoon = (id: string) => {
    const end = renewal(id);
    if (!end) return false;
    const days =
      (Date.parse(end + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) /
      86400000;
    return days <= 45;
  };
  const exceptions = useMemo(
    () =>
      customerExceptionCounts(customers.filter((c) => c.status !== "Archived")),
    [customers],
  );
  const openException = (name: string) => {
    setFilter(name);
    setSearch("");
    setZone("All");
    setHideZeroHistory(false);
  };
  const zoneOptions = [
    ...new Set(customers.map((c) => c.delivery_zone).filter(Boolean)),
  ].sort();
  const filtered = customers
    .filter((c) => {
      const term = search.trim().toLowerCase();
      if (
        term &&
        ![
          c.name,
          c.id,
          c.segment,
          c.contact_person,
          c.delivery_zone,
          c.tender_reference ?? "",
        ].some((s) => s.toLowerCase().includes(term))
      )
        return false;
      if (zone !== "All" && c.delivery_zone !== zone) return false;
      if (
        hideZeroHistory &&
        operationalReady &&
        !insights.byId.get(c.id)?.lastOrderDate
      )
        return false;
      if (
        customerExceptionFilters.some((f) => f === filter) &&
        customerException(c) !== filter
      )
        return false;
      if (
        (filter === "Institutional" && !c.is_institutional) ||
        (filter === "Retail" && c.is_institutional)
      )
        return false;
      if (filter === "Renewal Due" && !renewalSoon(c.id)) return false;
      if (
        filter === "Off-cycle" &&
        cycleHealth(c.recurring_cadence, dates.get(c.id) ?? null, today) !==
          "Off-cycle"
      )
        return false;
      if (filter === "New buyer" && !insights.byId.get(c.id)?.firstOrderDate)
        return false;
      if (
        filter === "New buyer" &&
        Date.parse(insights.byId.get(c.id)!.firstOrderDate! + "T12:00:00Z") <
          Date.parse(today + "T12:00:00Z") - (period - 1) * 86400000
      )
        return false;
      if (
        filter === "Top 3" &&
        !insights.sums
          .sort((a, b) => b.total - a.total)
          .slice(0, 3)
          .some((s) => s.id === c.id)
      )
        return false;
      if (filter === "Archived" && c.status !== "Archived") return false;
      if (filter !== "Archived" && c.status === "Archived") return false;
      return true;
    })
    .sort((a, b) =>
      sort === "value"
        ? (values.get(b.id) ?? 0) - (values.get(a.id) ?? 0)
        : sort === "last"
          ? (dates.get(b.id) ?? "").localeCompare(dates.get(a.id) ?? "")
          : sort === "renewal"
            ? (renewal(a.id) ?? "9999").localeCompare(renewal(b.id) ?? "9999")
            : a.name.localeCompare(b.name),
    );
  const startCreate = () => {
    setAddZone(false);
    setForm(freshCustomer());
    setCreateOpen(true);
  };
  const startEdit = () => {
    if (!selected) return;
    setAddZone(!zoneOptions.includes(selected.delivery_zone));
    setForm({
      name: selected.name,
      segment: selected.segment,
      is_institutional: selected.is_institutional,
      contact_person: selected.contact_person,
      email: selected.email,
      phone: selected.phone,
      county: selected.county,
      delivery_zone: selected.delivery_zone,
      payment_terms: selected.payment_terms,
      credit_limit_kes: selected.credit_limit_kes,
      contract_status: selected.contract_status,
      tender_reference: selected.tender_reference,
      recurring_cadence: selected.recurring_cadence,
      status: selected.status,
    });
    setEditOpen(true);
  };
  async function saveCustomer(event: FormEvent, editing: boolean) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    const input = {
      ...form,
      segment: form.is_institutional ? form.segment : "Retail",
      tender_reference: form.is_institutional ? form.tender_reference : null,
      recurring_cadence: form.is_institutional
        ? form.recurring_cadence
        : "Ad-hoc",
    };
    const result =
      editing && selected
        ? await supabase
            .from("customers")
            .update(input)
            .eq("id", selected.id)
            .select("id")
            .single()
        : await supabase
            .from("customers")
            .insert({
              ...input,
              id:
                (input.is_institutional ? "INST-" : "RET-") +
                crypto.randomUUID(),
            })
            .select("id")
            .single();
    setBusy(false);
    if (result.error) {
      setError(result.error.message);
      return;
    }
    setNotice(
      editing ? "Customer account updated." : "Customer account created.",
    );
    setEditOpen(false);
    setCreateOpen(false);
    setRefreshKey((v) => v + 1);
  }
  async function archiveCustomer() {
    if (
      !selected ||
      !canEdit ||
      busy ||
      !window.confirm(
        "Archive this account? Historical orders and invoices will remain intact.",
      )
    )
      return;
    setBusy(true);
    const { error: err } = await supabase
      .from("customers")
      .update({ status: "Archived" })
      .eq("id", selected.id);
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    setNotice("Customer archived; historical records preserved.");
    setSelectedId(null);
    setRefreshKey((v) => v + 1);
  }
  async function logTouchpoint(e: FormEvent) {
    e.preventDefault();
    if (!selected || !canEdit || busy) return;
    setBusy(true);
    const { error: err } = await supabase.from("customer_touchpoints").insert({
      customer_id: selected.id,
      channel: touchChannel,
      note: touchNote.trim(),
    });
    setBusy(false);
    if (err) {
      setError(err.message);
      return;
    }
    setTouchOpen(false);
    setTouchNote("");
    setNotice("Touchpoint recorded.");
    setRefreshKey((v) => v + 1);
  }
  const exportCsv = () => {
    const header = [
      "ID",
      "Name",
      "Segment",
      "Contact",
      "Phone",
      "Zone",
      "Cadence",
      "Last order",
      "30/90d order value",
      "Status",
    ];
    const rows = filtered.map((c) => [
      c.id,
      c.name,
      c.segment,
      c.contact_person,
      c.phone,
      c.delivery_zone,
      c.recurring_cadence ?? "",
      dates.get(c.id) ?? "",
      values.get(c.id) ?? 0,
      c.status,
    ]);
    const safe = (v: unknown) => {
      let t = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
      return '"' + t.replaceAll('"', '""') + '"';
    };
    const csv = [header, ...rows]
      .map((row) => row.map(safe).join(","))
      .join("\r\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "agrohub-customers.csv";
    link.click();
    URL.revokeObjectURL(url);
  };
  if (!canView)
    return (
      <EmptyState
        title="Customer access restricted"
        description="Your current role cannot view customer records."
      />
    );
  return (
    <div className="space-y-5">
      <PageHeader
        title="Customers"
        description="Customer relationships, purchasing patterns and commercial agreements."
        actions={
          <div className="flex flex-wrap gap-2">
            <button
              className="ui-button ui-button-secondary"
              onClick={() => setRefreshKey((v) => v + 1)}
              type="button"
            >
              <RefreshCw size={15} /> Refresh
            </button>
            {canCreate && (
              <button
                className="ui-button ui-button-primary"
                onClick={startCreate}
                type="button"
              >
                <Plus size={16} /> Add Customer
              </button>
            )}
          </div>
        }
      />
      {notice && (
        <p role="status" className="ui-meta">
          {notice}
        </p>
      )}
      {copyAlert && (
        <div
          role="status"
          className="fixed bottom-6 right-6 z-[90] ui-surface flex items-center gap-2 border border-[var(--border-subtle)] px-4 py-3 text-sm font-medium shadow-[var(--shadow-lg)]"
        >
          <CheckCircle2 size={16} />
          {copyAlert}
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-secondary)]"
        >
          {error}
        </p>
      )}
      <nav
        aria-label="Customer module"
        className="flex gap-2 border-b border-[var(--border-subtle)] pb-3"
      >
        {(["customers", "stats", "quotes"] as const).map((item) => (
          <button
            key={item}
            type="button"
            className="ui-tab"
            aria-current={tab === item ? "page" : undefined}
            onClick={() => setTab(item)}
          >
            {item === "customers" ? "Customers" : item === "stats" ? "Stats" : "Quotes & Tenders"}
          </button>
        ))}
      </nav>
      {loading ? (
        <p role="status" className="ui-meta">
          Loading persistent customer records…
        </p>
      ) : tab === "quotes" ? (
          <CustomerQuotesPanel prefillCustomerId={createQuoteCustomerId} createRequestToken={createQuoteToken} onPrefillHandled={()=>setCreateQuoteCustomerId(undefined)}/>
      ) : tab === "stats" ? (
        <CustomerStats
          customers={customers}
          insights={insights}
          period={period}
          setPeriod={setPeriod}
          reliable={operationalReady}
          onFilter={(next) => {
            setFilter(next);
            setTab("customers");
          }}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm font-bold"
              aria-label="Customer account summary and exception filters"
            >
              <button
                type="button"
                className="font-bold underline-offset-4 hover:underline"
                onClick={() => openException("All")}
              >
                {customers.filter((c) => c.status !== "Archived").length}{" "}
                accounts
              </button>
              {(
                [
                  "Renewal Pending",
                  "Expired",
                  "Suspended",
                  "Under Review",
                ] as const
              ).map((flag) => (
                <span key={flag} className="inline-flex items-center gap-2">
                  <span
                    className="text-[var(--text-secondary)]"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                  <button
                    type="button"
                    aria-pressed={filter === flag}
                    className={`font-bold underline-offset-4 hover:underline focus-visible:underline ${filter === flag ? "underline" : ""}`}
                    onClick={() => openException(flag)}
                  >
                    {exceptions[flag]}{" "}
                    {flag === "Suspended"
                      ? "suspended"
                      : flag === "Under Review"
                        ? "under review"
                        : flag === "Expired"
                          ? "expired"
                          : "renewal pending"}
                  </button>
                </span>
              ))}
            </div>
            <button
              className="ui-button ui-button-secondary"
              onClick={exportCsv}
              type="button"
            >
              <Download size={15} /> Export
            </button>
          </div>

          {!operationalReady && (
            <p role="status" className="ui-meta">
              Full-history customer metrics are unavailable until the
              authenticated reporting read model responds.
            </p>
          )}
          {isLimited && (
            <p className="ui-meta">
              Recent order links in the customer drawer show the latest 100
              orders only; operational metrics use full history.
            </p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <label className="relative min-w-[220px] flex-1">
              <span className="sr-only">Search customers</span>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-[var(--text-secondary)]" />
              <input
                className="ui-field w-full pl-9"
                placeholder="Search customers, code or contact"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <div
              aria-label="Segment and exception filters"
              className="flex flex-wrap gap-1"
            >
              {[
                "All",
                "Institutional",
                "Retail",
                "Renewal Pending",
                "Suspended",
              ].map((item) => (
                <button
                  type="button"
                  key={item}
                  aria-pressed={filter === item}
                  className={`ui-button ui-button-secondary text-xs ${filter === item ? "font-bold underline" : ""}`}
                  onClick={() => setFilter(item)}
                >
                  {item}
                </button>
              ))}
            </div>
            <select
              aria-label="Delivery zone"
              className="ui-field"
              value={zone}
              onChange={(e) => setZone(e.target.value)}
            >
              <option value="All">All zones</option>
              {zoneOptions.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
            <select
              aria-label="Sort customers"
              className="ui-field"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              <option value="name">Name</option>
              <option value="last">Last order</option>
              <option value="value">Order value</option>
              <option value="renewal">Renewal date</option>
            </select>
            <label className="inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap">
              <input
                type="checkbox"
                checked={hideZeroHistory}
                onChange={(e) => setHideZeroHistory(e.target.checked)}
                disabled={!operationalReady}
              />{" "}
              Hide zero-history accounts
            </label>
          </div>
          {filter !== "All" && (
            <button
              type="button"
              className="ui-meta underline"
              onClick={() => openException("All")}
            >
              Clear exception filter · {filtered.length} matching accounts
            </button>
          )}
          {filtered.length === 0 ? (
            <EmptyState
              title="No matching customers"
              description="Adjust filters or create a customer account."
            />
          ) : (
            <Card padding="p-0" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="ui-table min-w-[940px] w-full text-left">
                  <thead>
                    <tr>
                      {[
                        "Customer & ID",
                        "Contact",
                        "Zone & Cadence",
                        "Last Order",
                        "Order Value",
                        "Status & Flag",
                      ].map((heading, index) => (
                        <th
                          key={heading}
                          title={
                            heading === "Last Order"
                              ? "Fill rate and verified delivery/POD details are available in the customer drawer."
                              : undefined
                          }
                          className={`px-4 py-3 whitespace-nowrap ${index === 4 ? "text-right" : ""}`}
                        >
                          {heading}
                          {heading === "Last Order" && (
                            <span
                              className="ml-1 cursor-help"
                              aria-label="View fulfillment verification in customer details"
                            >
                              ⓘ
                            </span>
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {filtered.map((c) => {
                      const last = dates.get(c.id) ?? null;
                      const amount = values.get(c.id) ?? 0;
                      const flag = customerException(c);
                      return (
                        <tr
                          key={c.id}
                          tabIndex={0}
                          role="button"
                          aria-label={"Open " + c.name}
                          className="group cursor-pointer hover:bg-[var(--bg-canvas)] focus-visible:outline-2 focus-visible:outline-[var(--brand-accent)]"
                          onClick={() => setSelectedId(c.id)}
                          onKeyDown={(e) => {
                            if (
                              e.target === e.currentTarget &&
                              (e.key === "Enter" || e.key === " ")
                            ) {
                              e.preventDefault();
                              setSelectedId(c.id);
                            }
                          }}
                        >
                          <td className="px-4 py-4">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold whitespace-nowrap">
                                {c.name}
                              </span>
                              <ChevronRight
                                size={15}
                                className="shrink-0 opacity-30 transition-transform group-hover:translate-x-1 group-hover:opacity-100"
                              />
                            </div>
                            <div className="ui-meta whitespace-nowrap">
                              {c.is_institutional
                                ? "Institutional · " + c.segment
                                : "Retail"}
                            </div>
                          </td>
                          <td className="px-4 py-4">
                            <div className="whitespace-nowrap text-sm">
                              {c.contact_person}
                            </div>
                            <div className="flex items-center gap-1 whitespace-nowrap">
                              <a
                                href={"tel:" + c.phone}
                                className="ui-meta underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {c.phone}
                              </a>
                              <button
                                type="button"
                                className="ui-button ui-button-ghost ui-button-compact"
                                aria-label={"Copy phone for " + c.name}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void copyField(c.phone, "Phone");
                                }}
                              >
                                <Copy size={13} />
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-4">
                            <div className="whitespace-nowrap text-sm">
                              {c.delivery_zone}
                            </div>
                            <span className="ui-meta whitespace-nowrap">
                              {c.recurring_cadence ?? "Ad-hoc"}
                            </span>
                          </td>
                          <td className="px-4 py-4 whitespace-nowrap text-sm">
                            {last ? (
                              dateText(last)
                            ) : (
                              <span className="ui-meta">No history</span>
                            )}
                          </td>
                          <td
                            className={`px-4 py-4 text-right whitespace-nowrap text-sm tabular-nums ${amount === 0 ? "text-[var(--text-secondary)]" : "font-medium"}`}
                          >
                            {operationalReady
                              ? amount
                                ? kes(amount)
                                : "KES 0"
                              : "—"}
                          </td>
                          <td className="px-4 py-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <StatusBadge status={customerLifecycle(c)} />
                              {flag && (
                                <span className="ui-meta font-semibold">
                                  {flag === "Suspended" &&
                                  c.contract_status
                                    .toLowerCase()
                                    .includes("overdue")
                                    ? "Overdue"
                                    : flag}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {selected && (
        <div
          className="fixed inset-0 z-[70] flex justify-end"
          role="presentation"
        >
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setSelectedId(null)}
            aria-hidden="true"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={"Customer account " + selected.name}
            className="relative flex h-full w-full max-w-2xl flex-col overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-card)] shadow-xl"
          >
            <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-card)] p-5">
              <div>
                <h2 className="ui-section-title mt-1">{selected.name}</h2>
                <p className="ui-meta">
                  {selected.is_institutional ? "Institutional" : "Retail"} ·{" "}
                  {selected.segment}
                </p>
              </div>
              <button
                type="button"
                className="ui-button ui-button-secondary"
                onClick={() => setSelectedId(null)}
                aria-label="Close customer details"
              >
                <X size={16} />
              </button>
            </div>
            <div className="space-y-6 p-5">
              <div className="flex flex-wrap gap-2">
                <StatusBadge status={selected.status} />
                <StatusBadge status={selected.contract_status} />
                {canEdit && (
                  <button
                    type="button"
                    className="ui-button ui-button-secondary"
                    onClick={startEdit}
                  >
                    Edit account
                  </button>
                )}
                {canEdit && selected.status !== "Archived" && (
                  <button
                    className="ui-button ui-button-secondary"
                    type="button"
                    onClick={() => void archiveCustomer()}
                  >
                    <Archive size={14} /> Archive
                  </button>
                )}
              </div>
              <details open className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                <summary className="ui-section-title mb-3 cursor-pointer">Fulfillment</summary>
                <div className="mb-3 space-y-2 text-sm">
                  <p>
                    <strong>Fulfillment:</strong>{" "}
                    {insights.byId.get(selected.id)?.lastVerifiedDeliveryDate
                      ? (insights.byId.get(selected.id)?.fillRate ?? 0).toFixed(
                          1,
                        ) + "% fill rate"
                      : "Unverified · No verified POD"}{" "}
                    <span
                      className="ui-meta"
                      title="Fill rate is based on persisted order-line quantities. Verification requires accepted POD receipts."
                    >
                      ⓘ
                    </span>
                  </p>
                  <p>
                    <strong>Next expected delivery:</strong>{" "}
                    {nextExpectedDate(
                      dates.get(selected.id) ?? null,
                      selected.recurring_cadence,
                    )
                      ? dateText(
                          nextExpectedDate(
                            dates.get(selected.id) ?? null,
                            selected.recurring_cadence,
                          ),
                        )
                      : "Not scheduled"}{" "}
                    <span className="ui-meta">
                      Estimated from cadence, not a confirmed delivery booking.
                    </span>
                  </p>
                </div>
                <dl className="grid gap-3 sm:grid-cols-2">
                  {[
                    [
                      "Delivery location",
                      selected.delivery_zone + ", " + selected.county,
                    ],
                    ["Cadence", selected.recurring_cadence ?? "Ad-hoc"],
                    ["Last order", dateText(dates.get(selected.id))],
                    [
                      "Cycle health",
                      cycleHealth(
                        selected.recurring_cadence,
                        dates.get(selected.id) ?? null,
                        today,
                      ),
                    ],
                    [
                      "Order value (period)",
                      operationalReady
                        ? kes(values.get(selected.id) ?? 0)
                        : "Unavailable",
                    ],

                    ["Account lifecycle", selected.status],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="border-b border-[var(--border-subtle)] pb-2"
                    >
                      <dt className="ui-meta">{label}</dt>
                      <dd className="mt-1 text-sm font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
              <details className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                <summary className="ui-section-title cursor-pointer">Contact</summary>
                <div className="flex flex-wrap gap-2 text-sm">
                  <a
                    className="ui-button ui-button-secondary"
                    href={"tel:" + selected.phone}
                  >
                    <Phone size={14} /> Call {selected.phone}
                  </a>
                  <button
                    type="button"
                    className="ui-button ui-button-secondary"
                    onClick={() => void copyField(selected.phone, "Phone")}
                  >
                    <Copy size={14} /> Copy phone
                  </button>
                  <button
                    type="button"
                    className="ui-button ui-button-secondary"
                    onClick={() => void copyField(selected.email, "Email")}
                  >
                    <Copy size={14} /> Copy email
                  </button>
                  <a
                    className="ui-button ui-button-secondary"
                    href={"mailto:" + selected.email}
                  >
                    Email
                  </a>
                </div>
                <p className="ui-meta">
                  Internal notes are recorded as account touchpoints in the
                  activity timeline.
                </p>
              </details>
              <details className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                <summary className="ui-section-title cursor-pointer">Orders</summary>
                <div className="mt-3 flex items-center justify-end gap-3">
                  <Link
                    className="ui-button ui-button-secondary"
                    href={
                      "/orders?customer=" + encodeURIComponent(selected.name)
                    }
                  >
                    View Orders <ChevronRight size={14} />
                  </Link>
                </div>
                <div className="mt-3 space-y-2">
                  {allOrders
                    .filter((o) => o.customerId === selected.id)
                    .slice(0, 5)
                    .map((o) => (
                      <Link
                        className="flex justify-between gap-3 border-b border-[var(--border-subtle)] py-2 text-sm"
                        href={"/orders/" + encodeURIComponent(o.id)}
                        key={o.id}
                      >
                        <span>
                          {o.date} · {o.status}
                        </span>
                        <strong>{kes(o.totalKes)}</strong>
                      </Link>
                    ))}
                  {!allOrders.some((o) => o.customerId === selected.id) && (
                    <p className="ui-meta">
                      No orders found in the current read window.
                    </p>
                  )}
                </div>
              </details>
              {selected.is_institutional && (
                <details className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                  <summary className="ui-section-title cursor-pointer">Quotes & Agreements</summary>
                  <div className="mt-3 flex items-center justify-end gap-3">
                    {canEdit && (
                      <button
                        className="ui-button ui-button-secondary"
                        onClick={() => setTenderOpen(true)}
                        type="button"
                      >
                        <Plus size={14} /> New version
                      </button>
                    )}
                  </div>
                  {(() => {
                    const linked=approvedQuotes.find(q=>q.customer_id===selected.id&&q.quote_number===selected.tender_reference);
                    if(!linked)return canEdit?<button type="button" className="ui-button ui-button-primary" onClick={()=>{setCreateQuoteCustomerId(selected.id);setCreateQuoteToken(x=>x+1);setSelectedId(null);setTab("quotes");}}><Plus size={14}/> New Quote</button>:<p className="ui-meta">No approved quote linked to this customer.</p>;
                    const openPdf=async()=>{
                     const popup=window.open("about:blank","_blank");if(popup)popup.opener=null;
                     let res=await fetch("/api/bos/quotes/"+linked.id+"/pdf",{credentials:"same-origin"});
                     if(res.status===404&&canEdit)res=await fetch("/api/bos/quotes/"+linked.id+"/pdf",{method:"POST",credentials:"same-origin"});
                     const body=await res.json() as {url?:string;error?:string};
                     if(res.ok&&body.url){if(popup)popup.location.href=body.url;else window.location.assign(body.url);}
                     else{popup?.close();setError(body.error??"Unable to view quotation PDF.");}
                    };
                    return <QuoteDocumentCard quoteId={linked.id} quoteNumber={linked.quote_number}
                     version={linked.version} ready={Boolean(linked.pdf_storage_path)} onOpen={()=>void openPdf()}/>;
                   })()}
                  <CustomerTenderPanel
                    key={selected.id}
                    customer={selected}
                    agreements={agreements.filter(
                      (a) => a.customer_id === selected.id,
                    )}
                    lines={lines}
                    products={products}
                    canEdit={canEdit}
                    onChange={() => setRefreshKey((v) => v + 1)}
                    open={tenderOpen}
                    setOpen={setTenderOpen}
                  />
                </details>
              )}
              <details className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                <summary className="ui-section-title cursor-pointer">Activity Timeline</summary>
                <div className="mt-3 flex items-center justify-end gap-2">
                  {canEdit && (
                    <button
                      className="ui-button ui-button-secondary"
                      onClick={() => setTouchOpen(true)}
                      type="button"
                    >
                      <Plus size={14} /> Log touchpoint
                    </button>
                  )}
                </div>
                <div className="mt-3 space-y-2">
                  {touchpoints
                    .filter((t) => t.customer_id === selected.id)
                    .slice(0, 12)
                    .map((t) => (
                      <div
                        className="border-b border-[var(--border-subtle)] py-3"
                        key={t.id}
                      >
                        <p className="text-sm font-medium">
                          {t.channel} · {dateText(t.recorded_at)}
                        </p>
                        <p className="mt-1 text-sm text-[var(--text-secondary)]">
                          {t.note}
                        </p>
                      </div>
                    ))}
                  {!touchpoints.some((t) => t.customer_id === selected.id) && (
                    <p className="ui-meta">No touchpoints recorded yet.</p>
                  )}
                </div>
              </details>
              <details className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] p-4">
                <summary className="ui-section-title cursor-pointer">Finance</summary>
                <dl className="mt-3 grid gap-2 text-sm"><div>Payment terms: {selected.payment_terms}</div><div>Credit limit: {kes(selected.credit_limit_kes)}</div></dl>
                <p className="ui-meta mb-2">
                  Receivables and payments are managed by the authoritative
                  Finance module.
                </p>
                <Link className="ui-button ui-button-secondary" href="/finance">
                  Open Finance
                </Link>
              </details>
            </div>
          </aside>
        </div>
      )}
      <Modal
        open={createOpen || editOpen}
        title={editOpen ? "Edit customer account" : "Create customer"}
        subtitle="Saved records are subject to database permissions."
        onClose={() => {
          if (!busy) {
            setCreateOpen(false);
            setEditOpen(false);
          }
        }}
        size="xl"
      >
        <CustomerAccountForm
          form={form}
          setForm={setForm}
          customerId={editOpen?selected?.id:undefined}
          approvedQuotes={approvedQuotes}
          zoneOptions={zoneOptions}
          addZone={addZone}
          setAddZone={setAddZone}
          busy={busy}
          editing={editOpen}
          onSubmit={(e) => void saveCustomer(e, editOpen)}
          onCancel={() => {
            setCreateOpen(false);
            setEditOpen(false);
          }}
        />
      </Modal>
      <Modal
        open={touchOpen}
        title="Log customer touchpoint"
        onClose={() => {
          if (!busy) setTouchOpen(false);
        }}
      >
        <form onSubmit={(e) => void logTouchpoint(e)} className="space-y-4">
          <label className="ui-label block">
            Channel
            <select
              className="ui-field mt-1 w-full"
              value={touchChannel}
              onChange={(e) => setTouchChannel(e.target.value)}
            >
              {["Call", "Email", "Visit", "Meeting", "Other"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label className="ui-label block">
            Interaction notes
            <textarea
              required
              minLength={3}
              maxLength={2000}
              className="ui-field mt-1 w-full"
              rows={4}
              value={touchNote}
              onChange={(e) => setTouchNote(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="ui-button ui-button-primary"
          >
            Save touchpoint
          </button>
        </form>
      </Modal>
    </div>
  );
}

function CustomerStats({
  customers,
  insights,
  period,
  setPeriod,
  reliable,
  onFilter,
}: {
  customers: CustomerRecord[];
  insights: ReturnType<typeof insightsFromOperational>;
  period: 30 | 90;
  setPeriod: (n: 30 | 90) => void;
  reliable: boolean;
  onFilter: (name: string) => void;
}) {
  const count = (n: number) =>
    reliable ? n.toLocaleString("en-KE") : "Limited";
  const value = (n: number) => (reliable ? kes(n) : "Limited");
  return (
    <section className="space-y-4" aria-label="Customer statistics">
      <div className="flex items-center justify-between gap-3">
        <p className="ui-meta">
          Full-history customer activity from persistent orders.{" "}
          {reliable
            ? "Full-history reporting read model."
            : "Customer reporting is currently unavailable; no legacy estimates are shown."}
        </p>
        <select
          aria-label="Reporting period"
          className="ui-field"
          value={period}
          onChange={(e) => setPeriod(Number(e.target.value) as 30 | 90)}
        >
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card padding="p-5">
          <p className="ui-meta">Active buying accounts</p>
          <p className="mt-3 text-3xl font-semibold">
            {count(insights.active)}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="border border-[var(--border-subtle)] p-3">
              <p className="ui-meta">Institutional</p>
              <p className="text-xl font-semibold">
                {count(insights.institutional)}
              </p>
            </div>
            <div className="border border-[var(--border-subtle)] p-3">
              <p className="ui-meta">Retail</p>
              <p className="text-xl font-semibold">{count(insights.retail)}</p>
            </div>
          </div>
        </Card>
        <Card padding="p-5">
          <p className="ui-meta">Repeat / reorder rate</p>
          <p className="mt-3 text-3xl font-semibold">
            {reliable ? insights.repeatRate.toFixed(1) + "%" : "Limited"}
          </p>
          <p className="ui-meta mt-3">
            {count(insights.repeated)} accounts placed more than one order.
            Prior-cycle comparison requires complete historical reporting.
          </p>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <button
          type="button"
          className="text-left"
          onClick={() => onFilter("Top 3")}
        >
          <Card padding="p-5">
            <p className="ui-meta">Top three order-value concentration</p>
            <p className="mt-3 text-2xl font-semibold">
              {reliable ? insights.top3Share.toFixed(1) + "%" : "Limited"}
            </p>
            <p className="ui-meta mt-2">
              Share of expected order value, not collected cash · View accounts
            </p>
          </Card>
        </button>
        <button
          type="button"
          className="text-left"
          onClick={() => onFilter("New buyer")}
        >
          <Card padding="p-5">
            <p className="ui-meta">New first-time buyers</p>
            <p className="mt-3 text-2xl font-semibold">
              {count(insights.acquired)}
            </p>
            <p className="ui-meta mt-2">
              First qualifying order in persistent history.
            </p>
          </Card>
        </button>
        <button
          type="button"
          className="text-left"
          onClick={() => onFilter("Off-cycle")}
        >
          <Card padding="p-5">
            <p className="ui-meta">Dormant / off-cycle</p>
            <p className="mt-3 text-2xl font-semibold">
              {count(insights.dormant)}
            </p>
            <p className="ui-meta mt-2">
              Cadence-based watchlist · View accounts
            </p>
          </Card>
        </button>
      </div>
      <Card padding="p-5">
        <h2 className="ui-section-title mb-4">Operational quick strip</h2>
        <div className="grid gap-4 sm:grid-cols-4">
          <div>
            <p className="ui-meta">Institutional average order value</p>
            <p className="text-lg font-semibold">
              {reliable && insights.institutionalAov !== null
                ? kes(insights.institutionalAov)
                : "Unavailable"}
            </p>
          </div>
          <div>
            <p className="ui-meta">Retail average order value</p>
            <p className="text-lg font-semibold">
              {reliable && insights.retailAov !== null
                ? kes(insights.retailAov)
                : "Unavailable"}
            </p>
          </div>
          <div>
            <p className="ui-meta">Institutional fill rate</p>
            <p className="text-lg font-semibold">
              {reliable && insights.institutionalFillRate !== null
                ? insights.institutionalFillRate.toFixed(1) + "%"
                : "Unavailable"}
            </p>
          </div>
          <div>
            <p className="ui-meta">Retail fill rate</p>
            <p className="text-lg font-semibold">
              {reliable && insights.retailFillRate !== null
                ? insights.retailFillRate.toFixed(1) + "%"
                : "Unavailable"}
            </p>
            <p className="ui-meta">On-time rate awaits SLA times</p>
          </div>
        </div>
      </Card>
    </section>
  );
}
