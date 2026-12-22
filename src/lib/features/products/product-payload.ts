import { z } from "zod";
import type { ProductRecord, UnitOfMeasure } from "@/types/domain/bos";

const unitSchema = z.enum([
  "kilograms",
  "pieces",
  "bunches",
  "dozens",
  "packs",
  "bags",
]);
const positivePrice = z.number().finite().positive();
const nonNegativeQuantity = z.number().finite().nonnegative();

export const productImageReferenceSchema = z.string().max(2048).refine(
  (value) => {
    if (value === "") return true;
    if (value.startsWith("/") && !value.startsWith("//")) return true;
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  },
  {
    message:
      "Use an HTTP(S) image URL or a local asset path.",
  },
);

export const createProductInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(100),
  unit: unitSchema,
  description: z.string().trim().max(2000),
  imageUrl: productImageReferenceSchema,
  batchTracked: z.boolean(),
  expiryTracked: z.boolean(),
  reorderPoint: nonNegativeQuantity,
  pricing: z.object({
    retailKes: positivePrice,
    onlineKes: positivePrice,
    wholesaleKes: positivePrice,
    institutionalKes: positivePrice,
    supplierCostKes: positivePrice,
  }).strict(),
}).strict();

export const updateProductInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  unit: unitSchema.optional(),
  status: z.enum(["Active", "Seasonal Hold", "Discontinued", "Archived"]).optional(),
  description: z.string().trim().max(2000).optional(),
  imageUrl: productImageReferenceSchema.optional(),
  batchTracked: z.boolean().optional(),
  expiryTracked: z.boolean().optional(),
  reorderPoint: nonNegativeQuantity.optional(),
  pricing: z.object({
    retailKes: positivePrice.optional(),
    onlineKes: positivePrice.optional(),
    wholesaleKes: positivePrice.optional(),
    institutionalKes: positivePrice.optional(),
    supplierCostKes: positivePrice.optional(),
  }).strict().optional(),
}).strict().refine((input) => Object.keys(input).length > 0, {
  message: "At least one editable product field is required.",
}).refine(
  (input) => input.pricing === undefined || Object.keys(input.pricing).length > 0,
  { message: "At least one price field is required when pricing is supplied." },
);

export const productRowSchema = z.object({
  id: z.string().min(1),
  // Existing catalog rows predate the current SKU convention and remain readable.
  sku: z.string().trim().min(1).max(80),
  name: z.string(),
  category: z.string(),
  unit: unitSchema,
  description: z.string().nullable(),
  image_url: z.string().nullable(),
  batch_tracked: z.boolean(),
  expiry_tracked: z.boolean(),
  reorder_point: z.coerce.number().finite().nonnegative(),
  retail_price_kes: z.coerce.number().finite().positive(),
  online_price_kes: z.coerce.number().finite().positive(),
  wholesale_price_kes: z.coerce.number().finite().positive(),
  institutional_price_kes: z.coerce.number().finite().positive(),
  last_supplier_cost_kes: z.coerce.number().finite().positive(),
  status: z.enum(["Active", "Seasonal Hold", "Discontinued", "Archived"]),
  archived_at: z.string().nullable().optional(),
  created_at: z.string(),
}).strict();

const priceHistoryRowSchema = z.object({
  product_id: z.string().optional(),
  price_type: z.enum(["retail", "online", "wholesale", "institutional", "supplier_cost"]),
  previous_price_kes: z.coerce.number().finite().nonnegative().nullable(),
  new_price_kes: z.coerce.number().finite().positive(),
  changed_by: z.string().nullable(),
  changed_at: z.string(),
  reason: z.string().nullable(),
}).strict();

export const productRecordSchema = z.object({
  id: z.string(),
  sku: z.string(),
  name: z.string(),
  category: z.string(),
  unit: unitSchema,
  description: z.string(),
  imageUrl: z.string(),
  status: z.enum(["Active", "Seasonal Hold", "Discontinued", "Archived"]),
  archivedAt: z.string().optional(),
  batchTracked: z.boolean(),
  expiryTracked: z.boolean(),
  availableQty: z.number(),
  reservedQty: z.number(),
  incomingQty: z.number(),
  reorderPoint: z.number(),
  pricing: z.object({
    retailKes: z.number(),
    onlineKes: z.number(),
    wholesaleKes: z.number(),
    institutionalKes: z.number(),
    supplierCostKes: z.number(),
  }).strict(),
  priceHistory: z.array(z.object({
    date: z.string(),
    tier: z.enum(["Retail", "Online", "Wholesale", "Institutional", "Supplier Cost"]),
    priceKes: z.number(),
    changedBy: z.string(),
    previousPriceKes: z.number().optional(),
    reason: z.string().optional(),
  }).strict()),
  supplementaryDataStatus: z.object({
    priceHistory: z.enum(['available', 'unavailable']),
    inventory: z.enum(['available', 'unavailable', 'restricted']),
  }).strict().optional(),
}).strict();

export type CreateProductInput = z.infer<typeof createProductInputSchema>;
export type UpdateProductInput = z.infer<typeof updateProductInputSchema>;
export type ProductRow = z.infer<typeof productRowSchema>;
export type ProductPriceHistoryRow = z.infer<typeof priceHistoryRowSchema>;

