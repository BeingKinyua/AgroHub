import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import {
  inventoryQuerySchema, inventoryRpcArgs,
} from "@/lib/features/inventory-module/contract";

const noStore = { "Cache-Control": "private, no-store, max-age=0" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

/** Read-only inventory facade. The underlying PostgreSQL snapshot applies
 * inventory.view, procurement visibility, pagination and FEFO eligibility. */
export async function GET(request: NextRequest) {
  const values = Object.fromEntries(request.nextUrl.searchParams.entries());
  const parsed = inventoryQuerySchema.safeParse(values);
  if (!parsed.success) {
    return json({
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Invalid inventory query.",
    }, 400);
  }
  const authorization = await authorizeServerOperation("inventory.view");
  if (authorization.ok === false) {
    return json({ ok: false, error: authorization.error }, authorization.status);
  }

  const { data, error } = await authorization.supabase.rpc(
    "get_inventory_snapshot",
    inventoryRpcArgs(parsed.data),
  );
  if (error) {
    if (error.code === "42501") {
      return json({ ok: false, error: "Inventory viewing permission is required." }, 403);
    }
    if (error.code === "22023") {
      return json({ ok: false, error: "Invalid inventory filter or page." }, 400);
    }
    console.error("[inventory.api] read_failed", { code: error.code });
    return json({ ok: false, error: "Could not load persisted inventory. Please retry." }, 503);
  }

  // Never replace a database error with placeholder or demonstration records.
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return json({ ok: false, error: "Inventory snapshot is unavailable." }, 503);
  }
  return json({ ok: true, ...data });
}
