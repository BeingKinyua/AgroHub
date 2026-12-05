import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import {
  createProductInputSchema,
  mapProductRow,
  toProductInsert,
  toProductUpdate,
  updateProductInputSchema,
} from "@/lib/features/products/product-payload";
import { z } from "zod";
import { getOwnedProductImagePath } from "@/lib/features/products/product-image-path";

const querySchema = z.object({
  id: z.string().trim().min(1).max(120).optional(),
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  status: z.enum(["Active", "Seasonal Hold", "Discontinued", "Archived"]).optional(),
  sort: z.enum(["name", "sku", "category", "status", "createdAt", "retailKes"]).default("name"),
  direction: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(40),
}).strict();

const sortColumns = {
  name: "name",
  sku: "sku",
  category: "category",
  status: "status",
  createdAt: "created_at",
  retailKes: "retail_price_kes",
} as const;

function badRequest(message: string) {
  return NextResponse.json({ ok: false, error: message }, { status: 400 });
}

function databaseError(error: { code?: string } | null, fallback: string) {
  if (error?.code === "23505") {
    return NextResponse.json(
      { ok: false, error: "A product with that SKU already exists." },
      { status: 409 },
    );
  }
  if (error?.code === "42501") {
    return NextResponse.json(
      { ok: false, error: "The database denied this product operation." },
      { status: 403 },
    );
  }
  if (error?.code === "23503") {
    return NextResponse.json(
      { ok: false, error: "This product is referenced by business records and cannot be deleted." },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: false, error: fallback }, { status: 500 });
}

function logProductDiagnostic(
  operation: "GET" | "POST" | "PATCH" | "DELETE",
  stage: string,
  productIds: string[],
  error: unknown,
  writeCommitted = false,
) {
  const details = typeof error === "object" && error !== null
    ? error as { code?: unknown; message?: unknown; name?: unknown }
    : {};
  console.error("Product operation diagnostic", {
    operation,
    stage,
    productIds,
    writeCommitted,
    errorName: typeof details.name === "string" ? details.name : undefined,
    databaseCode: typeof details.code === "string" ? details.code : undefined,
    diagnosticMessage: typeof details.message === "string"
      ? details.message.replace(/[\r\n\t]/g, " ").slice(0, 300)
      : "Unknown product operation error.",
  });
}

async function loadProductRecords(
  supabase: Awaited<ReturnType<typeof import("@/lib/supabase/server").createSupabaseServerClient>>,
  rows: unknown[],
  canViewInventory: boolean,
  operation: "GET" | "POST" | "PATCH" | "DELETE",
) {
  const ids = rows.map((row) => {
    if (typeof row !== "object" || row === null || !("id" in row) || typeof row.id !== "string") {
      throw new Error("Invalid product row returned by the database.");
    }
    return row.id;
  });
  if (ids.length === 0) return [];

  const historyRows: unknown[] = [];
  let historyStatus: "available" | "unavailable" = "available";
  try {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase
        .from("product_price_history")
        .select("product_id,price_type,previous_price_kes,new_price_kes,changed_by,changed_at,reason")
        .in("product_id", ids)
        .order("changed_at", { ascending: false })
        .range(offset, offset + 999);
      if (error) throw error;
      historyRows.push(...(data ?? []));
      if ((data ?? []).length < 1000) break;
    }
  } catch (error) {
    historyStatus = "unavailable";
    logProductDiagnostic(operation, "product_price_history_query", ids, error);
  }

  const historyByProduct = new Map<string, unknown[]>();
  for (const history of historyRows ?? []) {
    const productId = (history as { product_id: string }).product_id;
    historyByProduct.set(productId, [...(historyByProduct.get(productId) ?? []), history]);
  }

  const stockByProduct = new Map<string, { availableQty: number; reservedQty: number; incomingQty: number }>();
  let inventoryStatus: "available" | "unavailable" | "restricted" = canViewInventory ? "available" : "restricted";
  if (canViewInventory) {
    try {
      for (let offset = 0; ; offset += 1000) {
        const { data: batches, error } = await supabase
          .from("stock_batches")
          .select("product_id,available_qty,reserved_qty")
          .in("product_id", ids)
          .range(offset, offset + 999);
        if (error) throw error;
        for (const batch of batches ?? []) {
          const current = stockByProduct.get(batch.product_id) ?? {
            availableQty: 0,
            reservedQty: 0,
            incomingQty: 0,
          };
          current.availableQty += Number(batch.available_qty ?? 0);
          current.reservedQty += Number(batch.reserved_qty ?? 0);
          stockByProduct.set(batch.product_id, current);
        }
        if ((batches ?? []).length < 1000) break;
      }
    } catch (error) {
      inventoryStatus = "unavailable";
      stockByProduct.clear();
      logProductDiagnostic(operation, "stock_batches_query", ids, error);
    }
  }

  return rows.map((row) => {
    const productId = (row as { id: string }).id;
    try {
      return mapProductRow(
        row,
        historyByProduct.get(productId) ?? [],
        stockByProduct.get(productId),
        { priceHistory: historyStatus, inventory: inventoryStatus },
      );
    } catch (error) {
      logProductDiagnostic(operation, "product_record_mapping", [productId], error);
      throw error;
    }
  });
}

