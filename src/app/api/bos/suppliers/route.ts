import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import { getCurrentOperator } from "@/lib/auth/server-identity";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { PermissionKey } from "@/types/domain/bos";

const unitSchema = z.enum(["kilograms", "pieces", "bunches", "dozens", "packs", "bags"]);
const offeringSchema = z.object({
  productId: z.string().trim().min(1).max(120),
  productName: z.string().trim().max(180).optional(),
  unit: unitSchema,
  currentCostKes: z.number().finite().positive().max(1000000000),
  minOrderQty: z.number().finite().positive().max(1000000000).optional(),
  moq: z.number().finite().positive().max(1000000000).optional(),
  leadTimeDays: z.number().int().min(0).max(3650).optional(),
  availability: z.enum(["Available", "Seasonal", "Unavailable"]).optional(),
  preferredSupplier: z.boolean().optional(),
  notes: z.string().trim().max(2000).optional(),
  quoteReason: z.string().trim().max(500).optional(),
  priceChangeReason: z.string().trim().max(500).optional(),
});

const supplierSchema = z.object({
  name: z.string().trim().min(2).max(180),
  category: z.string().trim().min(1).max(120),
  region: z.string().trim().min(1).max(160),
  contactPerson: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(5).max(40),
  email: z.string().trim().max(254).email().or(z.literal("")).optional(),
  leadTimeDays: z.number().int().min(0).max(3650),
  paymentTerms: z.string().trim().min(1).max(80),
  paymentDetails: z.string().trim().max(2000).optional(),
}).strict();

const createSchema = z.object({
  supplier: supplierSchema,
  offerings: z.array(offeringSchema).max(500),
}).strict();

const updateSchema = z.object({
  supplier: supplierSchema.partial(),
  offerings: z.array(offeringSchema).max(500).optional(),
}).strict().refine((value) => Object.keys(value.supplier).length > 0 || value.offerings !== undefined, {
  message: "Provide supplier details or a supplier offering update.",
});

const transitionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), comment: z.string().trim().max(1000).optional() }).strict(),
  z.object({ action: z.literal("suspend"), reason: z.string().trim().min(3).max(1000) }).strict(),
  z.object({ action: z.literal("reactivate") }).strict(),
  z.object({ action: z.literal("archive") }).strict(),
  z.object({ action: z.literal("restore") }).strict(),
]);

type SupplierRow = {
  id: string;
  supplier_code: string;
  name: string;
  category: string;
  region: string;
  contact_person: string;
  phone: string;
  email: string;
  lead_time_days: number;
  payment_terms: string;
  payment_details: string | null;
  payable_balance_kes: number | string;
  quality_score_pct: number | string;
  recent_price_trend: string;
  status: "Active" | "Under Review" | "Suspended";
  suspended_reason: string | null;
  archived_at: string | null;
  supplier_offerings?: Array<{
    id: string;
    product_id: string;
    product_name: string;
    unit: string;
    current_cost_kes: number | string;
    lead_time_days: number;
    min_order_qty: number | string;
    availability: "Available" | "Seasonal" | "Unavailable";
    preferred_supplier: boolean;
    notes: string | null;
    is_retired: boolean;
    updated_at: string;
    supplier_quote_history?: Array<{
      price_kes: number | string;
      unit: string;
      reason: string | null;
      recorded_at: string;
      recorded_by: string | null;
      recorded_by_name: string | null;
    }>;
  }>;
};

