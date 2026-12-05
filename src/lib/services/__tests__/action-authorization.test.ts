import assert from "node:assert/strict";
import {
  hasActionPermissions,
  isActionDetails,
  resolveActionPermission,
} from "../../auth/action-permissions";
import {
  requestServerActionAuthorization,
  requestServerOperation,
} from "../../auth/action-client";
import {
  createProductInputSchema,
  toProductInsert,
  updateProductInputSchema,
  toProductUpdate,
} from "../../features/products/product-payload";

assert.equal(resolveActionPermission("user.invite")?.permissions[0], "administration.users.create");
assert.equal(
  resolveActionPermission("invoice.issue")?.permissions[0],
  "finance.issue_invoice",
  "issuing an invoice must be separate from recording customer or supplier payments",
);
const productInput = {
  name: "Kale",
  category: "Fresh Vegetables",
  unit: "kilograms" as const,
  description: "Fresh kale",
  imageUrl: "",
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
assert.equal(createProductInputSchema.safeParse({ ...productInput, reorderPoint: -1 }).success, false);
assert.deepEqual(toProductInsert(productInput, "product-id"), {
  id: "product-id",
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
});
assert.equal(updateProductInputSchema.safeParse({ pricing: { retailKes: -1 } }).success, false);
assert.deepEqual(toProductUpdate({ pricing: { institutionalKes: 90 } }), {
  institutional_price_kes: 90,
});
assert.equal(
  resolveActionPermission("order.advance-status", { targetStatus: "Picking" })?.permissions[0],
  "fulfillment.manage",
);
assert.equal(
  resolveActionPermission("order.advance-status", { targetStatus: "Cancelled" })?.permissions[0],
  "orders.edit",
);
assert.equal(resolveActionPermission("order.advance-status", { targetStatus: "not-a-stage" }), null);
assert.equal(resolveActionPermission("unknown.operation"), null);
assert.equal(isActionDetails({ targetStatus: "Picking" }), true);
assert.equal(isActionDetails({ isBulkReceipt: true }), true);
assert.equal(isActionDetails({ requiredPermission: "dashboard.view" }), false);
assert.equal(isActionDetails({ targetStatus: ["Picking"] }), false);
assert.equal(isActionDetails([]), false);

const invitationRequirement = resolveActionPermission("user.invite")!;
assert.equal(hasActionPermissions(invitationRequirement, ["administration.users.create"]), true);
assert.equal(hasActionPermissions(invitationRequirement, ["dashboard.view"]), false);
const forgedInvitationRequirement = resolveActionPermission("user.invite", {
  requiredPermission: "dashboard.view",
});
assert.equal(
  hasActionPermissions(forgedInvitationRequirement!, ["dashboard.view"]),
  false,
  "request-supplied permission cannot weaken the server rule",
);

const collectionRequirement = resolveActionPermission("procurement.confirm-collection", {
  isBulkReceipt: false,
})!;
assert.equal(hasActionPermissions(collectionRequirement, ["procurement.approve"]), true);
assert.equal(hasActionPermissions(collectionRequirement, ["dashboard.view"]), false);
assert.equal(
  resolveActionPermission("procurement.confirm-collection", { isBulkReceipt: true })?.permissions[0],
  "inventory.receive",
);

const unavailable = await requestServerActionAuthorization(async () => {
  throw new Error("network unavailable");
});
assert.equal(unavailable.ok, false);

const denied = await requestServerActionAuthorization(async () =>
  new Response(JSON.stringify({ error: "Forbidden" }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  }),
);
assert.equal(denied.ok, false);

const approved = await requestServerActionAuthorization(async () =>
  new Response(JSON.stringify({ ok: true, authorized: true, persisted: false }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }),
);
assert.equal(approved.ok, true);
assert.equal(approved.ok && approved.persisted, false);

const savedProduct = await requestServerOperation(
  async () => new Response(JSON.stringify({ ok: true, productId: "PRD-test" })),
  (body) => typeof body.productId === "string" ? body.productId : null,
);
assert.deepEqual(savedProduct, { ok: true, data: "PRD-test" });
const malformedProduct = await requestServerOperation(
  async () => new Response(JSON.stringify({ ok: true })),
  (body) => typeof body.productId === "string" ? body.productId : null,
);
assert.equal(malformedProduct.ok, false);
