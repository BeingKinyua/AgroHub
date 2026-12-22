import { z } from "zod";

export const inventoryTabs = ["direct", "batches", "products", "movements", "warehouses", "inbound"] as const;
export type InventoryTab = (typeof inventoryTabs)[number];
export const inventoryRisks = ["all", "at-risk", "expiring", "expired", "unavailable"] as const;
export type InventoryRisk = (typeof inventoryRisks)[number];

export const inventoryQuerySchema = z.object({
  tab: z.enum(inventoryTabs).default("direct"),
  warehouseId: z.string().trim().max(160).default(""),
  search: z.string().trim().max(120).default(""),
  risk: z.enum(inventoryRisks).default("all"),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(30),
}).strict();
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>;

export function inventoryRpcArgs(query: InventoryQuery) {
  return {
    p_tab: query.tab,
    p_warehouse_id: query.warehouseId || null,
    p_search: query.search,
    p_risk: query.risk,
    p_page: query.page,
    p_page_size: query.pageSize,
  };
}

export function inventoryQueryString(query: InventoryQuery) {
  const values = new URLSearchParams({
    tab: query.tab, page: String(query.page), pageSize: String(query.pageSize),
  });
  if (query.warehouseId) values.set("warehouseId", query.warehouseId);
  if (query.search) values.set("search", query.search);
  if (query.tab === "batches" && query.risk !== "all") values.set("risk", query.risk);
  return values.toString();
}

export type InventoryCapabilities = {
  canSeeProcurement: boolean;
  canSeeOrders: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
  canReceive: boolean;
  canEditProducts: boolean;
};
export type InventorySummary = {
  availableSkus: number; reservedSkus: number; lowStockSkus: number;
  batchCount: number; expiringBatches: number; expiredBatches: number;
  quarantinedBatches: number; stockValueKes: number; availableValueKes: number;
  inboundPoCount: number | null;
  categoryValue: Array<{ category: string; value: number }>;
  movementMix: Array<{ type: string; count: number }>;
};
export type InventoryWarehouseOption = {
  id: string; name: string; code: string; status: string; zoneType: string;
};
export type InventoryBatch = {
  id: string; batchNumber: string; productId: string; productName: string;
  sku: string; unit: string; category: string; warehouseId: string;
  warehouseName: string; warehouseCode: string; binCode: string;
  physicalQty: number; reservedQty: number; atpQty: number; unitCostKes: number;
  qualityStatus: string; receivedDate: string; expiryDate: string | null;
  eligible: boolean; sourceBatchId: string | null; sourceReceiptLineId: string | null;
};
export type InventoryProduct = {
  id: string; sku: string; name: string; category: string; unit: string;
  status: string; archived: boolean; reorderPoint: number;
  physicalQty: number; reservedQty: number; atpQty: number; stockValueKes: number;
  batchCount: number; institutionalPriceKes: number; expiryTracked: boolean;
};
export type InventoryMovement = {
  id: string; batchId: string; batchNumber: string; productName: string;
  sku: string; movementType: string; quantityDelta: number; unit: string;
  fromWarehouseName: string | null; toWarehouseName: string | null;
  fromBinCode: string | null; toBinCode: string | null;
  referenceType: string | null; referenceId: string | null;
  transferGroupId: string | null; actorName: string; reason: string; createdAt: string;
};
export type InventoryWarehouse = {
  id: string; code: string; name: string; status: string; zoneType: string;
  temperatureRange: string | null; batchCount: number; binCount: number;
  stockValueKes: number; reservedValueKes: number;
};
export type InventoryProcurementLine = {
  sourceType?: "Purchase Order" | "Purchase Request";
  documentId: string; documentNumber: string; status: string;
  warehouseId?: string; warehouseName?: string; orderId?: string | null;
  orderNumber?: string | null;
  supplierName: string; productName: string; sku: string; unit: string;
  requestedQty: number; receivedQty: number; outstandingQty: number;
  expectedDate: string | null;
};
export type InventorySnapshot = {
  ok: true; tab: InventoryTab; page: number; pageSize: number; total: number;
  items: Array<InventoryBatch | InventoryProduct | InventoryMovement | InventoryWarehouse | InventoryProcurementLine>;
  warehouses: InventoryWarehouseOption[]; summary: InventorySummary;
  capabilities: InventoryCapabilities;
};

export function getInventoryRiskLabel(
  risk: InventoryRisk, expiryDate: string | null, eligible: boolean,
  qualityStatus: string, today: string, atpQty?: number,
): string {
  if (qualityStatus !== "Approved") return "Quarantined / quality hold";
  if (expiryDate && expiryDate < today) return "Expired";
  if (!eligible) return "Not eligible for allocation";
  if (atpQty !== undefined && atpQty <= 0) return "Fully reserved / no ATP";
  if (expiryDate && expiryDate <= new Date(new Date(today+"T00:00:00Z").getTime() + 7*86400000).toISOString().slice(0,10))
    return "Expiring within 7 days";
  return risk === "unavailable" ? "No allocatable quantity" : "Eligible";
}