export async function GET(request: NextRequest) {
  const parsedQuery = querySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams.entries()),
  );
  if (!parsedQuery.success) return badRequest("Invalid product query parameters.");
  const query = parsedQuery.data;
  const hasCollectionQuery = [...request.nextUrl.searchParams.keys()].some((key) => key !== "id");
  if (query.id && hasCollectionQuery) {
    return badRequest("A product ID cannot be combined with collection filters.");
  }

  const authorization = await authorizeServerOperation("products.view");
  if (authorization.ok === false) {
    return NextResponse.json(
      { ok: false, error: authorization.error },
      { status: authorization.status },
    );
  }

  try {
    if (query.id) {
      const { data, error } = await authorization.supabase
        .from("products")
        .select("*")
        .eq("id", query.id)
        .maybeSingle();
      if (error) return databaseError(error, "Unable to retrieve this product.");
      if (!data) {
        return NextResponse.json({ ok: false, error: "Product not found." }, { status: 404 });
      }
      const [product] = await loadProductRecords(
        authorization.supabase,
        [data],
        authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
        "GET",
      );
      return NextResponse.json({ ok: true, product }, { headers: { "Cache-Control": "no-store" } });
    }

    let productsQuery = authorization.supabase
      .from("products")
      .select("*", { count: "exact" });
    if (query.category) productsQuery = productsQuery.eq("category", query.category);
    if (query.status) productsQuery = productsQuery.eq("status", query.status);
    const normalizedSearch = query.q?.replace(/[^a-zA-Z0-9\s-]/g, "").trim();
    if (normalizedSearch) {
      productsQuery = productsQuery.or(
        `name.ilike.%${normalizedSearch}%,sku.ilike.%${normalizedSearch}%,category.ilike.%${normalizedSearch}%`,
      );
    }

    const ascending = query.direction === "asc";
    const { data, error, count } = await productsQuery
      .order(sortColumns[query.sort], { ascending })
      .range((query.page - 1) * query.pageSize, query.page * query.pageSize - 1);
    if (error) return databaseError(error, "Unable to retrieve products.");

    const products = await loadProductRecords(
      authorization.supabase,
      data ?? [],
      authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
      "GET",
    );
    return NextResponse.json(
      {
        ok: true,
        products,
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          total: count ?? 0,
          totalPages: Math.ceil((count ?? 0) / query.pageSize),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    logProductDiagnostic("GET", "product_collection_hydration", query.id ? [query.id] : [], error);
    return NextResponse.json(
      { ok: false, error: "Unable to map the product data returned by the database." },
      { status: 503 },
    );
  }
}

export async function POST(request: NextRequest) {
  const rawBody = await request.json().catch(() => null);
  const parsed = createProductInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid product details." },
      { status: 400 },
    );
  }

  const authorization = await authorizeServerOperation("products.create");
  if (authorization.ok === false) {
    return NextResponse.json(
      { ok: false, error: authorization.error },
      { status: authorization.status },
    );
  }

  const { data, error } = await authorization.supabase
    .from("products")
    .insert(toProductInsert(parsed.data, `PRD-${randomUUID()}`))
    .select("*")
    .single();
  if (error || !data) return databaseError(error, "The product could not be saved.");

  try {
    const [product] = await loadProductRecords(
      authorization.supabase,
      [data],
      authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
      "POST",
    );
    return NextResponse.json({ ok: true, product }, { status: 201 });
  } catch (error) {
    logProductDiagnostic("POST", "post_insert_hydration", [data.id], error, true);
    return NextResponse.json(
      {
        ok: false,
        code: "PRODUCT_SAVED_HYDRATION_FAILED",
        committed: true,
        productId: data.id,
        error: "The product was saved, but its response could not be assembled. Refresh the catalogue; do not submit it again.",
      },
      { status: 503 },
    );
  }
}