function mapSupplier(row: SupplierRow) {
  const offerings = row.supplier_offerings ?? [];
  const mapOffering = (offering: NonNullable<SupplierRow["supplier_offerings"]>[number]) => ({
    id: offering.id,
    productId: offering.product_id,
    productName: offering.product_name,
    unit: offering.unit,
    currentCostKes: Number(offering.current_cost_kes),
    priceKes: Number(offering.current_cost_kes),
    minOrderQty: Number(offering.min_order_qty),
    moq: Number(offering.min_order_qty),
    leadTimeDays: offering.lead_time_days,
    availability: offering.availability,
    preferredSupplier: offering.preferred_supplier,
    notes: offering.notes ?? undefined,
    lastUpdated: offering.updated_at.slice(0, 10),
    lastPriceUpdate: (offering.supplier_quote_history ?? []).reduce((latest, quote) => quote.recorded_at > latest ? quote.recorded_at : latest, offering.updated_at).slice(0, 10),
    quoteHistory: (offering.supplier_quote_history ?? [])
      .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
      .map((quote) => ({
        recordedAt: quote.recorded_at,
        recordedBy: quote.recorded_by_name ?? quote.recorded_by ?? undefined,
        priceKes: Number(quote.price_kes),
        unit: quote.unit,
        reason: quote.reason ?? undefined,
      })),
  });
  return {
    id: row.id,
    code: row.supplier_code,
    name: row.name,
    category: row.category,
    region: row.region,
    contactPerson: row.contact_person,
    phone: row.phone,
    email: row.email,
    leadTimeDays: row.lead_time_days,
    paymentTerms: row.payment_terms,
    paymentDetails: row.payment_details ?? undefined,
    payableBalanceKes: Number(row.payable_balance_kes),
    qualityScorePct: Number(row.quality_score_pct),
    recentPriceTrend: row.recent_price_trend,
    status: row.status,
    isArchived: Boolean(row.archived_at),
    archivedAt: row.archived_at ?? undefined,
    suspendedReason: row.suspended_reason ?? undefined,
    suppliedProducts: offerings.filter((item) => !item.is_retired).map(mapOffering),
    retiredSuppliedProducts: offerings.filter((item) => item.is_retired).map(mapOffering),
    contracts: [],
    documents: [],
    evaluations: [],
  };
}

function apiError(error: { code?: string; message?: string } | null, fallback: string) {
  if (error?.code === "42501") return NextResponse.json({ ok: false, error: "You do not have permission to perform this supplier operation." }, { status: 403 });
  if (error?.code === "23505") return NextResponse.json({ ok: false, error: "A supplier code or supplier-product offering already exists." }, { status: 409 });
  if (error?.code === "P0002") return NextResponse.json({ ok: false, error: "Supplier not found." }, { status: 404 });
  if (error?.code === "22023" || error?.code === "22P02") return NextResponse.json({ ok: false, error: error.message ?? "Supplier details are invalid." }, { status: 400 });
  if (error?.code === "55000") return NextResponse.json({ ok: false, error: error.message ?? "This supplier cannot be changed." }, { status: 409 });
  console.error("[suppliers.api] database_operation_failed", { code: error?.code, message: error?.message?.replace(/[\\r\\n\\t]/g, " ").slice(0, 240) });
  return NextResponse.json({ ok: false, error: fallback }, { status: 500 });
}

async function loadSupplier(supabase: Awaited<ReturnType<typeof import("@/lib/supabase/server").createSupabaseServerClient>>, id: string) {
  const { data, error } = await supabase
    .from("suppliers")
    .select("*, supplier_offerings(*, supplier_quote_history(price_kes, unit, reason, recorded_at, recorded_by, recorded_by_name))")
    .eq("id", id)
    .maybeSingle();
  if (error) return { data: null, error };
  return { data: data ? mapSupplier(data as unknown as SupplierRow) : null, error: null };
}

