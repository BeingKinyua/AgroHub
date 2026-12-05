import type { PermissionKey } from "@/types/domain/bos";

export interface ActionDetails extends Record<string, unknown> {
  targetStatus?: string;
  movementType?: string;
  targetStage?: string;
  status?: string;
  decision?: string;
  isBulkReceipt?: boolean;
}

const ACTION_DETAIL_KEYS = new Set([
  "targetStatus",
  "movementType",
  "targetStage",
  "status",
  "decision",
  "isBulkReceipt",
]);

export function isActionDetails(value: unknown): value is ActionDetails {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > ACTION_DETAIL_KEYS.size) return false;
  return entries.every(([key, detail]) => {
    if (!ACTION_DETAIL_KEYS.has(key)) return false;
    if (key === "isBulkReceipt") return typeof detail === "boolean";
    return typeof detail === "string" && detail.trim().length > 0 && detail.length <= 80;
  });
}

export type ActionPermissionRequirement =
  | { mode: "all"; permissions: PermissionKey[] }
  | { mode: "any"; permissions: PermissionKey[] };

type Rule =
  | ActionPermissionRequirement
  | ((details: ActionDetails) => ActionPermissionRequirement | null);

const all = (permission: PermissionKey): ActionPermissionRequirement => ({
  mode: "all",
  permissions: [permission],
});

const orderStatuses = [
  "Draft",
  "Pending Payment",
  "Confirmed",
  "Picking",
  "Packed",
  "Dispatched",
  "Delivered",
  "Closed",
  "On Hold",
  "Partially Fulfilled",
  "Cancelled",
] as const;

const rules = {
  "order.create": all("orders.create"),
  "delivery.record-arrival": all("deliveries.dispatch"),
  "pod.verify": all("orders.approve"),
  "pod.reconcile-discrepancy": all("orders.approve"),
  "pod.reject": all("orders.approve"),
  "invoice.issue": all("finance.issue_invoice"),
  "order.advance-status": (details: ActionDetails) => {
    if (!orderStatuses.includes(details.targetStatus as (typeof orderStatuses)[number])) {
      return null;
    }
    return all(
      details.targetStatus === "Picking" || details.targetStatus === "Packed"
        ? "fulfillment.manage"
        : "orders.edit",
    );
  },
  "product.create": all("products.create"),
  "product.update": all("products.edit"),
  "product.update-pricing": all("products.edit"),
  "product.delete": all("products.delete"),
  "inventory.record-movement": (details: ActionDetails) => {
    if (details.movementType === "Transfer") return all("inventory.transfer");
    if (details.movementType === "Receipt (GRN)") return all("inventory.receive");
    if (details.movementType === "Adjustment" || details.movementType === "Wastage") {
      return all("inventory.adjust");
    }
    return null;
  },
  "procurement.create-order": all("procurement.create"),
  "procurement.advance-stage": (details: ActionDetails) => {
    if (details.targetStage === "Pending Approval") return all("procurement.create");
    if (details.targetStage === "PO Issued") return all("procurement.approve");
    return null;
  },
  "procurement.close-balance": all("procurement.approve"),
  "delivery.plan-run": all("deliveries.assign"),
  "delivery.load-replacement": all("fulfillment.manage"),
  "delivery.update-run-status": all("deliveries.dispatch"),
  "finance.record-customer-payment": all("finance.record_payment"),
  "finance.reconcile-payment": all("finance.reconcile"),
  "approval.decide": all("approvals.approve"),
  "user.invite": all("administration.users.create"),
  "user.update-status": all("administration.users.edit"),
  "role.update-permissions": all("administration.roles.manage"),
  "customer.create": all("customers.create"),
  "crm.create-ticket": all("crm.manage"),
  "crm.resolve-ticket": all("crm.manage"),
  "document.upload": all("documents.manage"),
  "document.verify": all("documents.manage"),
  "document.remove": all("documents.manage"),
  "procurement.confirm-collection": (details: ActionDetails) => {
    if (details.isBulkReceipt === true) return all("inventory.receive");
    if (details.isBulkReceipt !== false) return null;
    return {
      mode: "any",
      permissions: [
        "procurement.create",
        "procurement.approve",
        "inventory.receive",
      ],
    };
  },
  "finance.record-supplier-settlement": all("finance.record_payment"),
} satisfies Record<string, Rule>;

export type BosActionId = keyof typeof rules;

export function resolveActionPermission(
  action: string,
  details: ActionDetails = {},
): ActionPermissionRequirement | null {
  if (!Object.prototype.hasOwnProperty.call(rules, action)) return null;
  const rule = rules[action as BosActionId];
  return typeof rule === "function" ? rule(details) : rule;
}

export function hasActionPermissions(
  requirement: ActionPermissionRequirement,
  grantedPermissions: readonly string[],
): boolean {
  return requirement.mode === "all"
    ? requirement.permissions.every((permission) => grantedPermissions.includes(permission))
    : requirement.permissions.some((permission) => grantedPermissions.includes(permission));
}
