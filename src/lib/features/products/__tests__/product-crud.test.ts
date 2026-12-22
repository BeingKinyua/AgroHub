import assert from "node:assert/strict";
import { DEFAULT_ROLES, hasPermission } from "../../../permissions/rbac";
import { resolveActionPermission } from "../../../auth/action-permissions";
import {
  createProductInputSchema,
  getProductSkuCategoryCode,
  mapProductRow,
  productRecordSchema,
  toProductInsert,
  toProductUpdate,
  updateProductInputSchema,
} from "../product-payload";
import { getOwnedProductImagePath } from "../product-image-path";

const productInput = {
  name: "Kale",
  category: "Fresh Vegetables",
  unit: "kilograms",
  description: "Fresh kale",
  imageUrl: "/images/fresh-produce.jpg",
  batchTracked: true,
  expiryTracked: true,
  reorderPoint: 12,
  pricing: {
    retailKes: 140,
    onlineKes: 135,
    wholesaleKes: 110,
    institutionalKes: 100,
    supplierCostKes: 80,
  },
};

assert.equal(createProductInputSchema.safeParse(productInput).success, true);
assert.equal(createProductInputSchema.safeParse({ ...productInput, extra: true }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, pricing: undefined }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, reorderPoint: -1 }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, pricing: { ...productInput.pricing, retailKes: 0 } }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, imageUrl: "data:image/png;base64,abc" }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, imageUrl: "javascript:alert(1)" }).success, false);
assert.equal(createProductInputSchema.safeParse({ ...productInput, imageUrl: "https://cdn.example.test/kale.jpg" }).success, true);
const ownerId = "user-123";
const publicImage = `http://127.0.0.1:54321/storage/v1/object/public/product-images/${ownerId}/photo.webp`;
assert.equal(getOwnedProductImagePath(publicImage, ownerId), `${ownerId}/photo.webp`);
assert.equal(getOwnedProductImagePath("/images/fresh-produce.jpg", ownerId), null);
assert.equal(getOwnedProductImagePath(publicImage.replace(ownerId, "another-user"), ownerId), null);

assert.deepEqual(toProductInsert(createProductInputSchema.parse(productInput), "PRD-id"), {
  id: "PRD-id",
  name: "Kale",
  category: "Fresh Vegetables",
  unit: "kilograms",
  description: "Fresh kale",
  image_url: "/images/fresh-produce.jpg",
  batch_tracked: true,
  expiry_tracked: true,
  reorder_point: 12,
  retail_price_kes: 140,
  online_price_kes: 135,
  wholesale_price_kes: 110,
  institutional_price_kes: 100,
  last_supplier_cost_kes: 80,
  status: "Active",
});

assert.equal(updateProductInputSchema.safeParse({}).success, false);
assert.equal(updateProductInputSchema.safeParse({ sku: "AD-VEG-999" }).success, false);
assert.equal(updateProductInputSchema.safeParse({ unknown: "value" }).success, false);
assert.equal(updateProductInputSchema.safeParse({ pricing: { retailKes: -2 } }).success, false);
assert.deepEqual(toProductUpdate({ pricing: { institutionalKes: 90 } }), {
  institutional_price_kes: 90,
});

assert.equal(getProductSkuCategoryCode("Fresh Vegetables"), "VEG");
assert.equal(getProductSkuCategoryCode("Fruits & Orchard"), "FRU");
assert.equal(getProductSkuCategoryCode("Dry Grains & Cereals"), "CER");

const mappedProduct = mapProductRow(
  {
    id: "PRD-id",
    sku: "AD-VEG-001",
    name: "Kale",
    category: "Fresh Vegetables",
    unit: "kilograms",
    description: "Fresh kale",
    image_url: null,
    batch_tracked: true,
    expiry_tracked: true,
    reorder_point: 12,
    retail_price_kes: 140,
    online_price_kes: 135,
    wholesale_price_kes: 110,
    institutional_price_kes: 100,
    last_supplier_cost_kes: 80,
    status: "Active",
    archived_at: null,
    created_at: "2026-12-01T10:00:00.000Z",
  },
  [{
    product_id: "PRD-id",
    price_type: "institutional",
    previous_price_kes: 95,
    new_price_kes: 100,
    changed_by: "auth-user-id",
    changed_at: "2026-12-01T10:00:00.000Z",
    reason: null,
  }],
  { availableQty: 22, reservedQty: 4, incomingQty: 0 },
);
assert.deepEqual(productRecordSchema.safeParse(mappedProduct).success, true);
assert.equal(mappedProduct.priceHistory[0].previousPriceKes, 95);
assert.equal(mappedProduct.availableQty, 22);

const productWithUnavailableEnrichment = {
  ...mappedProduct,
  supplementaryDataStatus: {
    priceHistory: "unavailable" as const,
    inventory: "restricted" as const,
  },
};
assert.equal(productRecordSchema.safeParse(productWithUnavailableEnrichment).success, true);
assert.equal(productWithUnavailableEnrichment.supplementaryDataStatus.inventory, "restricted");

const userForRole = (role: (typeof DEFAULT_ROLES)[number]) => ({
  id: "test-user",
  email: "test@example.test",
  fullName: "Test User",
  nickname: "Test",
  roleId: role.id,
  roleName: role.name,
  status: "Active" as const,
  department: "Operations",
  branch: "Nairobi",
  phone: "",
  lastActiveAt: "Not recorded",
  invitedBy: "Administrator",
});
const admin = userForRole(DEFAULT_ROLES.find((role) => role.id === "administrator")!);
const procurement = DEFAULT_ROLES.find((role) => role.id === "procurement_officer")!;
const storekeeper = DEFAULT_ROLES.find((role) => role.id === "storekeeper")!;
const viewer = DEFAULT_ROLES.find((role) => role.id === "viewer")!;
assert.equal(hasPermission(admin, "products.delete"), true);
assert.equal(hasPermission(userForRole(procurement), "products.create"), true);
assert.equal(hasPermission(userForRole(procurement), "products.edit"), true);
assert.equal(hasPermission(userForRole(procurement), "products.delete"), false);
assert.equal(hasPermission(userForRole(storekeeper), "products.view"), true);
assert.equal(hasPermission(userForRole(storekeeper), "products.create"), false);
assert.equal(hasPermission(userForRole(storekeeper), "products.edit"), false);
assert.equal(hasPermission(userForRole(viewer), "products.view"), true);
assert.equal(hasPermission(userForRole(viewer), "products.delete"), false);
assert.equal(resolveActionPermission("product.delete")?.permissions[0], "products.delete");