async function authorizeAnySupplierPermission(permissions: PermissionKey[]) {
  const operator = await getCurrentOperator();
  if (operator.ok === false) return { ok: false as const, status: operator.status, error: operator.error };
  const granted = operator.profile.permissions ?? [];
  if (!permissions.some((permission) => granted.includes(permission))) return { ok: false as const, status: 403 as const, error: "The operator lacks the required supplier permission." };
  return { ok: true as const, operator, supabase: await createSupabaseServerClient() };
}
export async function GET(request: NextRequest) {
  const authorization = await authorizeServerOperation("suppliers.view");
  if (authorization.ok === false) return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });

  const id = request.nextUrl.searchParams.get("id")?.trim();
  let query = authorization.supabase
    .from("suppliers")
    .select("*, supplier_offerings(*, supplier_quote_history(price_kes, unit, reason, recorded_at, recorded_by, recorded_by_name))");
  if (id) query = query.eq("id", id);
  const { data, error } = await query.order("created_at", { ascending: false });
  if (error) return apiError(error, "Unable to retrieve suppliers.");
  const suppliers = (data ?? []).map((row) => mapSupplier(row as unknown as SupplierRow));
  if (id && suppliers.length === 0) return NextResponse.json({ ok: false, error: "Supplier not found." }, { status: 404 });
  return NextResponse.json({ ok: true, suppliers, ...(id ? { supplier: suppliers[0] } : {}) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const raw = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid supplier details." }, { status: 400 });
  const authorization = await authorizeServerOperation("suppliers.create");
  if (authorization.ok === false) return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });

  const { data: saved, error } = await authorization.supabase.rpc("save_supplier_master_data", {
    p_supplier_id: null,
    p_supplier: parsed.data.supplier,
    p_offerings: parsed.data.offerings,
  });
  if (error) return apiError(error, "The supplier could not be saved.");
  const supplierId = (saved as { supplierId?: string } | null)?.supplierId;
  if (!supplierId) return NextResponse.json({ ok: false, committed: true, error: "Supplier saved, but its record could not be reloaded. Refresh the directory before retrying." }, { status: 503 });
  const result = await loadSupplier(authorization.supabase, supplierId);
  if (result.error || !result.data) return NextResponse.json({ ok: false, committed: true, supplierId, error: "Supplier saved, but its details could not be loaded. Refresh the directory before retrying." }, { status: 503 });
  return NextResponse.json({ ok: true, supplier: result.data }, { status: 201 });
}

export async function PATCH(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim();
  if (!id || id.length > 120) return NextResponse.json({ ok: false, error: "A valid supplier ID is required." }, { status: 400 });
  const raw = await request.json().catch(() => null);

  const transition = transitionSchema.safeParse(raw);
  if (transition.success) {
    const permissions: PermissionKey[] = transition.data.action === "archive" || transition.data.action === "restore"
      ? ["suppliers.edit"]
      : transition.data.action === "approve"
        ? ["suppliers.approve", "procurement.approve", "approvals.approve", "suppliers.edit"]
        : ["suppliers.suspend", "suppliers.edit", "procurement.approve", "approvals.approve"];
    const authorization = await authorizeAnySupplierPermission(permissions);
    if (authorization.ok === false) return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
    const status = transition.data.action === "approve" || transition.data.action === "reactivate" ? "Active"
      : transition.data.action === "suspend" ? "Suspended" : null;
    const { error } = await authorization.supabase.rpc("transition_supplier_master_data", {
      p_supplier_id: id,
      p_status: status,
      p_reason: transition.data.action === "suspend" ? transition.data.reason : transition.data.action === "approve" ? transition.data.comment ?? null : null,
      p_archived: transition.data.action === "archive" ? true : transition.data.action === "restore" ? false : null,
    });
    if (error) return apiError(error, "The supplier status could not be changed.");
    const result = await loadSupplier(authorization.supabase, id);
    if (result.error || !result.data) return NextResponse.json({ ok: false, committed: true, error: "Supplier updated. Refresh the directory to view the latest status." }, { status: 503 });
    return NextResponse.json({ ok: true, supplier: result.data });
  }

  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "Invalid supplier update." }, { status: 400 });
  const authorization = await authorizeServerOperation("suppliers.edit");
  if (authorization.ok === false) return NextResponse.json({ ok: false, error: authorization.error }, { status: authorization.status });
  const { error } = await authorization.supabase.rpc("save_supplier_master_data", {
    p_supplier_id: id,
    p_supplier: parsed.data.supplier,
    p_offerings: parsed.data.offerings ?? null,
  });
  if (error) return apiError(error, "The supplier could not be updated.");
  const result = await loadSupplier(authorization.supabase, id);
  if (result.error || !result.data) return NextResponse.json({ ok: false, committed: true, error: "Supplier updated. Refresh the directory to view the latest details." }, { status: 503 });
  return NextResponse.json({ ok: true, supplier: result.data });
}
