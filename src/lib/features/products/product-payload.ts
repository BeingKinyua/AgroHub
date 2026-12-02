import { z } from "zod";

const unitSchema = z.enum([
  "kilograms",
  "pieces",
  "bunches",
  "dozens",
  "packs",
  "bags",
]);
const nonNegativePrice = z.number().finite().nonnegative();

export const createProductInputSchema = z.object({
  sku: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(100),
  unit: unitSchema,
  description: z.string().max(2000),
  imageUrl: z.string().max(2000),
  batchTracked: z.boolean(),
  expiryTracked: z.boolean(),
  reorderPoint: nonNegativePrice,
  pricing: z.object({
    retailKes: nonNegativePrice,
    onlineKes: nonNegativePrice,
    wholesaleKes: nonNegativePrice,
    institutionalKes: nonNegativePrice,
    supplierCostKes: nonNegativePrice,
  }).strict(),
}).strict();

export const updateProductInputSchema = z.object({
  sku: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  unit: unitSchema.optional(),
  status: z.enum(["Active", "Seasonal Hold", "Discontinued", "Archived"]).optional(),
  description: z.string().max(2000).optional(),
  imageUrl: z.string().max(2000).optional(),
  batchTracked: z.boolean().optional(),
  expiryTracked: z.boolean().optional(),
  reorderPoint: nonNegativePrice.optional(),
  pricing: z.object({
    retailKes: nonNegativePrice.optional(),
    onlineKes: nonNegativePrice.optional(),
    wholesaleKes: nonNegativePrice.optional(),
    institutionalKes: nonNegativePrice.optional(),
    supplierCostKes: nonNegativePrice.optional(),
  }).strict().optional(),
}).strict().refine((input) => Object.keys(input).length > 0, {
  message: "At least one editable product field is required.",
}).refine(
  (input) => input.pricing === undefined || Object.keys(input.pricing).length > 0,
  { message: "At least one price field is required when pricing is supplied." },
);

export type CreateProductInput = z.infer<typeof createProductInputSchema>;
export type UpdateProductInput = z.infer<typeof updateProductInputSchema>;

export function toProductInsert(input: CreateProductInput, id: string) {
  return {
    id,
    sku: input.sku,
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
  if (input.sku !== undefined) update.sku = input.sku;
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