export async function PATCH(request: NextRequest) {
  const productId = request.nextUrl.searchParams.get("id")?.trim();
  if (!productId || productId.length > 120) return badRequest("A valid product ID is required.");

  const rawBody = await request.json().catch(() => null);
  const parsed = updateProductInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid product update." },
      { status: 400 },
    );
  }

  const authorization = await authorizeServerOperation("products.edit");
  if (authorization.ok === false) {
    return NextResponse.json(
      { ok: false, error: authorization.error },
      { status: authorization.status },
    );
  }

  const update = toProductUpdate(parsed.data);
  if (parsed.data.status !== undefined) {
    update.archived_at = parsed.data.status === "Archived" ? new Date().toISOString() : null;
  }
  const { data: previousProduct, error: previousProductError } = await authorization.supabase
    .from("products")
    .select("image_url")
    .eq("id", productId)
    .maybeSingle();
  if (previousProductError) return databaseError(previousProductError, "Unable to verify the existing product image.");
  if (!previousProduct) return NextResponse.json({ ok: false, error: "Product not found or update not permitted." }, { status: 404 });

  const { data, error } = await authorization.supabase
    .from("products")
    .update(update)
    .eq("id", productId)
    .select("*")
    .maybeSingle();
  if (error) return databaseError(error, "The product could not be updated.");
  if (!data) {
    return NextResponse.json(
      { ok: false, error: "Product not found or update not permitted." },
      { status: 404 },
    );
  }

  if (parsed.data.imageUrl !== undefined && parsed.data.imageUrl !== previousProduct.image_url) {
    const oldImagePath = getOwnedProductImagePath(previousProduct.image_url, authorization.operator.authUser.id);
    if (oldImagePath) {
      const { error: imageCleanupError } = await authorization.supabase.storage
        .from("product-images")
        .remove([oldImagePath]);
      if (imageCleanupError) {
        logProductDiagnostic("PATCH", "previous_image_cleanup", [productId], imageCleanupError, true);
      }
    }
  }

  try {
    const [product] = await loadProductRecords(
      authorization.supabase,
      [data],
      authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
      "PATCH",
    );
    return NextResponse.json({ ok: true, product });
  } catch (error) {
    logProductDiagnostic("PATCH", "post_update_hydration", [productId], error, true);
    return NextResponse.json(
      {
        ok: false,
        code: "PRODUCT_UPDATED_HYDRATION_FAILED",
        committed: true,
        productId,
        error: "The product update was saved, but its response could not be assembled. Refresh the catalogue; do not retry the update.",
      },
      { status: 503 },
    );
  }
}

