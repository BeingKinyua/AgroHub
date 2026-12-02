import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { authorizeServerOperation } from "@/lib/auth/authorize-server-operation";
import {
  createProductInputSchema,
  toProductInsert,
  toProductUpdate,
  updateProductInputSchema,
} from "@/lib/features/products/product-payload";
import { z } from "zod";

const requestSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), product: createProductInputSchema }),
  z.object({
    operation: z.literal("update"),
    productId: z.string().trim().min(1).max(120),
    product: updateProductInputSchema,
  }),
]);

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid product operation payload." },
      { status: 400 },
    );
  }

  const permission = parsed.data.operation === "create" ? "products.create" : "products.edit";
  const authorization = await authorizeServerOperation(permission);
  if (authorization.ok === false) {
    return NextResponse.json(
      { ok: false, error: authorization.error },
      { status: authorization.status },
    );
  }

  if (parsed.data.operation === "create") {
    const { data, error } = await authorization.supabase
      .from("products")
      .insert(toProductInsert(parsed.data.product, `PRD-${randomUUID()}`))
      .select("id")
      .single();

    if (error || !data) {
      const status = error?.code === "23505" ? 409 : error?.code === "42501" ? 403 : 400;
      return NextResponse.json(
        {
          ok: false,
          error: error?.code === "23505"
            ? "A product with that SKU already exists."
            : status === 403
              ? "The database denied this product operation."
              : "The product could not be saved.",
        },
        { status },
      );
    }

    return NextResponse.json({ ok: true, productId: data.id }, { status: 201 });
  }

  const { data, error } = await authorization.supabase
    .from("products")
    .update(toProductUpdate(parsed.data.product))
    .eq("id", parsed.data.productId)
    .select("id")
    .maybeSingle();

  if (error) {
    return NextResponse.json(
      { ok: false, error: "The product could not be updated." },
      { status: error.code === "42501" ? 403 : 400 },
    );
  }
  if (!data) {
    return NextResponse.json(
      { ok: false, error: "Product not found or update not permitted." },
      { status: 404 },
    );
  }

  return NextResponse.json({ ok: true, productId: data.id });
}