const CATEGORY_CODES: Record<string, string> = {
  "fresh vegetables": "VEG",
  vegetables: "VEG",
  "fruits & orchard": "FRU",
  fruits: "FRU",
  "dry grains & cereals": "CER",
  "cereals & grains": "CER",
  "legumes & pulses": "CER",
  "cereals & pulses": "CER",
  "root & tubers": "TUB",
  "tubers & roots": "TUB",
  "dairy & cold chain": "DAI",
  "dairy & eggs": "DAI",
  "herbs & greens": "HRB",
  "herbs & spices": "HRB",
};

export function getProductSkuCategoryCode(category: string): string {
  const normalized = category.trim().toLowerCase();
  if (!normalized) throw new Error("A product category is required to generate an SKU.");
  return (
    CATEGORY_CODES[normalized] ??
    normalized.replace(/[^a-z0-9]/g, "").slice(0, 3).toUpperCase().padEnd(3, "X")
  );
}

export function toProductInsert(input: CreateProductInput, id: string) {
  return {
    id,
    name: input.name,
    category: input.category,
    unit: input.unit,
    description: input.description || null,
    image_url: input.imageUrl || null,
    batch_tracked: input.batchTracked,
    expiry_tracked: input.expiryTracked,
    reorder_point: input.reorderPoint,
    retail_price_kes: input.pricing.retailKes,
    online_price_kes: input.pricing.onlineKes,
    wholesale_price_kes: input.pricing.wholesaleKes,
    institutional_price_kes: input.pricing.institutionalKes,
    last_supplier_cost_kes: input.pricing.supplierCostKes,
    status: "Active",
  };
}

export function toProductUpdate(input: UpdateProductInput) {
  const update: Record<string, unknown> = {};
  if (input.name !== undefined) update.name = input.name;
  if (input.category !== undefined) update.category = input.category;
  if (input.unit !== undefined) update.unit = input.unit;
  if (input.status !== undefined) update.status = input.status;
  if (input.description !== undefined) update.description = input.description || null;
  if (input.imageUrl !== undefined) update.image_url = input.imageUrl || null;
  if (input.batchTracked !== undefined) update.batch_tracked = input.batchTracked;
  if (input.expiryTracked !== undefined) update.expiry_tracked = input.expiryTracked;
  if (input.reorderPoint !== undefined) update.reorder_point = input.reorderPoint;

  if (input.pricing?.retailKes !== undefined) update.retail_price_kes = input.pricing.retailKes;
  if (input.pricing?.onlineKes !== undefined) update.online_price_kes = input.pricing.onlineKes;
  if (input.pricing?.wholesaleKes !== undefined) update.wholesale_price_kes = input.pricing.wholesaleKes;
  if (input.pricing?.institutionalKes !== undefined) update.institutional_price_kes = input.pricing.institutionalKes;
  if (input.pricing?.supplierCostKes !== undefined) update.last_supplier_cost_kes = input.pricing.supplierCostKes;

  return update;
}

export function mapProductRow(
  rawRow: unknown,
  rawPriceHistory: unknown[] = [],
  stock: { availableQty?: number; reservedQty?: number; incomingQty?: number } = {},
  supplementaryDataStatus?: ProductRecord['supplementaryDataStatus'],
): ProductRecord {
  const row: ProductRow = productRowSchema.parse(rawRow);
  const priceHistory = rawPriceHistory.map((raw) => {
    const history = priceHistoryRowSchema.parse(raw);
    const tier = {
      retail: "Retail",
      online: "Online",
      wholesale: "Wholesale",
      institutional: "Institutional",
      supplier_cost: "Supplier Cost",
    }[history.price_type] as "Retail" | "Online" | "Wholesale" | "Institutional" | "Supplier Cost";

    return {
      date: history.changed_at.slice(0, 10),
      tier,
      priceKes: history.new_price_kes,
      changedBy: history.changed_by ?? "System",
      ...(history.previous_price_kes !== null && {
        previousPriceKes: history.previous_price_kes,
      }),
      ...(history.reason && { reason: history.reason }),
    };
  });

  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    category: row.category,
    unit: row.unit as UnitOfMeasure,
    description: row.description ?? "",
    imageUrl: row.image_url ?? "",
    status: row.status,
    ...(row.archived_at && { archivedAt: row.archived_at }),
    batchTracked: row.batch_tracked,
    expiryTracked: row.expiry_tracked,
    availableQty: stock.availableQty ?? 0,
    reservedQty: stock.reservedQty ?? 0,
    incomingQty: stock.incomingQty ?? 0,
    reorderPoint: row.reorder_point,
    pricing: {
      retailKes: row.retail_price_kes,
      onlineKes: row.online_price_kes,
      wholesaleKes: row.wholesale_price_kes,
      institutionalKes: row.institutional_price_kes,
      supplierCostKes: row.last_supplier_cost_kes,
    },
    priceHistory,
    ...(supplementaryDataStatus && { supplementaryDataStatus }),
  };
}