export async function DELETE(request: NextRequest) {
  const productId = request.nextUrl.searchParams.get("id")?.trim();
  if (!productId || productId.length > 120) return badRequest("A valid product ID is required.");

  const authorization = await authorizeServerOperation("products.delete");
  if (authorization.ok === false) {
    return NextResponse.json(
      { ok: false, error: authorization.error },
      { status: authorization.status },
    );
  }

  const { data: productRow, error: productError } = await authorization.supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .maybeSingle();
  if (productError) return databaseError(productError, "Unable to verify product dependencies.");
  if (!productRow) {
    return NextResponse.json({ ok: false, error: "Product not found." }, { status: 404 });
  }

  const { count, error: dependencyError } = await authorization.supabase
    .from("stock_batches")
    .select("id", { count: "exact", head: true })
    .eq("product_id", productId);
  if (dependencyError) {
    return databaseError(dependencyError, "Unable to verify product dependencies.");
  }

  if ((count ?? 0) > 0) {
    const { data, error } = await authorization.supabase
      .from("products")
      .update({ status: "Archived", archived_at: new Date().toISOString() })
      .eq("id", productId)
      .select("*")
      .single();
    if (error || !data) return databaseError(error, "The referenced product could not be archived.");
    try {
      const [product] = await loadProductRecords(
        authorization.supabase,
        [data],
        authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
        "DELETE",
      );
      return NextResponse.json({
        ok: true,
        deleted: false,
        message: "This product is referenced by stock batches, so it was archived to preserve history.",
        product,
      });
    } catch (error) {
      logProductDiagnostic("DELETE", "post_archive_hydration", [productId], error);
      return NextResponse.json({
        ok: false,
        code: "PRODUCT_ARCHIVED_HYDRATION_FAILED",
        committed: true,
        productId,
        error: "The product was archived, but its response could not be assembled. Refresh the catalogue.",
      }, { status: 503 });
    }
  }

  const { count: priceHistoryCount, error: historyDependencyError } = await authorization.supabase
    .from("product_price_history")
    .select("id", { count: "exact", head: true })
    .eq("product_id", productId);
  if (historyDependencyError) {
    return databaseError(historyDependencyError, "Unable to verify product history dependencies.");
  }
  if ((priceHistoryCount ?? 0) > 0) {
    const { data, error } = await authorization.supabase
      .from("products")
      .update({ status: "Archived", archived_at: new Date().toISOString() })
      .eq("id", productId)
      .select("*")
      .single();
    if (error || !data) return databaseError(error, "The product with price history could not be archived.");
    try {
      const [product] = await loadProductRecords(
        authorization.supabase,
        [data],
        authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
        "DELETE",
      );
      return NextResponse.json({
        ok: true,
        deleted: false,
        message: "This product has price history, so it was archived to preserve its audit trail.",
        product,
      });
    } catch (error) {
      logProductDiagnostic("DELETE", "post_archive_hydration", [productId], error, true);
      return NextResponse.json(
        {
          ok: false,
          code: "PRODUCT_ARCHIVED_HYDRATION_FAILED",
          committed: true,
          productId,
          error: "The product was archived, but its response could not be assembled. Refresh the catalogue.",
        },
        { status: 503 },
      );
    }
  }

  const { data: deleted, error: deleteError } = await authorization.supabase
    .from("products")
    .delete()
    .eq("id", productId)
    .select("id")
    .maybeSingle();
  if (deleteError?.code === "23503") {
    const { data, error } = await authorization.supabase
      .from("products")
      .update({ status: "Archived", archived_at: new Date().toISOString() })
      .eq("id", productId)
      .select("*")
      .single();
    if (error || !data) return databaseError(error, "The referenced product could not be archived.");
    try {
      const [mapped] = await loadProductRecords(
        authorization.supabase,
        [data],
        authorization.operator.profile.permissions?.includes("inventory.view") ?? false,
        "DELETE",
      );
      return NextResponse.json({
        ok: true,
        deleted: false,
        message: "A linked business record references this product, so it was archived to preserve its history.",
        product: mapped,
      });
    } catch (error) {
      logProductDiagnostic("DELETE", "post_archive_hydration", [productId], error);
      return NextResponse.json({
        ok: false,
        code: "PRODUCT_ARCHIVED_HYDRATION_FAILED",
        committed: true,
        productId,
        error: "The product was archived, but its response could not be assembled. Refresh the catalogue.",
      }, { status: 503 });
    }
  }
  if (deleteError) return databaseError(deleteError, "The product could not be deleted.");
  if (!deleted) {
    return NextResponse.json({ ok: false, error: "Product not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true, deleted: true, productId });
}
